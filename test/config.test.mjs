import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
	CONFIG_FIELDS,
	DEFAULT_DISCOVERY,
	DEFAULT_REMEMBER,
	EXTRA_TOOL_IDS,
	configuredLibraries,
	hasExplicitPath,
	isConfiguredTool,
	normalizeConfig,
	normalizeDiscovery,
	normalizePrefer,
	normalizeRemember,
	normalizeTools
} from "../lib/config.js";
import { createProvider } from "../lib/index.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const skills = readdirSync(join(root, "assets"))
	.filter((name) => statSync(join(root, "assets", name, "SKILL.md"), { throwIfNoEntry: false })?.isFile() === true)
	.map((name) => ({ name }));

test("config fields and defaults are exact", () => {
	assert.deepEqual([...CONFIG_FIELDS], ["scenario", "groups", "skills", "exclude", "tools", "discovery", "prefer", "remember"]);
	assert.deepEqual([...EXTRA_TOOL_IDS], ["docker"]);
	assert.deepEqual({ ...DEFAULT_DISCOVERY, extraPaths: [...DEFAULT_DISCOVERY.extraPaths] }, { auto: true, extraPaths: [], probeTimeoutMs: 3000, cacheTtlMs: 300000 });
	assert.deepEqual({ ...DEFAULT_REMEMBER }, { enabled: true });
	const empty = normalizeConfig(undefined);
	assert.deepEqual(empty, {
		tools: {},
		discovery: { auto: true, extraPaths: [], probeTimeoutMs: 3000, cacheTtlMs: 300000 },
		prefer: [],
		remember: { enabled: true }
	});
});

test("the original four catalog fields keep their v0.6.2 semantics", () => {
	const normalized = normalizeConfig({ scenario: "web", groups: ["data"], exclude: ["kepler-gl"] }, skills);
	assert.deepEqual(normalized.selection, { groups: ["web", "data"], only: [], exclude: ["kepler-gl"], scenario: "web" });
	assert.throws(() => normalizeConfig({ scenario: "webb" }, skills), /unknown scenario "webb"/u);
	assert.throws(() => normalizeConfig({ groups: ["nope"] }, skills), /unknown group "nope"/u);
	assert.throws(() => normalizeConfig({ skills: ["nope"] }, skills), /unknown skill "nope"/u);
	// Without a catalog the selection is omitted (the provider computes it itself).
	assert.equal(Object.hasOwn(normalizeConfig({ scenario: "web" }), "selection"), false);
});

test("tools config normalizes aliases to canonical library ids", () => {
	const config = normalizeConfig({
		tools: {
			GDAL: { root: "C:/OSGeo4W", binaries: { gdalinfo: "C:/OSGeo4W/bin/gdalinfo.exe" }, env: { GDAL_DATA: "C:/OSGeo4W/share/gdal" } },
			"qgis_process": { root: "C:/Program Files/QGIS 3.44" },
			docker: { root: "C:/Docker" }
		}
	});
	assert.deepEqual(Object.keys(config.tools), ["gdal", "qgis", "docker"]);
	assert.deepEqual(config.tools.gdal, { root: "C:/OSGeo4W", binaries: { gdalinfo: "C:/OSGeo4W/bin/gdalinfo.exe" }, env: { GDAL_DATA: "C:/OSGeo4W/share/gdal" } });
	assert.deepEqual(config.tools.qgis, { root: "C:/Program Files/QGIS 3.44" });
	assert.equal(isConfiguredTool(config, "gdal"), true);
	assert.equal(isConfiguredTool(config, "qgis"), true);
	assert.equal(isConfiguredTool(config, "pdal"), false);
	assert.equal(isConfiguredTool(undefined, "gdal"), false);
	assert.equal(hasExplicitPath(config, "gdal"), true);
	assert.deepEqual(configuredLibraries(config), ["gdal", "qgis", "docker"]);
	assert.equal(hasExplicitPath(undefined, "gdal"), false);
	assert.equal(hasExplicitPath({ tools: { gdal: {} } }, "gdal"), false);
	assert.deepEqual(normalizeTools({ gdal: { root: "C:/a" }, GDAL: { root: "D:/b" } }), { gdal: { root: "D:/b" } });
});

test("a missing configured path is not a configuration error", () => {
	const config = normalizeConfig({ tools: { gdal: { root: "Z:/definitely/not/here", binaries: { gdalinfo: "Z:/missing/gdalinfo.exe" } } } }, skills);
	assert.equal(config.tools.gdal.root, "Z:/definitely/not/here");
	// The provider still loads with such a config; discovery reports the path missing.
	let created;
	createProvider({ config: { tools: { gdal: { root: "Z:/definitely/not/here" } } } });
	assert.equal(created, undefined);
	const provider = createProvider({ config: { tools: { gdal: { root: "Z:/definitely/not/here" } } } });
	assert.equal(typeof provider.list, "function");
});

test("unknown tools and malformed fields are rejected loudly", () => {
	const bad = [
		{ tools: { nope: {} } },
		{ tools: "gdal" },
		{ tools: { gdal: "C:/OSGeo4W" } },
		{ tools: { gdal: { unknownField: 1 } } },
		{ tools: { gdal: { root: "" } } },
		{ tools: { gdal: { root: 42 } } },
		{ tools: { gdal: { binaries: [] } } },
		{ tools: { gdal: { binaries: { gdalinfo: "" } } } },
		{ tools: { gdal: { binaries: { "": "C:/x" } } } },
		{ tools: { gdal: { env: [] } } },
		{ tools: { gdal: { env: { "NOT VALID": "x" } } } },
		{ tools: { gdal: { env: { GDAL_DATA: 1 } } } },
		{ discovery: "auto" },
		{ discovery: { unknown: true } },
		{ discovery: { auto: "yes" } },
		{ discovery: { extraPaths: "C:/x" } },
		{ discovery: { extraPaths: [1] } },
		{ discovery: { probeTimeoutMs: 0 } },
		{ discovery: { probeTimeoutMs: 1.5 } },
		{ discovery: { cacheTtlMs: -1 } },
		{ prefer: "gdal" },
		{ prefer: ["nope"] },
		{ prefer: [""] },
		{ remember: true },
		{ remember: { enabled: "yes" } },
		{ remember: { unknown: 1 } },
		{ unknownKey: 1 },
		"not-an-object",
		[]
	];
	for (const config of bad) {
		assert.throws(() => normalizeConfig(config), /opengis-skill: plugin config/u, JSON.stringify(config));
	}
	assert.throws(() => normalizeConfig({ tools: { nope: {} } }), /unknown tool "nope"/u);
	assert.throws(() => normalizeConfig({ tools: { gdal: { root: "" } } }), /tools\.gdal\.root/u);
	assert.throws(() => normalizeConfig({ discovery: { probeTimeoutMs: 0 } }), /discovery\.probeTimeoutMs/u);
	assert.throws(() => normalizeConfig({ prefer: ["nope"] }), /prefer/u);
	assert.throws(() => normalizeConfig({ unknownKey: 1 }), /unknown field "unknownKey"/u);
});

test("discovery, prefer and remember normalize valid values", () => {
	assert.deepEqual(normalizeDiscovery({ auto: false, extraPaths: ["C:/OSGeo4W/bin"], probeTimeoutMs: 10, cacheTtlMs: 0 }), { auto: false, extraPaths: ["C:/OSGeo4W/bin"], probeTimeoutMs: 10, cacheTtlMs: 0 });
	assert.deepEqual(normalizePrefer(["GDAL", "qgis", "gdal", "osgeo4w"]), ["gdal", "qgis"]);
	assert.deepEqual(normalizeRemember({ enabled: false }), { enabled: false });
	assert.deepEqual(normalizePrefer(undefined), []);
	assert.deepEqual(normalizeRemember(undefined), { enabled: true });
	assert.deepEqual(normalizeTools(undefined), {});
});

test("the documented config example parses and the real package stays loadable", () => {
	const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
	assert.equal(pkg.version, "0.7.0");
	assert.match(pkg.engines.dsh, /^>=0\.2\.0-rc\.2 <0\.5\.0-0$/u);
	const example = {
		scenario: "web",
		tools: {
			gdal: { root: "C:\\OSGeo4W", binaries: { gdalinfo: "C:\\OSGeo4W\\bin\\gdalinfo.exe", ogr2ogr: "C:\\OSGeo4W\\bin\\ogr2ogr.exe", gdalwarp: "C:\\OSGeo4W\\bin\\gdalwarp.exe" }, env: { GDAL_DATA: "C:\\OSGeo4W\\share\\gdal" } },
			qgis: { root: "C:\\Program Files\\QGIS 3.44.15" }
		},
		discovery: { auto: true, extraPaths: ["C:\\OSGeo4W\\bin"], probeTimeoutMs: 3000, cacheTtlMs: 300000 },
		prefer: ["gdal", "qgis"],
		remember: { enabled: true }
	};
	const normalized = normalizeConfig(example, skills);
	assert.deepEqual(normalized.prefer, ["gdal", "qgis"]);
	assert.equal(Object.keys(normalized.tools).length, 2);
});
