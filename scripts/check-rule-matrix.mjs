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
 *   - a rule id is declared twice by the validator (ambiguous matrix),
 *   - a rule's sourceLine does not point at the matching error()/warn() call,
 *   - the validator contains an error()/warn() call no RULES entry owns
 *     (a new rule that was never registered), or two rules claim one line.
 *
 * It also writes reports/rule-matrix.json with the full rule -> test mapping so
 * the matrix is reviewable, not just asserted.
 *
 * Usage:
 *   node scripts/check-rule-matrix.mjs [--json <path>] [--help]
 *
 * Exit codes: 0 matrix complete, 1 matrix/consistency failure, 2 bad arguments
 * or an engine failure (unwritable report, import error rejected by main).
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tokenize } from "./mutate-operators.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Where the rule registry lives. */
export const RULE_MODULE = "scripts/validate-checks.mjs";

/** Where the negative cases live. */
export const TEST_MODULE = "test/validate.test.mjs";

/** Usage line printed by --help and after an argument error. */
const USAGE = "Usage: node scripts/check-rule-matrix.mjs [--json <path>] [--help]";

/** A standalone hand-written annotation that owns one rule id. */
const ANNOTATION = /^\s*\/\/\s*rule:\s+([a-z0-9]+(?:-[a-z0-9]+)*)\s*$/u;

/** Call names the validator uses to emit a diagnostic, mapped to severity. */
const CALL_SEVERITIES = Object.freeze({ error: "error", warn: "warning" });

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
 * Find every error()/warn() call site in the validator source.
 *
 * The source-aware tokenizer drops comments and keeps string, template and
 * regex literals as single tokens, so text like "error(" inside a message, a
 * comment or a concatenation can never be mistaken for a rule call. Property
 * accesses such as ctx.error(...) (the sink helper) are skipped as well.
 *
 * @param text - the validator source text.
 * @returns the call sites in source order: { line, kind, index }.
 */
export function scanRuleCalls(text) {
	const tokens = tokenize(text);
	const calls = [];
	for (let index = 0; index < tokens.length; index += 1) {
		const token = tokens[index];
		if (token.type !== "identifier" || !Object.hasOwn(CALL_SEVERITIES, token.value)) continue;
		const next = tokens[index + 1];
		if (next === undefined || next.value !== "(") continue;
		const previous = tokens[index - 1];
		if (previous !== undefined && previous.value === ".") continue;
		calls.push({ line: token.line, kind: CALL_SEVERITIES[token.value], index: token.start });
	}
	return calls;
}

/**
 * Validate the rule registry shape.
 *
 * Every access is type-checked: a malformed entry (missing message, non-string
 * message, bad severity or sourceLine) produces a problem line instead of a
 * TypeError that would mask the real cause behind an import failure.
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
		const { id, message, check, severity, sourceLine } = rule;
		if (typeof id !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(id)) {
			problems.push("RULES entry has an invalid id: " + JSON.stringify(id));
			continue;
		}
		if (seen.has(id)) problems.push("RULES declares the rule id twice: " + id);
		seen.add(id);
		if (typeof message !== "string" || (message.length === 0 && rule.match !== "dynamic")) problems.push("rule " + id + " has no message prefix");
		if (typeof check !== "string" || check.length === 0) problems.push("rule " + id + " names no check function");
		if (severity !== "error" && severity !== "warning") problems.push("rule " + id + " has an invalid severity: " + JSON.stringify(severity));
		if (!Number.isInteger(sourceLine) || sourceLine < 1) problems.push("rule " + id + " has an invalid sourceLine: " + JSON.stringify(sourceLine));
	}
	return problems;
}

/**
 * Check every RULES sourceLine against the validator's real call sites.
 *
 * Each entry must point at a line that calls error() (for severity "error") or
 * warn() (for severity "warning"), no two entries may claim one call site, and
 * every call site in the validator must be owned by an entry. This is what
 * stops the hand-written registry from silently drifting away from the code.
 *
 * @param rules - validated RULES entries.
 * @param sourceText - the validator source text.
 * @returns problem messages; empty when every entry matches a call site.
 */
export function sourceLineProblems(rules, sourceText) {
	const problems = [];
	const text = String(sourceText);
	const lines = text.split(/\r?\n/u);
	const callsByLine = new Map();
	for (const call of scanRuleCalls(text)) {
		if (!callsByLine.has(call.line)) callsByLine.set(call.line, []);
		callsByLine.get(call.line).push(call);
	}
	const claimed = new Map();
	for (const rule of rules) {
		if (rule === null || typeof rule !== "object" || typeof rule.id !== "string") continue;
		if (!Number.isInteger(rule.sourceLine) || rule.sourceLine < 1 || rule.sourceLine > lines.length) {
			problems.push("rule " + rule.id + " sourceLine " + JSON.stringify(rule.sourceLine) + " is outside the validator source");
			continue;
		}
		const line = lines[rule.sourceLine - 1] ?? "";
		const calls = callsByLine.get(rule.sourceLine) ?? [];
		if (calls.length === 0) {
			problems.push("rule " + rule.id + " sourceLine " + rule.sourceLine + " has no error()/warn() call: " + line.trim().slice(0, 120));
			continue;
		}
		const expectedKind = rule.severity === "warning" ? "warning" : "error";
		if (!calls.some((call) => call.kind === expectedKind)) {
			problems.push("rule " + rule.id + " severity " + JSON.stringify(rule.severity) + " does not match the " + calls.map((call) => call.kind).join("/") + "() call at sourceLine " + rule.sourceLine);
		}
		if (!claimed.has(rule.sourceLine)) claimed.set(rule.sourceLine, []);
		claimed.get(rule.sourceLine).push(rule.id);
	}
	for (const [line, ids] of claimed) {
		if (ids.length > 1) problems.push("RULES entries " + ids.join(", ") + " share sourceLine " + line + " (each rule must own one call site)");
	}
	for (const call of scanRuleCalls(text)) {
		if (!claimed.has(call.line)) {
			problems.push("validator source line " + call.line + " calls " + call.kind + "() but no RULES entry points at it");
		}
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
	const byRule = new Map(rules.map((rule) => [rule.id, { id: rule.id, check: rule.check, message: rule.message, severity: rule.severity, sourceLine: rule.sourceLine, testLines: [] }]));
	for (const annotation of annotations) {
		const row = byRule.get(annotation.id);
		if (row !== undefined) row.testLines.push(annotation.line);
	}
	return [...byRule.values()].sort((left, right) => left.id.localeCompare(right.id));
}

/**
 * Import the rule registry from the validator module.
 *
 * Registry problems are separated from import failures: an exception while
 * importing is reported as "cannot import the validator: ..." with
 * importFailed: true, while a malformed RULES export produces typed problem
 * lines with importFailed: false.
 *
 * @param file - absolute module path.
 * @param sourceText - optional validator source override (tests/fixtures).
 * @returns the rules, registry/consistency problems, and the import failure flag.
 */
export async function loadRules(file, sourceText = undefined) {
	let module;
	try {
		module = await import(pathToFileURL(file).href);
	} catch (error) {
		return { rules: [], problems: ["cannot import the validator: " + (error instanceof Error ? error.message : String(error))], importFailed: true };
	}
	if (module.RULES === undefined) return { rules: [], problems: ["the validator does not export RULES"], importFailed: false };
	const problems = ruleProblems(module.RULES);
	let source = sourceText;
	if (problems.length === 0 && source === undefined) {
		try {
			source = readFileSync(file, "utf8");
		} catch (error) {
			problems.push("cannot read the validator source for call-site checks: " + (error instanceof Error ? error.message : String(error)));
		}
	}
	if (problems.length === 0 && source !== undefined) problems.push(...sourceLineProblems(module.RULES, source));
	return { rules: module.RULES, problems, importFailed: false };
}

/**
 * Parse the CLI arguments strictly.
 *
 * @param args - arguments after the script path.
 * @returns { jsonPath: string|undefined, help: boolean }.
 * @throws {Error} when --json lacks a value or an argument is unknown.
 */
export function parseArguments(args) {
	const options = { jsonPath: undefined, help: false };
	for (let index = 0; index < args.length; index += 1) {
		const argument = args[index];
		if (argument === "--json") {
			const value = args[index + 1];
			if (value === undefined || value.startsWith("--")) throw new Error("--json requires a report path value");
			options.jsonPath = value;
			index += 1;
		} else if (argument === "--help" || argument === "-h") {
			options.help = true;
		} else {
			throw new Error("unknown argument: " + argument);
		}
	}
	return options;
}

/**
 * Run the gate.
 *
 * @param options - root, rulesFile, testFile, jsonPath, log, error, sourceText.
 * @returns exit code.
 */
export async function main(options = {}) {
	const base = options.root ?? root;
	const rulesFile = resolve(base, options.rulesFile ?? RULE_MODULE);
	const testFile = resolve(base, options.testFile ?? TEST_MODULE);
	const log = options.log ?? ((line) => console.log(line));
	const fail = options.error ?? ((line) => console.error(line));
	const loaded = await loadRules(rulesFile, options.sourceText);
	const failures = [...loaded.problems];
	let scan;
	if (loaded.problems.length === 0) {
		try {
			scan = scanAnnotations(readFileSync(testFile, "utf8"));
		} catch (error) {
			failures.push("cannot read the test annotations: " + (error instanceof Error ? error.message : String(error)));
		}
	}
	if (scan !== undefined && loaded.problems.length === 0) failures.push(...matrixFailures(loaded.rules, scan.declared));
	const report = { generatedAt: new Date().toISOString(), rules: loaded.rules.length, importFailed: loaded.importFailed === true, failures };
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

/**
 * CLI entry point.
 *
 * @param args - arguments after the script path.
 * @returns exit code.
 */
export async function cli(args) {
	let options;
	try {
		options = parseArguments(args);
	} catch (error) {
		console.error("rule matrix: " + (error instanceof Error ? error.message : String(error)));
		console.error(USAGE);
		return 2;
	}
	if (options.help) {
		console.log(USAGE);
		return 0;
	}
	try {
		return await main(options.jsonPath === undefined ? {} : { jsonPath: options.jsonPath });
	} catch (error) {
		console.error("rule matrix: " + (error instanceof Error ? error.message : String(error)));
		return 2;
	}
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	cli(process.argv.slice(2)).then((code) => {
		process.exitCode = code;
	});
}
