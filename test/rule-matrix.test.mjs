import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
	buildMatrix,
	loadRules,
	main,
	matrixFailures,
	parseArguments,
	RULE_MODULE,
	ruleProblems,
	scanAnnotations,
	scanRuleCalls,
	sourceLineProblems,
	TEST_MODULE
} from "../scripts/check-rule-matrix.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");

const validRule = (id, overrides = {}) => ({ id, message: "prefix " + id, check: "checkPackage", severity: "error", sourceLine: 2, ...overrides });

test("scanAnnotations finds standalone annotations and ignores prose and strings", () => {
  const text = [
    "test('a', () => {",
    "  // rule: package-name",
    "\t// rule: package-version",
    "  assert.fail('no');",
    "});",
    "// rule:not-an-id",
    "const other = '// rule: quoted-inside-string';",
    "//rule: no-space"
  ].join("\r\n");
  const scan = scanAnnotations(text);
  assert.deepEqual([...scan.declared].sort(), ["no-space", "package-name", "package-version"]);
  assert.equal(scan.annotations[0].line, 2);
  assert.equal(scan.annotations.length, 3);
  assert.ok(scan.bytes > 0);
});

test("scanAnnotations ignores inline trailing comments and indented prose", () => {
  const scan = scanAnnotations([
    "// see the rule: package-name note",
    " * rule: doc-comment",
    "  // rule: real-rule  ",
    ""
  ].join("\n"));
  assert.deepEqual([...scan.declared], ["real-rule"]);
});

test("ruleProblems accepts a well formed registry", () => {
  assert.deepEqual(ruleProblems([validRule("package-name"), validRule("package-version")]), []);
});

test("ruleProblems rejects non-arrays, non-objects, bad ids, duplicates and empty fields", () => {
  assert.deepEqual(ruleProblems(undefined), ["RULES is missing or not an array"]);
  assert.deepEqual(ruleProblems("nope"), ["RULES is missing or not an array"]);
  assert.deepEqual(ruleProblems([null]), ["RULES entries must be objects"]);
  assert.deepEqual(ruleProblems(["string"]), ["RULES entries must be objects"]);
  assert.ok(ruleProblems([validRule("Bad_Id")])[0].includes("invalid id"));
  assert.ok(ruleProblems([validRule("ok"), validRule("ok")])[0].includes("twice"));
  assert.ok(ruleProblems([validRule("ok", { message: "" })]).some((line) => line.includes("no message prefix")));
  assert.deepEqual(ruleProblems([validRule("dyn", { message: "", match: "dynamic" })]), []);
	assert.ok(ruleProblems([validRule("ok", { check: "" })]).some((line) => line.includes("names no check function")));
});

test("ruleProblems is type safe for non-string messages and validates severity and sourceLine", () => {
	for (const message of [undefined, null, 42, {}, []]) {
		let problems;
		assert.doesNotThrow(() => {
			problems = ruleProblems([validRule("bad-message", { message })]);
		});
		assert.ok(problems.some((line) => line.includes("has no message prefix")), JSON.stringify(message));
	}
	assert.ok(ruleProblems([validRule("ok", { severity: "fatal" })])[0].includes("invalid severity"));
	assert.ok(ruleProblems([validRule("ok", { severity: undefined })])[0].includes("invalid severity"));
	assert.ok(ruleProblems([validRule("ok", { sourceLine: "3" })])[0].includes("invalid sourceLine"));
	assert.ok(ruleProblems([validRule("ok", { sourceLine: 0 })])[0].includes("invalid sourceLine"));
	assert.ok(ruleProblems([validRule("ok", { sourceLine: undefined })])[0].includes("invalid sourceLine"));
	assert.deepEqual(ruleProblems([validRule("warn-rule", { severity: "warning" })]), []);
});

test("matrixFailures reports untested rules and stale annotations", () => {
  const rules = [validRule("a"), validRule("b")];
  assert.deepEqual(matrixFailures(rules, new Set(["a", "b"])), []);
  const failures = matrixFailures(rules, new Set(["b", "c"]));
  assert.equal(failures.length, 2);
  assert.ok(failures[0].includes("rule a"));
  assert.ok(failures[1].includes("unknown rule id: c"));
});

test("buildMatrix maps each rule to its annotation lines and keeps ids sorted", () => {
  const rules = [validRule("b"), validRule("a")];
  const matrix = buildMatrix(rules, [{ id: "b", line: 7 }, { id: "a", line: 3 }, { id: "a", line: 9 }]);
  assert.deepEqual(matrix.map((row) => row.id), ["a", "b"]);
  assert.deepEqual(matrix[0].testLines, [3, 9]);
  assert.deepEqual(matrix[1].testLines, [7]);
});

test("loadRules reads a module that exports RULES", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "rule-matrix-"));
  try {
    const file = join(scratch, "rules.mjs");
    writeFileSync(file, "export function check() {\n\terror('m: bad');\n}\nexport const RULES = [{ id: 'one-rule', message: 'm: ', check: 'check', severity: 'error', sourceLine: 2 }];\n");
    const loaded = await loadRules(file);
    assert.equal(loaded.rules.length, 1);
    assert.deepEqual(loaded.problems, []);
    assert.equal(loaded.importFailed, false);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("loadRules reports a missing export and an import failure", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "rule-matrix-"));
  try {
    const noExport = join(scratch, "empty.mjs");
    writeFileSync(noExport, "export const OTHER = 1;\n");
    assert.deepEqual((await loadRules(noExport)).problems, ["the validator does not export RULES"]);
    const broken = join(scratch, "broken.mjs");
    writeFileSync(broken, "export const = ;\n");
    const failed = await loadRules(broken);
    assert.ok(failed.problems[0].startsWith("cannot import the validator"));
    assert.equal(failed.importFailed, true, "an import failure is distinguished from registry problems");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("main fails when the registry is missing and writes a failure report", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "rule-matrix-"));
  try {
    const rules = join(scratch, "rules.mjs");
    writeFileSync(rules, "export const OTHER = 1;\n");
    const tests = join(scratch, "cases.mjs");
    writeFileSync(tests, "// rule: anything\n");
    const errors = [];
    const code = await main({
      root: scratch,
      rulesFile: "rules.mjs",
      testFile: "cases.mjs",
      jsonPath: "out/matrix.json",
      log: () => {},
      error: (line) => errors.push(line)
    });
    assert.equal(code, 1);
    assert.ok(errors[0].startsWith("MATRIX FAIL"));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("main fails on a matrix gap and succeeds on an exact matrix", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "rule-matrix-"));
  try {
    writeFileSync(join(scratch, "rules.mjs"), "export function check() {\n\terror('m: bad');\n}\nexport const RULES = [{ id: 'a', message: 'm: ', check: 'check', severity: 'error', sourceLine: 2 }];\n");
    writeFileSync(join(scratch, "cases.mjs"), "// no annotations here\n");
    const failing = await main({
      root: scratch,
      rulesFile: "rules.mjs",
      testFile: "cases.mjs",
      jsonPath: "out/matrix.json",
      log: () => {},
      error: () => {}
    });
    assert.equal(failing, 1);
    writeFileSync(join(scratch, "cases.mjs"), "// rule: a\n");
    const logged = [];
    const passing = await main({
      root: scratch,
      rulesFile: "rules.mjs",
      testFile: "cases.mjs",
      jsonPath: "out/matrix.json",
      log: (line) => logged.push(line),
      error: () => {}
    });
    assert.equal(passing, 0);
    assert.ok(logged[0].includes("1 rules"));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("the module exposes the documented default paths", () => {
  assert.equal(RULE_MODULE, "scripts/validate-checks.mjs");
  assert.equal(TEST_MODULE, "test/validate.test.mjs");
});

test("the CLI entry point runs against a fixture root and reports exit codes", () => {
  const scratch = mkdtempSync(join(tmpdir(), "rule-matrix-"));
  try {
    const result = spawnSync(process.execPath, [
      resolve(here, "../scripts/check-rule-matrix.mjs"),
      "--json", join(scratch, "matrix.json")
    ], { cwd: root, encoding: "utf8" });
    // The repository itself must have an exact, call-site-consistent matrix.
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /rule matrix complete: 129 rules, 129 annotated ids/u);
    const report = JSON.parse(readFileSync(join(scratch, "matrix.json"), "utf8"));
    assert.equal(report.failures.length, 0);
    assert.equal(report.rules, 129);
    assert.equal(report.importFailed, false);
    assert.ok(Array.isArray(report.matrix) && report.matrix.every((row) => Number.isInteger(row.sourceLine) && row.testLines.length >= 1));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
test("the CLI reports an engine failure through a rejection with exit code 2", async () => {
  const { spawnSync } = await import("node:child_process");
  const { mkdtempSync, mkdirSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const scratch = mkdtempSync(join(tmpdir(), "rule-matrix-cli-"));
  try {
    const blocker = join(scratch, "blocked.json");
    mkdirSync(blocker);
    const result = spawnSync(process.execPath, [
      resolve(here, "../scripts/check-rule-matrix.mjs"),
      "--json", blocker
    ], { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 2, result.stdout + result.stderr);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("scanRuleCalls finds real error()/warn() calls and ignores strings, comments and property access", () => {
  const source = [
    "export function check(ctx) {",
    "\tctx.error(\"helper sink, not a rule\");",
    "\terror(\"plain \" + 'error(\"inside\")' + \" message\");",
    "\twarn('warning: ' + value);",
    "\tconst note = \"error(not a call)\";",
    "\tconst template = `warn(${value})`;",
    "\t// error(commented out)",
    "\t/* warn(commented out) */",
    "\tconst re = /error\\(/u;",
    "\tif (value) {",
    "\t\terror(\"nested\");",
    "\t}",
    "}",
    ""
  ].join("\n");
  const calls = scanRuleCalls(source);
  assert.deepEqual(calls.map((call) => [call.line, call.kind]), [[3, "error"], [4, "warning"], [11, "error"]]);
});

test("sourceLineProblems matches each rule to its call site and rejects drift in both directions", () => {
  const source = [
    "export function check(ctx) {",
    "\terror(\"a: bad\");",
    "\twarn(\"b: soft\");",
    "\tctx.error(\"sink\");",
    "}",
    ""
  ].join("\n");
  const rules = [
    { id: "a", message: "a: ", check: "check", severity: "error", sourceLine: 2 },
    { id: "b", message: "b: ", check: "check", severity: "warning", sourceLine: 3 }
  ];
  assert.deepEqual(sourceLineProblems(rules, source), []);
  const wrongLine = sourceLineProblems([{ ...rules[0], sourceLine: 4 }], source);
  assert.ok(wrongLine.some((line) => line.includes("rule a sourceLine 4 has no error()/warn() call")));
  assert.ok(wrongLine.some((line) => line.includes("validator source line 2 calls error() but no RULES entry points at it")));
  const wrongSeverity = sourceLineProblems([{ ...rules[0], severity: "warning" }, rules[1]], source);
  assert.ok(wrongSeverity.some((line) => line.includes("rule a severity \"warning\" does not match the error() call")));
  const overlap = sourceLineProblems([rules[0], { ...rules[1], sourceLine: 2, severity: "error" }], source);
  assert.ok(overlap.some((line) => line.includes("share sourceLine 2")));
  assert.ok(overlap.some((line) => line.includes("validator source line 3 calls warning() but no RULES entry points at it")));
  const outside = sourceLineProblems([{ ...rules[0], sourceLine: 99 }], source);
  assert.ok(outside.some((line) => line.includes("is outside the validator source")));
  const unregistered = sourceLineProblems([], source);
  assert.equal(unregistered.length, 2, "two calls with no registry entries are both reported");
  assert.ok(unregistered.every((line) => line.includes("but no RULES entry points at it")));
});

test("main fails when RULES drifts from the validator call sites", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "rule-matrix-"));
  try {
    const validator = [
      "export function check() {",
      "\terror(\"m: a\");",
      "\terror(\"m: b\");",
      "}",
      "export const RULES = [{ id: 'a', message: 'm: a', check: 'check', severity: 'error', sourceLine: 2 }];",
      ""
    ].join("\n");
    writeFileSync(join(scratch, "rules.mjs"), validator);
    writeFileSync(join(scratch, "cases.mjs"), "// rule: a\n");
    const errors = [];
    const code = await main({
      root: scratch,
      rulesFile: "rules.mjs",
      testFile: "cases.mjs",
      jsonPath: "out/matrix.json",
      log: () => {},
      error: (line) => errors.push(line)
    });
    assert.equal(code, 1);
    assert.ok(errors.some((line) => line.includes("validator source line 3 calls error() but no RULES entry points at it")));
    const report = JSON.parse(readFileSync(join(scratch, "out", "matrix.json"), "utf8"));
    assert.equal(report.failures.length, 1);
    assert.equal(report.matrix, undefined, "a failing registry does not publish a matrix");
    // A rule with a non-string message must be a typed problem, never a TypeError crash.
    writeFileSync(join(scratch, "rules-bad.mjs"), "export const RULES = [{ id: 'a', message: undefined, check: 'check', severity: 'error', sourceLine: 2 }];\n");
    const malformed = [];
    const typed = await main({
      root: scratch,
      rulesFile: "rules-bad.mjs",
      testFile: "cases.mjs",
      jsonPath: "out/matrix.json",
      log: () => {},
      error: (line) => malformed.push(line)
    });
    assert.equal(typed, 1);
    assert.ok(malformed.some((line) => line.includes("rule a has no message prefix")));
    assert.equal(malformed.some((line) => line.includes("cannot import the validator")), false);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("parseArguments and the CLI reject malformed flags with exit code 2 and support --help", () => {
  assert.deepEqual(parseArguments([]), { jsonPath: undefined, help: false });
  assert.deepEqual(parseArguments(["--json", "out.json"]), { jsonPath: "out.json", help: false });
  assert.equal(parseArguments(["--help"]).help, true);
  assert.equal(parseArguments(["-h"]).help, true);
  for (const invocation of [["--json"], ["--json", "--help"], ["--bogus"], ["positional"]]) {
    assert.throws(() => parseArguments(invocation), /requires a report path value|unknown argument/u);
  }
  const cli = resolve(here, "../scripts/check-rule-matrix.mjs");
  for (const args of [["--json"], ["--bogus"]]) {
    const result = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 2, JSON.stringify(args) + " -> " + result.stdout + result.stderr);
    assert.match(result.stderr, /rule matrix: /u);
    assert.match(result.stderr, /Usage: node scripts\/check-rule-matrix\.mjs/u);
    assert.equal(/TypeError/u.test(result.stderr), false, "a bad flag must not surface a TypeError stack");
  }
  const help = spawnSync(process.execPath, [cli, "--help"], { cwd: root, encoding: "utf8" });
  assert.equal(help.status, 0, help.stdout + help.stderr);
  assert.match(help.stdout, /Usage: node scripts\/check-rule-matrix\.mjs/u);
});

test("main reports a missing test file and a missing validator source distinctly", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "rule-matrix-"));
  try {
    writeFileSync(join(scratch, "rules.mjs"), "export const RULES = [];\n");
    const errors = [];
    const code = await main({
      root: scratch,
      rulesFile: "rules.mjs",
      testFile: "missing-cases.mjs",
      jsonPath: "out/matrix.json",
      log: () => {},
      error: (line) => errors.push(line)
    });
    assert.equal(code, 1);
    assert.ok(errors.some((line) => line.includes("cannot read the test annotations")));
    const suppliedSource = await loadRules(join(scratch, "rules.mjs"), "");
    assert.deepEqual(suppliedSource.problems, [], "an injected source text skips reading the validator file");
    assert.deepEqual(await loadRules(join(scratch, "missing.mjs")).then((loaded) => loaded.importFailed), true);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("the default module paths are literal, not derived from this test file", () => {
  assert.equal(RULE_MODULE, "scripts/validate-checks.mjs");
  assert.equal(TEST_MODULE, "test/validate.test.mjs");
});
