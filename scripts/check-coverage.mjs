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
 *   node scripts/check-coverage.mjs [--json reports/coverage.json] [--no-enforce]
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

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
 * Apply the policy to the parsed coverage.
 *
 * @param parsed - parseCoverage() result.
 * @param policy - policy to apply, defaults to POLICY.
 * @returns {{ failures: string[], tables: object[], totals: object }}.
 */
export function evaluate(parsed, policy = POLICY) {
  const failures = [];
  const tables = [];
  for (const [key, row] of [...parsed.rows.entries()].sort()) {
    const floors = policy[row.section];
    if (floors === undefined) continue;
    for (const metric of METRICS) {
      if (row[metric] < floors[metric]) {
        failures.push(key + ": " + metric + " " + row[metric] + "% < " + floors[metric] + "%");
      }
    }
    tables.push({ key, line: row.line, branch: row.branch, funcs: row.funcs });
  }
  const totals = parsed.aggregate ?? { line: 0, branch: 0, funcs: 0 };
  for (const metric of METRICS) {
    if (totals[metric] < policy.aggregate[metric]) {
      failures.push("aggregate " + metric + " " + totals[metric] + "% < " + policy.aggregate[metric] + "%");
    }
  }
  return { failures, tables, totals };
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
  return spawnSync(process.execPath, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" }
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
 * Run the suite under coverage and gate it.
 *
 * The runner and the report sink are injectable so the gate itself stays
 * testable without recursively spawning the suite.
 *
 * @param options - { jsonPath, enforce, cwd, run, writeFile, log, error }.
 * @returns exit code.
 */
export function main(options = {}) {
  const cwd = options.cwd ?? root;
  const files = options.testFiles ?? [];
  const run = options.run ?? ((cwdDirectory) => defaultRun(cwdDirectory, [
    // No --test-coverage-include globs: Node 22 on the CI matrix expands them
    // differently and printed no table at all. Coverage is measured for the
    // whole run and the parser keeps only the lib/ and scripts/ sections.
    "--test",
    "--experimental-test-coverage",
    ...files
  ]));
  const write = options.writeFile ?? defaultWrite;
  const log = options.log ?? ((line) => console.log(line));
  const fail = options.error ?? ((line) => console.error(line));
  const result = run(cwd);
  const output = String(result.stdout ?? "") + String(result.stderr ?? "");
  const parsed = parseCoverage(output);
  const verdict = evaluate(parsed);
  if (parsed.rows.size === 0) verdict.failures.push("no coverage rows parsed from the test run");
  if (parsed.aggregate === undefined) verdict.failures.push("no aggregate coverage row parsed from the test run");
  const report = {
    generatedAt: new Date().toISOString(),
    policy: POLICY,
    exitCode: result.status,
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
  const jsonIndex = args.indexOf("--json");
  const testsIndex = args.indexOf("--tests");
  const testFiles = testsIndex === -1 ? [] : args.slice(testsIndex + 1).filter((arg) => !arg.startsWith("--"));
  return main({
    ...deps,
    jsonPath: jsonIndex === -1 ? undefined : args[jsonIndex + 1],
    testFiles,
    enforce: !args.includes("--no-enforce")
  });
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = cli(process.argv.slice(2));
}
