import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readSkillCatalog } from "../lib/catalog.js";
import {
	GROUP_IDS,
	groupsOf,
	keywordScores,
	keywordsOf,
	normalizeSelection,
	SCENARIO_IDS,
	SCENARIO_PRESETS,
	selectSkills,
	taxonomyProblems
} from "../lib/taxonomy.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const skills = readSkillCatalog(join(root, "assets"));
const names = skills.map((skill) => skill.name);

test("the taxonomy covers the catalog exactly", () => {
	assert.deepEqual(taxonomyProblems(names), []);
});

test("every skill carries at least three distinct keywords in request wording", () => {
	for (const name of names) {
		const keywords = keywordsOf(name);
		assert.ok(keywords.length >= 3, name + " needs at least three keywords");
		assert.equal(new Set(keywords).size, keywords.length, name + " repeats a keyword");
		for (const keyword of keywords) {
			assert.ok(keyword.trim().length > 0, name + " has an empty keyword");
			assert.equal(keyword, keyword.trim(), name + " keyword \"" + keyword + "\" has stray whitespace");
		}
	}
});

test("every group is non-empty and every skill belongs to a known group", () => {
	for (const name of names) {
		const groups = groupsOf(name);
		assert.ok(groups.length >= 1, name + " has no group");
		for (const group of groups) assert.ok(GROUP_IDS.includes(group), name + " names unknown group " + group);
	}
	for (const group of GROUP_IDS) {
		assert.ok(names.some((name) => groupsOf(name).includes(group)), "group " + group + " has no members");
	}
});

test("normalizeSelection rejects unknown names instead of ignoring them", () => {
	assert.deepEqual(normalizeSelection(undefined, skills), { groups: [], only: [], exclude: [], scenario: null });
	assert.deepEqual(normalizeSelection({ groups: ["data"], exclude: ["gdal"] }, skills), {
		groups: ["data"],
		only: [],
		exclude: ["gdal"],
		scenario: null
	});
	assert.throws(() => normalizeSelection({ groups: ["nope"] }, skills), /unknown group "nope"/u);
	assert.throws(() => normalizeSelection({ skills: ["nope"] }, skills), /unknown skill "nope"/u);
	assert.throws(() => normalizeSelection({ exclude: ["nope"] }, skills), /unknown skill "nope"/u);
	assert.throws(() => normalizeSelection({ groups: "data" }, skills), /must be an array/u);
	assert.throws(() => normalizeSelection({ skills: [""] }, skills), /must be an array/u);
});

test("selectSkills unions groups, lets skills win, and applies exclude last", () => {
	const byGroup = selectSkills(skills, normalizeSelection({ groups: ["desktop"] }, skills));
	assert.ok(byGroup.length > 0);
	assert.ok(byGroup.every((skill) => groupsOf(skill.name).includes("desktop")));

	const union = selectSkills(skills, normalizeSelection({ groups: ["desktop", "meta"] }, skills));
	assert.ok(union.some((skill) => skill.name === "qgis-process"));
	assert.ok(union.some((skill) => skill.name === "opengis-all"));

	const explicit = selectSkills(skills, normalizeSelection({ groups: ["desktop"], skills: ["shapely"] }, skills));
	assert.deepEqual(explicit.map((skill) => skill.name), ["shapely"], "an explicit allow list wins over groups");

	const excluded = selectSkills(skills, normalizeSelection({ groups: ["desktop"], exclude: ["qgis-process"] }, skills));
	assert.equal(excluded.some((skill) => skill.name === "qgis-process"), false);

	assert.throws(
		() => selectSkills(skills, normalizeSelection({ groups: ["desktop"], exclude: ["qgis-process", "pyqgis", "geolibre"] }, skills)),
		/selects no skill/u
	);
});

test("every scenario preset names known groups", () => {
	assert.deepEqual([...SCENARIO_IDS], ["web", "server", "data", "all"], "the documented presets must stay in place");
	assert.deepEqual(Object.keys(SCENARIO_PRESETS).sort(), [...SCENARIO_IDS].sort(), "every preset id must map to a group set");
	for (const id of SCENARIO_IDS) {
		const groups = SCENARIO_PRESETS[id];
		assert.ok(groups.length > 0, "scenario " + id + " has no groups");
		for (const group of groups) assert.ok(GROUP_IDS.includes(group), "scenario " + id + " names unknown group " + group);
	}
	assert.deepEqual([...SCENARIO_PRESETS.all], [...GROUP_IDS], '"all" must stay the union of every group');
});

test("every scenario preset selects the expected skills", () => {
	const expected = { web: 10, server: 7, data: 11, all: 45 };
	for (const id of SCENARIO_IDS) {
		const selection = normalizeSelection({ scenario: id }, skills);
		assert.equal(selection.scenario, id);
		const selected = selectSkills(skills, selection);
		assert.equal(selected.length, expected[id], "scenario " + id + " must select " + expected[id] + " skill(s)");
		for (const skill of selected) {
			const groups = groupsOf(skill.name);
			assert.ok(groups.some((group) => SCENARIO_PRESETS[id].includes(group)), skill.name + " is not inside scenario " + id);
		}
	}
});

test("scenario unions with groups, and an explicit skill list still wins", () => {
	const union = selectSkills(skills, normalizeSelection({ scenario: "web", groups: ["server"] }, skills));
	const web = selectSkills(skills, normalizeSelection({ scenario: "web" }, skills));
	const server = selectSkills(skills, normalizeSelection({ groups: ["server"] }, skills));
	assert.ok(union.length > web.length);
	assert.deepEqual(union.map((skill) => skill.name).sort(), [...new Set([...web, ...server].map((skill) => skill.name))].sort());

	const explicit = selectSkills(skills, normalizeSelection({ scenario: "server", skills: ["shapely"] }, skills));
	assert.deepEqual(explicit.map((skill) => skill.name), ["shapely"], "a skill allow list wins over a scenario");

	const excluded = selectSkills(skills, normalizeSelection({ scenario: "web", exclude: ["leaflet"] }, skills));
	assert.equal(excluded.some((skill) => skill.name === "leaflet"), false, "exclude applies last");

	assert.throws(() => normalizeSelection({ scenario: "webb" }, skills), /unknown scenario "webb"; valid scenarios are web, server, data, all/u);
	assert.throws(() => normalizeSelection({ scenario: 5 }, skills), /unknown scenario/u);
});

test("the selection keeps the catalog order", () => {
	const selected = selectSkills(skills, normalizeSelection({ groups: ["data", "web"] }, skills));
	const catalogOrder = names.filter((name) => selected.some((skill) => skill.name === name));
	assert.deepEqual(selected.map((skill) => skill.name), catalogOrder);
});


test("keywordScores weights request keywords above description tokens", () => {
	const skills = [
		{ name: "gdal", description: "Use GDAL for raster conversion" },
		{ name: "pdal", description: "Use when filtering point clouds with PDAL" }
	];
	assert.deepEqual(keywordScores(skills, "用 gdal 做格式转换"), [
		{ name: "gdal", score: 4 },
		{ name: "pdal", score: 0 }
	]);
	assert.deepEqual(keywordScores(skills, "处理 point clouds"), [
		{ name: "gdal", score: 0 },
		{ name: "pdal", score: 2 }
	], "each description token is worth one point and must be a whole word");
	// The catalog order is preserved, so routing can compare neighbours stably.
	assert.deepEqual(keywordScores([...skills].reverse(), "gdal").map((entry) => entry.name), ["pdal", "gdal"]);
});

test("keywordScores requires a word boundary around Latin terms", () => {
	const geos = [{ name: "geos", description: "GEOS topology" }];
	// "geos" fires inside "geoserver" with a plain includes(); the boundary rule must suppress it.
	assert.deepEqual(keywordScores(geos, "geoserver"), [{ name: "geos", score: 0 }]);
	assert.deepEqual(keywordScores(geos, "geos?"), [{ name: "geos", score: 4 }], "a non-alphanumeric edge is a boundary");
	assert.deepEqual(keywordScores(geos, "use geos"), [{ name: "geos", score: 4 }], "the end of the request is a boundary");
	assert.deepEqual(keywordScores([{ name: "geos", description: "GEOS topology" }], "xgeosy"), [{ name: "geos", score: 0 }], "a fused Latin term must not match");
});

test("keywordScores tolerates a missing description and unknown skills", () => {
	assert.deepEqual(keywordScores([{ name: "not-in-the-taxonomy" }], "anything"), [{ name: "not-in-the-taxonomy", score: 0 }]);
	assert.deepEqual(groupsOf("not-in-the-taxonomy"), []);
	assert.deepEqual(keywordsOf("not-in-the-taxonomy"), []);
});

test("groupsOf and keywordsOf ignore inherited Object.prototype members", () => {
	for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"]) {
		assert.deepEqual(groupsOf(name), [], name + " must not resolve through the prototype chain");
		assert.deepEqual(keywordsOf(name), [], name + " must not resolve through the prototype chain");
	}
	assert.deepEqual(keywordScores([{ name: "constructor" }], "anything"), [{ name: "constructor", score: 0 }]);
	assert.deepEqual(groupsOf("gdal"), ["data"], "real skills still resolve");
});

test("normalizeSelection trims string entries and rejects whitespace-only ones", () => {
	assert.deepEqual(normalizeSelection({ groups: [" data "], skills: [" gdal "], exclude: [" jts "] }, skills), {
		groups: ["data"],
		only: ["gdal"],
		exclude: ["jts"],
		scenario: null
	});
	assert.throws(() => normalizeSelection({ groups: ["   "] }, skills), /must be an array of non-empty strings/u);
	assert.throws(() => normalizeSelection({ skills: ["\t"] }, skills), /must be an array of non-empty strings/u);
	assert.throws(() => normalizeSelection({ exclude: [""] }, skills), /must be an array of non-empty strings/u);
	assert.throws(() => normalizeSelection({ skills: [" gdal ", "ghost"] }, skills), /unknown skill "ghost"/u);
	const trimmed = selectSkills(skills, normalizeSelection({ groups: [" data "], exclude: [" gdal "] }, skills));
	assert.ok(trimmed.length > 0);
	assert.equal(trimmed.some((skill) => skill.name === "gdal"), false);
});

test("taxonomyProblems reports unlisted taxonomy keys and incomplete skills", () => {
	const unlisted = taxonomyProblems([]);
	assert.equal(unlisted.every((problem) => problem.startsWith("lib/taxonomy.js:")), true);
	assert.ok(unlisted.includes('lib/taxonomy.js: SKILL_GROUPS names "gdal", which is not a bundled skill'));
	assert.ok(unlisted.includes('lib/taxonomy.js: SKILL_KEYWORDS names "gdal", which is not a bundled skill'));
	const incomplete = taxonomyProblems(["ghost-skill"]);
	assert.ok(incomplete.includes('lib/taxonomy.js: "ghost-skill" has no group; add it to SKILL_GROUPS'));
	assert.ok(incomplete.includes('lib/taxonomy.js: "ghost-skill" has fewer than 3 keywords; add trigger phrases to SKILL_KEYWORDS'));
	assert.deepEqual(taxonomyProblems(names), [], "the real catalog stays clean");
});

test("normalizeSelection accepts a null config and a null scenario", () => {
	assert.deepEqual(normalizeSelection(null, skills), { groups: [], only: [], exclude: [], scenario: null });
	assert.deepEqual(normalizeSelection({ scenario: null }, skills), { groups: [], only: [], exclude: [], scenario: null });
});

test("exclude beats an explicit allow list and groups keep the catalog order", () => {
	const selection = normalizeSelection({ skills: ["gdal", "jts"], exclude: ["jts"] }, skills);
	assert.deepEqual(selectSkills(skills, selection).map((skill) => skill.name), ["gdal"]);
	const reverseGroups = normalizeSelection({ groups: ["web", "data"] }, skills);
	const selected = selectSkills(skills, reverseGroups);
	const expected = names.filter((name) => selected.some((skill) => skill.name === name));
	assert.deepEqual(selected.map((skill) => skill.name), expected);
});
