#!/usr/bin/env node
/**
 * Check the DeepSeek Harness adaptation files: one per vendored skill, plus the
 * shared "common.md", against the same rules the validation script enforces.
 *
 * Usage:
 *   node scripts/check-adaptations.mjs            check every skill
 *   node scripts/check-adaptations.mjs gdal jts   check the named skills only
 *
 * The coverage checks are skipped when skill names are given, so a contributor
 * can verify one file while the rest are still being written. Exit code is 1
 * when any checked file has a problem.
 *
 * The decisions live in "check-core.mjs" so they are unit-testable; this file
 * owns only the filesystem boundary and the console/exit-code contract.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ADAPTATION_DIRECTORY, adaptationFile, adaptationProblems, commonFile, commonProblems, listAdaptations } from "../lib/adaptations.js";
import { readSkillCatalog } from "../lib/catalog.js";
import { adaptationEntryProblems, adaptationLine, adaptationSummary, coverageProblems, normalizeAdaptationText } from "./check-core.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Run the check against one repository root.
 *
 * @param repositoryRoot - the repository to check.
 * @param requested - skill names to check; empty means every skill plus coverage.
 * @param out - console-like sink with log/error.
 * @returns the process exit code.
 */
/** Default console sink. */
export function defaultSink() {
	return { log: (line) => console.log(line), error: (line) => console.error(line) };
}

const USAGE = "Usage: node scripts/check-adaptations.mjs [--help] [skill...]";

/** Thrown for malformed command lines; cli() turns it into exit code 2. */
export class UsageError extends Error {
	constructor(message) {
		super(message);
		this.name = "UsageError";
	}
}

/**
 * Parse the command line strictly: positionals are skill names, --help prints
 * usage and any other flag is an error instead of being treated as a skill.
 *
 * @param args - arguments after the script path.
 * @returns {{ help: boolean, names: string[] }}.
 * @throws {UsageError} when an unknown flag is given.
 */
export function parseArguments(args) {
	const options = { help: false, names: [] };
	for (const argument of args) {
		if (argument === "--help" || argument === "-h") options.help = true;
		else if (argument.startsWith("-")) throw new UsageError("unknown argument: " + argument);
		else options.names.push(argument);
	}
	return options;
}

/**
 * CLI entry: parse arguments, print usage or run the check.
 *
 * @param args - arguments after the script path.
 * @param options - injectable root and sink for tests.
 * @returns the process exit code.
 */
export function cli(args, options = {}) {
	const out = options.out ?? defaultSink();
	let parsed;
	try {
		parsed = parseArguments(args);
	} catch (cause) {
		out.error("check-adaptations: " + (cause instanceof Error ? cause.message : String(cause)));
		out.error(USAGE);
		return 2;
	}
	if (parsed.help) {
		out.log(USAGE);
		return 0;
	}
	return run(options.root ?? root, parsed.names, out);
}

export function run(repositoryRoot, requested, out) {
	const adaptationRoot = join(repositoryRoot, ADAPTATION_DIRECTORY);
	const assetsRoot = join(repositoryRoot, "assets");
	const readText = (path) => normalizeAdaptationText(readFileSync(path, "utf8"));
	const skills = readSkillCatalog(assetsRoot);
	const expected = new Set(skills.map((skill) => skill.name));
	const present = new Set(listAdaptations(adaptationRoot).filter((name) => name !== "common"));
	const targets = requested.length > 0 ? requested : [...expected].sort();
	const problems = [];
	let checked = 0;
	if (requested.length === 0) {
		const commonPath = commonFile(adaptationRoot);
		const commonText = existsSync(commonPath) ? readText(commonPath) : undefined;
		problems.push(...coverageProblems(expected, present, commonText, commonProblems));
	}
	for (const name of targets) {
		const file = adaptationFile(adaptationRoot, name);
		const text = existsSync(file) ? readText(file) : undefined;
		if (text !== undefined) checked += 1;
		const found = adaptationEntryProblems(name, text, adaptationProblems);
		problems.push(...found);
		if (text !== undefined) out.log(adaptationLine(name, text.length, found));
	}
	for (const problem of problems) out.error("  error: " + problem);
	out.log(adaptationSummary(checked, problems.length));
	return problems.length > 0 ? 1 : 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	process.exitCode = cli(process.argv.slice(2));
}
