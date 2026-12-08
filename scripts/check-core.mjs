/**
 * Pure decision logic shared by the two check scripts.
 *
 * Both scripts used to run their whole body at import time, which made their
 * branches reachable only by spawning a child process and lowering measured
 * coverage. The rules stay exactly the same; only the I/O boundary moved.
 *
 * @module @dsh-gis/dsh-opengis-skill/scripts/check-core
 */

import { ADAPTATION_DIRECTORY, SKILL_HEADING } from "../lib/adaptations.js";
import { join } from "node:path";

/**
 * Normalize one adaptation file exactly the way the provider does.
 *
 * @param text - raw file contents.
 * @returns LF-normalized, trimmed text.
 */
export function normalizeAdaptationText(text) {
	return String(text).replace(/\r\n?/gu, "\n").trim();
}

/**
 * Decide the problems for one requested adaptation name.
 *
 * @param name - the skill name.
 * @param text - the normalized adaptation text, or undefined when the file is missing.
 * @param problemsOf - adaptationProblems(name, text).
 * @returns the problem list for this one file.
 */
export function adaptationEntryProblems(name, text, problemsOf) {
	const label = ADAPTATION_DIRECTORY + "/" + name + ".md";
	if (text === undefined) return [label + ": missing"];
	const found = problemsOf(name, text);
	if (!text.startsWith(SKILL_HEADING) && !found.some((problem) => problem.includes("must start with"))) {
		found.unshift(label + ": wrong heading");
	}
	return found;
}

/**
 * Decide the coverage problems for a full run: missing common guidance and
 * adaptations that no longer match a vendored skill.
 *
 * @param expected - vendored skill names.
 * @param present - adaptation file base names (without extension).
 * @param commonText - normalized common.md, or undefined when missing.
 * @param commonProblemsOf - commonProblems(commonText).
 * @returns the coverage problem list.
 */
export function coverageProblems(expected, present, commonText, commonProblemsOf) {
	const problems = [];
	if (commonText === undefined) problems.push(ADAPTATION_DIRECTORY + "/common.md: missing");
	else problems.push(...commonProblemsOf(commonText));
	for (const name of expected) {
		if (!present.has(name)) problems.push(ADAPTATION_DIRECTORY + "/" + name + ".md: missing");
	}
	for (const name of present) {
		if (!expected.has(name)) problems.push(ADAPTATION_DIRECTORY + "/" + name + ".md: no matching skill under assets/");
	}
	return problems;
}

/**
 * Decide the citation coverage errors for the adaptations that were loaded.
 *
 * @param skills - vendored skill entries.
 * @param loadedNames - skills whose adaptation file was found.
 * @returns the missing-adaptation error list.
 */
export function citationCoverageErrors(skills, loadedNames) {
	const loaded = new Set(loadedNames);
	const errors = [];
	for (const skill of skills) {
		if (!loaded.has(skill.name)) errors.push("adaptations/" + skill.name + ".md: missing; run npm run validate");
	}
	return errors;
}

/**
 * Format the per-file line for one checked adaptation.
 *
 * @param name - the skill name.
 * @param length - normalized character count.
 * @param problems - problems found for this file.
 * @returns the report line.
 */
export function adaptationLine(name, length, problems) {
	return name + ": " + length + " chars, " + (problems.length === 0 ? "ok" : problems.length + " problem(s)");
}

/**
 * Format the summary line of check-adaptations.
 *
 * @param checked - number of checked files.
 * @param problems - number of problems.
 * @returns the summary line.
 */
export function adaptationSummary(checked, problems) {
	return "check-adaptations: " + checked + " file(s) checked, " + problems + " problem(s)";
}

/**
 * Format the summary line of check-citations.
 *
 * @param checked - adaptations found.
 * @param skills - vendored skills.
 * @param errors - error count.
 * @param warnings - warning count.
 * @returns the summary line.
 */
export function citationSummary(checked, skills, errors, warnings) {
	return "check-citations: " + checked + " adaptation(s) checked against " + skills + " skill(s), " + errors + " error(s), " + warnings + " warning(s)";
}

/**
 * Resolve one adaptation file path for a skill name.
 *
 * @param adaptationRoot - adaptations directory.
 * @param name - skill name.
 * @returns the file path.
 */
export function adaptationPath(adaptationRoot, name) {
	return join(adaptationRoot, name + ".md");
}
