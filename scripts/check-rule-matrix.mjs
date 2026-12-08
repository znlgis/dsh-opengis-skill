#!/usr/bin/env node
/**
 * Prove the validation rules are covered by negative cases, and keep the
 * matrix from drifting.
 *
 * The validator declares every rule it can emit (RULES in
 * scripts/validate-checks.mjs: one entry per distinct error()/warn() call
 * site). Each negative test in test/validate.test.mjs declares which rules it
 * owns with a "// rule: <id>" annotation. This gate fails when:
 *
 *   - a declared rule has no test that owns it (silently untested rule),
 *   - a test claims a rule id the validator never declares (stale annotation),
 *   - a rule id is declared twice by the validator (ambiguous matrix).
 *
 * It also writes reports/rule-matrix.json with the full rule -> test mapping so
 * the matrix is reviewable, not just asserted.
 *
 * Usage:
 *   node scripts/check-rule-matrix.mjs [--json reports/rule-matrix.json]
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Where the rule registry lives. */
export const RULE_MODULE = "scripts/validate-checks.mjs";

/** Where the negative cases live. */
export const TEST_MODULE = "test/validate.test.mjs";

/** A standalone hand-written annotation that owns one rule id. */
const ANNOTATION = /^\s*\/\/\s*rule:\s+([a-z0-9]+(?:-[a-z0-9]+)*)\s*$/u;

/**
 * Extract the rule ids a test file declares.
 *
 * @param text - the test file contents.
 * @returns the declared ids, the annotations with line numbers, and the byte count.
 */
export function scanAnnotations(text) {
  const declared = new Set();
  const annotations = [];
  let bytes = 0;
  let line = 1;
  for (const raw of text.split(/\r?\n/u)) {
    const match = ANNOTATION.exec(raw);
    if (match !== null) {
      declared.add(match[1]);
      annotations.push({ id: match[1], line });
    }
    bytes += raw.length + 1;
    line += 1;
  }
  return { declared, annotations, bytes };
}

/**
 * Validate the rule registry shape.
 *
 * @param rules - the RULES export from the validator.
 * @returns problem messages; empty when the registry is well formed.
 */
export function ruleProblems(rules) {
  const problems = [];
  if (!Array.isArray(rules)) {
    problems.push("RULES is missing or not an array");
    return problems;
  }
  const seen = new Set();
  for (const rule of rules) {
    if (rule === null || typeof rule !== "object") {
      problems.push("RULES entries must be objects");
      continue;
    }
    const { id, message, check } = rule;
    if (typeof id !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(id)) {
      problems.push("RULES entry has an invalid id: " + JSON.stringify(id));
      continue;
    }
    if (seen.has(id)) problems.push("RULES declares the rule id twice: " + id);
    seen.add(id);
    if (typeof message !== "string") problems.push("rule " + id + " has no message prefix");
    if (message.length === 0 && rule.match !== "dynamic") problems.push("rule " + id + " has no message prefix");
    if (typeof check !== "string" || check.length === 0) problems.push("rule " + id + " names no check function");
  }
  return problems;
}

/**
 * Compare declared rules against the annotations that own them.
 *
 * @param rules - validated RULES entries.
 * @param declared - ids found in the test file.
 * @returns failure messages; empty when the matrix is complete and exact.
 */
export function matrixFailures(rules, declared) {
  const failures = [];
  const ids = new Set(rules.map((rule) => rule.id));
  for (const rule of rules) {
    if (!declared.has(rule.id)) failures.push("rule " + rule.id + " (" + rule.check + ") has no negative test annotation");
  }
  for (const id of declared) {
    if (!ids.has(id)) failures.push("test annotation claims unknown rule id: " + id);
  }
  return failures;
}

/**
 * Build the reviewable matrix.
 *
 * @param rules - validated RULES entries.
 * @param annotations - scanAnnotations() annotations.
 * @returns the matrix rows sorted by rule id.
 */
export function buildMatrix(rules, annotations) {
  const byRule = new Map(rules.map((rule) => [rule.id, { id: rule.id, check: rule.check, message: rule.message, testLines: [] }]));
  for (const annotation of annotations) {
    const row = byRule.get(annotation.id);
    if (row !== undefined) row.testLines.push(annotation.line);
  }
  return [...byRule.values()].sort((left, right) => left.id.localeCompare(right.id));
}

/**
 * Import the rule registry from the validator module.
 *
 * @param file - absolute module path.
 * @returns the rules and any registry problems.
 */
export async function loadRules(file) {
  try {
    const module = await import(pathToFileURL(file).href);
    if (module.RULES === undefined) return { rules: [], problems: ["the validator does not export RULES"] };
    return { rules: module.RULES, problems: ruleProblems(module.RULES) };
  } catch (error) {
    return { rules: [], problems: ["cannot import the validator: " + (error instanceof Error ? error.message : String(error))] };
  }
}

/**
 * Run the gate.
 *
 * @param options - root, rulesFile, testFile, jsonPath, log, error.
 * @returns exit code.
 */
export async function main(options = {}) {
  const base = options.root ?? root;
  const rulesFile = resolve(base, options.rulesFile ?? RULE_MODULE);
  const testFile = resolve(base, options.testFile ?? TEST_MODULE);
  const log = options.log ?? ((line) => console.log(line));
  const fail = options.error ?? ((line) => console.error(line));
  const loaded = await loadRules(rulesFile);
  const failures = [...loaded.problems];
  const scan = failures.length === 0 ? scanAnnotations(readFileSync(testFile, "utf8")) : undefined;
  if (scan !== undefined) failures.push(...matrixFailures(loaded.rules, scan.declared));
  const report = { generatedAt: new Date().toISOString(), rules: loaded.rules.length, failures };
  if (failures.length === 0 && scan !== undefined) {
    report.matrix = buildMatrix(loaded.rules, scan.annotations);
    report.annotated = scan.declared.size;
  }
  const jsonPath = resolve(base, options.jsonPath ?? "reports/rule-matrix.json");
  mkdirSync(dirname(jsonPath), { recursive: true });
  writeFileSync(jsonPath, JSON.stringify(report, null, 2) + "\n");
  if (failures.length > 0) {
    for (const failure of failures) fail("MATRIX FAIL " + failure);
    return 1;
  }
  log("rule matrix complete: " + report.rules + " rules, " + report.annotated + " annotated ids");
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const jsonIndex = args.indexOf("--json");
  main(jsonIndex === -1 ? {} : { jsonPath: args[jsonIndex + 1] }).then((code) => {
    process.exitCode = code;
  }, (error) => {
    console.error(error);
    process.exitCode = 2;
  });
}
