#!/usr/bin/env node
/**
 * Validate the packaged skill assets, plugin metadata, bundle wiring, docs, and
 * the upstream integrity manifest. This is the CI gate: it is self-contained
 * and never needs an opengis-skills checkout.
 *
 * Usage: node scripts/validate-skills.mjs [--json] [--help]
 *
 * The checks themselves live in validate-checks.mjs as pure functions over one
 * explicit context; this file only wires the real repository root into that
 * context, runs the checks in order, and prints the summary. Errors fail the
 * run with exit code 1; warnings never do. No third-party dependencies are used.
 */

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createValidationContext, printSummary, runValidation, summaryOf } from "./validate-checks.mjs";

/** Usage text for --help and unknown arguments. */
const USAGE = [
	"Usage: node scripts/validate-skills.mjs [--json] [--help]",
	"",
	"  (no flags)  run every check, print warnings/errors/summary; exit 1 on any error",
	"  --json      print a machine-readable report to stdout instead of the summary",
	"  --help      print this help and exit 0"
].join("\n");

/** Repository root: this script lives in <root>/scripts/. */
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const unknown = args.filter((arg) => arg !== "--json" && arg !== "--help" && arg !== "-h");

if (args.includes("--help") || args.includes("-h")) {
	process.stdout.write(USAGE + "\n");
} else if (unknown.length > 0) {
	process.stderr.write("validate-skills: unknown argument(s): " + unknown.join(" ") + "\n" + USAGE + "\n");
	process.exitCode = 2;
} else {
	const ctx = createValidationContext({ root });
	ctx.readPackage();
	const skills = runValidation(ctx);
	const summary = summaryOf(ctx, skills);
	if (args.includes("--json")) {
		const report = {
			ok: summary.exitCode === 0,
			exitCode: summary.exitCode,
			summary: {
				skills: summary.skills,
				assetFiles: summary.assetFiles,
				adaptations: summary.adaptations,
				assetBytes: summary.assetBytes,
				catalogCharacters: summary.catalogCharacters,
				tokens: summary.tokens,
				errors: summary.errors,
				warnings: summary.warnings
			},
			errors: ctx.errors,
			warnings: ctx.warnings
		};
		process.stdout.write(JSON.stringify(report) + "\n");
		process.exitCode = summary.exitCode;
	} else {
		printSummary(ctx, skills);
		process.exitCode = summary.exitCode;
	}
}
