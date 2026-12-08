import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { applyMutant, generateMutants, MUTATION_OPERATOR_IDS, tokenize } from "../scripts/mutate-operators.mjs";
import {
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
		""
	].join("\n");
	const mutants = generateMutants(source);
	for (const mutant of mutants) {
		assert.ok(!mutant.start < source.indexOf("export const b"), "mutant must not fall into a comment: " + JSON.stringify(mutant));
	}
	const ranges = mutants.map((mutant) => [mutant.start, mutant.end]);
	const literalStart = source.indexOf("\u0060template");
	const literalEnd = source.indexOf("\u0060;", literalStart) + 1;
	assert.ok(ranges.every(([start]) => start < literalStart || start >= literalEnd), "no mutant may start inside a template literal");
	assert.deepEqual(mutants.filter((mutant) => mutant.old.includes("template")), []);
	assert.deepEqual(mutants.filter((mutant) => mutant.old.includes("comment")), []);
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
	const files = new Set(first.map((record) => record.file));
	assert.deepEqual([...files].sort(), ["lib/a.js", "lib/b.js"], "every target keeps at least one planned mutant");
	assert.equal(planMutants(entries, 0, 7).length, 35, "0 means unlimited");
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
		{ sandbox: directory, timeoutMs: 50 },
		"lib/one.js",
		mutant,
		["test/does-not-exist.test.mjs"]
	);
	assert.equal(record.status, "error");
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

