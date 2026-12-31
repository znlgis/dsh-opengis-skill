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
	normalizeRuntimes,
	normalizeTools
} from "../lib/config.js";
import { createProvider } from "../lib/index.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const skills = readdirSync(join(root, "assets"))
	.filter((name) => statSync(join(root, "assets", name, "SKILL.md"), { throwIfNoEntry: false })?.isFile() === true)
	.map((name) => ({ name }));

test("config fields and defaults are exact", () => {
	assert.deepEqual([...CONFIG_FIELDS], ["scenario", "groups", "skills", "exclude", "runtimes", "tools", "discovery", "prefer", "remember"]);
	assert.deepEqual([...EXTRA_TOOL_IDS], ["docker"]);
	assert.deepEqual({ ...DEFAULT_DISCOVERY, extraPaths: [...DEFAULT_DISCOVERY.extraPaths] }, { auto: true, extraPaths: [], probeTimeoutMs: 3000, cacheTtlMs: 300000 });
	assert.deepEqual({ ...DEFAULT_REMEMBER }, { enabled: true });
	const empty = normalizeConfig(undefined);
	assert.deepEqual(empty, {
		runtimes: {},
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
	assert.equal(pkg.version, "0.9.0");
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
	// The runtime-first example documented in README 0.9.0 parses as well.
	const runtimeExample = {
		prefer: ["qgis", "gdal"],
		runtimes: {
			python: "C:\\OSGeo4W\\apps\\Python312\\python.exe",
			java: { path: "C:\\Program Files\\Eclipse Adoptium\\jdk-25\\bin\\java.exe", env: { JAVA_HOME: "C:\\Program Files\\Eclipse Adoptium\\jdk-25" } },
			dotnet: "C:\\Program Files\\dotnet\\dotnet.exe",
			docker: "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe",
			node: { path: "D:\\self\\code\\my-web-gis" },
			osgeo4w: "C:\\OSGeo4W",
			qgis: "C:\\Program Files\\QGIS 4.2.3",
			"qgis-ltr": "C:\\Program Files\\QGIS 3.44.15"
		}
	};
	const runtimeConfig = normalizeConfig(runtimeExample, skills);
	assert.deepEqual(Object.keys(runtimeConfig.runtimes), ["python", "java", "dotnet", "docker", "node", "osgeo4w", "qgis", "qgis-ltr"]);
	assert.equal(runtimeConfig.runtimes.node.path, "D:\\self\\code\\my-web-gis");
	assert.deepEqual(runtimeConfig.runtimes.java.env, { JAVA_HOME: "C:\\Program Files\\Eclipse Adoptium\\jdk-25" });
});

test("runtimes normalize aliases, string/object forms and env maps", () => {
	assert.deepEqual(normalizeRuntimes(undefined), {});
	assert.deepEqual(normalizeRuntimes({}), {});
	assert.deepEqual(normalizeRuntimes({ PY: "  C:/Python/python.exe  " }), { python: { path: "C:/Python/python.exe" } });
	assert.deepEqual(normalizeRuntimes({ qgis: { root: "C:/QGIS" }, "qgis-ltr": "C:/QGIS-LTR" }), { qgis: { path: "C:/QGIS" }, "qgis-ltr": { path: "C:/QGIS-LTR" } });
	assert.deepEqual(normalizeRuntimes({ java: { path: "C:/JDK/bin/java.exe", env: { JAVA_HOME: "C:/JDK" } } }), { java: { path: "C:/JDK/bin/java.exe", env: { JAVA_HOME: "C:/JDK" } } });
	assert.deepEqual(normalizeRuntimes({ node: { env: { NODE_ENV: "development" } } }), { node: { env: { NODE_ENV: "development" } } });
	// Later aliases merge into the same canonical entry.
	assert.deepEqual(normalizeRuntimes({ "qgis-lts": "C:/LTS", "qgis-ltr": { path: "D:/LTS" } }), { "qgis-ltr": { path: "D:/LTS" } });
	assert.throws(() => normalizeRuntimes("C:/x"), /runtimes" must be an object/u);
	assert.throws(() => normalizeRuntimes([]), /runtimes" must be an object/u);
	assert.throws(() => normalizeRuntimes({ nope: "C:/x" }), /unknown runtime "nope"/u);
	assert.throws(() => normalizeRuntimes({ python: "   " }), /runtimes\.python" must be a non-empty path string/u);
	assert.throws(() => normalizeRuntimes({ python: 42 }), /runtimes\.python" must be a path string or an object/u);
	assert.throws(() => normalizeRuntimes({ python: { path: "" } }), /runtimes\.python\.path/u);
	assert.throws(() => normalizeRuntimes({ python: { path: 7 } }), /runtimes\.python\.path/u);
	assert.throws(() => normalizeRuntimes({ python: { unknown: 1 } }), /unknown field "unknown"/u);
	assert.throws(() => normalizeRuntimes({ python: { env: { "BAD NAME": "x" } } }), /must map variable names/u);
	assert.throws(() => normalizeRuntimes({ python: { env: { PATH: 1 } } }), /must map variable names/u);
	assert.throws(() => normalizeRuntimes({ python: { env: [] } }), /must be an object of environment variables/u);
});

test("runtime entries cover every library of their runtime, with tools overriding them", () => {
	const config = normalizeConfig({
		runtimes: {
			python: "C:/Python/python.exe",
			java: { path: "C:/JDK/bin/java.exe" },
			osgeo4w: "C:/OSGeo4W",
			qgis: "C:/Program Files/QGIS 4.2.3",
			docker: "C:/Docker/docker.exe"
		},
		tools: { gdal: { root: "D:/CustomGDAL" }, postgis: { root: "C:/pg" } }
	});
	for (const library of ["shapely", "geopandas", "geopipe-agent", "stac-cog-titiler", "geolibre"]) {
		assert.equal(isConfiguredTool(config, library), true, library + " is covered by runtimes.python");
		assert.equal(hasExplicitPath(config, library), true);
	}
	for (const library of ["geotools", "jts", "geometry-api-java", "opengis-utils-for-java"]) assert.equal(hasExplicitPath(config, library), true, library);
	for (const library of ["gdal", "proj", "grass", "pdal", "geos", "spatialite", "mapserver"]) assert.equal(hasExplicitPath(config, library), true, library + " is covered by runtimes.osgeo4w");
	assert.equal(hasExplicitPath(config, "qgis"), true);
	for (const library of ["postgis", "geoserver", "geoserver-cloud", "geonode", "opendronemap"]) assert.equal(isConfiguredTool(config, library), true, library + " is covered by runtimes.docker");
	assert.equal(hasExplicitPath(config, "postgis"), true, "an explicit tools.<service> override still counts");
	assert.equal(hasExplicitPath(config, "geoserver"), false, "runtimes.docker pins the CLI, not service credentials/client paths");
	assert.equal(hasExplicitPath(config, "leaflet"), false);
	assert.equal(hasExplicitPath(config, "whitebox"), false);
	// Only one QGIS line configured still covers the qgis library; configuring LTS alone is enough too.
	const ltsOnly = normalizeConfig({ runtimes: { "qgis-ltr": "C:/QGIS-LTR" } });
	assert.equal(hasExplicitPath(ltsOnly, "qgis"), true);
	assert.equal(isConfiguredTool(normalizeConfig({ runtimes: { qgis: { env: { QGIS_PREFIX_PATH: "C:/q" } } } }), "qgis"), true);
	// Env-only runtime entries count as configured but not as an explicit path.
	assert.equal(hasExplicitPath(normalizeConfig({ runtimes: { python: { env: { PYTHONPATH: "C:/x" } } } }), "shapely"), false);
	assert.equal(isConfiguredTool(normalizeConfig({ runtimes: { python: { env: { PYTHONPATH: "C:/x" } } } }), "shapely"), true);
	// configuredLibraries expands runtime entries to their libraries in runtime order.
	const libraries = configuredLibraries(config);
	assert.equal(libraries.includes("shapely"), true);
	assert.equal(libraries.includes("geotools"), true);
	assert.equal(libraries.includes("gdal"), true);
	assert.equal(libraries.includes("qgis"), true);
	assert.equal(libraries.includes("postgis"), true);
	assert.equal(libraries.includes("postgis"), true);
	assert.equal(libraries[1], "postgis");
	assert.equal(libraries[libraries.length - 1], "docker", "the Docker CLI id is kept as an extra tool id");
	assert.equal(libraries.filter((id) => id === "gdal").length, 1, "tools and runtimes entries merge without duplicates");
	assert.equal(hasExplicitPath(undefined, "gdal"), false);
	assert.equal(isConfiguredTool(undefined, "gdal"), false);
	assert.deepEqual(configuredLibraries(undefined), []);
	assert.deepEqual(configuredLibraries(normalizeConfig({ runtimes: { "qgis-lts": "C:/LTS" } })), ["qgis"]);
});
