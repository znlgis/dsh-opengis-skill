#!/usr/bin/env node
/**
 * Zero-dependency mutation testing engine.
 *
 * The engine copies the repository into one mkdtemp sandbox, applies exactly one
 * mutant at a time, runs only the test files mapped to the mutated file through
 * child_process.spawnSync(process.execPath, ["--test", ...]), restores the
 * original bytes, and verifies the restored file by SHA-256 before moving on.
 * Nothing is ever written outside the sandbox, so an interrupted run cannot leave
 * the checkout mutated.
 *
 * Scopes and thresholds mirror scripts/check-coverage.mjs so coverage and
 * mutation evidence are comparable:
 *
 *   - lib/*.js      mutation score >= 90%
 *   - scripts/*.mjs mutation score >= 85%
 *
 * Exit codes: 0 when every scope with executed mutants meets its threshold,
 * 1 when a scope is below its threshold, 2 for an engine error (bad arguments,
 * missing test mapping, restore-hash mismatch, sandbox failure).
 *
 * Usage:
 *   node scripts/mutate.mjs [--scope lib|scripts|all] [--targets <glob...>]
 *     [--test-map <json>] [--seed <n>] [--report <path>] [--report-only]
 *     [--max-mutants <n>] [--time-budget-seconds <n>] [--timeout-ms <n>]
 *     [--threshold-lib <pct>] [--threshold-scripts <pct>] [--root <dir>] [--quiet]
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { applyMutant, generateMutants, MUTATION_OPERATOR_IDS } from "./mutate-operators.mjs";

/** Default per-scope mutation-score floors, aligned with the coverage policy. */
export const DEFAULT_THRESHOLDS = Object.freeze({ lib: 90, scripts: 85 });

/** Default target patterns per scope. */
export const DEFAULT_SCOPE_TARGETS = Object.freeze({
	lib: ["lib/*.js"],
	scripts: ["scripts/*.mjs"],
	all: ["lib/*.js", "scripts/*.mjs"]
});

/** Default report path, relative to the repository root. */
export const DEFAULT_REPORT = "reports/mutation.json";

/** Default time budget for the measured phase, in seconds. */
export const DEFAULT_TIME_BUDGET_SECONDS = 420;

/** Directories never copied into the sandbox. */
const SKIP_COPY = new Set([".git", "node_modules", ".tmp", ".scratch", "coverage"]);

/** Engine errors that must exit with code 2 instead of a score. */
export class EngineError extends Error {
	constructor(message) {
		super(message);
		this.name = "EngineError";
	}
}

/**
 * Parse the command line.
 *
 * @param argv - process.argv.slice(2).
 * @returns the normalized options.
 * @throws {EngineError} when an argument is missing, unknown or invalid.
 */
export function parseArguments(argv) {
	const options = {
		scope: "all",
		targets: [],
		testMap: undefined,
		seed: 1,
		report: DEFAULT_REPORT,
		reportOnly: false,
		maxMutants: 0,
		timeBudgetSeconds: DEFAULT_TIME_BUDGET_SECONDS,
		timeoutMs: 60000,
		thresholds: { ...DEFAULT_THRESHOLDS },
		root: undefined,
		quiet: false,
		help: false
	};
	const requireValue = (flag, index) => {
		const next = argv[index + 1];
		if (next === undefined || next.startsWith("--")) throw new EngineError("missing value for " + flag);
		return next;
	};
	const requireNumber = (flag, raw, minimum) => {
		const value = Number(raw);
		if (!Number.isFinite(value) || value < minimum) throw new EngineError(flag + " expects a number >= " + minimum + ", got " + raw);
		return value;
	};
	for (let index = 0; index < argv.length; index++) {
		const argument = argv[index];
		if (argument === "--targets") {
			const start = options.targets.length;
			while (index + 1 < argv.length && !argv[index + 1].startsWith("--")) options.targets.push(argv[++index]);
			if (options.targets.length === start) throw new EngineError("--targets needs at least one glob");
		} else if (argument === "--test-map") {
			options.testMap = requireValue(argument, index);
			index++;
		} else if (argument === "--seed") {
			options.seed = requireNumber(argument, requireValue(argument, index), 0);
			index++;
		} else if (argument === "--report") {
			options.report = requireValue(argument, index);
			index++;
		} else if (argument === "--max-mutants") {
			options.maxMutants = requireNumber(argument, requireValue(argument, index), 0);
			index++;
		} else if (argument === "--time-budget-seconds") {
			options.timeBudgetSeconds = requireNumber(argument, requireValue(argument, index), 0);
			index++;
		} else if (argument === "--timeout-ms") {
			options.timeoutMs = requireNumber(argument, requireValue(argument, index), 1000);
			index++;
		} else if (argument === "--threshold-lib") {
			options.thresholds.lib = requireNumber(argument, requireValue(argument, index), 0);
			index++;
		} else if (argument === "--threshold-scripts") {
			options.thresholds.scripts = requireNumber(argument, requireValue(argument, index), 0);
			index++;
		} else if (argument === "--scope") {
			const scope = requireValue(argument, index);
			if (scope !== "lib" && scope !== "scripts" && scope !== "all") throw new EngineError("--scope expects lib, scripts or all, got " + scope);
			options.scope = scope;
			index++;
		} else if (argument === "--root") {
			options.root = requireValue(argument, index);
			index++;
		} else if (argument === "--report-only") {
			options.reportOnly = true;
		} else if (argument === "--quiet") {
			options.quiet = true;
		} else if (argument === "--help" || argument === "-h") {
			options.help = true;
		} else {
			throw new EngineError("unknown argument: " + argument);
		}
	}
	for (const [name, value] of Object.entries(options.thresholds)) {
		if (value > 100) throw new EngineError("--threshold-" + name + " must be <= 100");
	}
	return options;
}

/**
 * Report whether a path is one of the two measured scopes.
 *
 * @param file - repository-relative POSIX path.
 * @returns "lib", "scripts" or undefined for an unmeasured path.
 */
export function scopeOf(file) {
	if (file.startsWith("lib/")) return "lib";
	if (file.startsWith("scripts/")) return "scripts";
	return undefined;
}

/** @returns the repository root this module lives under (the real checkout). */
export function defaultRoot() {
	return resolve(fileURLToPath(new URL("..", import.meta.url)));
}

/**
 * Expand one simple glob ("lib/*.js", "scripts/*.mjs", "lib/**") into files.
 *
 * Only "*" and "**" are supported: that is all the engine and its mappings need,
 * and a tiny matcher is safer than a hand-rolled full glob implementation.
 *
 * @param root - absolute repository root.
 * @param pattern - repository-relative glob with "/" separators.
 * @returns sorted repository-relative POSIX file paths.
 */
export function expandGlob(root, pattern) {
	const normalized = pattern.replaceAll("\\", "/").replace(/^\.\//u, "");
	const segments = normalized.split("/");
	const wildcardIndex = segments.findIndex((segment) => segment.includes("*"));
	if (wildcardIndex === -1) {
		const absolute = join(root, normalized);
		return existsSync(absolute) && statSync(absolute).isFile() ? [normalized] : [];
	}
	const baseSegments = segments.slice(0, wildcardIndex);
	const base = join(root, ...baseSegments);
	const recursive = segments.slice(wildcardIndex).some((segment) => segment === "**");
	const tailSegments = segments.slice(wildcardIndex).filter((segment) => segment !== "**");
	const tail = tailSegments.join("/");
	const toRegex = (glob) => new RegExp("^" + glob.split("*").map((part) => part.replace(/[.+^$()|[\]{}?]/gu, "\\$&")).join("[^/]*") + "$", "u");
	// A bare "**" tail matches every file below the base directory; "**/x" keeps
	// matching only names equal to x, which is enough for the engine targets.
	const tailRegex = recursive && tail === "" ? /^.*$/u : toRegex(tail);
	const walk = (directory, relativeDirectory) => {
		const found = [];
		let entries;
		try {
			entries = readdirSync(directory, { withFileTypes: true });
		} catch {
			return found;
		}
		for (const entry of entries) {
			const nextRelative = relativeDirectory === "" ? entry.name : relativeDirectory + "/" + entry.name;
			if (entry.isDirectory()) {
				if (!SKIP_COPY.has(entry.name) && (recursive || entry.name === tailSegments[0])) found.push(...walk(join(directory, entry.name), nextRelative));
			} else if (entry.isFile() && tailRegex.test(nextRelative)) {
				found.push(baseSegments.concat([nextRelative]).join("/"));
			}
		}
		return found;
	};
	return walk(base, "").sort();
}

/**
 * Resolve every target pattern into existing files.
 *
 * @param root - absolute repository root.
 * @param patterns - repository-relative globs.
 * @returns sorted repository-relative POSIX file paths.
 * @throws {EngineError} when a pattern matches nothing.
 */
export function resolveTargets(root, patterns) {
	const files = new Set();
	for (const pattern of patterns) {
		const matches = expandGlob(root, pattern);
		if (matches.length === 0) throw new EngineError("target pattern matched no files: " + pattern);
		for (const match of matches) files.add(match);
	}
	return [...files].sort();
}

/** @returns every test file exactly as mapped, filtered to files that exist. */
function existingTestFiles(root, candidates) {
	return candidates.filter((candidate) => {
		const absolute = join(root, candidate);
		return candidate.startsWith("test/") && existsSync(absolute) && statSync(absolute).isFile();
	});
}

/**
 * Derive a per-target test map by scanning the test files themselves.
 *
 * The mapping is read from the imports (and spawned script names) rather than
 * hand-maintained, so a renamed test file cannot silently detach a lib module
 * from its detector. Static curated entries still win because they know which
 * detector is fastest.
 *
 * @param root - absolute repository root.
 * @returns target -> sorted test files.
 */
export function deriveTestMap(root) {
	const testDirectory = join(root, "test");
	if (!existsSync(testDirectory)) return {};
	const mapping = {};
	const add = (target, testFile) => {
		if (mapping[target] === undefined) mapping[target] = new Set();
		mapping[target].add(testFile);
	};
	for (const entry of readdirSync(testDirectory, { withFileTypes: true })) {
		if (!entry.isFile() || !entry.name.endsWith(".test.mjs")) continue;
		const testFile = "test/" + entry.name;
		const text = readFileSync(join(testDirectory, entry.name), "utf8");
		for (const match of text.matchAll(/from\s+"\.\.\/(lib\/[\w.-]+\.js)"/gu)) add(match[1], testFile);
		for (const match of text.matchAll(/from\s+"\.\.\/(scripts\/[\w.-]+\.mjs)"/gu)) add(match[1], testFile);
		for (const match of text.matchAll(/["'\u0060]((?:\.\.\/)?scripts\/[\w.-]+\.mjs)/gu)) add(match[1].replace(/^\.\.\//u, ""), testFile);
	}
	const output = {};
	for (const [target, testFiles] of Object.entries(mapping)) output[target] = [...testFiles].sort();
	return output;
}


/**
 * Report whether one unmutated test file passes from the repository root.
 *
 * A detector whose baseline already fails cannot prove a mutant was killed: the
 * engine would record a false kill for every mutant of the target. Such a
 * detector is skipped and the next candidate is used instead.
 *
 * @param root - absolute repository root.
 * @param testFile - repository-relative test file.
 * @param timeoutMs - per-baseline timeout.
 * @returns whether the unmutated test file exits 0.
 */
export function detectorBaselinePasses(root, testFile, timeoutMs) {
	const environment = { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1" };
	delete environment.NODE_TEST_CONTEXT;
	const result = spawnSync(process.execPath, ["--test", join(root, testFile)], {
		cwd: root,
		encoding: "utf8",
		timeout: timeoutMs,
		env: environment,
		windowsHide: true,
		maxBuffer: 16 * 1024 * 1024
	});
	return result.status === 0;
}

/**
 * Load the per-target test mapping.
 *
 * Precedence: an explicit --test-map file replaces everything, otherwise the
 * curated scripts/mutation-test-map.json is merged with the live import scan so
 * a changed test layout still resolves. Every target must end up with at least
 * one existing detector, otherwise the engine refuses to produce a dishonest
 * score.
 *
 * @param root - absolute repository root.
 * @param options - parsed CLI options.
 * @param targets - resolved target files.
 * @returns the mapping and the source label for the report.
 */
export function loadTestMap(root, options, targets, probe = detectorBaselinePasses) {
	if (options.testMap !== undefined) {
		const path = resolve(root, options.testMap);
		if (!existsSync(path)) throw new EngineError("--test-map file not found: " + path);
		let parsed;
		try {
			parsed = JSON.parse(readFileSync(path, "utf8"));
		} catch (cause) {
			throw new EngineError("--test-map is not valid JSON: " + cause.message);
		}
		const table = parsed.targets === undefined ? parsed : parsed.targets;
		if (table === null || typeof table !== "object" || Array.isArray(table)) throw new EngineError("--test-map must be an object of target -> test files");
		const mapping = {};
		for (const [target, value] of Object.entries(table)) {
			const candidates = Array.isArray(value) ? value : [value];
			const existing = existingTestFiles(root, candidates.filter((candidate) => typeof candidate === "string"));
			const usable = existing.filter((testFile) => probe(root, testFile, options.timeoutMs));
			if (usable.length > 0) mapping[target.replaceAll("\\", "/")] = usable;
		}
		const missing = targets.filter((target) => mapping[target] === undefined);
		if (missing.length > 0) throw new EngineError("--test-map has no detector for: " + missing.join(", "));
		return { mapping, source: "explicit:" + options.testMap };
	}
	const staticPath = join(root, "scripts", "mutation-test-map.json");
	let staticTable = {};
	if (existsSync(staticPath)) {
		try {
			staticTable = JSON.parse(readFileSync(staticPath, "utf8"));
		} catch (cause) {
			throw new EngineError("scripts/mutation-test-map.json is not valid JSON: " + cause.message);
		}
	}
	const derived = deriveTestMap(root);
	const mapping = {};
	for (const target of targets) {
		const curated = staticTable[target] === undefined ? [] : (Array.isArray(staticTable[target]) ? staticTable[target] : [staticTable[target]]);
		const combined = [...new Set([...curated, ...(derived[target] ?? [])])];
		const existing = existingTestFiles(root, combined);
		const usable = existing.filter((testFile) => probe(root, testFile, options.timeoutMs));
		if (usable.length === 0) {
			throw new EngineError("every mapped test file fails on unmutated sources for " + target + ": " + (existing.join(", ") || "<none>")
				+ " (fix the detector or override with --test-map)");
		}
		mapping[target] = usable;
	}
	return { mapping, source: "scripts/mutation-test-map.json+imports" };
}

/**
 * Copy the repository into one fresh sandbox directory.
 *
 * @param root - absolute repository root.
 * @returns the sandbox path and a cleanup function.
 */
export function createSandbox(root) {
	const directory = mkdtempSync(join(tmpdir(), "dsh-mut-"));
	const filter = (source) => {
		const name = source.split(/[\\/]/u).pop();
		return name === undefined || !SKIP_COPY.has(name);
	};
	cpSync(root, directory, { recursive: true, filter });
	for (const required of ["reports", "test", "lib", "scripts"]) {
		const path = join(directory, required);
		if (!existsSync(path)) mkdirSync(path, { recursive: true });
	}
	return {
		directory,
		cleanup: () => {
			rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
		}
	};
}

/** @returns the lowercase SHA-256 of one buffer. */
export function hashBytes(buffer) {
	return createHash("sha256").update(buffer).digest("hex");
}

/**
 * Create a deterministic PRNG (mulberry32).
 *
 * Sampling must be reproducible for a fixed --seed, so the engine never calls
 * Math.random().
 *
 * @param seed - non-negative integer seed.
 * @returns a function returning floats in [0, 1).
 */
export function createRandom(seed) {
	let state = seed >>> 0;
	return function random() {
		state = (state + 0x6d2b79f5) >>> 0;
		let value = state;
		value = Math.imul(value ^ (value >>> 15), value | 1);
		value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
		return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
	};
}

/**
 * Build the deterministic mutant plan across targets.
 *
 * Without --max-mutants every generated mutant is planned. With a cap, the
 * selection is stratified: each file keeps its proportional share (largest
 * remainder), every file keeps at least one mutant, and the choice inside a file
 * is a seeded shuffle over the stable generation order. The plan order is then
 * interleaved so a time-budget cut still covers every file instead of finishing
 * one large file first.
 *
 * @param entries - [{file, source, mutants}].
 * @param maxMutants - cap (0 = no cap).
 * @param seed - sampling seed.
 * @returns the planned records in execution order.
 */
export function planMutants(entries, maxMutants, seed) {
	const planned = [];
	const random = createRandom(seed);
	const shuffleSeeded = (items) => {
		const copy = [...items];
		for (let index = copy.length - 1; index > 0; index--) {
			const swap = Math.floor(random() * (index + 1));
			[copy[index], copy[swap]] = [copy[swap], copy[index]];
		}
		return copy;
	};
	if (maxMutants === 0) {
		for (const entry of entries) for (const mutant of entry.mutants) planned.push({ file: entry.file, mutant });
	} else {
		const total = entries.reduce((sum, entry) => sum + entry.mutants.length, 0);
		if (total <= maxMutants) {
			for (const entry of entries) for (const mutant of entry.mutants) planned.push({ file: entry.file, mutant });
		} else {
			const quotas = entries.map((entry) => ({ entry, exact: (entry.mutants.length / total) * maxMutants }));
			const allocated = quotas.map((quota) => Math.max(1, Math.floor(quota.exact)));
			let assigned = allocated.reduce((sum, value) => sum + value, 0);
			const order = quotas
				.map((quota, index) => ({ index, remainder: quota.exact - Math.floor(quota.exact) }))
				.sort((left, right) => right.remainder - left.remainder || left.index - right.index);
			let cursor = 0;
			while (assigned < maxMutants && order.length > 0) {
				const slot = order[cursor % order.length];
				if (allocated[slot.index] < quotas[slot.index].entry.mutants.length) {
					allocated[slot.index]++;
					assigned++;
				}
				cursor++;
				if (cursor > maxMutants * order.length + order.length) break;
			}
			quotas.forEach((quota, index) => {
				const picked = shuffleSeeded(quota.entry.mutants.map((mutant, position) => ({ mutant, position })))
					.sort((left, right) => left.position - right.position)
					.slice(0, Math.min(allocated[index], quota.entry.mutants.length))
					.map((item) => item.mutant);
				for (const mutant of picked) planned.push({ file: quota.entry.file, mutant });
			});
		}
	}
	const buckets = new Map();
	for (const record of planned) {
		if (!buckets.has(record.file)) buckets.set(record.file, []);
		buckets.get(record.file).push(record);
	}
	const interleaved = [];
	const files = [...buckets.keys()];
	while (interleaved.length < planned.length) {
		let progressed = false;
		for (const file of files) {
			const bucket = buckets.get(file);
			if (bucket.length === 0) continue;
			interleaved.push(bucket.shift());
			progressed = true;
		}
		if (!progressed) break;
	}
	return interleaved;
}

/**
 * Detect a failure of the test runner itself rather than a test failure.
 *
 * A detector file that cannot be found, or a run that reports no test outcome at
 * all, did not prove the mutant survived or was killed: the engine must report
 * it as an error instead of inflating the score with a fake kill.
 *
 * @param result - the spawnSync result of the detector run.
 * @returns true when the child failed before running any test outcome.
 */
export function runnerFailure(result) {
	const output = String(result.stdout ?? "") + String(result.stderr ?? "");
	if (/Could not find/u.test(output)) return true;
	if (/No test files were compared/u.test(output)) return true;
	if (/ERR_MODULE_NOT_FOUND|ERR_UNKNOWN_FILE_EXTENSION/u.test(output)) return true;
	return false;
}

/**
 * Run one mutant and classify the result.
 *
 * The file is written mutated, the mapped tests run, then the original bytes are
 * restored and hashed again. A restoration mismatch is an engine error: the
 * engine must never report a score from a checkout it corrupted.
 *
 * @param context - sandbox, target file, test files, options.
 * @returns a mutant record plus the restored-byte verification.
 */
export function runOneMutant(context, file, mutant, testFiles) {
	const absolute = join(context.sandbox, file);
	const original = readFileSync(absolute);
	const originalHash = hashBytes(original);
	const source = original.toString("utf8");
	const mutated = applyMutant(source, mutant);
	writeFileSync(absolute, mutated, "utf8");
	const startedAt = process.hrtime.bigint();
	let status;
	let exitCode = null;
	let signal = null;
	const childEnvironment = { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1" };
	// node --test sets NODE_TEST_CONTEXT for nested runs; a spawned test file must
	// behave like a normal top-level run or every assertion is reported as skipped.
	delete childEnvironment.NODE_TEST_CONTEXT;
	try {
		const result = spawnSync(process.execPath, ["--test", ...testFiles.map((testFile) => join(context.sandbox, testFile))], {
			cwd: context.sandbox,
			encoding: "utf8",
			timeout: context.timeoutMs,
			env: childEnvironment,
			windowsHide: true,
			maxBuffer: 32 * 1024 * 1024
		});
		exitCode = result.status;
		signal = result.signal;
		if (result.error !== undefined) status = "error";
		else if (result.signal !== null) status = "error";
		else if (runnerFailure(result)) status = "error";
		else status = result.status === 0 ? "survived" : "killed";
	} catch (cause) {
		status = "error";
	} finally {
		writeFileSync(absolute, original);
		const restoredHash = hashBytes(readFileSync(absolute));
		if (restoredHash !== originalHash) {
			throw new EngineError("restore verification failed for " + file + " after mutant at line " + mutant.line + " (expected " + originalHash + ", got " + restoredHash + ")");
		}
	}
	const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
	return {
		file,
		line: mutant.line,
		operator: mutant.operator,
		old: mutant.old,
		new: mutant.new,
		status,
		testFile: testFiles.join(","),
		durationMs: Math.round(durationMs * 100) / 100,
		exitCode,
		signal
	};
}

/** @returns the percentage score for one bucket, or undefined when nothing ran. */
function scoreOf(bucket) {
	const judged = bucket.killed + bucket.survived;
	return judged === 0 ? undefined : Math.round((bucket.killed / judged) * 10000) / 100;
}

/** @returns an empty bucket. */
function emptyBucket() {
	return { total: 0, executed: 0, killed: 0, survived: 0, errors: 0, skipped: 0 };
}

/**
 * Run the whole mutation campaign.
 *
 * @param options - parsed CLI options.
 * @returns the report object and the process exit code.
 */
export function runCampaign(options) {
	const startedAt = Date.now();
	const root = options.root === undefined ? defaultRoot() : resolve(options.root);
	const patterns = options.targets.length > 0 ? options.targets : DEFAULT_SCOPE_TARGETS[options.scope];
	const targets = resolveTargets(root, patterns);
	const mapped = loadTestMap(root, options, targets, options.reportOnly ? () => true : detectorBaselinePasses);
	const entries = [];
	for (const file of targets) {
		const source = readFileSync(join(root, file), "utf8");
		const mutants = generateMutants(source);
		entries.push({ file, source, mutants });
	}
	const generatedTotal = entries.reduce((sum, entry) => sum + entry.mutants.length, 0);
	const plan = planMutants(entries, options.maxMutants, options.seed);
	const files = {};
	for (const entry of entries) {
		files[entry.file] = {
			...emptyBucket(),
			total: entry.mutants.length,
			score: undefined,
			scope: scopeOf(entry.file),
			testFiles: mapped.mapping[entry.file]
		};
	}
	const groups = {};
	const mutantRecords = [];
	const sandbox = createSandbox(root);
	const budgetMs = options.timeBudgetSeconds * 1000;
	let stoppedByBudget = false;
	let processed = 0;
	const progress = (line) => {
		if (!options.quiet) process.stderr.write(line + "\n");
	};
	try {
		for (const record of plan) {
			if (options.reportOnly) break;
			if (Date.now() - startedAt >= budgetMs) {
				stoppedByBudget = true;
				break;
			}
			const executed = runOneMutant({ sandbox: sandbox.directory, timeoutMs: options.timeoutMs }, record.file, record.mutant, mapped.mapping[record.file]);
			processed++;
			mutantRecords.push(executed);
			const bucket = files[record.file];
			bucket.executed++;
			if (executed.status === "killed") bucket.killed++;
			else if (executed.status === "survived") bucket.survived++;
			else bucket.errors++;
			progress("[" + processed + "/" + plan.length + "] " + record.file + ":" + executed.line + " " + executed.operator + " " + executed.status + " (" + executed.durationMs + "ms)");
			if (processed % 25 === 0) {
				const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
				progress("  ... " + processed + " mutants, " + elapsed + "s elapsed, " + (budgetMs / 1000 - elapsed) + "s budget left");
			}
		}
	} finally {
		sandbox.cleanup();
	}
	const skipped = options.reportOnly ? 0 : plan.length - processed;
	for (const bucket of Object.values(files)) {
		bucket.skipped = options.reportOnly ? bucket.total : Math.max(0, bucket.total - bucket.executed);
		bucket.score = scoreOf(bucket);
	}
	for (const [file, bucket] of Object.entries(files)) {
		const scope = bucket.scope === undefined ? "other" : bucket.scope;
		if (groups[scope] === undefined) groups[scope] = { ...emptyBucket(), score: undefined, threshold: options.thresholds[scope], passed: undefined };
		for (const key of ["total", "executed", "killed", "survived", "errors", "skipped"]) groups[scope][key] += bucket[key];
	}
	for (const group of Object.values(groups)) {
		group.score = scoreOf(group);
		group.passed = group.score === undefined ? undefined : group.score >= group.threshold;
	}
	const scopeFailures = Object.entries(groups)
		.filter(([scope, group]) => options.thresholds[scope] !== undefined && group.passed === false)
		.map(([scope, group]) => scope + " " + group.score + "% < " + group.threshold + "%");
	const complete = !stoppedByBudget && skipped === 0;
	const engineErrors = Object.values(files).reduce((sum, bucket) => sum + bucket.errors, 0);
	const report = {
		schemaVersion: 1,
		generatedAt: new Date().toISOString(),
		root,
		scope: options.scope,
		seed: options.seed,
		reportOnly: options.reportOnly,
		complete,
		partial: !complete && !options.reportOnly,
		stoppedByBudget,
		timeBudgetSeconds: options.timeBudgetSeconds,
		timeoutMs: options.timeoutMs,
		maxMutants: options.maxMutants,
		restoreVerified: true,
		testMapSource: mapped.source,
		generatedTotal,
		plannedTotal: plan.length,
		executedTotal: processed,
		durationMs: Date.now() - startedAt,
		thresholds: { ...options.thresholds },
		groups,
		files,
		mutants: mutantRecords,
		exitCode: 0
	};
	let exitCode = 0;
	if (!options.reportOnly && scopeFailures.length > 0) exitCode = 1;
	report.exitCode = exitCode;
	return { report, exitCode, scopeFailures, engineErrors, generatedTotal, plannedTotal: plan.length, executedTotal: processed, durationMs: report.durationMs };
}

/**
 * Write the JSON report, creating its directory when needed.
 *
 * @param root - repository root the report path is resolved against.
 * @param path - report path from the CLI.
 * @param report - the report object.
 * @returns the absolute path written.
 */
export function writeReport(root, path, report) {
	const absolute = resolve(root, path);
	mkdirSync(dirname(absolute), { recursive: true });
	writeFileSync(absolute, JSON.stringify(report, null, 2) + "\n", "utf8");
	return absolute;
}

/** Print the human summary line(s) of one campaign. */
function printSummary(result, reportPath, generatedTotal) {
	const groups = Object.entries(result.report.groups)
		.map(([scope, group]) => scope + "=" + (group.score === undefined ? "n/a" : group.score + "%") + " (" + group.threshold + "%)")
		.join(", ");
	process.stdout.write("mutation: " + result.executedTotal + "/" + generatedTotal + " mutants executed"
		+ "; " + groups
		+ "; restore=verified"
		+ "; " + (result.report.complete ? "complete" : "partial")
		+ "; " + (result.durationMs / 1000).toFixed(1) + "s"
		+ "\nreport: " + reportPath + "\n");
	if (result.scopeFailures.length > 0) process.stdout.write("below threshold: " + result.scopeFailures.join(", ") + "\n");
	if (result.engineErrors > 0) process.stdout.write("engine errors (excluded from the score): " + result.engineErrors + "\n");
}

/**
 * CLI entry point.
 *
 * @param argv - process.argv.slice(2).
 * @returns the process exit code.
 */
export function main(argv) {
	let options;
	try {
		options = parseArguments(argv);
	} catch (cause) {
		process.stderr.write("mutation engine error: " + cause.message + "\n");
		return 2;
	}
	if (options.help) {
		process.stdout.write("Usage: node scripts/mutate.mjs [--scope lib|scripts|all] [--targets <glob...>]\n"
			+ "  [--test-map <json>] [--seed <n>] [--report <path>] [--report-only]\n"
			+ "  [--max-mutants <n>] [--time-budget-seconds <n>] [--timeout-ms <n>]\n"
			+ "  [--threshold-lib <pct>] [--threshold-scripts <pct>] [--root <dir>] [--quiet]\n"
			+ "Operators: " + MUTATION_OPERATOR_IDS.join(", ") + "\n");
		return 0;
	}
	try {
		const result = runCampaign(options);
		const root = options.root === undefined ? defaultRoot() : resolve(options.root);
		const reportPath = writeReport(root, options.report, result.report);
		printSummary(result, reportPath, result.generatedTotal);
		return result.exitCode;
	} catch (cause) {
		process.stderr.write("mutation engine error: " + cause.message + "\n");
		return 2;
	}
}

const invokedDirectly = process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedDirectly) process.exitCode = main(process.argv.slice(2));
