#!/usr/bin/env node
/**
 * Enforce the per-file verification gates on top of Node's built-in test
 * coverage. Runs the suite once with --experimental-test-coverage, parses the
 * coverage table (including files reached through spawned child processes),
 * applies the policy, writes reports/coverage.json and exits non-zero when any
 * gate fails.
 *
 * Gate policy (pre-declared, not derived from the current run):
 *   - every lib/*.js file: branch >= 90%, line >= 90%, funcs >= 90%
 *   - every scripts/*.mjs file: branch >= 85%, line >= 85%, funcs >= 85%
 *   - aggregate ("all files" row Node prints): line >= 95%, branch >= 88%, funcs >= 95%
 *
 * Aggregate numbers come from Node's own "all files" row, which is weighted by
 * real statement/branch counts, so a large file cannot be hidden behind many
 * tiny fully covered ones.
 *
 * Usage:
 *   node scripts/check-coverage.mjs [--json <path>] [--tests <file...>] [--no-enforce] [--help]
 *
 * The expected file set is scanned from lib/*.js and scripts/*.mjs on disk, not
 * derived from the coverage table: a new lib or script file that no test imports
 * has no row at all, and the bidirectional diff fails the gate instead of letting
 * the untested file slip through.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Usage text printed by --help and after an argument error. */
const USAGE = "Usage: node scripts/check-coverage.mjs [--json <path>] [--tests <file...>] [--no-enforce] [--help]";

/** Thrown for malformed command lines; cli() turns it into exit code 2. */
export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = "UsageError";
  }
}

/** Per-directory floors and the aggregate floors. */
export const POLICY = Object.freeze({
  lib: Object.freeze({ branch: 90, line: 90, funcs: 90 }),
  scripts: Object.freeze({ branch: 85, line: 85, funcs: 85 }),
  aggregate: Object.freeze({ branch: 88, line: 95, funcs: 95 })
});

/** Marker lines that delimit the coverage table. */
export const REPORT_START = "start of coverage report";
export const REPORT_END = "end of coverage report";

/**
 * The table row prefix. Node 24 prints "\u2139 " and Node 22 prints "# ", so the
 * parser accepts either; both are stripped before matching the row body.
 */
const PREFIX = /^(?:\u2139\s+|#\s+)/u;

/** A "<file> | line | branch | funcs | uncovered" row, including "all files". */
const ROW = /^(.+?)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|/u;

/**
 * Detect a section header row such as "lib |  |  |  | ".
 *
 * The verbatim row is split on the column separators: a header has a bare
 * section name in the first column and no numbers anywhere. A file row always
 * carries "name.js" plus three percentages, so this cannot misclassify one.
 *
 * @param body - the row with the reporter prefix stripped.
 * @returns the section name, or undefined when the row is not a header.
 */
function sectionOf(body) {
  const columns = body.split("|");
  const name = columns[0].trim();
  if (name !== "lib" && name !== "scripts" && name !== "test") return undefined;
  return columns.slice(1).some((column) => column.trim().length > 0) ? undefined : name;
}

/** Human labels for aggregate metrics. */
const METRICS = Object.freeze(["line", "branch", "funcs"]);

/**
 * Parse the coverage table Node prints after the test run.
 *
 * @param text - combined stdout/stderr of the test run.
 * @returns {{ rows: Map<string, object>, aggregate: object|undefined }}.
 */
/** Strip the ANSI SGR sequences a color-capable reporter may wrap the table in. */
const ANSI = new RegExp(String.fromCharCode(27) + "\\[[0-9;]*m", "gu");

/**
 * Remove ANSI color sequences so the table parses in every terminal setting.
 *
 * @param text - raw output.
 * @returns the text without SGR sequences.
 */
export function stripAnsi(text) {
  return String(text).replace(ANSI, "");
}

export function parseCoverage(rawText) {
  const text = stripAnsi(rawText);
  const rows = new Map();
  let aggregate;
  let section;
  let inReport = false;
  for (const raw of text.split(/\r?\n/u)) {
    if (raw.includes(REPORT_START)) {
      inReport = true;
      continue;
    }
    if (raw.includes(REPORT_END)) break;
    if (!inReport) continue;
    const body = raw.replace(PREFIX, "").trimEnd();
    const sectionName = sectionOf(body);
    if (sectionName !== undefined) {
      section = sectionName;
      continue;
    }
    const row = ROW.exec(body);
    if (row === null) continue;
    const [, name, line, branch, funcs] = row;
    const entry = { line: Number(line), branch: Number(branch), funcs: Number(funcs) };
    if (name === "all files") {
      aggregate = entry;
      continue;
    }
    if (section !== "lib" && section !== "scripts") continue;
    rows.set(section + "/" + name, { section, file: name, ...entry });
  }
  return { rows, aggregate };
}

/**
 * Scan the expected covered file set from disk.
 *
 * Every lib/*.js and scripts/*.mjs is expected to appear in the coverage table;
 * lib/*.d.ts declaration files are not executable code and are excluded by the
 * ".js" extension filter. The scan is deliberately independent of the coverage
 * output so a brand-new module that no test imports still fails the gate.
 *
 * @param cwd - repository root.
 * @returns sorted expected keys such as "lib/catalog.js".
 */
export function expectedFiles(cwd) {
  const files = [];
  for (const [directory, extension] of [["lib", ".js"], ["scripts", ".mjs"]]) {
    let entries;
    try {
      entries = readdirSync(join(cwd, directory), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(extension)) continue;
      files.push(directory + "/" + entry.name);
    }
  }
  return files.sort();
}

/**
 * Apply the policy to the parsed coverage.
 *
 * When an expected file set is supplied it is diffed against the parsed rows in
 * both directions: an expected file without a row means nothing imported it, and
 * a row outside the expected set means the table describes a file the policy does
 * not know about. Either mismatch fails the gate.
 *
 * @param parsed - parseCoverage() result.
 * @param policy - policy to apply, defaults to POLICY.
 * @param expected - expected file keys, or undefined to skip the set check.
 * @returns {{ failures: string[], tables: object[], totals: object, missingFiles: string[], unexpectedFiles: string[] }}.
 */
export function evaluate(parsed, policy = POLICY, expected = undefined) {
  const failures = [];
  const tables = [];
  const expectedSet = expected === undefined ? undefined : new Set(expected);
  const rowKeys = new Set(parsed.rows.keys());
  const missingFiles = [];
  const unexpectedFiles = [];
  for (const [key, row] of [...parsed.rows.entries()].sort()) {
    if (expectedSet !== undefined && !expectedSet.has(key)) {
      unexpectedFiles.push(key);
      failures.push(key + ": coverage row for a file outside the expected set");
      continue;
    }
    const floors = policy[row.section];
    if (floors === undefined) continue;
    for (const metric of METRICS) {
      if (row[metric] < floors[metric]) {
        failures.push(key + ": " + metric + " " + row[metric] + "% < " + floors[metric] + "%");
      }
    }
    tables.push({ key, line: row.line, branch: row.branch, funcs: row.funcs });
  }
  if (expectedSet !== undefined) {
    for (const key of [...expectedSet].sort()) {
      if (rowKeys.has(key)) continue;
      missingFiles.push(key);
      failures.push(key + ": expected file has no coverage row (not imported by any test)");
    }
  }
  const totals = parsed.aggregate ?? { line: 0, branch: 0, funcs: 0 };
  for (const metric of METRICS) {
    if (totals[metric] < policy.aggregate[metric]) {
      failures.push("aggregate " + metric + " " + totals[metric] + "% < " + policy.aggregate[metric] + "%");
    }
  }
  return { failures, tables, totals, missingFiles, unexpectedFiles };
}

/**
 * Run a test run under coverage and return its raw output.
 *
 * Exported so a test can exercise the real spawn path with a cheap argument
 * list instead of recursively covering the whole suite.
 *
 * @param cwd - working directory for the child process.
 * @param args - node arguments, defaulting to the full coverage run.
 * @returns the spawnSync result.
 */
export function defaultRun(cwd, args = ["--test", "--experimental-test-coverage"]) {
  const env = { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" };
  // node --test sets NODE_TEST_CONTEXT for nested runs; inheriting it makes the
  // child think it reports through the parent protocol and print no coverage
  // table, so the gate would see an empty report. mutate.mjs and compat-report.mjs
  // strip it for the same reason.
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env
  });
}

/**
 * Write the JSON report, creating the report directory.
 *
 * @param file - absolute report path.
 * @param data - report JSON text.
 */
export function defaultWrite(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
}

/**
 * Parse the command line strictly.
 *
 * "--tests" collects only the values up to the next flag, so a trailing
 * "--json out.json" can never be swallowed as a test file. Missing values,
 * empty --tests lists and unknown arguments are UsageErrors: the caller exits 2
 * and writes nothing (never silently falling back to the default report path).
 *
 * @param args - arguments after the script path.
 * @returns {{ jsonPath: string|undefined, testFiles: string[], enforce: boolean, help: boolean }}.
 * @throws {UsageError} when an argument is missing a value, unknown or empty.
 */
export function parseArguments(args) {
  const options = { jsonPath: undefined, testFiles: [], enforce: true, help: false };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--json") {
      const value = args[index + 1];
      if (value === undefined || value.startsWith("--")) throw new UsageError("--json requires a report path value");
      options.jsonPath = value;
      index += 1;
    } else if (argument === "--tests") {
      const start = options.testFiles.length;
      while (index + 1 < args.length && !args[index + 1].startsWith("--")) {
        options.testFiles.push(args[index + 1]);
        index += 1;
      }
      if (options.testFiles.length === start) throw new UsageError("--tests requires at least one test file");
    } else if (argument === "--no-enforce") {
      options.enforce = false;
    } else if (argument === "--help" || argument === "-h") {
      options.help = true;
    } else {
      throw new UsageError("unknown argument: " + argument);
    }
  }
  return options;
}

/**
 * Run the suite under coverage and gate it.
 *
 * The runner and the report sink are injectable so the gate itself stays
 * testable without recursively spawning the suite. The expected file set comes
 * from the test runner's injected list or from scanning lib/ and scripts/.
 *
 * @param options - { jsonPath, testFiles, enforce, cwd, run, writeFile, log, error, expectedFiles }.
 * @returns exit code.
 */
export function main(options = {}) {
  const cwd = options.cwd ?? root;
  const files = options.testFiles ?? [];
  const run = options.run ?? ((cwdDirectory, testFiles = files) => defaultRun(cwdDirectory, [
    // No --test-coverage-include globs: Node 22 on the CI matrix expands them
    // differently and printed no table at all. Coverage is measured for the
    // whole run and the parser keeps only the lib/ and scripts/ sections.
    "--test",
    "--experimental-test-coverage",
    ...testFiles
  ]));
  const write = options.writeFile ?? defaultWrite;
  const log = options.log ?? ((line) => console.log(line));
  const fail = options.error ?? ((line) => console.error(line));
  const expected = options.expectedFiles ?? expectedFiles(cwd);
  const result = run(cwd, files);
  const output = String(result.stdout ?? "") + String(result.stderr ?? "");
  const parsed = parseCoverage(output);
  const verdict = evaluate(parsed, POLICY, expected);
  if (parsed.rows.size === 0) verdict.failures.push("no coverage rows parsed from the test run");
  if (parsed.aggregate === undefined) verdict.failures.push("no aggregate coverage row parsed from the test run");
  if (expected.length === 0) verdict.failures.push("no expected lib/*.js or scripts/*.mjs files found under " + cwd);
  const report = {
    generatedAt: new Date().toISOString(),
    policy: POLICY,
    exitCode: result.status,
    expectedFiles: expected,
    missingFiles: verdict.missingFiles,
    unexpectedFiles: verdict.unexpectedFiles,
    files: Object.fromEntries([...parsed.rows.entries()]),
    totals: verdict.totals,
    failures: verdict.failures
  };
  write(resolve(cwd, options.jsonPath ?? "reports/coverage.json"), JSON.stringify(report, null, 2) + "\n");
  for (const row of verdict.tables) {
    log(row.key.padEnd(32) + " line " + String(row.line).padStart(6) + "%  branch " + String(row.branch).padStart(6) + "%  funcs " + String(row.funcs).padStart(6) + "%");
  }
  log("aggregate".padEnd(32) + " line " + String(verdict.totals.line).padStart(6) + "%  branch " + String(verdict.totals.branch).padStart(6) + "%  funcs " + String(verdict.totals.funcs).padStart(6) + "%");
  if (result.status !== 0) {
    fail("coverage run failed: the test suite exited " + result.status);
    return result.status ?? 1;
  }
  if (verdict.failures.length > 0) {
    for (const failure of verdict.failures) fail("GATE FAIL " + failure);
    return options.enforce === false ? 0 : 1;
  }
  log("coverage gates passed");
  return 0;
}

/**
 * Parse the process arguments and run the gate.
 *
 * @param args - arguments after the script path.
 * @param deps - injection point for tests; omitted in production.
 * @returns exit code.
 */
export function cli(args, deps = {}) {
  const log = deps.log ?? ((line) => console.log(line));
  const fail = deps.error ?? ((line) => console.error(line));
  let options;
  try {
    options = parseArguments(args);
  } catch (cause) {
    fail("coverage gate: " + (cause instanceof Error ? cause.message : String(cause)));
    fail(USAGE);
    return 2;
  }
  if (options.help) {
    log(USAGE);
    return 0;
  }
  return main({
    ...deps,
    jsonPath: options.jsonPath,
    testFiles: options.testFiles,
    enforce: options.enforce
  });
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = cli(process.argv.slice(2));
}
