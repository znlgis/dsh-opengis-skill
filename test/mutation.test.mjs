import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { applyMutant, generateMutants, MUTATION_OPERATOR_IDS, tokenize } from "../scripts/mutate-operators.mjs";
import {
	classifyResult,
	DEFAULT_THRESHOLDS,
	EngineError,
	deriveTestMap,
	expandGlob,
	hashBytes,
	loadTestMap,
	parseArguments,
	planMutants,
	resolveTargets,
	runOneMutant,
	scopeOf,
	writeReport
} from "../scripts/mutate.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const node = process.execPath;

/** Run the CLI as a child process. */
function runCli(args, options = {}) {
	return spawnSync(node, [join(root, "scripts", "mutate.mjs"), ...args], {
		cwd: options.cwd ?? root,
		encoding: "utf8",
		timeout: options.timeout ?? 180000,
		env: (() => {
			const environment = { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1" };
			delete environment.NODE_TEST_CONTEXT;
			return environment;
		})()
	});
}

/** Create a scratch directory removed when the test ends. */
function scratch(t) {
	const directory = mkdtempSync(join(tmpdir(), "dsh-mut-test-"));
	t.after(() => rmSync(directory, { recursive: true, force: true, maxRetries: 3 }));
	return directory;
}

/** @returns every operator that produced at least one mutant for this source. */
function operatorsOf(source) {
	return new Set(generateMutants(source).map((mutant) => mutant.operator));
}

/** @returns how many planned records each file received. */
function countByFile(records) {
	const counts = {};
	for (const record of records) counts[record.file] = (counts[record.file] ?? 0) + 1;
	return counts;
}

test("generates mutants deterministically for a fixed source", () => {
	const source = readFileSync(join(root, "lib", "taxonomy.js"), "utf8");
	const first = generateMutants(source);
	const second = generateMutants(source);
	assert.deepEqual(first, second);
	assert.ok(first.length > 100, "taxonomy.js should generate a meaningful mutant set, got " + first.length);
	for (const mutant of first) {
		assert.equal(typeof mutant.operator, "string");
		assert.ok(mutant.start >= 0 && mutant.end > mutant.start);
		assert.ok(mutant.end <= source.length);
		assert.equal(source.slice(mutant.start, mutant.end), mutant.old);
		assert.notEqual(mutant.old, mutant.new);
	}
});

test("every declared operator generates its expected text", () => {
	const fixtures = {
		relational: ["function f(a, b) {\n\treturn a < b;\n}\n", ["<", "<="]],
		"equality-flip": ["export function same(a, b) {\n\treturn a === b;\n}\n", ["===", "!=="]],
		"logical-swap": ["export function both(a, b) {\n\treturn a && b;\n}\n", ["&&", "||"]],
		"conditional-negate": ["export function choose(flag) {\n\tif (flag) return 1;\n\treturn 2;\n}\n", ["if (flag)", "if (!(flag))"]],
		"boolean-literal": ["export const enabled = true;\n", ["true", "false"]],
		"return-swap": ["export function done() {\n\treturn true;\n}\n", ["true", "false"]],
		"string-empty": ["export const label = \"hello\";\n", ["\"hello\"", "\"\""]],
		"string-marker": ["export const label = \"hello\";\n", ["\"hello\"", "\"__mutated__\""]],
		"numeric-literal": ["export const size = 7;\n", ["7", "8"]],
		"guard-removal": ["export function guarded(value) {\n\tif (value === null) return \"none\";\n\treturn \"some\";\n}\n", ["if (value === null) return \"none\";", ";"]],
		"typeof-guard-removal": ["export function text(value) {\n\tif (typeof value !== \"string\") return \"\";\n\treturn value;\n}\n", ["typeof value !== \"string\"", "false"]],
		"optional-chain-removal": ["export function pick(input) {\n\treturn input?.name;\n}\n", ["?.", "."]],
		"ternary-swap": ["export function pick(flag) {\n\treturn flag ? \"yes\" : \"no\";\n}\n", ["? \"yes\" : \"no\"", "? \"no\" : \"yes\""]],
		"nullish-swap": ["export function pick(a, b) {\n\treturn a ?? b;\n}\n", ["??", "||"]]
	};
	assert.deepEqual([...MUTATION_OPERATOR_IDS].sort(), Object.keys(fixtures).sort(), "the fixtures must cover every declared operator");
	for (const [operator, [source, [oldText, newText]]] of Object.entries(fixtures)) {
		const mutants = generateMutants(source).filter((mutant) => mutant.operator === operator);
		assert.ok(mutants.length >= 1, operator + " produced no mutant for its fixture");
		const match = mutants.find((mutant) => mutant.old === oldText && mutant.new === newText);
		assert.ok(match !== undefined, operator + " did not produce the expected " + JSON.stringify(oldText) + " -> " + JSON.stringify(newText) + "; got " + JSON.stringify(mutants.map((mutant) => [mutant.old, mutant.new])));
	}
	assert.ok(MUTATION_OPERATOR_IDS.length >= 8, "at least eight operators are required");
});

test("never mutates string, comment, template or regex contents as code", () => {
	const source = [
		"// a comment with true, 1 < 2 and && inside",
		"/* another comment with \"quoted\" and \u0060backtick\u0060 */",
		"export const a = \"true && 1 < 2\";",
		"export const b = \u0060template true && 1 < 2\u0060;",
		"export const c = /true|1<2/u;",
		"export const flag = true;",
		"export const comparison = 1 < 2;",
		""
	].join("\n");
	const mutants = generateMutants(source);
	// Every forbidden literal is a half-open [start, end) interval; a mutant
	// overlaps it when its range intersects at all (not just starts inside).
	const commentStart = source.indexOf("// a comment");
	const stringText = "\"true && 1 < 2\"";
	const stringStart = source.indexOf(stringText);
	const templateStart = source.indexOf("\u0060template");
	const templateEnd = source.indexOf("\u0060;", templateStart) + 1;
	const regexText = "/true|1<2/u";
	const regexStart = source.indexOf(regexText);
	const forbidden = [
		{ label: "line comment", start: commentStart, end: source.indexOf("\n", commentStart) },
		{ label: "block comment", start: source.indexOf("/* another"), end: source.indexOf("*/") + 2 },
		{ label: "string literal", start: stringStart, end: stringStart + stringText.length },
		{ label: "template literal", start: templateStart, end: templateEnd },
		{ label: "regex literal", start: regexStart, end: regexStart + regexText.length }
	];
	const overlaps = (mutant, range) => mutant.start < range.end && mutant.end > range.start;
	for (const range of forbidden) {
		const hits = mutants.filter((mutant) => overlaps(mutant, range));
		if (range.label === "string literal") {
			// A string token may be replaced as one whole literal (string-empty /
			// string-marker); no operator may cut into its contents.
			assert.ok(hits.length >= 2, "the string token itself is replaceable as a whole literal");
			for (const mutant of hits) {
				assert.equal(mutant.start, range.start);
				assert.equal(mutant.end, range.end);
				assert.ok(mutant.operator === "string-empty" || mutant.operator === "string-marker", mutant.operator);
			}
			continue;
		}
		assert.deepEqual(hits, [], "no mutant may intersect the " + range.label);
	}
	// Real code tokens still mutate: the fix must not silence the operators.
	const booleanOffset = source.indexOf("flag = true") + "flag = ".length;
	const relationalOffset = source.indexOf("comparison = 1 < 2") + "comparison = 1 ".length;
	const booleanMutant = mutants.find((mutant) => mutant.operator === "boolean-literal" && mutant.start === booleanOffset);
	assert.ok(booleanMutant !== undefined, "boolean-literal must still fire on code");
	assert.equal(booleanMutant.old, "true");
	assert.equal(booleanMutant.new, "false");
	const relationalMutant = mutants.find((mutant) => mutant.operator === "relational" && mutant.start === relationalOffset);
	assert.ok(relationalMutant !== undefined, "relational must still fire on code");
	assert.equal(relationalMutant.old, "<");
	assert.equal(relationalMutant.new, "<=");
	for (const mutant of mutants) {
		assert.equal(source.slice(mutant.start, mutant.end), mutant.old);
		assert.ok(mutant.old !== "true && 1 < 2" && mutant.old !== "template true && 1 < 2", "literal contents must never become a mutant old text");
	}
});

/** Build a synthetic repository with one provably killed and one provably surviving mutant. */
function syntheticRepository(directory) {
	writeFileSync(join(directory, "package.json"), JSON.stringify({ name: "synthetic-mutation-fixture", private: true, type: "module" }, null, 2) + "\n");
	mkdirSync(join(directory, "lib"), { recursive: true });
	mkdirSync(join(directory, "test"), { recursive: true });
	writeFileSync(join(directory, "lib", "target.js"), [
		"export function doubled(value) {",
		"\treturn value * 2;",
		"}",
		"",
		"export function unusedBranch(flag) {",
		"\tif (flag) return \"on\";",
		"\treturn \"off\";",
		"}",
		""
	].join("\n"));
	writeFileSync(join(directory, "test", "target.test.mjs"), [
		"import assert from \"node:assert/strict\";",
		"import test from \"node:test\";",
		"import { doubled } from \"../lib/target.js\";",
		"",
		"test(\"doubles its input\", () => {",
		"\tassert.equal(doubled(2), 4);",
		"});",
		""
	].join("\n"));
	writeFileSync(join(directory, "test", "mapping.json"), JSON.stringify({ targets: { "lib/target.js": ["test/target.test.mjs"] } }, null, 2) + "\n");
}

test("plans a bounded, seeded, stratified subset without losing any file", () => {
	const entries = [
		{ file: "lib/a.js", mutants: Array.from({ length: 30 }, (_, index) => ({ operator: "relational", line: index + 1, old: "<", new: "<=" })) },
		{ file: "lib/b.js", mutants: Array.from({ length: 5 }, (_, index) => ({ operator: "boolean-literal", line: index + 1, old: "true", new: "false" })) }
	];
	const first = planMutants(entries, 10, 7);
	const second = planMutants(entries, 10, 7);
	assert.deepEqual(first, second);
	assert.equal(first.length, 10);
	const counts = countByFile(first);
	assert.deepEqual(counts, { "lib/a.js": 9, "lib/b.js": 1 }, "proportional quotas with largest-remainder rounding");
	const files = new Set(first.map((record) => record.file));
	assert.deepEqual([...files].sort(), ["lib/a.js", "lib/b.js"], "every target keeps at least one planned mutant when the cap allows");
	assert.equal(planMutants(entries, 0, 7).length, 35, "0 means unlimited");
	assert.equal(planMutants(entries, 100, 7).length, 35, "a cap above the total keeps every mutant");
});

test("planMutants enforces a hard cap even below the file count and samples fairly", () => {
	const entries = ["a", "b", "c", "d"].map((name) => ({
		file: "lib/" + name + ".js",
		mutants: Array.from({ length: 10 }, (_, index) => ({ operator: "numeric-literal", line: index + 1, old: String(index), new: String(index + 1) }))
	}));
	const total = 40;
	for (const cap of [1, 2, 3, 4, 5, 6, 10, 39]) {
		const plan = planMutants(entries, cap, 11);
		assert.equal(plan.length, Math.min(cap, total), "cap " + cap + " must be a hard limit");
		assert.ok(plan.length <= cap, "cap " + cap + " must never be exceeded");
		assert.deepEqual(plan, planMutants(entries, cap, 11), "the same seed must reproduce the plan");
		const counts = Object.values(countByFile(plan));
		assert.equal(counts.reduce((sum, value) => sum + value, 0), plan.length);
		if (cap >= entries.length) {
			assert.equal(counts.length, entries.length, "every file is sampled once the cap reaches the file count");
			assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, "a uniform fixture must stay balanced: " + JSON.stringify(counts));
		} else {
			assert.equal(counts.length, cap, "each slot goes to a distinct file below the file count");
			assert.ok(counts.every((value) => value === 1));
		}
	}
	const pickedFiles = new Set([11, 12, 13, 14].map((seed) => {
		const single = planMutants(entries, 1, seed);
		assert.equal(single.length, 1);
		return single[0].file;
	}));
	assert.ok(pickedFiles.size > 1, "the seeded order picks which file receives a below-count slot");
	const interleaved = planMutants(entries, 8, 11);
	assert.equal(interleaved.length, 8);
	assert.equal(interleaved[0].file === interleaved[1].file, false, "the plan interleaves files so a budget cut covers all of them");
	const tight = [
		{ file: "lib/big.js", mutants: Array.from({ length: 30 }, (_, index) => ({ line: index, old: "x", new: "y" })) },
		{ file: "lib/small.js", mutants: Array.from({ length: 2 }, (_, index) => ({ line: index, old: "x", new: "y" })) }
	];
	const capped = planMutants(tight, 2, 3);
	assert.equal(capped.length, 2);
	assert.deepEqual(countByFile(capped), { "lib/big.js": 2 }, "a tiny file cannot keep a guaranteed slot when the cap is 2");
	assert.deepEqual(countByFile(planMutants(tight, 1, 3)), { "lib/big.js": 1 });
});

test("scope classification and thresholds follow the coverage policy", () => {
	assert.equal(scopeOf("lib/catalog.js"), "lib");
	assert.equal(scopeOf("scripts/mutate.mjs"), "scripts");
	assert.equal(scopeOf("test/mutation.test.mjs"), undefined);
	assert.deepEqual({ ...DEFAULT_THRESHOLDS }, { lib: 90, scripts: 85 });
	assert.throws(() => parseArguments(["--scope", "everything"]), /scope expects/u);
	assert.throws(() => parseArguments(["--bogus"]), /unknown argument/u);
	const parsed = parseArguments(["--scope", "scripts", "--targets", "scripts/*.mjs", "--max-mutants", "12", "--seed", "3", "--report-only"]);
	assert.equal(parsed.scope, "scripts");
	assert.deepEqual(parsed.targets, ["scripts/*.mjs"]);
	assert.equal(parsed.maxMutants, 12);
	assert.equal(parsed.seed, 3);
	assert.equal(parsed.reportOnly, true);
});

test("expands target globs against the checkout", () => {
	const libs = expandGlob(root, "lib/*.js");
	assert.ok(libs.includes("lib/catalog.js"));
	assert.ok(libs.every((file) => file.startsWith("lib/") && file.endsWith(".js")));
	assert.deepEqual(expandGlob(root, "lib/does-not-exist.js"), []);
	assert.deepEqual(expandGlob(root, "lib/**/*.js"), libs, "the globstar form under lib/ matches the same files as lib/*.js");
});

test("derives a detector for every lib module from the test imports", () => {
	const mapping = deriveTestMap(root);
	for (const file of expandGlob(root, "lib/*.js")) {
		assert.ok(mapping[file] !== undefined, "no test imports " + file);
		assert.ok(mapping[file].length >= 1);
		for (const testFile of mapping[file]) assert.ok(existsSync(join(root, testFile)), testFile + " does not exist");
	}
});

test("engine kills the covered mutant, survives the uncovered one and restores bytes exactly", (t) => {
	const directory = scratch(t);
	syntheticRepository(directory);
	const target = join(directory, "lib", "target.js");
	const original = readFileSync(target);
	const result = runCli([
		"--root", directory,
		"--scope", "lib",
		"--targets", "lib/*.js",
		"--test-map", "test/mapping.json",
		"--report", "reports/mutation.json",
		"--time-budget-seconds", "120",
		"--threshold-lib", "10",
		"--quiet"
	], { cwd: directory });
	assert.equal(result.status, 0, "exit " + result.status + ": " + result.stdout + result.stderr);
	assert.deepEqual(readFileSync(target), original, "the target file must be byte-identical after the run");
	const report = JSON.parse(readFileSync(join(directory, "reports", "mutation.json"), "utf8"));
	assert.equal(report.restoreVerified, true);
	assert.equal(report.files["lib/target.js"].errors, 0);
	const statuses = new Map(report.mutants.map((mutant) => [mutant.operator + " | " + mutant.old + " -> " + mutant.new, mutant.status]));
	assert.equal(statuses.get("numeric-literal | 2 -> 3"), "killed", "the covered doubling mutant must be killed");
	assert.equal(statuses.get("string-empty | \"on\" -> \"\""), "survived", "a mutant inside an unexercised branch must survive");
	assert.equal(report.files["lib/target.js"].killed, 1);
	assert.ok(report.files["lib/target.js"].survived >= 1, "mutants inside the unexercised branch must survive");
	assert.equal(report.groups.lib.score, Math.round((report.files["lib/target.js"].killed / (report.files["lib/target.js"].killed + report.files["lib/target.js"].survived)) * 10000) / 100);
	assert.equal(report.groups.lib.threshold, 10);
	assert.ok(report.groups.lib.score >= 10 && report.groups.lib.score < 100, "the synthetic fixture must not be fully killed");
});

test("exit codes: threshold miss is 1, report-only is 0, engine misuse is 2", (t) => {
	const directory = scratch(t);
	syntheticRepository(directory);
	const common = ["--root", directory, "--scope", "lib", "--targets", "lib/*.js", "--test-map", "test/mapping.json", "--quiet"];
	const below = runCli([...common, "--report", "reports/below.json", "--threshold-lib", "90", "--time-budget-seconds", "120"], { cwd: directory });
	assert.equal(below.status, 1, "the fixture score is below the 90% floor, stdout: " + below.stdout);
	const above = runCli([...common, "--report", "reports/above.json", "--threshold-lib", "10", "--time-budget-seconds", "120"], { cwd: directory });
	assert.equal(above.status, 0, "the fixture score meets the 10% floor: " + above.stdout + above.stderr);
	const reportOnly = runCli([...common, "--report", "reports/only.json", "--report-only"], { cwd: directory });
	assert.equal(reportOnly.status, 0, "report-only never fails on a score");
	const report = JSON.parse(readFileSync(join(directory, "reports", "only.json"), "utf8"));
	assert.equal(report.reportOnly, true);
	assert.equal(report.complete, false, "report-only never claims a complete campaign");
	assert.equal(report.partial, false, "report-only is not a budget-truncated run");
	assert.equal(report.sampled, true, "report-only is explicitly marked as a sample");
	assert.equal(report.coverageRatio, 0);
	assert.equal(report.skippedTotal, report.plannedTotal);
	assert.equal(report.executedTotal, 0);
	assert.ok(report.files["lib/target.js"].total >= 2);
	const misuse = runCli(["--scope", "everything"], { cwd: directory });
	assert.equal(misuse.status, 2);
	const missingMap = runCli(["--root", directory, "--targets", "lib/*.js", "--test-map", "test/missing.json"], { cwd: directory });
	assert.equal(missingMap.status, 2);
});

test("a full generation pass over lib/*.js yields at least 1000 mutants", () => {
	let total = 0;
	const perFile = {};
	const operators = new Set();
	for (const file of expandGlob(root, "lib/*.js")) {
		const mutants = generateMutants(readFileSync(join(root, file), "utf8"));
		total += mutants.length;
		perFile[file] = mutants.length;
		for (const mutant of mutants) operators.add(mutant.operator);
	}
	assert.ok(total >= 1000, "expected >= 1000 lib mutants, got " + total + " (" + JSON.stringify(perFile) + ")");
	for (const file of Object.keys(perFile)) assert.ok(perFile[file] > 0, file + " yielded no mutants");
	assert.deepEqual([...operators].sort(), [...MUTATION_OPERATOR_IDS].sort(), "every operator must fire on lib/*.js");
	assert.deepEqual([...tokenize("true && 1 < 2 ? null : undefined")].map((token) => token.value), ["true", "&&", "1", "<", "2", "?", "null", ":", "undefined"]);
	const catalogBytes = readFileSync(join(root, "lib", "catalog.js"));
	assert.equal(hashBytes(catalogBytes), hashBytes(Buffer.from(catalogBytes)), "hashing must be byte-stable");
	assert.equal(hashBytes(Buffer.from("")), hashBytes(Buffer.alloc(0)));
	assert.notEqual(hashBytes(Buffer.from("a")), hashBytes(Buffer.from("b")));
});

test("a time budget of zero milliseconds stops before any mutant and marks the report partial", (t) => {
	const directory = scratch(t);
	syntheticRepository(directory);
	const result = runCli([
		"--root", directory,
		"--scope", "lib",
		"--targets", "lib/*.js",
		"--test-map", "test/mapping.json",
		"--report", "reports/partial.json",
		"--time-budget-seconds", "0",
		"--quiet"
	], { cwd: directory });
	const report = JSON.parse(readFileSync(join(directory, "reports", "partial.json"), "utf8"));
	assert.equal(report.executedTotal, 0);
	assert.equal(report.complete, false);
	assert.equal(report.partial, true);
	assert.equal(report.stoppedByBudget, true);
	assert.equal(report.sampled, false, "no --max-mutants cap means the plan was not sampled");
	assert.equal(report.coverageRatio, 0);
	assert.equal(report.executedTotal, 0);
	assert.equal(report.skippedTotal, report.plannedTotal);
	assert.ok(report.setupMs >= 0 && report.executeMs >= 0);
	assert.equal(report.durationMs, report.setupMs + report.executeMs);
	assert.ok(report.files["lib/target.js"].skipped >= 1, "unexecuted mutants must be reported as skipped");
	assert.equal(result.status, 0, "a partial run has no evidence to fail on: " + result.stdout + result.stderr);
});

test("scripts scope uses its own 85% threshold and reports both scopes", (t) => {
	const directory = scratch(t);
	writeFileSync(join(directory, "package.json"), JSON.stringify({ name: "synthetic-scripts-fixture", private: true, type: "module" }, null, 2) + "\n");
	mkdirSync(join(directory, "lib"), { recursive: true });
	mkdirSync(join(directory, "scripts"), { recursive: true });
	mkdirSync(join(directory, "test"), { recursive: true });
	writeFileSync(join(directory, "lib", "value.js"), "export const base = 2;\n");
	writeFileSync(join(directory, "scripts", "tool.mjs"), "export function twice(value) {\n\treturn value * 2;\n}\n");
	writeFileSync(join(directory, "test", "tool.test.mjs"), [
		"import assert from \"node:assert/strict\";",
		"import test from \"node:test\";",
		"import { twice } from \"../scripts/tool.mjs\";",
		"",
		"test(\"twice\", () => {",
		"\tassert.equal(twice(3), 6);",
		"});",
		""
	].join("\n"));
	writeFileSync(join(directory, "test", "mapping.json"), JSON.stringify({ targets: { "scripts/tool.mjs": ["test/tool.test.mjs"] } }, null, 2) + "\n");
	const result = runCli([
		"--root", directory,
		"--scope", "scripts",
		"--targets", "scripts/*.mjs",
		"--test-map", "test/mapping.json",
		"--report", "reports/scripts.json",
		"--threshold-scripts", "85",
		"--time-budget-seconds", "120",
		"--quiet"
	], { cwd: directory });
	assert.equal(result.status, 0, "a fully killed scripts fixture meets 85%: " + result.stdout + result.stderr);
	const report = JSON.parse(readFileSync(join(directory, "reports", "scripts.json"), "utf8"));
	assert.equal(report.thresholds.scripts, 85);
	assert.equal(report.thresholds.lib, 90);
	assert.equal(report.files["scripts/tool.mjs"].scope, "scripts");
	assert.ok(report.groups.scripts.score >= 85);
	assert.equal(report.groups.scripts.passed, true);
	assert.equal(report.groups.lib, undefined, "an unselected scope must not appear");
});

test("argument validation rejects every malformed invocation", () => {
	const cases = [
		["--targets"],
		["--seed", "abc"],
		["--seed", "-1"],
		["--report"],
		["--max-mutants", "-2"],
		["--max-mutants", "1.5"],
		["--time-budget-seconds", "nope"],
		["--timeout-ms", "10"],
		["--threshold-lib", "101"],
		["--threshold-scripts", "101"],
		["--threshold-scripts", "-1"],
		["--scope"],
		["--root"],
		["--report-only", "--nope"]
	];
	for (const invocation of cases) assert.throws(() => parseArguments(invocation), EngineError, JSON.stringify(invocation));
	assert.equal(parseArguments(["--help"]).help, true);
	assert.equal(parseArguments(["-h"]).help, true);
	assert.equal(parseArguments(["--threshold-lib", "100"]).thresholds.lib, 100);
	assert.equal(parseArguments(["--timeout-ms", "1000"]).timeoutMs, 1000);
	assert.equal(parseArguments(["--time-budget-seconds", "0"]).timeBudgetSeconds, 0);
	assert.equal(parseArguments(["--require-complete"]).requireComplete, true);
	assert.equal(parseArguments([]).requireComplete, false);
	const repeated = parseArguments(["--targets", "lib/*.js", "scripts/*.mjs", "--quiet"]);
	assert.equal(repeated.targets.length, 2);
	assert.equal(repeated.quiet, true);
});

test("resolveTargets rejects a pattern with no match and accepts an explicit file", (t) => {
	const directory = scratch(t);
	mkdirSync(join(directory, "lib"), { recursive: true });
	writeFileSync(join(directory, "lib", "one.js"), "export const one = 1;\n");
	assert.deepEqual(resolveTargets(directory, ["lib/*.js"]), ["lib/one.js"]);
	assert.deepEqual(resolveTargets(directory, ["lib/one.js"]), ["lib/one.js"]);
	assert.throws(() => resolveTargets(directory, ["lib/*.ts"]), EngineError);
	assert.throws(() => resolveTargets(directory, ["missing/*.js"]), EngineError);
	assert.deepEqual(expandGlob(directory, "lib/one.js"), ["lib/one.js"]);
	assert.deepEqual(expandGlob(directory, "lib/**"), ["lib/one.js"]);
});

test("loadTestMap refuses targets without a working detector", (t) => {
	const directory = scratch(t);
	mkdirSync(join(directory, "lib"), { recursive: true });
	mkdirSync(join(directory, "test"), { recursive: true });
	writeFileSync(join(directory, "lib", "one.js"), "export const one = 1;\n");
	writeFileSync(join(directory, "test", "one.test.mjs"), "throw new Error(\"detector is broken\");\n");
	writeFileSync(join(directory, "test", "map.json"), JSON.stringify({ targets: { "lib/one.js": ["test/one.test.mjs"] } }, null, 2));
	const options = parseArguments(["--test-map", "test/map.json"]);
	assert.throws(() => loadTestMap(directory, options, ["lib/one.js"], () => false), EngineError);
	assert.throws(() => loadTestMap(directory, options, ["lib/one.js", "lib/two.js"], () => true), EngineError, "the map lacks the second target");
	const mapping = loadTestMap(directory, options, ["lib/one.js"], () => true);
	assert.deepEqual(mapping.mapping["lib/one.js"], ["test/one.test.mjs"]);
	assert.equal(mapping.source, "explicit:test/map.json");
	assert.throws(() => loadTestMap(directory, parseArguments(["--test-map", "test/missing.json"]), ["lib/one.js"]), EngineError);
});

test("runOneMutant classifies a spawn failure as an engine error, not a kill", (t) => {
	const directory = scratch(t);
	mkdirSync(join(directory, "lib"), { recursive: true });
	writeFileSync(join(directory, "lib", "one.js"), "export const one = 1;\n");
	const source = readFileSync(join(directory, "lib", "one.js"), "utf8");
	const mutant = generateMutants(source)[0];
	const record = runOneMutant(
		{ sandbox: directory, timeoutMs: 5000 },
		"lib/one.js",
		mutant,
		["test/does-not-exist.test.mjs"]
	);
	assert.equal(record.status, "error");
	assert.equal(record.errorReason, "runner");
	assert.notEqual(record.exitCode, 0);
	assert.deepEqual(readFileSync(join(directory, "lib", "one.js")), Buffer.from(source), "the file is restored after an error");
});


test("tokenizer covers escapes, comments, exponent numbers and unknown characters", () => {
	const tick = String.fromCharCode(96);
	const dollar = String.fromCharCode(36);
	const open = dollar + "{";
	const source = [
		"const quoted = \"a\\\"b\";",
		"const single = 'it\\'s';",
		"const escaped = \"line\\nbreak\";",
		"const template = " + tick + "plain text" + tick + ";",
		"const nested = " + tick + "outer " + open + "\"inner\"" + "}" + tick + ";",
		"const substitution = " + tick + "x " + open + "name} y" + tick + ";",
		"const escapedTick = " + tick + "a " + "\\" + tick + " b" + tick + ";",
		"// line comment with 'quotes' and \"doubles\"",
		"/* block comment",
		"   spanning lines */",
		"const hex = 0xff + 0b11 + 0o17;",
		"const decimal = 1.5 + 2e3 + 3E+2 + 4e-2;",
		"const unknown = a ^ b;",
		""
	].join("\n");
	const tokens = tokenize(source);
	assert.ok(tokens.some((token) => token.type === "template"));
	assert.ok(tokens.some((token) => token.type === "number" && token.value === "0xff"));
	assert.ok(tokens.some((token) => token.type === "number" && token.value === "0b11"));
	assert.ok(tokens.some((token) => token.type === "number" && token.value === "0o17"));
	assert.ok(tokens.some((token) => token.type === "number" && token.value === "2e3"));
	assert.ok(tokens.some((token) => token.type === "number" && token.value === "3E+2"));
	assert.ok(tokens.some((token) => token.value === "^"));
	assert.deepEqual(tokens.filter((token) => token.type === "unknown"), []);
	const mutants = generateMutants(source);
	assert.ok(mutants.length > 0);
	for (const mutant of mutants) assert.ok(mutant.end <= source.length);
});

test("tokenizer tolerates unterminated strings, templates and regexes", () => {
	const fragments = ["const a = \"unterminated", "const b = 'unterminated", "const c = \u0060unterminated", "const d = /unterminated"];
	for (const broken of fragments) {
		const tokens = tokenize(broken + "\n");
		assert.ok(tokens.length > 0, JSON.stringify(broken));
		assert.doesNotThrow(() => generateMutants(broken));
	}
	assert.ok(tokenize("const a = \"unterminated\n").some((token) => token.type === "string"));
	assert.ok(tokenize("const c = \u0060unterminated\n").some((token) => token.type === "template"));
	assert.ok(tokenize("const d = /unterminated\n").some((token) => token.type === "regex"));
	assert.ok(tokenize("( /regex/ flags\n").some((token) => token.type === "regex"));
});

test("typeof and optional-chain operators handle deep operands", () => {
	const source = [
		"export function check(input) {",
		"\tif (typeof input.value === \"string\") return 1;",
		"\tif (typeof input[\"value\"] !== \"number\") return 2;",
		"\tif (typeof input.call().value === \"boolean\") return 3;",
		"\treturn input?.value?.toString();",
		"}",
		""
	].join("\n");
	const mutants = generateMutants(source);
	const typeofMutants = mutants.filter((mutant) => mutant.operator === "typeof-guard-removal");
	assert.ok(typeofMutants.length >= 2);
	assert.ok(typeofMutants.every((mutant) => mutant.new === "false"));
	const optional = mutants.filter((mutant) => mutant.operator === "optional-chain-removal");
	assert.ok(optional.length >= 1);
});

test("ternary swap handles nested conditional expressions", () => {
	const source = "export function pick(a, b, c) {\n\treturn a ? (b ? 1 : 2) : c;\n}\n";
	const mutants = generateMutants(source);
	assert.ok(mutants.some((mutant) => mutant.operator === "ternary-swap"));
	for (const mutant of mutants.filter((entry) => entry.operator === "ternary-swap")) {
		assert.ok(mutant.new.startsWith("? "));
		assert.ok(mutant.new.includes(" : "));
	}
});

test("guard removal skips else chains and handles block guards", () => {
	const source = [
		"export function guarded(value) {",
		"\tif (value === null) return 1;",
		"\tif (value === \"\") {",
		"\t\treturn 2;",
		"\t} else {",
		"\t\treturn 3;",
		"\t}",
		"}",
		""
	].join("\n");
	const mutants = generateMutants(source).filter((mutant) => mutant.operator === "guard-removal");
	assert.ok(mutants.length >= 1, "the single-statement guard must be removable");
	for (const mutant of mutants) assert.ok(mutant.old.startsWith("if ("));
});

test("writeReport creates nested directories and writes stable JSON", (t) => {
	const directory = scratch(t);
	const path = writeReport(directory, "deep/nested/report.json", { schemaVersion: 1, ok: true });
	assert.equal(path, join(directory, "deep", "nested", "report.json"));
	assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { schemaVersion: 1, ok: true });
});

/** Build a repository whose target breaks module loading only after mutation. */
function dynamicImportRepository(directory, withDoubled) {
	writeFileSync(join(directory, "package.json"), JSON.stringify({ name: "synthetic-dynamic-fixture", private: true, type: "module" }, null, 2) + "\n");
	mkdirSync(join(directory, "lib"), { recursive: true });
	mkdirSync(join(directory, "test"), { recursive: true });
	// Pure mode keeps every mutable token on the import path, so every generated
	// mutant breaks module loading; mixed mode adds a covered function whose numeric
	// mutant is still provably killed next to the engine errors.
	const loader = withDoubled
		? [
			"export async function load(flag) {",
			"\tconst name = flag === 1 ? \"exists\" : \"missing\";",
			"\tconst module = await import(\"./\" + name + \".js\");",
			"\treturn module.value;",
			"}",
			"export function doubled(value) {",
			"\treturn value * 2;",
			"}"
		]
		: [
			"export async function load() {",
			"\tconst name = \"./\" + \"ex\" + \"is\" + \"ts\" + \".js\";",
			"\tconst module = await import(name);",
			"\treturn module.value;",
			"}"
		];
	writeFileSync(join(directory, "lib", "loader.js"), loader.concat([""]).join("\n"));
	writeFileSync(join(directory, "lib", "exists.js"), "export const value = 1;\n");
	writeFileSync(join(directory, "test", "loader.test.mjs"), [
		"import assert from \"node:assert/strict\";",
		"import test from \"node:test\";",
		...withDoubled
			? ["import { doubled, load } from \"../lib/loader.js\";"]
			: ["import { load } from \"../lib/loader.js\";"],
		"",
		"test(\"loads the existing module\", async () => {",
		"\tassert.equal(await load(1), 1);",
		"});",
		...withDoubled ? ["test(\"doubles its input\", () => {", "\tassert.equal(doubled(2), 4);", "});"] : [],
		""
	].join("\n"));
	writeFileSync(join(directory, "test", "mapping.json"), JSON.stringify({ targets: { "lib/loader.js": ["test/loader.test.mjs"] } }, null, 2) + "\n");
}

/** Build a repository whose unmutated baseline probe sleeps before the mutants run fast. */
function slowBaselineRepository(directory) {
	writeFileSync(join(directory, "package.json"), JSON.stringify({ name: "synthetic-slow-fixture", private: true, type: "module" }, null, 2) + "\n");
	mkdirSync(join(directory, "lib"), { recursive: true });
	mkdirSync(join(directory, "test"), { recursive: true });
	writeFileSync(join(directory, "lib", "slow.js"), "export function doubled(value) {\n\treturn value * 2;\n}\n");
	writeFileSync(join(directory, "test", "slow.test.mjs"), [
		"import assert from \"node:assert/strict\";",
		"import { readFileSync } from \"node:fs\";",
		"import test from \"node:test\";",
		"import { doubled } from \"../lib/slow.js\";",
		"const source = readFileSync(new URL(\"../lib/slow.js\", import.meta.url), \"utf8\");",
		"// Only the unmutated baseline sleeps: a budget that included setup would stop before the first mutant.",
		"if (source.includes(\"value * 2\")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);",
		"test(\"doubles its input\", () => {",
		"\tassert.equal(doubled(2), 4);",
		"});",
		""
	].join("\n"));
	writeFileSync(join(directory, "test", "mapping.json"), JSON.stringify({ targets: { "lib/slow.js": ["test/slow.test.mjs"] } }, null, 2) + "\n");
}

test("operators ignore non-code contexts and never mutate module specifiers", () => {
	const source = [
		"import { x } from \"../lib/x.js\";",
		"const dynamic = import(\"../lib/y.js\");",
		"export const strict = \"use strict\";",
		"export const empty = \"\";",
		"export const text = 'a === b && c < d';",
		"// true === false || a ?? b",
		"const re = /a === b && c \\/ d/;",
		"const value1 = 1;",
		"export function safe(input) {",
		"\tif (input === null) return input?.value;",
		"\treturn typeof input === \"string\" ? input : \"\";",
		"}",
		""
	].join("\n");
	const literalStart = source.indexOf("'a === b && c < d'");
	const literalEnd = literalStart + "'a === b && c < d'".length;
	const mutants = generateMutants(source);
	assert.deepEqual(mutants.filter((mutant) => mutant.operator === "boolean-literal"), []);
	assert.deepEqual(mutants.filter((mutant) => mutant.operator === "logical-swap"), []);
	assert.deepEqual(mutants.filter((mutant) => mutant.operator === "relational"), []);
	assert.deepEqual(mutants.filter((mutant) => mutant.operator === "nullish-swap"), []);
	for (const mutant of mutants) {
		assert.equal(source.slice(mutant.start, mutant.end), mutant.old);
		assert.equal(mutant.old.includes("lib/x.js"), false, "static module specifiers must never be mutated");
		assert.equal(mutant.old.includes("lib/y.js"), false, "dynamic import specifiers must never be mutated");
		assert.equal(mutant.old.includes("use strict"), false);
		assert.equal(mutant.old.includes("value1"), false, "an identifier containing a digit is not a number literal");
		if (mutant.old.includes("=== b")) {
			assert.ok(mutant.operator === "string-empty" || mutant.operator === "string-marker", "string contents must never become code operators: " + mutant.operator);
			assert.equal(mutant.start, literalStart);
			assert.equal(mutant.end, literalEnd);
		}
	}
	const strings = mutants.filter((mutant) => mutant.operator === "string-empty" || mutant.operator === "string-marker");
	assert.deepEqual([...new Set(strings.map((mutant) => mutant.old))].sort(), ["\"string\"", "'a === b && c < d'"], "only real, non-empty, non-specifier strings are mutable");
	const numeric = mutants.filter((mutant) => mutant.operator === "numeric-literal");
	assert.deepEqual(numeric.map((mutant) => [mutant.old, mutant.new]), [["1", "2"]]);
	assert.ok(mutants.some((mutant) => mutant.operator === "equality-flip" && mutant.old === "==="));
	assert.ok(mutants.some((mutant) => mutant.operator === "typeof-guard-removal"));
	assert.ok(mutants.some((mutant) => mutant.operator === "optional-chain-removal"));
});

test("numeric literal operator strips separators in every radix", () => {
	const source = [
		"export const hex = 0x1_0;",
		"export const binary = 0b1_0;",
		"export const octal = 0o1_0;",
		"export const decimal = 1_000;",
		"export const upperHex = 0X1_0;",
		""
	].join("\n");
	const replacements = Object.fromEntries(generateMutants(source).filter((mutant) => mutant.operator === "numeric-literal").map((mutant) => [mutant.old, mutant.new]));
	assert.equal(replacements["0x1_0"], "0x11", "0x1_0 is 16, not 17");
	assert.equal(replacements["0b1_0"], "0b11");
	assert.equal(replacements["0o1_0"], "0o11");
	assert.equal(replacements["1_000"], "1001");
	assert.equal(replacements["0X1_0"], "0x11");
});

test("template substitutions skip regex literals and keep divisions working", () => {
	const tick = String.fromCharCode(96);
	const dollar = String.fromCharCode(36);
	const regexTemplate = "const label = " + tick + "prefix " + dollar + "{/}/u.test(\"}\") ? \"yes\" : \"no\"} suffix" + tick + ";";
	const classRegex = "const check = " + tick + "x " + dollar + "{(() => { return /[}]\\//u; })()} y" + tick + ";";
	const division = "const ratio = " + tick + "x " + dollar + "{a / b} y" + tick + ";";
	const afterParen = "const paren = " + tick + "x " + dollar + "{(a) / b} y" + tick + ";";
	const afterString = "const quoted = " + tick + "x " + dollar + "{'a' / b} y" + tick + ";";
	const afterTemplate = "const nested = " + tick + "x " + dollar + "{" + tick + "a" + tick + " / b} y" + tick + ";";
	for (const source of [regexTemplate, classRegex, division, afterParen, afterString, afterTemplate]) {
		const tokens = tokenize(source);
		const templates = tokens.filter((token) => token.type === "template");
		assert.equal(templates.length, 1, JSON.stringify(tokens.map((token) => [token.type, token.value])));
		assert.equal(templates[0].start, source.indexOf(tick));
		assert.equal(templates[0].end, source.lastIndexOf(tick) + 1);
		assert.deepEqual(generateMutants(source), [], "no code mutant may come from inside a template literal");
	}
	const mixed = regexTemplate + "\nexport const flag = true;\n";
	const mutants = generateMutants(mixed);
	assert.ok(mutants.some((mutant) => mutant.operator === "boolean-literal" && mutant.old === "true"), "code outside the template still mutates");
});

test("classifyResult maps timeout, signal, spawn and runner failures to error reasons", () => {
	assert.deepEqual(
		classifyResult({ status: null, signal: "SIGTERM", error: { code: "ETIMEDOUT" }, stdout: "", stderr: "" }),
		{ status: "error", errorReason: "timeout" }
	);
	assert.deepEqual(
		classifyResult({ status: null, signal: "SIGKILL", error: undefined, stdout: "", stderr: "" }),
		{ status: "error", errorReason: "signal" }
	);
	assert.deepEqual(
		classifyResult({ status: null, signal: null, error: { code: "ENOENT" }, stdout: "", stderr: "" }),
		{ status: "error", errorReason: "spawn" }
	);
	assert.deepEqual(
		classifyResult({ status: 1, signal: null, error: undefined, stdout: "Error [ERR_MODULE_NOT_FOUND]: cannot find module", stderr: "" }),
		{ status: "error", errorReason: "runner" }
	);
	assert.deepEqual(classifyResult({ status: 0, signal: null, error: undefined, stdout: "", stderr: "" }), { status: "survived", errorReason: null });
	assert.deepEqual(classifyResult({ status: 1, signal: null, error: undefined, stdout: "not ok 1", stderr: "" }), { status: "killed", errorReason: null });
});

test("runOneMutant maps injected timeout, spawn, signal and exception failures to error reasons", (t) => {
	const directory = scratch(t);
	mkdirSync(join(directory, "lib"), { recursive: true });
	writeFileSync(join(directory, "lib", "one.js"), "export const one = 1;\n");
	const source = readFileSync(join(directory, "lib", "one.js"), "utf8");
	const mutant = generateMutants(source)[0];
	const cases = [
		["timeout", () => ({ status: null, signal: "SIGTERM", error: { code: "ETIMEDOUT" }, stdout: "", stderr: "" })],
		["signal", () => ({ status: null, signal: "SIGKILL", stdout: "", stderr: "" })],
		["spawn", () => ({ status: null, signal: null, error: { code: "ENOENT" }, stdout: "", stderr: "" })],
		["exception", () => { throw new Error("spawn exploded"); }]
	];
	for (const [expected, spawn] of cases) {
		const record = runOneMutant({ sandbox: directory, timeoutMs: 1000, spawn }, "lib/one.js", mutant, ["test/any.test.mjs"]);
		assert.equal(record.status, "error", expected);
		assert.equal(record.errorReason, expected);
		assert.equal(record.exitCode, null);
		assert.deepEqual(readFileSync(join(directory, "lib", "one.js")), Buffer.from(source), "the file is restored after " + expected);
	}
});

test("runOneMutant kills a real hung detector and reports a timeout", (t) => {
	const directory = scratch(t);
	mkdirSync(join(directory, "lib"), { recursive: true });
	mkdirSync(join(directory, "test"), { recursive: true });
	writeFileSync(join(directory, "lib", "one.js"), "export const one = 1;\n");
	writeFileSync(join(directory, "test", "hang.test.mjs"), "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000);\n");
	const source = readFileSync(join(directory, "lib", "one.js"), "utf8");
	const mutant = generateMutants(source)[0];
	const startedAt = Date.now();
	const record = runOneMutant({ sandbox: directory, timeoutMs: 200 }, "lib/one.js", mutant, ["test/hang.test.mjs"]);
	assert.ok(Date.now() - startedAt < 4000, "the timeout must interrupt the hung detector");
	assert.equal(record.status, "error");
	assert.equal(record.errorReason, "timeout");
	// spawnSync may report the timeout through error.code=ETIMEDOUT with signal
	// null and a non-null exitCode (Linux Node 22/24/26) or with SIGTERM and a
	// null exitCode (Windows); accept either shape, never a broken type.
	assert.ok(record.signal === null || typeof record.signal === "string");
	assert.ok(record.exitCode === null || Number.isInteger(record.exitCode));
	assert.deepEqual(readFileSync(join(directory, "lib", "one.js")), Buffer.from(source));
});

test("expandGlob supports wildcard directory segments and recursive globstars", (t) => {
	const directory = scratch(t);
	const files = ["lib/a.js", "lib/sub/b.js", "lib/sub/deep/c.js", "test/unit/x.js", "test/unit/deep/x.js", "test/other/x.js", "scripts/s.mjs", "root.js"];
	for (const file of files) {
		mkdirSync(dirname(join(directory, file)), { recursive: true });
		writeFileSync(join(directory, file), "export const x = 1;\n");
	}
	assert.deepEqual(expandGlob(directory, "lib/*.js"), ["lib/a.js"]);
	assert.deepEqual(expandGlob(directory, "lib/**/*.js"), ["lib/a.js", "lib/sub/b.js", "lib/sub/deep/c.js"]);
	assert.deepEqual(expandGlob(directory, "lib/*/*.js"), ["lib/sub/b.js"]);
	assert.deepEqual(expandGlob(directory, "lib/**"), ["lib/a.js", "lib/sub/b.js", "lib/sub/deep/c.js"]);
	assert.deepEqual(expandGlob(directory, "test/*/x.js"), ["test/other/x.js", "test/unit/x.js"]);
	assert.deepEqual(expandGlob(directory, "test/**/x.js"), ["test/other/x.js", "test/unit/deep/x.js", "test/unit/x.js"]);
	assert.deepEqual(expandGlob(directory, "**/*.js"), ["lib/a.js", "lib/sub/b.js", "lib/sub/deep/c.js", "root.js", "test/other/x.js", "test/unit/deep/x.js", "test/unit/x.js"]);
	assert.deepEqual(expandGlob(directory, "./lib/*.js"), ["lib/a.js"]);
	assert.deepEqual(expandGlob(directory, "lib\\*.js"), ["lib/a.js"]);
	assert.deepEqual(expandGlob(directory, "lib/no-such/*.js"), []);
	assert.deepEqual(expandGlob(directory, "lib/a.js"), ["lib/a.js"]);
	assert.deepEqual(expandGlob(directory, "lib"), []);
	assert.deepEqual(expandGlob(directory, "*/s.mjs"), ["scripts/s.mjs"], "a wildcard directory segment matches one directory level");
	assert.deepEqual(expandGlob(directory, "*/x.js"), [], "a wildcard directory segment still requires the full path shape");
	assert.deepEqual(expandGlob(directory, "scripts/*.mjs"), ["scripts/s.mjs"]);
});

test("expandGlob rejects absolute paths, parent traversal and symlink escapes", (t) => {
	const directory = scratch(t);
	const outside = scratch(t);
	mkdirSync(join(directory, "lib"), { recursive: true });
	writeFileSync(join(directory, "lib", "inside.js"), "export const inside = 1;\n");
	writeFileSync(join(outside, "secret.js"), "export const secret = 1;\n");
	for (const pattern of ["../outside/*.js", "lib/../../outside/*.js", "/etc/*.js", join(outside, "*.js"), "C:/Windows/*.js", "lib/../lib/*.js", "", ".", "./"]) {
		assert.throws(() => expandGlob(directory, pattern), EngineError, JSON.stringify(pattern));
	}
	assert.deepEqual(expandGlob(directory, "lib/*.js"), ["lib/inside.js"]);
	const link = join(directory, "lib", "escape");
	try {
		symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
	} catch (cause) {
		t.skip("cannot create a directory symlink on this platform: " + cause.message);
		return;
	}
	assert.throws(() => expandGlob(directory, "lib/escape/*.js"), (error) => error instanceof EngineError && /escapes the repository root/u.test(error.message));
	assert.throws(() => expandGlob(directory, "lib/*/secret.js"), (error) => error instanceof EngineError && /escapes the repository root/u.test(error.message));
	assert.throws(() => expandGlob(directory, "lib/escape/secret.js"), (error) => error instanceof EngineError && /escapes the repository root/u.test(error.message));
	assert.throws(() => resolveTargets(directory, ["lib/escape/*.js"]), EngineError);
});

test("deriveTestMap recognises single quotes, double quotes and dynamic imports", (t) => {
	const directory = scratch(t);
	mkdirSync(join(directory, "test"), { recursive: true });
	writeFileSync(join(directory, "test", "double.test.mjs"), "import { a } from \"../lib/double.js\";\n");
	writeFileSync(join(directory, "test", "single.test.mjs"), "import { b } from '../lib/single.js';\n");
	writeFileSync(join(directory, "test", "dynamic.test.mjs"), [
		"const c = await import(\"../lib/dynamic.js\");",
		"const d = await import('../lib/dynamic-single.js');",
		"const e = await import(`../lib/dynamic-template.js`);",
		""
	].join("\n"));
	writeFileSync(join(directory, "test", "script.test.mjs"), "import { s } from '../scripts/tool.mjs';\n");
	writeFileSync(join(directory, "test", "unrelated.test.mjs"), "import { x } from \"../lib/not-imported.jsx\";\nconst note = \"../lib/mentioned.js\";\n");
	const mapping = deriveTestMap(directory);
	assert.deepEqual(mapping["lib/double.js"], ["test/double.test.mjs"]);
	assert.deepEqual(mapping["lib/single.js"], ["test/single.test.mjs"]);
	assert.deepEqual(mapping["lib/dynamic.js"], ["test/dynamic.test.mjs"]);
	assert.deepEqual(mapping["lib/dynamic-single.js"], ["test/dynamic.test.mjs"]);
	assert.deepEqual(mapping["lib/dynamic-template.js"], ["test/dynamic.test.mjs"]);
	assert.deepEqual(mapping["scripts/tool.mjs"], ["test/script.test.mjs"]);
	assert.equal(mapping["lib/not-imported.jsx"], undefined);
	assert.equal(mapping["lib/mentioned.js"], undefined, "a plain string that is not an import must not map a target");
	assert.deepEqual(deriveTestMap(join(directory, "missing")), {});
});

test("loadTestMap merges the curated map with imports and probes each detector once", (t) => {
	const directory = scratch(t);
	mkdirSync(join(directory, "lib"), { recursive: true });
	mkdirSync(join(directory, "scripts"), { recursive: true });
	mkdirSync(join(directory, "test"), { recursive: true });
	writeFileSync(join(directory, "lib", "a.js"), "export const a = 1;\n");
	writeFileSync(join(directory, "lib", "b.js"), "export const b = 1;\n");
	writeFileSync(join(directory, "test", "shared.test.mjs"), "import { a } from '../lib/a.js';\nimport { b } from '../lib/b.js';\nexport const shared = [a, b];\n");
	writeFileSync(join(directory, "test", "curated-only.test.mjs"), "export {};\n");
	writeFileSync(join(directory, "scripts", "mutation-test-map.json"), JSON.stringify({ "lib/a.js": ["test/curated-only.test.mjs"], "lib/b.js": ["test/missing.test.mjs"] }, null, 2));
	const probed = [];
	const probe = (rootDirectory, testFile) => {
		probed.push(testFile);
		return true;
	};
	const loaded = loadTestMap(directory, parseArguments(["--targets", "lib/a.js", "lib/b.js"]), ["lib/a.js", "lib/b.js"], probe);
	assert.equal(loaded.source, "scripts/mutation-test-map.json+imports");
	assert.deepEqual(loaded.mapping["lib/a.js"], ["test/curated-only.test.mjs", "test/shared.test.mjs"], "the curated detector is kept alongside the import-derived one");
	assert.deepEqual(loaded.mapping["lib/b.js"], ["test/shared.test.mjs"], "a missing curated detector is filtered out while imports still resolve");
	assert.deepEqual(probed.sort(), ["test/curated-only.test.mjs", "test/shared.test.mjs"], "a detector shared by two targets is probed exactly once");
});

test("loadTestMap rejects malformed explicit and curated maps", (t) => {
	const directory = scratch(t);
	mkdirSync(join(directory, "lib"), { recursive: true });
	mkdirSync(join(directory, "test"), { recursive: true });
	mkdirSync(join(directory, "scripts"), { recursive: true });
	writeFileSync(join(directory, "lib", "one.js"), "export const one = 1;\n");
	writeFileSync(join(directory, "test", "one.test.mjs"), "export {};\n");
	writeFileSync(join(directory, "test", "bad.json"), "{not json");
	assert.throws(() => loadTestMap(directory, parseArguments(["--test-map", "test/bad.json"]), ["lib/one.js"], () => true), /not valid JSON/u);
	writeFileSync(join(directory, "test", "array.json"), "[]");
	assert.throws(() => loadTestMap(directory, parseArguments(["--test-map", "test/array.json"]), ["lib/one.js"], () => true), /object of target/u);
	writeFileSync(join(directory, "scripts", "mutation-test-map.json"), "{broken");
	assert.throws(() => loadTestMap(directory, parseArguments([]), ["lib/one.js"], () => true), /mutation-test-map\.json is not valid JSON/u);
});

test("a mutation that breaks module loading is an engine error, not a kill or survival", (t) => {
	const directory = scratch(t);
	dynamicImportRepository(directory, false);
	const result = runCli([
		"--root", directory,
		"--scope", "lib",
		"--targets", "lib/loader.js",
		"--test-map", "test/mapping.json",
		"--report", "reports/errors.json",
		"--time-budget-seconds", "120",
		"--quiet"
	], { cwd: directory });
	assert.equal(result.status, 2, "engine errors must exit non-zero: " + result.stdout + result.stderr);
	const report = JSON.parse(readFileSync(join(directory, "reports", "errors.json"), "utf8"));
	assert.equal(report.complete, false, "a campaign with engine errors is never complete");
	assert.equal(report.partial, true);
	assert.equal(report.executedTotal, report.plannedTotal);
	assert.ok(report.engineErrors >= 1);
	assert.equal(report.engineErrors, report.executedTotal, "every mutant broke module loading");
	assert.equal(report.errorReasons.runner, report.engineErrors);
	assert.equal(report.groups.lib.score, undefined, "no valid verdict means no score");
	assert.equal(report.groups.lib.passed, undefined, "an unjudged scope cannot pass");
	assert.equal(report.groups.lib.killed, 0);
	assert.equal(report.groups.lib.survived, 0);
	assert.ok(report.mutants.every((mutant) => mutant.status === "error" && mutant.errorReason === "runner"));
	const strict = runCli([
		"--root", directory,
		"--scope", "lib",
		"--targets", "lib/loader.js",
		"--test-map", "test/mapping.json",
		"--report", "reports/errors-strict.json",
		"--time-budget-seconds", "120",
		"--require-complete",
		"--quiet"
	], { cwd: directory });
	assert.equal(strict.status, 2, "--require-complete also rejects errored evidence");
});

test("engine errors mixed with killed mutants are excluded from the score but never pass", (t) => {
	const directory = scratch(t);
	dynamicImportRepository(directory, true);
	const result = runCli([
		"--root", directory,
		"--scope", "lib",
		"--targets", "lib/loader.js",
		"--test-map", "test/mapping.json",
		"--report", "reports/mixed.json",
		"--threshold-lib", "10",
		"--time-budget-seconds", "120",
		"--quiet"
	], { cwd: directory });
	assert.equal(result.status, 2, "a passing score must not mask engine errors: " + result.stdout + result.stderr);
	const report = JSON.parse(readFileSync(join(directory, "reports", "mixed.json"), "utf8"));
	assert.equal(report.complete, false);
	assert.ok(report.engineErrors >= 1);
	assert.equal(report.errorReasons.runner, report.engineErrors);
	assert.ok(report.files["lib/loader.js"].killed >= 1, "the covered doubling mutant is still killed");
	assert.equal(report.files["lib/loader.js"].errors, report.engineErrors);
	assert.equal(report.groups.lib.passed, true, "the score itself meets the 10% floor");
	assert.ok(report.groups.lib.score >= 10, "errors are excluded from the score denominator");
	assert.equal(report.exitCode, 2);
});

test("require-complete fails incomplete campaigns and accepts a complete sampled run", (t) => {
	const directory = scratch(t);
	syntheticRepository(directory);
	const common = ["--root", directory, "--scope", "lib", "--targets", "lib/target.js", "--test-map", "test/mapping.json", "--threshold-lib", "0", "--quiet"];
	const complete = runCli([...common, "--max-mutants", "1", "--time-budget-seconds", "120", "--require-complete", "--report", "reports/complete.json"], { cwd: directory });
	assert.equal(complete.status, 0, "a complete sampled run passes --require-complete: " + complete.stdout + complete.stderr);
	const completeReport = JSON.parse(readFileSync(join(directory, "reports", "complete.json"), "utf8"));
	assert.equal(completeReport.complete, true);
	assert.equal(completeReport.sampled, true);
	assert.equal(completeReport.executedTotal, 1);
	assert.equal(completeReport.skippedTotal, 0);
	assert.equal(completeReport.requireComplete, true);
	assert.ok(completeReport.coverageRatio > 0 && completeReport.coverageRatio < 100, "a capped sample reports its coverage ratio");
	assert.ok(completeReport.setupMs >= 0 && completeReport.executeMs >= 0);
	const partial = runCli([...common, "--time-budget-seconds", "0", "--require-complete", "--report", "reports/partial-strict.json"], { cwd: directory });
	assert.equal(partial.status, 2, "a budget-truncated run fails --require-complete");
	const partialReport = JSON.parse(readFileSync(join(directory, "reports", "partial-strict.json"), "utf8"));
	assert.equal(partialReport.complete, false);
	assert.equal(partialReport.stoppedByBudget, true);
	assert.equal(partialReport.skippedTotal, partialReport.plannedTotal);
	const reportOnly = runCli([...common, "--report-only", "--require-complete", "--report", "reports/only-strict.json"], { cwd: directory });
	assert.equal(reportOnly.status, 2, "report-only has no evidence to be complete on");
	const onlyReport = JSON.parse(readFileSync(join(directory, "reports", "only-strict.json"), "utf8"));
	assert.equal(onlyReport.complete, false);
	assert.equal(onlyReport.sampled, true);
	assert.equal(onlyReport.coverageRatio, 0);
	assert.equal(onlyReport.reportOnly, true);
});

test("the time budget excludes setup so a slow baseline cannot consume it", (t) => {
	const directory = scratch(t);
	slowBaselineRepository(directory);
	const result = runCli([
		"--root", directory,
		"--scope", "lib",
		"--targets", "lib/slow.js",
		"--test-map", "test/mapping.json",
		"--report", "reports/budget.json",
		"--time-budget-seconds", "1",
		"--require-complete",
		"--quiet"
	], { cwd: directory });
	assert.equal(result.status, 0, "setup must not eat the 1s budget: " + result.stdout + result.stderr);
	const report = JSON.parse(readFileSync(join(directory, "reports", "budget.json"), "utf8"));
	assert.equal(report.complete, true);
	assert.equal(report.stoppedByBudget, false);
	assert.equal(report.executedTotal, 1);
	assert.equal(report.skippedTotal, 0);
	assert.equal(report.sampled, false);
	assert.equal(report.coverageRatio, 100);
	assert.ok(report.setupMs >= 1400, "the slow baseline probe belongs to setup, got setupMs=" + report.setupMs);
	assert.ok(report.executeMs < 1000, "the measured phase must fit the 1s budget, got executeMs=" + report.executeMs);
	assert.equal(report.durationMs, report.setupMs + report.executeMs);
});

test("a zero budget skips baseline probes and --require-complete rejects the result", (t) => {
	const directory = scratch(t);
	syntheticRepository(directory);
	// A broken detector would fail a baseline probe; with a zero budget no mutant
	// can run, so the engine must not waste a spawn probing it.
	writeFileSync(join(directory, "test", "target.test.mjs"), "throw new Error(\"detector would fail the baseline probe\");\n");
	const common = ["--root", directory, "--scope", "lib", "--targets", "lib/target.js", "--test-map", "test/mapping.json", "--time-budget-seconds", "0", "--quiet"];
	const relaxed = runCli([...common, "--report", "reports/zero.json"], { cwd: directory });
	assert.equal(relaxed.status, 0, "without --require-complete a partial run does not fail on score: " + relaxed.stdout + relaxed.stderr);
	const report = JSON.parse(readFileSync(join(directory, "reports", "zero.json"), "utf8"));
	assert.equal(report.executedTotal, 0);
	assert.equal(report.complete, false);
	assert.equal(report.stoppedByBudget, true);
	assert.equal(report.partial, true);
	assert.equal(report.requireComplete, false);
	const strict = runCli([...common, "--report", "reports/zero-strict.json", "--require-complete"], { cwd: directory });
	assert.equal(strict.status, 2, "--require-complete rejects a skipped campaign");
	const strictReport = JSON.parse(readFileSync(join(directory, "reports", "zero-strict.json"), "utf8"));
	assert.equal(strictReport.complete, false);
	assert.equal(strictReport.requireComplete, true);
	assert.equal(strictReport.executedTotal, 0);
});
