import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
	PANEL_PACKAGE_NAME,
	ROUTE_PREFIX,
	buildPanelState,
	createPanelHandler,
	registerPanelRoutes,
	wireSettingsPanel
} from "../lib/panel.js";
import { normalizeConfig } from "../lib/config.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const noop = () => {};

/** Minimal runtime fixture with one found and one missing library. */
function makeRuntime(overrides = {}) {
	let refreshed = 0;
	let invalidated = 0;
	const snapshot = {
		checkedAt: "2026-01-02T00:00:00.000Z",
		runtimes: {
			osgeo4w: { id: "osgeo4w", kind: "bundle", label: "OSGeo4W 安装根目录", found: true, source: "config", path: "C:/OSGeo4W", executable: "C:/OSGeo4W/bin/gdalinfo.exe", root: "C:/OSGeo4W", prefix: null, workdir: null, version: null, binaries: { gdal: { gdalinfo: "C:/OSGeo4W/bin/gdalinfo.exe" } }, env: { GDAL_DATA: "C:/OSGeo4W/share/gdal" }, libraries: ["gdal", "proj"], covers: ["gdal", "proj", "grass", "pdal", "geos", "spatialite", "mapserver"], checked: ["C:/OSGeo4W"], error: null, checkedAt: "2026-01-02T00:00:00.000Z" },
			"qgis-ltr": { id: "qgis-ltr", kind: "bundle", label: "QGIS LTS（长期支持版）", found: true, source: "known-dir", path: "C:/OSGeo4W/apps/qgis-ltr/bin/qgis_process.exe", executable: "C:/OSGeo4W/apps/qgis-ltr/bin/qgis_process.exe", root: "C:/OSGeo4W", prefix: "C:/OSGeo4W/apps/qgis-ltr", version: "3.44.17-Solothurn", binaries: { qgis: { qgis_process: "C:/OSGeo4W/apps/qgis-ltr/bin/qgis_process.exe" } }, env: {}, libraries: ["qgis"], covers: ["qgis"], checked: ["C:/OSGeo4W"], error: null, checkedAt: "2026-01-02T00:00:00.000Z" },
			docker: { id: "docker", kind: "container", label: "Docker CLI", found: false, source: "missing", path: null, executable: null, root: null, workdir: null, version: null, libraries: [], covers: ["postgis", "geoserver", "geoserver-cloud", "geonode", "opendronemap"], checked: [], error: null, checkedAt: "2026-01-02T00:00:00.000Z" }
		},
		tools: {
			missingium: { found: false, source: "missing", root: null, binaries: {}, checked: ["a", "b"], error: "not found" },
			gdal: { runtime: "osgeo4w", found: true, source: "path", root: "C:/OSGeo4W", binaries: { gdalinfo: { path: "C:/OSGeo4W/bin/gdalinfo.exe", version: "3.13.4" } }, env: { GDAL_DATA: "C:/OSGeo4W/share/gdal" }, checked: ["config"] },
			qgis: { runtime: "qgis-ltr", found: true, source: "known-dir", root: "C:/OSGeo4W", binaries: { qgis_process: { path: "C:/OSGeo4W/apps/qgis-ltr/bin/qgis_process.exe", version: "3.44.17-Solothurn" } }, env: {}, checked: [] },
			geoserver: { runtime: "docker", found: false, source: "missing", root: null, binaries: {}, images: { "docker.osgeo.org/geoserver": { present: false, id: null }, geoserver: { present: false, id: null } }, env: {}, checked: [], error: null }
		}
	};
	const config = normalizeConfig({ runtimes: { osgeo4w: "C:/OSGeo4W" }, tools: { gdal: { root: "C:/OSGeo4W" } }, prefer: ["gdal"], discovery: { auto: true, extraPaths: ["C:/extra"], probeTimeoutMs: 1000, cacheTtlMs: 5000 }, remember: { enabled: false } });
	const prefsDoc = { schemaVersion: 2, tools: { gdal: { root: "C:/OSGeo4W" } }, runtimes: { python: { path: "C:/Python/python.exe" }, "qgis-ltr": { path: "C:/QGIS-LTR" } }, updatedAt: "2026-01-01T00:00:00.000Z", source: "confirmed" };
	const runtime = {
		config,
		configError: null,
		visibleSkills: ["gdal", "qgis"],
		discovery: {
			discover(request) { if (request && request.refresh === true) refreshed += 1; return { snapshot, cached: !(request && request.refresh === true), cachedAt: snapshot.checkedAt, ttlMs: 5000 }; },
			invalidate() { invalidated += 1; }
		},
		prefs: {
			file: undefined,
			read: () => prefsDoc,
				clear() { prefsDoc.tools = {}; prefsDoc.runtimes = {}; return { persisted: true, error: null }; },
				saveTools(tools) { prefsDoc.tools = { ...tools }; return { persisted: true, error: null }; },
				saveRuntimes(runtimes) { prefsDoc.runtimes = { ...runtimes }; return { persisted: true, error: null }; }
		},
		...overrides
	};
	return { runtime, snapshot, counts: () => ({ refreshed, invalidated }), prefsDoc };
}

/** Build a working editor stub capturing the edit callback. */
function makeEditor() {
	const calls = [];
	const editor = {
		async edit(entry, change) {
			calls.push({ entry, next: change({ scenario: "web", tools: { gdal: { root: "C:/OSGeo4W" } } }, { inherited: true }) });
		}
	};
	return { editor, entry: { id: "opengis-skill" }, calls };
}

/** Run one handler request through fake Node req/res objects. */
async function call(handler, method, url, body, options = {}) {
	const chunks = [];
	if (body !== undefined) {
		const text = typeof body === "string" ? body : JSON.stringify(body);
		chunks.push(Buffer.from(text, "utf8"));
	}
	const req = {
		method,
		url,
		async *[Symbol.asyncIterator]() {
			for (const chunk of chunks) yield chunk;
		}
	};
	const res = {
		status: 0,
		headers: {},
		body: "",
		writeHead(status, headers) { this.status = status; this.headers = headers ?? {}; },
		end(text) { this.body = text ?? ""; }
	};
	await handler(req, res);
	return { status: res.status, headers: res.headers, json: res.body ? JSON.parse(res.body) : null };
}

test("buildPanelState reports the project's settings snapshot without writing", (t) => {
	assert.equal(PANEL_PACKAGE_NAME, "@dsh-gis/dsh-opengis-skill");
	assert.equal(ROUTE_PREFIX, "/opengis-skill");
	const dir = mkdtempSync(join(tmpdir(), "opengis-panel-"));
	try {
		const { runtime } = makeRuntime();
		const skills = [{ name: "gdal" }, { name: "qgis" }, { name: "postgis" }];
		const rawConfig = { scenario: "web", groups: ["data", 7], skills: ["gdal", null], exclude: "not-an-array", unknownField: true };
		const state = buildPanelState({ runtime, rawConfig, skills, version: "9.9.9" });
		assert.equal(state.ok, true);
		assert.equal(state.plugin.name, PANEL_PACKAGE_NAME);
		assert.equal(state.plugin.version, "9.9.9");
		assert.equal(state.plugin.routePrefix, ROUTE_PREFIX);
		assert.deepEqual(state.catalog, { scenario: "web", groups: ["data"], skills: ["gdal"], exclude: [], total: 3, visible: 2 });
		assert.equal(state.options.groups.length > 0, true);
		assert.equal(state.options.scenarios.includes("web"), true);
		assert.equal(state.options.groupDescriptions.web.length > 0, true);
		assert.equal(state.options.libraries.some((entry) => entry.id === "docker"), true);
		assert.deepEqual(state.options.skills, ["gdal", "qgis", "postgis"]);
		assert.equal(state.options.runtimes.length, 11);
		assert.equal(state.options.runtimes.some((entry) => entry.id === "qgis-ltr" && entry.skills === 3), true);
		assert.equal(state.options.categories.some((entry) => entry.id === "qgis"), true);
		assert.deepEqual(state.config.runtimes, { osgeo4w: { path: "C:/OSGeo4W" } });
		assert.deepEqual(state.config.tools, { gdal: { root: "C:/OSGeo4W" } });
		assert.deepEqual(state.config.prefer, ["gdal"]);
		assert.equal(state.config.remember.enabled, false);
		assert.equal(state.config.error, null);
		assert.equal(state.discovery.checkedAt, "2026-01-02T00:00:00.000Z");
		assert.equal(state.discovery.auto, true);
		assert.deepEqual(state.discovery.extraPaths, ["C:/extra"]);
		assert.equal(state.discovery.available, 2);
		assert.equal(state.discovery.runtimesAvailable, 3);
		assert.deepEqual(state.discovery.sources, { missing: 2, path: 1, "known-dir": 1 });
		assert.equal(state.discovery.runtimeSources.config, 1);
		assert.equal(state.discovery.runtimeSources["known-dir"] >= 1, true);
		assert.equal(Object.values(state.discovery.runtimeSources).reduce((sum, value) => sum + value, 0), state.runtimes.length);
		assert.equal(state.tools[0].id, "gdal", "found tools sort before missing ones");
		assert.equal(state.tools[0].label, "GDAL/OGR");
		assert.equal(state.tools[0].runtime, "osgeo4w");
		assert.equal(state.tools[0].skills, 2);
		assert.deepEqual(state.tools[0].binaries.gdalinfo, { path: "C:/OSGeo4W/bin/gdalinfo.exe", version: "3.13.4" });
		assert.equal(state.tools[1].id, "qgis");
		assert.equal(state.tools[1].runtime, "qgis-ltr");
		assert.equal(state.tools[2].id, "geoserver");
		assert.equal(state.tools[2].runtime, "docker");
		assert.equal(state.tools[3].id, "missingium");
		assert.deepEqual(state.tools[3].checked, ["a", "b"]);
		// Runtimes: snapshot rows keep panel order and carry detection details.
		assert.deepEqual(state.runtimes.map((entry) => entry.id), ["python", "java", "dotnet", "docker", "node", "osgeo4w", "qgis", "qgis-ltr", "whitebox", "duckdb", "opengis-daf"]);
		const osgeo = state.runtimes.find((entry) => entry.id === "osgeo4w");
		assert.equal(osgeo.found, true);
		assert.equal(osgeo.source, "config");
		assert.equal(osgeo.path, "C:/OSGeo4W");
		assert.equal(osgeo.skills, 8);
		assert.deepEqual(osgeo.configured, { path: "C:/OSGeo4W" });
		const ltr = state.runtimes.find((entry) => entry.id === "qgis-ltr");
		assert.equal(ltr.found, true);
		assert.equal(ltr.version, "3.44.17-Solothurn");
		assert.equal(ltr.prefix, "C:/OSGeo4W/apps/qgis-ltr");
		assert.equal(ltr.skills, 3);
		assert.deepEqual(ltr.libraries, ["qgis"]);
		// Runtimes without a snapshot record are synthesized from the tools/config.
		const python = state.runtimes.find((entry) => entry.id === "python");
		assert.equal(python.found, false);
		assert.equal(python.source, "missing");
		assert.equal(python.skills, 5);
		const node = state.runtimes.find((entry) => entry.id === "node");
		assert.equal(node.skills, 8);
		assert.equal(node.libraries.length, 8);
		// Categories group runtimes and libraries; every category is present.
		assert.deepEqual(state.categories.map((entry) => entry.id), ["index", "java", "dotnet", "python", "node", "bundle", "qgis", "standalone", "service"]);
		const qgisCategory = state.categories.find((entry) => entry.id === "qgis");
		assert.deepEqual(qgisCategory.runtimes.map((entry) => entry.id), ["qgis", "qgis-ltr"]);
		assert.deepEqual(qgisCategory.libraries.map((entry) => entry.id), ["qgis"]);
		assert.equal(qgisCategory.found, true);
		assert.equal(qgisCategory.skills, 6, "two QGIS runtime lines each reporting 3 skills plus the qgis library row");
		const bundleCategory = state.categories.find((entry) => entry.id === "bundle");
		assert.deepEqual(bundleCategory.runtimes.map((entry) => entry.id), ["osgeo4w"]);
		assert.deepEqual(bundleCategory.libraries.map((entry) => entry.id), ["gdal"], "unknown library ids are not part of any runtime category");
		const indexCategory = state.categories.find((entry) => entry.id === "index");
		assert.equal(indexCategory.found, false);
		assert.equal(indexCategory.skills, 1);
		assert.equal(indexCategory.runtimes.length, 0);
		const serviceCategory = state.categories.find((entry) => entry.id === "service");
		assert.deepEqual(serviceCategory.runtimes.map((entry) => entry.id), ["docker"]);
		assert.deepEqual(serviceCategory.libraries.map((entry) => entry.id), ["geoserver"]);
		// Services & images: Docker plus one row per service skill, status only.
		assert.equal(state.services.docker.id, "docker");
		assert.equal(state.services.docker.found, false);
		const geoserverService = state.services.services.find((entry) => entry.skill === "geoserver");
		assert.deepEqual(geoserverService.images.map((entry) => entry.image), ["docker.osgeo.org/geoserver", "geoserver"]);
		assert.equal(geoserverService.images.every((entry) => entry.present === false), true);
		assert.deepEqual(geoserverService.shared, ["geoserver", "geoserver-rest-api"]);
		assert.equal(geoserverService.found, false);
		assert.equal(state.services.services.some((entry) => entry.skill === "geoserver-rest-api" && entry.library === "geoserver"), true);
		assert.equal(state.services.services.length, 7, "one row per service skill (geoserver-rest-api shares the geoserver library)");
		assert.equal(state.preferences.count, 3);
		assert.equal(state.preferences.runtimeCount, 2);
		assert.equal(state.preferences.toolCount, 1);
		assert.deepEqual(state.preferences.runtimes, { python: { path: "C:/Python/python.exe" }, "qgis-ltr": { path: "C:/QGIS-LTR" } });
		assert.equal(state.preferences.exists, false);
		assert.equal(state.editable.config, false);
		assert.equal(state.editable.preferences, true);
		assert.match(state.editable.reason, /configEditor/u);
		// resolveVersion reads package.json when no explicit override is given.
		const packageVersion = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
		assert.equal(buildPanelState({ runtime, rawConfig: {}, skills: [] }).plugin.version, packageVersion);
		assert.equal(buildPanelState({ runtime, rawConfig: {}, skills: [], version: "   " }).plugin.version, packageVersion);
		assert.equal(buildPanelState({ runtime, rawConfig: {}, skills: [], version: " 7.8.9 " }).plugin.version, "7.8.9");
		// Missing runtime is rejected with the coded error.
		try {
			buildPanelState({ runtime: [] });
			assert.fail("must throw");
		} catch (error) {
			assert.equal(error.status, 500);
			assert.equal(error.code, "RUNTIME_UNAVAILABLE");
		}
		// A getConfigEditor that returns a non-record falls back to static options, and a throwing one is ignored.
		const fallbackEditor = makeEditor();
		const baseOptions = { runtime, rawConfig: {}, skills: [], editor: fallbackEditor.editor, entry: fallbackEditor.entry };
		assert.equal(buildPanelState({ ...baseOptions, getConfigEditor: () => null }).editable.config, true);
		assert.equal(buildPanelState({ ...baseOptions, getConfigEditor: () => null, editor: undefined }).editable.config, false);
		assert.equal(buildPanelState({ ...baseOptions, getConfigEditor: () => { throw new Error("boom"); } }).editable.config, true);
		// A runtime whose discovery lacks discover() falls back to an empty tool list.
	const noDiscovery = buildPanelState({ runtime: makeRuntime({ discovery: {} }).runtime, rawConfig: {}, skills: [] });
	assert.deepEqual(noDiscovery.tools, []);
	assert.equal(noDiscovery.discovery.available, 0);
	assert.equal(noDiscovery.runtimes.length, 11);
	assert.equal(noDiscovery.runtimes.every((entry) => entry.found === false), true);
	assert.equal(noDiscovery.runtimes.find((entry) => entry.id === "osgeo4w").source, "config", "a configured runtime path is still reported without a snapshot row");
	assert.equal(noDiscovery.runtimes.find((entry) => entry.id === "python").source, "missing");
	assert.equal(noDiscovery.discovery.runtimesAvailable, 0);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("buildPanelState reads preferences read-only and tolerates partial runtime shapes", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "opengis-panel-prefs-"));
	try {
		const missing = join(dir, "preferences.json");
		const { runtime } = makeRuntime();
		runtime.prefs.file = missing;
		const absent = buildPanelState({ runtime, rawConfig: undefined, skills: undefined });
		assert.equal(absent.preferences.exists, false);
		assert.equal(absent.preferences.count, 0);
		assert.equal(absent.catalog.scenario, null);
		assert.deepEqual(absent.catalog.groups, []);
		assert.equal(absent.options.skills.length, 0);
		assert.equal(absent.plugin.version.length > 0, true);
		// A malformed preferences file is reported, not rewritten.
		writeFileSync(missing, "{ broken", "utf8");
		const corrupt = buildPanelState({ runtime, rawConfig: null, skills: "nope" });
		assert.equal(corrupt.preferences.exists, true);
		assert.match(corrupt.preferences.error, /corrupt/u);
		// Valid file with one remembered library.
			writeFileSync(missing, JSON.stringify({ schemaVersion: 2, tools: { gdal: { root: "C:/GIS" } }, runtimes: { python: { path: "C:/Python" } }, updatedAt: "2026-01-01T00:00:00.000Z" }), "utf8");
			const present = buildPanelState({ runtime, rawConfig: {}, skills: [] });
			assert.equal(present.preferences.exists, true);
			assert.equal(present.preferences.count, 2);
			assert.equal(present.preferences.runtimeCount, 1);
			assert.deepEqual(present.preferences.tools, { gdal: { root: "C:/GIS" } });
			assert.deepEqual(present.preferences.runtimes, { python: { path: "C:/Python" } });
			// A v1 document is unsupported now and reported without being rewritten.
			writeFileSync(missing, JSON.stringify({ schemaVersion: 1, tools: { gdal: { root: "C:/GIS" } } }), "utf8");
			assert.match(buildPanelState({ runtime, rawConfig: {}, skills: [] }).preferences.error, /unsupported shape/u);
			// A runtime with no preferences store still produces a snapshot.
			const bare = makeRuntime({ prefs: undefined, discovery: undefined });
			const state = buildPanelState({ runtime: bare.runtime, rawConfig: {}, skills: [] });
			assert.equal(state.preferences.file, null);
			assert.equal(state.preferences.count, 0);
			assert.deepEqual(state.preferences.runtimes, {});
			assert.equal(state.tools.length, 0);
			assert.equal(state.categories.length, 9);
			assert.equal(state.runtimes.length, 11);
			assert.equal(state.services.docker.id, "docker");
			assert.equal(state.services.docker.found, false);
			assert.equal(state.discovery.checkedAt, null);
		assert.equal(state.editable.preferences, false);
		// A config error and empty config shapes are surfaced.
		const broken = makeRuntime({ configError: "bad config", config: {} });
		const brokenState = buildPanelState({ runtime: broken.runtime, rawConfig: {}, skills: [] });
		assert.equal(brokenState.config.error, "bad config");
			assert.deepEqual(brokenState.config.prefer, []);
			assert.deepEqual(brokenState.config.runtimes, {});
		assert.deepEqual(brokenState.config.remember, { enabled: true });
		assert.deepEqual(brokenState.config.discovery, {});
		assert.equal(brokenState.editable.config, false);
		// Non-object runtime is rejected.
		assert.throws(() => buildPanelState({ runtime: null }), /运行时不可用/u);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("buildPanelState resolves the editor lazily or statically and exposes the editable flag", () => {
	const { runtime } = makeRuntime();
	let editor = makeEditor();
	let mode = "dynamic";
	const options = {
		runtime,
		rawConfig: {},
		skills: [{ name: "gdal" }],
		version: "1.2.3",
		getConfigEditor() {
			if (mode === "throw") throw new Error("gone");
			if (mode === "partial") return "not-an-object";
			return editor;
		}
	};
	assert.equal(buildPanelState(options).editable.config, true);
	assert.equal(buildPanelState(options).editable.reason, null);
	mode = "throw";
	assert.equal(buildPanelState(options).editable.config, false);
	mode = "partial";
	assert.equal(buildPanelState(options).editable.config, false);
	// Static editor/entry pair is honoured too.
	const staticState = buildPanelState({ runtime, rawConfig: {}, skills: [], editor: editor.editor, entry: editor.entry });
	assert.equal(staticState.editable.config, true);
	// An editor without edit() is not editable.
	const noEdit = buildPanelState({ runtime, rawConfig: {}, skills: [], editor: {}, entry: editor.entry });
	assert.equal(noEdit.editable.config, false);
	// A missing entry is not editable.
	const noEntry = buildPanelState({ runtime, rawConfig: {}, skills: [], editor: editor.editor });
	assert.equal(noEntry.editable.config, false);
});

test("GET state returns JSON with no-store headers and rejects other methods and paths", async () => {
	const { runtime } = makeRuntime();
	const editor = makeEditor();
	const handler = createPanelHandler({ runtime, rawConfig: { scenario: "web" }, skills: [{ name: "gdal" }], editor: editor.editor, entry: editor.entry, version: "0.8.0" });
	const root = await call(handler, "GET", "/opengis-skill");
	assert.equal(root.status, 200);
	assert.equal(root.headers["content-type"], "application/json; charset=utf-8");
	assert.equal(root.headers["cache-control"], "no-store");
	assert.equal(root.json.ok, true);
	assert.equal(root.json.plugin.version, "0.8.0");
	assert.equal(root.json.editable.config, true);
	const state = await call(handler, "GET", "/opengis-skill/state");
	assert.equal(state.status, 200);
	assert.equal(state.json.catalog.scenario, "web");
	const trailing = await call(handler, "GET", "/opengis-skill/state/");
	assert.equal(trailing.status, 200);
	const wrongMethod = await call(handler, "POST", "/opengis-skill/state", {});
	assert.equal(wrongMethod.status, 405);
	assert.equal(wrongMethod.json.error.code, "METHOD_NOT_ALLOWED");
	const notFound = await call(handler, "GET", "/other/path");
	assert.equal(notFound.status, 404);
	assert.equal(notFound.json.error.code, "NOT_FOUND");
	const unknown = await call(handler, "GET", "/opengis-skill/nope");
	assert.equal(unknown.status, 404);
	const badUrl = await call(handler, "GET", "http://[::bad");
	assert.equal(badUrl.status, 404);
});

test("POST refresh invalidates the discovery cache and re-probes", async () => {
	const { runtime, counts } = makeRuntime();
	const handler = createPanelHandler({ runtime, rawConfig: {}, skills: [{ name: "gdal" }] });
	const result = await call(handler, "POST", "/opengis-skill/refresh", {});
	assert.equal(result.status, 200);
	assert.equal(result.json.ok, true);
	assert.equal(counts().invalidated, 1);
	assert.equal(counts().refreshed, 1);
	const wrongMethod = await call(handler, "GET", "/opengis-skill/refresh");
	assert.equal(wrongMethod.status, 405);
	assert.equal(wrongMethod.json.error.code, "METHOD_NOT_ALLOWED");
	// A body-less refresh request is accepted too.
	const res = {
		status: 0,
		headers: {},
		body: "",
		writeHead(status, headers) { this.status = status; this.headers = headers ?? {}; },
		end(text) { this.body = text ?? ""; }
	};
	await handler({ method: "POST", url: "/opengis-skill/refresh" }, res);
	assert.equal(res.status, 200);
	// A runtime unavailable at request time yields a structured 500.
	const later = createPanelHandler({ getRuntime: () => undefined, rawConfig: {}, skills: [] });
	const missing = await call(later, "GET", "/opengis-skill/state");
	assert.equal(missing.status, 500);
	assert.equal(missing.json.error.code, "RUNTIME_UNAVAILABLE");
	const missingRefresh = await call(later, "POST", "/opengis-skill/refresh", {});
	assert.equal(missingRefresh.status, 500);
});

test("POST config saves whitelisted fields through configEditor and validates the result", async () => {
	const { runtime } = makeRuntime();
	const editor = makeEditor();
	const handler = createPanelHandler({ runtime, rawConfig: {}, skills: [{ name: "gdal" }], editor: editor.editor, entry: editor.entry });
	const response = await call(handler, "POST", "/opengis-skill/config", { patch: { scenario: "web", groups: ["data"], tools: { qgis: { root: "C:/QGIS", env: { QT_QPA_PLATFORM: "offscreen" } } } } });
	assert.equal(response.status, 200);
	assert.deepEqual(response.json, { ok: true, saved: true, reloading: true });
	assert.equal(editor.calls.length, 1);
	assert.equal(editor.calls[0].entry, editor.entry);
	assert.equal(editor.calls[0].next.scenario, "web");
	assert.deepEqual(editor.calls[0].next.groups, ["data"]);
	assert.deepEqual(editor.calls[0].next.tools, { qgis: { root: "C:/QGIS", env: { QT_QPA_PLATFORM: "offscreen" } } });
	assert.equal(editor.calls[0].next.tools.qgis.root, "C:/QGIS", "the patch carries the full tools map from the panel");
	// Runtime entries save through the same whitelist, with aliases validated by normalizeConfig.
	const runtimeSaved = await call(handler, "POST", "/opengis-skill/config", { patch: { runtimes: { python: "C:/Python/python.exe", "qgis-lts": "C:/QGIS-LTR", java: { path: "C:/JDK", env: { JAVA_HOME: "C:/JDK" } } } } });
	assert.equal(runtimeSaved.status, 200);
	// Raw runtime entries are preserved in the profile patch (the host validator normalizes aliases on load).
	assert.deepEqual(editor.calls[1].next.runtimes, { python: "C:/Python/python.exe", "qgis-lts": "C:/QGIS-LTR", java: { path: "C:/JDK", env: { JAVA_HOME: "C:/JDK" } } }, "runtime entries are preserved for the host validator");
	// An empty runtime/tool entry is dropped; an all-empty map removes the field.
	const cleared = await call(handler, "POST", "/opengis-skill/config", { patch: { runtimes: { python: {}, java: { path: "C:/JDK" } }, tools: { gdal: {} } } });
	assert.equal(cleared.status, 200);
	assert.deepEqual(editor.calls[2].next.runtimes, { java: { path: "C:/JDK" } }, "clearing a runtime removes that key from the patched runtimes map (other current profile entries stay in base)");
	assert.equal(Object.hasOwn(editor.calls[2].next, "tools"), false);
	// An all-empty runtime map is dropped from the profile config entirely.
	const onlyEmpty = makeRuntime();
	const emptyEditor = makeEditor();
	const emptyHandler = createPanelHandler({ runtime: onlyEmpty.runtime, rawConfig: {}, skills: [], editor: emptyEditor.editor, entry: emptyEditor.entry });
	const dropped = await call(emptyHandler, "POST", "/opengis-skill/config", { patch: { runtimes: { python: {} }, tools: null } });
	assert.equal(dropped.status, 200);
	assert.equal(Object.hasOwn(emptyEditor.calls[0].next, "runtimes"), false);
	assert.equal(Object.hasOwn(emptyEditor.calls[0].next, "tools"), false);
	// A null value deletes the raw field (restoring defaults).
	await call(handler, "POST", "/opengis-skill/config", { patch: { scenario: null, tools: null } });
	assert.equal(editor.calls.length, 4);
	assert.equal(Object.hasOwn(editor.calls[3].next, "scenario"), false);
	assert.equal(Object.hasOwn(editor.calls[3].next, "tools"), false);
	assert.equal(Object.hasOwn(editor.calls[3].next, "groups"), false, "null deletes only the named fields");
	// Empty body and invalid JSON.
	const empty = await call(handler, "POST", "/opengis-skill/config", {});
	assert.equal(empty.status, 400);
	assert.equal(empty.json.error.code, "BAD_REQUEST");
	const badJson = await call(handler, "POST", "/opengis-skill/config", "{ nope");
	assert.equal(badJson.status, 400);
	assert.equal(badJson.json.error.code, "BAD_JSON");
	const arrayBody = await call(handler, "POST", "/opengis-skill/config", [1, 2]);
	assert.equal(arrayBody.status, 400);
	assert.equal(arrayBody.json.error.code, "BAD_REQUEST");
	const nonObjectPatch = await call(handler, "POST", "/opengis-skill/config", { patch: "x" });
	assert.equal(nonObjectPatch.status, 400);
	assert.equal(nonObjectPatch.json.error.code, "BAD_REQUEST");
	const emptyPatch = await call(handler, "POST", "/opengis-skill/config", { patch: {} });
	assert.equal(emptyPatch.status, 400);
	assert.equal(emptyPatch.json.error.code, "EMPTY_PATCH");
	const unknownField = await call(handler, "POST", "/opengis-skill/config", { patch: { evil: true } });
	assert.equal(unknownField.status, 400);
	assert.equal(unknownField.json.error.code, "UNKNOWN_CONFIG_FIELD");
	const rejectedEnv = await call(handler, "POST", "/opengis-skill/config", { patch: { tools: { gdal: { env: { MY_API_TOKEN: "secret-value" } } } } });
	assert.equal(rejectedEnv.status, 400);
	assert.equal(rejectedEnv.json.error.code, "ENV_REJECTED");
	assert.match(rejectedEnv.json.error.message, /MY_API_TOKEN/u);
	const rejectedRuntimeEnv = await call(handler, "POST", "/opengis-skill/config", { patch: { runtimes: { python: { path: "C:/Python", env: { MY_API_TOKEN: "secret-value" } } } } });
	assert.equal(rejectedRuntimeEnv.status, 400);
	assert.equal(rejectedRuntimeEnv.json.error.code, "ENV_REJECTED");
	assert.match(rejectedRuntimeEnv.json.error.message, /运行时 python/u);
	const rejectedRuntimeEnvString = await call(handler, "POST", "/opengis-skill/config", { patch: { runtimes: { java: { env: { GITHUB_TOKEN: "x" } } } } });
	assert.equal(rejectedRuntimeEnvString.status, 400);
	assert.match(rejectedRuntimeEnvString.json.error.message, /GITHUB_TOKEN/u);
	// Runtime validation errors surface as CONFIG_REJECTED.
	const unknownRuntime = await call(handler, "POST", "/opengis-skill/config", { patch: { runtimes: { nope: "C:/x" } } });
	assert.equal(unknownRuntime.status, 400);
	assert.equal(unknownRuntime.json.error.code, "CONFIG_REJECTED");
	assert.match(unknownRuntime.json.error.message, /unknown runtime "nope"/u);
	const badRuntimeShape = await call(handler, "POST", "/opengis-skill/config", { patch: { runtimes: "C:/x" } });
	assert.equal(badRuntimeShape.status, 400);
	assert.equal(badRuntimeShape.json.error.code, "CONFIG_REJECTED");
	const badValue = await call(handler, "POST", "/opengis-skill/config", { patch: { tools: { gdal: { root: "C:/x" }, bogus: { root: "C:/x" } } } });
	assert.equal(badValue.status, 400);
	assert.equal(badValue.json.error.code, "CONFIG_REJECTED");
	assert.match(badValue.json.error.message, /unknown tool/u);
	assert.equal(editor.calls.length, 4, "rejected patches never reach configEditor.edit");
	// Missing editor.
	const noEditor = createPanelHandler({ runtime, rawConfig: {}, skills: [] });
	const unavailable = await call(noEditor, "POST", "/opengis-skill/config", { patch: { scenario: "all" } });
	assert.equal(unavailable.status, 400);
	assert.equal(unavailable.json.error.code, "CONFIG_UNAVAILABLE");
	// Method check.
	const wrongMethod = await call(handler, "GET", "/opengis-skill/config");
	assert.equal(wrongMethod.status, 405);
});

test("POST config surfaces a configEditor rejection as a structured error", async () => {
	const { runtime } = makeRuntime();
	const failing = { async edit() { throw Object.assign(new Error("overridden by home patch"), { status: 409, code: "OVERRIDDEN" }); } };
	const handler = createPanelHandler({ runtime, rawConfig: {}, skills: [], editor: failing, entry: { id: "opengis-skill" } });
	const result = await call(handler, "POST", "/opengis-skill/config", { patch: { prefer: ["gdal"] } });
	assert.equal(result.status, 409);
	assert.equal(result.json.error.code, "OVERRIDDEN");
	assert.match(result.json.error.message, /overridden/u);
	const plainFailing = { async edit() { throw new Error("plain failure"); } };
	const handler2 = createPanelHandler({ runtime, rawConfig: {}, skills: [], editor: plainFailing, entry: { id: "opengis-skill" } });
	const result2 = await call(handler2, "POST", "/opengis-skill/config", { patch: { prefer: ["gdal"] } });
	assert.equal(result2.status, 500);
	assert.equal(result2.json.error.code, "INTERNAL_ERROR");
	assert.match(result2.json.error.message, /plain failure/u);
	const stringThrow = { async edit() { throw "string failure"; } };
	const handler3 = createPanelHandler({ runtime, rawConfig: {}, skills: [], editor: stringThrow, entry: { id: "opengis-skill" } });
	const result3 = await call(handler3, "POST", "/opengis-skill/config", { patch: { prefer: ["gdal"] } });
	assert.equal(result3.status, 500);
	assert.match(result3.json.error.message, /string failure/u);
});

test("POST config rejects oversized bodies before parsing", async () => {
	const { runtime } = makeRuntime();
	const handler = createPanelHandler({ runtime, rawConfig: {}, skills: [] });
	const big = JSON.stringify({ patch: { scenario: "x".repeat(300 * 1024) } });
	const result = await call(handler, "POST", "/opengis-skill/config", big);
	assert.equal(result.status, 413);
	assert.equal(result.json.error.code, "BODY_TOO_LARGE");
	// Exactly at the 256 KiB boundary is accepted; one byte/block past it is not.
	const boundary = 256 * 1024;
	const exact = "{\"patch\":{\"scenario\":\"web\"}";
	const padding = " ".repeat(boundary - Buffer.byteLength(exact) - 1) + "}";
	const exactBody = exact + padding;
	assert.equal(Buffer.byteLength(exactBody), boundary);
	const accepted = await call(handler, "POST", "/opengis-skill/config", exactBody);
	assert.equal(accepted.status, 400, "the boundary body parses and fails later on the missing editor, not on size");
	assert.equal(accepted.json.error.code, "CONFIG_UNAVAILABLE");
	const over = exact + " ".repeat(boundary - Buffer.byteLength(exact) - 1 + 64) + "}";
	assert.equal(Buffer.byteLength(over), boundary + 64);
	const rejected = await call(handler, "POST", "/opengis-skill/config", over);
	assert.equal(rejected.status, 413);
	assert.equal(rejected.json.error.code, "BODY_TOO_LARGE");
	// The exact boundary-1 body still parses (it lacks a closing brace, so JSON parsing reports BAD_JSON rather than BODY_TOO_LARGE).
	const justUnder = exactBody.slice(0, -1);
	assert.equal(Buffer.byteLength(justUnder), boundary - 1);
	const underResult = await call(handler, "POST", "/opengis-skill/config", justUnder);
	assert.equal(underResult.status, 400);
	assert.equal(underResult.json.error.code, "BAD_JSON");
	// One more byte is over the limit.
	const justOver = exactBody + " ";
	assert.equal(Buffer.byteLength(justOver), boundary + 1);
	const overResult = await call(handler, "POST", "/opengis-skill/config", justOver);
	assert.equal(overResult.status, 413);
	assert.equal(overResult.json.error.code, "BODY_TOO_LARGE");
});

test("POST preferences removes one remembered library, clears all, and reports errors", async () => {
	const { runtime, counts } = makeRuntime();
	const handler = createPanelHandler({ runtime, rawConfig: {}, skills: [{ name: "gdal" }] });
	// Removing a runtime preference by runtime id or alias.
	const removedRuntime = await call(handler, "POST", "/opengis-skill/preferences", { action: "remove", runtime: "python" });
	assert.equal(removedRuntime.status, 200);
	assert.equal(removedRuntime.json.removed, "runtime");
	assert.equal(removedRuntime.json.id, "python");
	assert.equal(removedRuntime.json.state.preferences.runtimeCount, 1);
	assert.equal(removedRuntime.json.state.preferences.count, 2);
	// An alias in the library field also resolves to the runtime when no per-library override exists.
	const removedAlias = await call(handler, "POST", "/opengis-skill/preferences", { action: "remove", library: "qgis-lts" });
	assert.equal(removedAlias.status, 200);
	assert.equal(removedAlias.json.removed, "runtime");
	assert.equal(removedAlias.json.id, "qgis-ltr");
	assert.equal(removedAlias.json.state.preferences.runtimeCount, 0);
	// A missing runtime is a 404, an unknown runtime name is a 400.
	const missingRuntime = await call(handler, "POST", "/opengis-skill/preferences", { action: "remove", runtime: "python" });
	assert.equal(missingRuntime.status, 404);
	assert.equal(missingRuntime.json.error.code, "PREFERENCE_NOT_FOUND");
	const unknownRuntime = await call(handler, "POST", "/opengis-skill/preferences", { action: "remove", runtime: "nope" });
	assert.equal(unknownRuntime.status, 400);
	assert.equal(unknownRuntime.json.error.code, "BAD_REQUEST");
	const removed = await call(handler, "POST", "/opengis-skill/preferences", { action: "remove", library: "gdal" });
	assert.equal(removed.status, 200);
	assert.equal(removed.json.ok, true);
	assert.equal(removed.json.persisted, true);
	assert.equal(removed.json.removed, "tool");
	assert.equal(removed.json.id, "gdal");
	assert.equal(removed.json.state.preferences.count, 0);
	assert.equal(counts().invalidated, 3);
	assert.equal(removed.json.warning, undefined);
	// Removing again is a 404.
	const missing = await call(handler, "POST", "/opengis-skill/preferences", { action: "remove", library: "gdal" });
	assert.equal(missing.status, 404);
	assert.equal(missing.json.error.code, "PREFERENCE_NOT_FOUND");
	// A library alias that names a runtime with no remembered entry reports 400 when it is not a known library/tool.
	const aliasRuntime = await call(handler, "POST", "/opengis-skill/preferences", { action: "remove", library: "osgeo4w" });
	assert.equal(aliasRuntime.status, 404, "osgeo4w aliases the gdal library, which is no longer remembered");
	assert.equal((await call(handler, "POST", "/opengis-skill/preferences", { action: "remove", library: "docker" })).status, 404);
	// A missing or unknown library is a 400.
	const noLibrary = await call(handler, "POST", "/opengis-skill/preferences", { action: "remove" });
	assert.equal(noLibrary.status, 400);
	assert.equal(noLibrary.json.error.code, "BAD_REQUEST");
	const unknownLibrary = await call(handler, "POST", "/opengis-skill/preferences", { action: "remove", library: "not-a-library" });
	assert.equal(unknownLibrary.status, 404);
	// A remembered per-library override wins over a runtime alias of the same name; empty runtime maps are saved too.
	const dockerOnly = makeRuntime({ prefs: undefined });
	const docs = { schemaVersion: 2, tools: { docker: { root: "C:/Docker" } }, runtimes: { java: { path: "C:/JDK" } } };
	const fakePrefs = {
		file: undefined,
		read: () => docs,
		clear() { docs.tools = {}; docs.runtimes = {}; return { persisted: true, error: null }; },
		saveTools(tools) { docs.tools = { ...tools }; return { persisted: true, error: null }; },
		saveRuntimes(runtimes) { docs.runtimes = { ...runtimes }; return { persisted: true, error: null }; }
	};
	dockerOnly.runtime.prefs = fakePrefs;
	const dockerHandler = createPanelHandler({ runtime: dockerOnly.runtime, rawConfig: {}, skills: [] });
	const removedDocker = await call(dockerHandler, "POST", "/opengis-skill/preferences", { action: "remove", library: "docker" });
	assert.equal(removedDocker.status, 200);
	assert.equal(removedDocker.json.removed, "tool");
	assert.deepEqual(docs.tools, {});
	assert.deepEqual(docs.runtimes, { java: { path: "C:/JDK" } });
	const removedJava = await call(dockerHandler, "POST", "/opengis-skill/preferences", { action: "remove", runtime: "jdk" });
	assert.equal(removedJava.status, 200);
	assert.deepEqual(docs.tools, {});
	assert.deepEqual(docs.runtimes, {});
	// An empty runtime name is rejected as a bad request.
	const emptyRuntime = await call(dockerHandler, "POST", "/opengis-skill/preferences", { action: "remove", runtime: "   ", library: "" });
	assert.equal(emptyRuntime.status, 400);
	// Clear succeeds and reports persistence warnings.
	const warnings = makeRuntime();
	warnings.runtime.prefs.clear = () => ({ persisted: false, error: "EACCES" });
	const warnHandler = createPanelHandler({ runtime: warnings.runtime, rawConfig: {}, skills: [] });
	const warned = await call(warnHandler, "POST", "/opengis-skill/preferences", { action: "clear" });
	assert.equal(warned.status, 200);
	assert.equal(warned.json.persisted, false);
	assert.equal(warned.json.warning, "EACCES");
	// Unknown action, non-object body and missing store.
	const badAction = await call(handler, "POST", "/opengis-skill/preferences", { action: "nope" });
	assert.equal(badAction.status, 400);
	const arrayBody = await call(handler, "POST", "/opengis-skill/preferences", [1]);
	assert.equal(arrayBody.status, 400);
	const noStore = createPanelHandler({ runtime: makeRuntime({ prefs: undefined }).runtime, rawConfig: {}, skills: [] });
	const unavailable = await call(noStore, "POST", "/opengis-skill/preferences", { action: "clear" });
	assert.equal(unavailable.status, 500);
	assert.equal(unavailable.json.error.code, "PREFERENCES_UNAVAILABLE");
	const wrongMethod = await call(handler, "GET", "/opengis-skill/preferences");
	assert.equal(wrongMethod.status, 405);
});

test("registerPanelRoutes registers one prefix route and disposes it safely", async () => {
	const { runtime } = makeRuntime();
	const routes = [];
	const server = { register(route) { routes.push(route); return () => { routes.push("disposed"); }; } };
	const dispose = registerPanelRoutes(server, { runtime, rawConfig: {}, skills: [] });
	assert.equal(routes.length, 1);
	assert.equal(routes[0].kind, "prefix");
	assert.equal(routes[0].path, ROUTE_PREFIX);
	assert.equal(routes[0].auth, "required");
	assert.equal(typeof routes[0].handler, "function");
	dispose();
	assert.equal(routes[1], "disposed");
	dispose();
	assert.equal(routes.length, 2, "a second dispose call is a no-op");
	// An object-shaped disposer is honoured, and its throwing dispose is swallowed.
	const objectRoutes = [];
	const objectServer = { register(route) { objectRoutes.push(route); return { dispose() { objectRoutes.push("disposed"); throw new Error("already gone"); } }; } };
	const disposeObject = registerPanelRoutes(objectServer, { runtime, rawConfig: {}, skills: [] });
	assert.doesNotThrow(() => disposeObject());
	assert.equal(objectRoutes[1], "disposed");
	// A server without register or a client without register is a no-op.
	assert.equal(typeof registerPanelRoutes(null), "function");
	assert.equal(typeof registerPanelRoutes({}), "function");
	registerPanelRoutes({}, {})();
	// A throwing register is contained and logged.
	const warnings = [];
	const failing = { register() { throw new Error("duplicate route"); } };
	const disposeFailing = registerPanelRoutes(failing, { logger: { warn: (line) => warnings.push(line) } });
	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /duplicate route/u);
	assert.doesNotThrow(() => disposeFailing());
});

test("wireSettingsPanel attaches through inject or a direct webServer service", async () => {
	const { runtime } = makeRuntime();
	const routes = [];
	const server = { register(route) { routes.push(route); return noop; } };
	const webCtx = { get: (name) => (name === "webServer" ? server : undefined), effect: (fn) => fn() };
	// inject path: callback receives the web context whose effect registers the route.
	let injected;
	const host = {
		inject(deps, callback) { injected = deps; return callback(webCtx); }
	};
	const result = wireSettingsPanel(host, () => ({ runtime, rawConfig: {}, skills: [] }));
	assert.deepEqual([...injected], ["webServer"]);
	assert.equal(routes.length, 1);
	assert.equal(typeof result, "function");
	result();
	// Direct webServer on ctx: register happens synchronously without inject.
	const direct = { webServer: server };
	const disposeDirect = wireSettingsPanel(direct, { runtime, rawConfig: {}, skills: [] });
	assert.equal(routes.length, 2);
	disposeDirect();
	// A plain object ctx with a webServer but no effect runs immediately too.
	const plain = { get: (name) => (name === "webServer" ? server : undefined) };
	wireSettingsPanel(plain, () => ({ runtime, rawConfig: {}, skills: [] }));
	assert.equal(routes.length, 3);
	// A web context with no server behind it registers nothing and returns a disposer.
	const emptyWeb = { effect: (fn) => fn() };
	const disposeEmpty = wireSettingsPanel({ inject: (_deps, callback) => callback(emptyWeb) }, () => ({ runtime, rawConfig: {}, skills: [] }));
	assert.equal(typeof disposeEmpty, "function");
	disposeEmpty();
	// A context with no webServer and no inject is ignored.
	assert.equal(wireSettingsPanel({}, () => ({ runtime })), undefined);
	assert.equal(wireSettingsPanel(null, {}), undefined);
	// A throwing inject returns undefined without breaking the caller.
	assert.equal(wireSettingsPanel({ inject() { throw new Error("inject failed"); } }, {}), undefined);
	// A throwing effect is swallowed.
	assert.equal(wireSettingsPanel({ webServer: server, effect() { throw new Error("effect failed"); } }, {}), undefined);
	// A ctx.get that throws falls back to ctx[name], and a throwing getter is tolerated.
	const fallback = { get() { throw new Error("get failed"); }, webServer: server };
	wireSettingsPanel(fallback, () => ({ runtime, rawConfig: {}, skills: [] }));
	assert.equal(routes.length, 4);
	const throwingGetter = { get() { throw new Error("get failed"); }, get webServer() { throw new Error("getter failed"); }, inject: (_deps, callback) => callback({ effect: (fn) => fn() }) };
	assert.doesNotThrow(() => wireSettingsPanel(throwingGetter, () => ({ runtime, rawConfig: {}, skills: [] })));
	// A registry register failure inside the callback is contained.
	const broken = { webServer: { register() { throw new Error("route clash"); } } };
	const warnings = [];
	const disposeBroken = wireSettingsPanel(broken, () => ({ runtime, rawConfig: {}, skills: [], logger: { warn: (line) => warnings.push(line) } }));
	assert.equal(warnings.length, 1);
	assert.doesNotThrow(() => disposeBroken());
});
