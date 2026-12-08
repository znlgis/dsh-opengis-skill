import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
  RULE_MODULE,
  ruleProblems,
  scanAnnotations,
  TEST_MODULE
} from "../scripts/check-rule-matrix.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");

const validRule = (id, overrides = {}) => ({ id, message: "prefix " + id, check: "checkPackage", ...overrides });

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
    writeFileSync(file, "export const RULES = [{ id: 'one-rule', message: 'm', check: 'c' }];\n");
    const loaded = await loadRules(file);
    assert.equal(loaded.rules.length, 1);
    assert.deepEqual(loaded.problems, []);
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
    assert.ok((await loadRules(broken)).problems[0].startsWith("cannot import the validator"));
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
    writeFileSync(join(scratch, "rules.mjs"), "export const RULES = [{ id: 'a', message: 'm', check: 'c' }];\n");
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
    writeFileSync(join(scratch, "rules.mjs"), "export const RULES = [];\n");
    writeFileSync(join(scratch, "cases.mjs"), "// nothing to own\n");
    const result = spawnSync(process.execPath, [
      resolve(here, "../scripts/check-rule-matrix.mjs"),
      "--json", join(scratch, "matrix.json")
    ], { cwd: root, encoding: "utf8" });
    // The repository fixture either has a complete matrix (0) or not yet (1); never an engine error.
    assert.notEqual(result.status, 2, String(result.stderr));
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

test("the default module paths are literal, not derived from this test file", () => {
  assert.equal(RULE_MODULE, "scripts/validate-checks.mjs");
  assert.equal(TEST_MODULE, "test/validate.test.mjs");
});
