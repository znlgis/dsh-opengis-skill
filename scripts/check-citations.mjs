#!/usr/bin/env node
/**
 * Check the cross-references a DSH adaptation makes to the rest of the package.
 *
 * validate-skills.mjs proves each adaptation is structurally sound on its own.
 * This script proves it still points at things that exist after the vendored
 * skills were re-synced:
 *
 *   1. Every skill the guidance tells the model to load ("加载 \`x\`" or a
 *      \`skill({ name: "x" })\` example) is a bundled skill.
 *   2. Every exact three-part version the guidance cites appears somewhere in
 *      that skill's own body or references.
 *   3. Two-part versions are reported as warnings instead.
 *
 * The rules themselves live in "lib/citations.js"; the coverage bookkeeping is
 * unit-tested in "check-core.mjs". This file owns the filesystem boundary and
 * the console/exit-code contract.
 *
 * Usage:
 *   node scripts/check-citations.mjs             report, exit 1 on errors
 *   node scripts/check-citations.mjs --strict    treat warnings as errors
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ADAPTATION_DIRECTORY, commonFile } from "../lib/adaptations.js";
import { readSkillCatalog } from "../lib/catalog.js";
import { citationProblems, normalizeCitationText } from "../lib/citations.js";
import { adaptationPath, citationCoverageErrors, citationSummary } from "./check-core.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Run the citation check against one repository root.
 *
 * @param repositoryRoot - the repository to check.
 * @param strict - true when warnings must fail the run.
 * @param out - console-like sink with log/error.
 * @returns the process exit code.
 */
/** Default console sink. */
export function defaultSink() {
	return { log: (line) => console.log(line), error: (line) => console.error(line) };
}

const USAGE = "Usage: node scripts/check-citations.mjs [--strict] [--help]";

/** Thrown for malformed command lines; cli() turns it into exit code 2. */
export class UsageError extends Error {
	constructor(message) {
		super(message);
		this.name = "UsageError";
	}
}

/**
 * Parse the command line strictly.
 *
 * @param args - arguments after the script path.
 * @returns {{ strict: boolean, help: boolean }}.
 * @throws {UsageError} when an unknown flag or positional argument is given.
 */
export function parseArguments(args) {
	const options = { strict: false, help: false };
	for (const argument of args) {
		if (argument === "--strict") options.strict = true;
		else if (argument === "--help" || argument === "-h") options.help = true;
		else throw new UsageError("unknown argument: " + argument);
	}
	return options;
}

/**
 * CLI entry: parse arguments, print usage or run the citation check.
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
		out.error("check-citations: " + (cause instanceof Error ? cause.message : String(cause)));
		out.error(USAGE);
		return 2;
	}
	if (parsed.help) {
		out.log(USAGE);
		return 0;
	}
	return run(options.root ?? root, parsed.strict, out);
}

export function run(repositoryRoot, strict, out) {
	const assetsRoot = join(repositoryRoot, "assets");
	const adaptationRoot = join(repositoryRoot, ADAPTATION_DIRECTORY);
	const errors = [];
	const warnings = [];
	const skills = readSkillCatalog(assetsRoot);
	const adaptations = [];
	let checked = 0;
	for (const skill of skills) {
		const file = adaptationPath(adaptationRoot, skill.name);
		if (!existsSync(file)) continue;
		checked += 1;
		adaptations.push({ name: skill.name, text: normalizeCitationText(readFileSync(file, "utf8")) });
	}
	errors.push(...citationCoverageErrors(skills, adaptations.map((adaptation) => adaptation.name)));
	const sharedFile = commonFile(adaptationRoot);
	const common = existsSync(sharedFile) ? normalizeCitationText(readFileSync(sharedFile, "utf8")) : undefined;
	const problems = citationProblems({ skills, adaptations, common });
	for (const entry of problems.errors) errors.push(entry.from + ": " + entry.message);
	for (const entry of problems.warnings) warnings.push(entry.from + ": " + entry.message);
	for (const warning of warnings) out.log("  warning: " + warning);
	for (const message of errors) out.error("  error: " + message);
	out.log(citationSummary(checked, skills.length, errors.length, warnings.length));
	if (errors.length > 0) return 1;
	return strict && warnings.length > 0 ? 1 : 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	process.exitCode = cli(process.argv.slice(2));
}
