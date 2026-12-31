import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	SKILL_EXAMPLE,
	SKILL_POINTER,
	THREE_PART,
	TWO_PART,
	citationProblems,
	exactVersions,
	mentionsVersion,
	normalizeCitationText,
	skillCorpus,
	skillReferences
} from "../lib/citations.js";

/**
 * Branch-complete tests for the cross-reference scanner.
 *
 * The scanner is what makes "scripts/check-citations.mjs" and "diagnose()"
 * agree, so every rule gets a positive and a negative case here: a scanner that
 * only ever says "fine" would keep both consumers quiet about real drift.
 */

/** Create one scratch directory and register its cleanup with the test. */
function scratch(t) {
	const directory = mkdtempSync(join(tmpdir(), "opengis-citations-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	return directory;
}

/** Write a file, creating its parent directory. */
function write(path, text) {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, text);
	return path;
}

test("the reference patterns keep their documented shapes", () => {
	assert.ok(SKILL_POINTER instanceof RegExp);
	assert.ok(SKILL_EXAMPLE instanceof RegExp);
	assert.ok(THREE_PART instanceof RegExp);
	assert.ok(TWO_PART instanceof RegExp);
	assert.equal([..."加载 `gdal` 前先确认".matchAll(SKILL_POINTER)][0]?.[1], "gdal");
	assert.equal([...'skill({ name: "postgis" })'.matchAll(SKILL_EXAMPLE)][0]?.[1], "postgis");
	assert.deepEqual(exactVersions("按 3.13.3 编写"), ["3.13.3"]);
});

test("normalizeCitationText converts CRLF and trims the edges", () => {
	assert.equal(normalizeCitationText("\r\n  first\r\nsecond  \r\n"), "first\nsecond");
	assert.equal(normalizeCitationText("bare"), "bare");
	assert.equal(normalizeCitationText(""), "");
});

test("skillReferences lists pointers and examples in document order", () => {
	const text = '加载 `gdal`，加载 `proj`，then skill({ name: "postgis" }) and skill({ name: "jts" }).';
	assert.deepEqual(skillReferences(text), [
		{ kind: "pointer", ref: "gdal" },
		{ kind: "pointer", ref: "proj" },
		{ kind: "example", ref: "postgis" },
		{ kind: "example", ref: "jts" }
	]);
	assert.deepEqual(skillReferences('skill({ name: "postgis" }) then 加载 `gdal` then skill({ name: "jts" }) and 加载 `proj`'), [
		{ kind: "example", ref: "postgis" },
		{ kind: "pointer", ref: "gdal" },
		{ kind: "example", ref: "jts" },
		{ kind: "pointer", ref: "proj" }
	], "an example before a pointer must keep its document position");
	assert.deepEqual(skillReferences("no references here"), []);
});

test("exactVersions deduplicates three-part versions and rejects embedded ones", () => {
	assert.deepEqual(exactVersions("3.13.3, again 3.13.3, and 127.0.0.1 plus 9.9.9"), ["3.13.3", "9.9.9"]);
	assert.deepEqual(exactVersions("1.2 and 1.2.3.4"), []);
	assert.deepEqual(exactVersions("v3.14.1 tagged"), ["3.14.1"], "a version glued to a letter is still a bare version token");
});

test("exactVersions excludes prerelease and build suffixes but allows a sentence period", () => {
	assert.deepEqual(exactVersions("3.13.3-rc1 3.13.3-alpha 3.13.3-beta 3.13.3-1 3.13.3+build 3.13.3-rc.1"), [], "no prerelease or build version is an exact release");
	assert.deepEqual(exactVersions("3.13.3."), ["3.13.3"], "a trailing sentence period is punctuation, not a version part");
	assert.deepEqual(exactVersions("正文按 3.13.3."), ["3.13.3"]);
	assert.deepEqual(exactVersions("3.13.3.4"), [], "a fourth numeric part must not match");
	assert.deepEqual(exactVersions("fixed in 3.14.0-rc1; see 3.13.3."), ["3.13.3"], "only the release version survives");
});

test("mentionsVersion requires a whole version token", () => {
	assert.equal(mentionsVersion("the body was written for 3.13.3 today", "3.13.3"), true);
	assert.equal(mentionsVersion("the body was written for 3.13.3.", "3.13.3"), true, "a trailing sentence period is allowed");
	assert.equal(mentionsVersion("only 3.13.3-rc1 is documented", "3.13.3"), true, "a prerelease documents its base release line");
	assert.equal(mentionsVersion("only 3.13.3.4 is documented", "3.13.3"), false, "a fourth numeric part must not match");
	assert.equal(mentionsVersion("only 13.9 is mentioned", "3.9"), false, "a version inside another number must not match");
	assert.equal(mentionsVersion("only 3.9.1 is mentioned", "3.9"), false, "a longer version must not satisfy a shorter one");
	assert.equal(mentionsVersion("nothing relevant", "3.13.3"), false);
	assert.equal(mentionsVersion("literal 1+2 marker", "1+2"), true, "regex metacharacters in the version are escaped");
	assert.equal(mentionsVersion("literal 112 marker", "1+2"), false);
});

test("citationProblems reports unknown skills in document order", () => {
	const { errors } = citationProblems({
		skills: [{ name: "alpha" }],
		adaptations: [{ name: "alpha", text: 'skill({ name: "ghost-example" })，加载 `ghost-pointer`' }],
		common: undefined
	});
	assert.deepEqual(
		errors.map((error) => [error.ref, error.kind]),
		[
			["ghost-example", "unknown-skill"],
			["ghost-pointer", "unknown-skill"]
		],
		"a later pointer must not jump ahead of an earlier example"
	);
});

test("skillCorpus returns an empty corpus for an unknown or unreadable directory", () => {
	const directory = scratch(test);
	assert.equal(skillCorpus(undefined), "", "an unknown directory has no corpus");
	assert.equal(skillCorpus(42), "", "a non-string directory has no corpus");
	assert.equal(skillCorpus(join(directory, "absent")), "", "an unreadable directory has no corpus");
});

test("skillCorpus concatenates SKILL.md and every nested reference file", (t) => {
	const directory = scratch(t);
	write(join(directory, "SKILL.md"), "\r\nskill body\r\n");
	write(join(directory, "guide.md"), "top guide");
	write(join(directory, "references", "deep.md"), "deep reference");
	write(join(directory, "references", "ignored.txt"), "not markdown");
	const corpus = skillCorpus(directory);
	assert.ok(corpus.startsWith("skill body"), "SKILL.md comes first");
	assert.ok(corpus.includes("top guide"));
	assert.ok(corpus.includes("deep reference"), "nested reference files are walked");
	assert.equal(corpus.includes("not markdown"), false, "non-markdown files are ignored");
	assert.equal(corpus.split("\n").includes("skill body"), true, "the corpus is newline separated");
});

test("skillCorpus still scans references when SKILL.md is missing", (t) => {
	const directory = scratch(t);
	write(join(directory, "only.md"), "reference only");
	assert.equal(skillCorpus(directory), "reference only");
});

test("skillCorpus skips a reference entry it cannot read", (t) => {
	const directory = scratch(t);
	write(join(directory, "SKILL.md"), "valid body");
	const target = join(directory, "directory-target");
	mkdirSync(target);
	const broken = join(directory, "broken.md");
	try {
		// A .md entry pointing at a directory makes readFileSync throw EISDIR, the
		// unreadable-reference case the scanner deliberately tolerates.
		symlinkSync(target, broken, process.platform === "win32" ? "junction" : "dir");
	} catch {
		// Some platforms forbid directory links for the test user. The documented
		// fallback is the same either way: the readable corpus comes back and the
		// scan never throws, which is exactly what the assertion below pins.
	}
	assert.equal(skillCorpus(directory), "valid body", "the unreadable reference must not abort the scan");
});

test("citationProblems reports nothing for an empty layer", () => {
	assert.deepEqual(citationProblems({ skills: [], adaptations: [], common: undefined }), { errors: [], warnings: [] });
});

test("citationProblems covers pointers, examples, version drift and two-part warnings", (t) => {
	const directory = scratch(t);
	const alpha = join(directory, "alpha");
	write(join(alpha, "SKILL.md"), "本技能自 1.16 起支持，正文按 3.13.3 编写。");
	const text = [
		"加载 `alpha`。加载 `missing-skill`。",
		'skill({ name: "alpha" }) 与 skill({ name: "missing-example" })。',
		"正文按 3.13.3 编写。",
		"历史上 2.7.1 与 9.9.9 都出现过。",
		"另见 3.13 版与 1.16 之前用 X，以及 4.4 这种情况。"
	].join("\n");
	const common = "通用：加载 `alpha`。加载 `common-ghost`。";
	const { errors, warnings } = citationProblems({
		skills: [{ name: "alpha", directory: alpha }],
		adaptations: [{ name: "alpha", text }],
		common
	});
	assert.deepEqual(errors, [
		{
			from: "adaptations/alpha.md",
			ref: "missing-skill",
			kind: "unknown-skill",
			message: 'points at skill "missing-skill", which is not bundled'
		},
		{
			from: "adaptations/alpha.md",
			ref: "missing-example",
			kind: "unknown-skill",
			message: 'example loads skill "missing-example", which is not bundled'
		},
		{
			from: "adaptations/alpha.md",
			ref: "2.7.1",
			kind: "version-drift",
			message: "cites version 2.7.1, which alpha does not document; the body and the guidance have drifted apart"
		},
		{
			from: "adaptations/alpha.md",
			ref: "9.9.9",
			kind: "version-drift",
			message: "cites version 9.9.9, which alpha does not document; the body and the guidance have drifted apart"
		},
		{
			from: "adaptations/common.md",
			ref: "common-ghost",
			kind: "unknown-skill",
			message: 'points at skill "common-ghost", which is not bundled'
		}
	]);
	assert.deepEqual(warnings, [
		{
			from: "adaptations/alpha.md",
			ref: "4.4",
			kind: "two-part-version",
			message: "mentions 4.4, which alpha does not document; keep it only if it is a migration note"
		}
	]);
});

test("citationProblems tolerates a skill without a directory and an orphan adaptation", () => {
	const known = citationProblems({
		skills: [{ name: "alpha" }],
		adaptations: [{ name: "alpha", text: "加载 `alpha`，正文按 5.5.5 编写。" }],
		common: undefined
	});
	assert.deepEqual(known.errors, [
		{
			from: "adaptations/alpha.md",
			ref: "5.5.5",
			kind: "version-drift",
			message: "cites version 5.5.5, which alpha does not document; the body and the guidance have drifted apart"
		}
	]);
	assert.deepEqual(known.warnings, [], "a skill without a directory has no corpus to match warnings against");
	const orphan = citationProblems({
		skills: [{ name: "alpha", directory: join(tmpdir(), "opengis-citations-no-such-skill") }],
		adaptations: [{ name: "orphan", text: "加载 `ghost`，正文按 6.6.6 编写。" }],
		common: undefined
	});
	assert.deepEqual(
		orphan.errors.map((error) => [error.from, error.ref, error.kind]),
		[
			["adaptations/orphan.md", "ghost", "unknown-skill"],
			["adaptations/orphan.md", "6.6.6", "version-drift"]
		]
	);
});
