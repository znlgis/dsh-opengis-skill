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
import { createPrefsStore } from "../lib/prefs.js";
import { createPluginRuntime } from "../lib/tool.js";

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

/** Default POST headers the browser module sends (JSON content type + custom panel header). */
const POST_HEADERS = Object.freeze({ "content-type": "application/json", "x-opengis-panel": "1", host: "localhost" });

/** Run one handler request through fake Node req/res objects. */
async function call(handler, method, url, body, options = {}) {
	let chunks = [];
	if (options.chunks !== undefined) chunks = options.chunks;
	else if (body !== undefined) {
		const text = typeof body === "string" ? body : JSON.stringify(body);
		chunks = [Buffer.from(text, "utf8")];
	}
	const headers = { ...(method === "POST" ? POST_HEADERS : {}), ...(options.headers ?? {}) };
	for (const key of Object.keys(headers)) {
		if (headers[key] === undefined || headers[key] === null) delete headers[key];
	}
	let destroyed = false;
	const req = {
		method,
		url,
		headers,
		async *[Symbol.asyncIterator]() {
			for (let index = 0; index < chunks.length; index += 1) {
				if (options.onChunk) options.onChunk(index);
				yield Buffer.isBuffer(chunks[index]) ? chunks[index] : Buffer.from(chunks[index]);
			}
		},
		destroy() {
			destroyed = true;
			if (options.onDestroy) options.onDestroy();
		},
		...(options.req ?? {})
	};
	const res = {
		status: 0,
		headers: {},
		body: "",
		headersSent: false,
		writableEnded: false,
		destroyed: false,
		writeHead(status, responseHeaders) {
			this.status = status;
			this.headers = responseHeaders ?? {};
			this.headersSent = true;
		},
		end(text) {
			this.body = text ?? "";
			this.writableEnded = true;
		},
		destroy() {
			this.destroyed = true;
		},
		...(options.res ?? {})
	};
	await handler(req, res);
	let json = null;
	try {
		json = res.body ? JSON.parse(res.body) : null;
	} catch {
		json = null;
	}
	return { status: res.status, headers: res.headers, json, res, req, destroyed };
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
		assert.equal(state.services.services.filter((entry) => entry.images.length > 0).length, 6, "six of the seven service skills have image requirements");
		assert.deepEqual(state.services.services.find((entry) => entry.skill === "qgis-server").images, [], "qgis-server has no Docker image requirement");
		assert.equal(state.preferences.count, 3);
		assert.equal(state.preferences.runtimeCount, 2);
		assert.equal(state.preferences.toolCount, 1);
		assert.deepEqual(state.preferences.runtimes, { python: { path: "C:/Python/python.exe" }, "qgis-ltr": { path: "C:/QGIS-LTR" } });
		assert.equal(state.preferences.exists, false);
		assert.equal(state.editable.config, false);
		assert.equal(state.editable.preferences, true);
		assert.match(state.editable.reason, /configEditor/u);
		assert.equal(state.editable.reasonCode, "NO_EDITOR");
		assert.equal(state.config.redactedEnv, false);
		assert.equal(state.tools.every((entry) => entry.redactedEnv === false), true);
		assert.equal(state.runtimes.every((entry) => entry.redactedEnv === false), true);
		assert.equal(state.preferences.redactedEnv, false);
		assert.equal(Object.hasOwn(state, "sessionPreferences"), false, "no session overlay means no sessionPreferences field");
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
	assert.equal(buildPanelState(options).editable.reasonCode, null);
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
	assert.equal(root.headers["x-content-type-options"], "nosniff");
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
	assert.equal(wrongMethod.headers.allow, "GET");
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
	assert.equal(wrongMethod.headers.allow, "POST");
	// A body-less refresh request is accepted too.
	const res = {
		status: 0,
		headers: {},
		body: "",
		writeHead(status, headers) { this.status = status; this.headers = headers ?? {}; },
		end(text) { this.body = text ?? ""; }
	};
	await handler({ method: "POST", url: "/opengis-skill/refresh", headers: { ...POST_HEADERS } }, res);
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
	assert.deepEqual(editor.calls[0].next.tools, { gdal: { root: "C:/OSGeo4W" }, qgis: { root: "C:/QGIS", env: { QT_QPA_PLATFORM: "offscreen" } } }, "tools patches merge per key and keep untouched profile entries");
	assert.equal(editor.calls[0].next.tools.qgis.root, "C:/QGIS", "the new tool entry is merged in");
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
	assert.equal(wrongMethod.headers.allow, "POST");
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
	assert.equal(wrongMethod.headers.allow, "POST");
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

test("POST routes enforce JSON content type, same-origin metadata and the panel header", async () => {
	const { runtime, counts } = makeRuntime();
	const handler = createPanelHandler({ runtime, rawConfig: {}, skills: [] });
	// GET is read-only and needs no custom header.
	assert.equal((await call(handler, "GET", "/opengis-skill/state")).status, 200);
	// text/plain (a simple cross-site form) and a missing content type are both 415.
	const plain = await call(handler, "POST", "/opengis-skill/refresh", {}, { headers: { "content-type": "text/plain" } });
	assert.equal(plain.status, 415);
	assert.equal(plain.json.error.code, "UNSUPPORTED_MEDIA_TYPE");
	const missingType = await call(handler, "POST", "/opengis-skill/refresh", {}, { headers: { "content-type": null } });
	assert.equal(missingType.status, 415);
	const formType = await call(handler, "POST", "/opengis-skill/refresh", "{}", { headers: { "content-type": "application/x-www-form-urlencoded" } });
	assert.equal(formType.status, 415);
	assert.equal(counts().invalidated, 0, "rejected requests never reach discovery");
	// Cross-origin metadata is rejected.
	const evilOrigin = await call(handler, "POST", "/opengis-skill/refresh", {}, { headers: { origin: "http://evil.example" } });
	assert.equal(evilOrigin.status, 403);
	assert.equal(evilOrigin.json.error.code, "CROSS_ORIGIN");
	const portMismatch = await call(handler, "POST", "/opengis-skill/refresh", {}, { headers: { origin: "http://localhost:8080" } });
	assert.equal(portMismatch.status, 403);
	const nullOrigin = await call(handler, "POST", "/opengis-skill/refresh", {}, { headers: { origin: "null" } });
	assert.equal(nullOrigin.status, 403);
	const badOrigin = await call(handler, "POST", "/opengis-skill/refresh", {}, { headers: { origin: "not a url" } });
	assert.equal(badOrigin.status, 403);
	const noHost = await call(handler, "POST", "/opengis-skill/refresh", {}, { headers: { origin: "http://localhost", host: null } });
	assert.equal(noHost.status, 403);
	const crossSite = await call(handler, "POST", "/opengis-skill/refresh", {}, { headers: { "sec-fetch-site": "cross-site" } });
	assert.equal(crossSite.status, 403);
	const sameSite = await call(handler, "POST", "/opengis-skill/refresh", {}, { headers: { "sec-fetch-site": "same-site" } });
	assert.equal(sameSite.status, 403);
	// Missing or wrong custom header is rejected even for same-origin requests.
	const noHeader = await call(handler, "POST", "/opengis-skill/refresh", {}, { headers: { "x-opengis-panel": null } });
	assert.equal(noHeader.status, 403);
	assert.equal(noHeader.json.error.code, "CSRF_REJECTED");
	const wrongHeader = await call(handler, "POST", "/opengis-skill/refresh", {}, { headers: { "x-opengis-panel": "0" } });
	assert.equal(wrongHeader.status, 403);
	assert.equal(counts().invalidated, 0);
	// Trusted same-origin requests and header-less navigations ("none") pass.
	const sameOrigin = await call(handler, "POST", "/opengis-skill/refresh", {}, { headers: { origin: "http://localhost", "sec-fetch-site": "same-origin" } });
	assert.equal(sameOrigin.status, 200);
	const noneSite = await call(handler, "POST", "/opengis-skill/refresh", {}, { headers: { "sec-fetch-site": "none" } });
	assert.equal(noneSite.status, 200);
	assert.equal(counts().invalidated, 2);
	// A charset parameter is accepted and /refresh accepts an empty body.
	const emptyRefresh = await call(handler, "POST", "/opengis-skill/refresh", undefined, { headers: { "content-type": "Application/JSON; charset=utf-8" } });
	assert.equal(emptyRefresh.status, 200);
	const emptyPlain = await call(handler, "POST", "/opengis-skill/refresh", undefined, { headers: { "content-type": "text/plain" } });
	assert.equal(emptyPlain.status, 415);
});

test("POST config rejects prototype-polluting keys and dangerous env names", async () => {
	const { runtime } = makeRuntime();
	const editor = makeEditor();
	const handler = createPanelHandler({ runtime, rawConfig: {}, skills: [], editor: editor.editor, entry: editor.entry });
	const cases = [
		['{"patch":{"tools":{"__proto__":{"root":"C:/x"}}}}', "UNKNOWN_CONFIG_FIELD"],
		['{"patch":{"runtimes":{"__proto__":"C:/x"}}}', "UNKNOWN_CONFIG_FIELD"],
		['{"patch":{"tools":{"constructor":{"root":"C:/x"}}}}', "UNKNOWN_CONFIG_FIELD"],
		['{"patch":{"runtimes":{"prototype":{"path":"C:/x"}}}}', "UNKNOWN_CONFIG_FIELD"],
		['{"patch":{"__proto__":{"scenario":"web"}}}', "UNKNOWN_CONFIG_FIELD"],
		['{"patch":{"tools":{"toString":{"root":"C:/x"}}}}', "CONFIG_REJECTED"],
		['{"patch":{"tools":{"gdal":{"env":{"__proto__":"x"}}}}}', "ENV_REJECTED"],
		['{"patch":{"runtimes":{"python":{"env":{"constructor":"x"}}}}}', "ENV_REJECTED"]
	];
	for (const [body, code] of cases) {
		const result = await call(handler, "POST", "/opengis-skill/config", body);
		assert.equal(result.status, 400, body);
		assert.equal(result.json.error.code, code, body);
	}
	assert.equal(editor.calls.length, 0, "rejected keys never reach configEditor.edit");
	// Duplicate aliases for one runtime are still rejected.
	const duplicate = await call(handler, "POST", "/opengis-skill/config", { patch: { runtimes: { python: "C:/P", py: "C:/P2" } } });
	assert.equal(duplicate.status, 400);
	assert.equal(duplicate.json.error.code, "CONFIG_REJECTED");
	assert.match(duplicate.json.error.message, /more than once/u);
	assert.equal(editor.calls.length, 0);
});

test("readJsonBody enforces declared and streamed limits and stops reading early", async () => {
	const { runtime, counts } = makeRuntime();
	const handler = createPanelHandler({ runtime, rawConfig: {}, skills: [] });
	// Declared Content-Length over the limit: no chunk is pulled and the request is destroyed.
	let pulled = 0;
	let destroyed = 0;
	const declared = await call(handler, "POST", "/opengis-skill/config", undefined, {
		chunks: ["{}"],
		headers: { "content-length": String(300 * 1024) },
		onChunk() { pulled += 1; },
		onDestroy() { destroyed += 1; }
	});
	assert.equal(declared.status, 413);
	assert.equal(declared.json.error.code, "BODY_TOO_LARGE");
	assert.equal(pulled, 0);
	assert.equal(destroyed, 1);
	assert.equal(declared.destroyed, true);
	// Streamed (chunked) overflow: reading stops at the chunk that crosses the limit.
	pulled = 0;
	destroyed = 0;
	const chunked = await call(handler, "POST", "/opengis-skill/config", undefined, {
		chunks: ["x".repeat(200 * 1024), "y".repeat(100 * 1024), "z"],
		onChunk() { pulled += 1; },
		onDestroy() { destroyed += 1; }
	});
	assert.equal(chunked.status, 413);
	assert.equal(chunked.json.error.code, "BODY_TOO_LARGE");
	assert.equal(pulled, 2);
	assert.equal(destroyed, 1);
	// /refresh has a smaller body limit and does not probe on rejection.
	const bigRefresh = await call(handler, "POST", "/opengis-skill/refresh", JSON.stringify({ pad: "x".repeat(20 * 1024) }));
	assert.equal(bigRefresh.status, 413);
	assert.equal(bigRefresh.json.error.code, "BODY_TOO_LARGE");
	assert.equal(counts().invalidated, 0);
	// Malformed Content-Length headers are ignored and streamed accounting applies.
	const malformed = await call(handler, "POST", "/opengis-skill/refresh", "{}", { headers: { "content-length": "not-a-number" } });
	assert.equal(malformed.status, 200);
	const negative = await call(handler, "POST", "/opengis-skill/refresh", "{}", { headers: { "content-length": "-5" } });
	assert.equal(negative.status, 200);
	// Bad JSON is BAD_JSON.
	const badJson = await call(handler, "POST", "/opengis-skill/refresh", "{ nope");
	assert.equal(badJson.status, 400);
	assert.equal(badJson.json.error.code, "BAD_JSON");
});

test("panel responses survive invalid statuses, sent headers and throwing res.end, and log safely", async () => {
	const { runtime } = makeRuntime();
	for (const status of [0, 1000, 399, 600, "500", Number.NaN]) {
		const editor = { async edit() { throw Object.assign(new Error("weird failure"), { status, code: "WEIRD" }); } };
		const handler = createPanelHandler({ runtime, rawConfig: {}, skills: [], editor, entry: { id: "opengis-skill" } });
		const result = await call(handler, "POST", "/opengis-skill/config", { patch: { prefer: ["gdal"] } });
		assert.equal(result.status, 500, "invalid status " + String(status));
		assert.equal(result.json.error.code, "WEIRD");
		assert.match(result.json.error.message, /weird failure/u);
	}
	const teapotEditor = { async edit() { throw Object.assign(new Error("teapot"), { status: 418, code: "TEAPOT" }); } };
	const teapot = await call(createPanelHandler({ runtime, rawConfig: {}, skills: [], editor: teapotEditor, entry: {} }), "POST", "/opengis-skill/config", { patch: { prefer: ["gdal"] } });
	assert.equal(teapot.status, 418);
	// res.end throwing: one writeHead, the response is destroyed, nothing escapes.
	let writes = 0;
	const broken = await call(createPanelHandler({ runtime, rawConfig: {}, skills: [] }), "GET", "/opengis-skill/state", undefined, {
		res: {
			writeHead(status, headers) { this.status = status; this.headers = headers; writes += 1; },
			end() { writes += 1; throw new Error("end boom"); },
			destroy() { this.destroyed = true; }
		}
	});
	assert.equal(writes, 2, "one writeHead plus one throwing end");
	assert.equal(broken.status, 200);
	assert.equal(broken.res.destroyed, true);
	// headersSent: no second writeHead/end, response destroyed.
	const sent = await call(createPanelHandler({ runtime, rawConfig: {}, skills: [] }), "GET", "/opengis-skill/state", undefined, { res: { headersSent: true } });
	assert.equal(sent.res.headersSent, true);
	assert.equal(sent.res.destroyed, true);
	assert.equal(sent.res.body, "");
	// writableEnded/destroyed: nothing else is written or destroyed.
	const ended = await call(createPanelHandler({ runtime, rawConfig: {}, skills: [] }), "GET", "/opengis-skill/state", undefined, { res: { writableEnded: true } });
	assert.equal(ended.res.destroyed, false);
	assert.equal(ended.res.body, "");
	const alreadyDestroyed = await call(createPanelHandler({ runtime, rawConfig: {}, skills: [] }), "GET", "/opengis-skill/state", undefined, { res: { destroyed: true } });
	assert.equal(alreadyDestroyed.res.body, "");
	// A null response never throws.
	await assert.doesNotReject(createPanelHandler({ runtime, rawConfig: {}, skills: [] })({ method: "GET", url: "/opengis-skill/state", headers: {} }, null));
	// Unexpected errors are logged without secrets; known panel errors are not logged.
	const warnings = [];
	const secretError = { async edit() { throw new Error("failed token=super-secret-value https://user:pass@example.com"); } };
	const logged = await call(createPanelHandler({ runtime, rawConfig: {}, skills: [], editor: secretError, entry: {}, logger: { warn: (line) => warnings.push(String(line)) } }), "POST", "/opengis-skill/config", { patch: { prefer: ["gdal"] } });
	assert.equal(logged.status, 500);
	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /INTERNAL_ERROR/u);
	assert.match(warnings[0], /POST \/opengis-skill\/config/u);
	assert.equal(warnings[0].includes("super-secret-value"), false);
	assert.equal(warnings[0].includes("pass@"), false);
	warnings.length = 0;
	const quiet = createPanelHandler({ runtime, rawConfig: {}, skills: [], logger: { warn: (line) => warnings.push(String(line)) } });
	await call(quiet, "GET", "/other/path");
	assert.equal(warnings.length, 0);
	// A throwing logger cannot break a failing request.
	const throwingLogger = createPanelHandler({ runtime, rawConfig: {}, skills: [], editor: { async edit() { throw new Error("boom"); } }, entry: {}, logger: { warn() { throw new Error("logger down"); } } });
	assert.equal((await call(throwingLogger, "POST", "/opengis-skill/config", { patch: { prefer: ["gdal"] } })).status, 500);
	// A non-Error throw is logged as a string without crashing.
	warnings.length = 0;
	const stringThrow = createPanelHandler({ runtime, rawConfig: {}, skills: [], editor: { async edit() { throw "string failure"; } }, entry: {}, logger: { warn: (line) => warnings.push(String(line)) } });
	assert.equal((await call(stringThrow, "POST", "/opengis-skill/config", { patch: { prefer: ["gdal"] } })).status, 500);
	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /string failure/u);
	// Response write failure while answering an error is logged too.
	const failWarnings = [];
	const failHandler = createPanelHandler({ runtime, rawConfig: {}, skills: [], editor: { async edit() { throw new Error("boom"); } }, entry: {}, logger: { warn: (line) => failWarnings.push(String(line)) } });
	await call(failHandler, "POST", "/opengis-skill/config", { patch: { prefer: ["gdal"] } }, { res: { end() { throw new Error("dead socket"); } } });
	assert.equal(failWarnings.some((line) => line.includes("RESPONSE_WRITE_FAILED")), true);
});

test("buildPanelState redacts sensitive env values in config, tools, runtimes and preferences", () => {
	const { runtime, snapshot } = makeRuntime();
	const secret = "ghp_1234567890abcdef";
	// Hand-written / inherited profile configs can carry credential env even though normalizeConfig rejects new ones.
	runtime.config = {
		runtimes: {
			python: { path: "C:/Python", env: { GITHUB_TOKEN: secret, PYTHONPATH: "C:/lib" } },
			osgeo4w: { path: "C:/OSGeo4W", env: { GDAL_DATA: "C:/OSGeo4W/share/gdal" } }
		},
		tools: { gdal: { root: "C:/OSGeo4W", env: { MY_API_TOKEN: "secret-value", GDAL_DATA: "C:/OSGeo4W/share/gdal" } } },
		discovery: { auto: true, extraPaths: [], probeTimeoutMs: 3000, cacheTtlMs: 300000 },
		prefer: [],
		remember: { enabled: true }
	};
	snapshot.tools.gdal.env = { GITHUB_TOKEN: secret, GDAL_DATA: "C:/OSGeo4W/share/gdal" };
	runtime.prefs = {
		file: undefined,
		read: () => ({
			schemaVersion: 2,
			tools: { gdal: { env: { MY_API_TOKEN: "secret-value", GDAL_DATA: "C:/GDAL" } } },
			runtimes: { python: { env: { GITHUB_TOKEN: secret, PYTHONPATH: "C:/lib" } } }
		}),
		clear() { return { persisted: true, error: null }; },
		saveTools() { return { persisted: true, error: null }; },
		saveRuntimes() { return { persisted: true, error: null }; }
	};
	const state = buildPanelState({ runtime, rawConfig: {}, skills: [] });
	assert.equal(state.config.redactedEnv, true);
	assert.equal(state.config.runtimes.python.env.GITHUB_TOKEN, "***");
	assert.equal(state.config.runtimes.python.env.PYTHONPATH, "C:/lib");
	assert.equal(state.config.runtimes.osgeo4w.env.GDAL_DATA, "C:/OSGeo4W/share/gdal");
	assert.equal(state.config.tools.gdal.env.MY_API_TOKEN, "***");
	assert.equal(state.config.tools.gdal.env.GDAL_DATA, "C:/OSGeo4W/share/gdal");
	const gdal = state.tools.find((entry) => entry.id === "gdal");
	assert.equal(gdal.env.GITHUB_TOKEN, "***");
	assert.equal(gdal.env.GDAL_DATA, "C:/OSGeo4W/share/gdal");
	assert.equal(gdal.redactedEnv, true);
	assert.equal(state.tools.find((entry) => entry.id === "qgis").redactedEnv, false);
	const python = state.runtimes.find((entry) => entry.id === "python");
	assert.equal(python.configured.env.GITHUB_TOKEN, "***");
	assert.equal(python.configured.env.PYTHONPATH, "C:/lib");
	assert.equal(python.redactedEnv, true);
	assert.equal(state.runtimes.find((entry) => entry.id === "osgeo4w").redactedEnv, false);
	assert.equal(state.preferences.redactedEnv, true);
	assert.equal(state.preferences.tools.gdal.env.MY_API_TOKEN, "***");
	assert.equal(state.preferences.tools.gdal.env.GDAL_DATA, "C:/GDAL");
	assert.equal(state.preferences.runtimes.python.env.GITHUB_TOKEN, "***");
	assert.equal(state.preferences.runtimes.python.env.PYTHONPATH, "C:/lib");
	const serialized = JSON.stringify(state);
	assert.equal(serialized.includes("secret-value"), false);
	assert.equal(serialized.includes(secret), false);
	// preferencesDoc override is redacted too (e.g. an in-memory store document).
	const overridden = buildPanelState({ runtime, rawConfig: {}, skills: [], preferencesDoc: state.preferences, preferencesExists: true });
	assert.equal(overridden.preferences.exists, true);
	assert.equal(overridden.preferences.tools.gdal.env.MY_API_TOKEN, "***");
	// Session overlays and their redaction flags are included in the state.
	runtime.sessionRuntimes = new Map([["python", { path: "C:/Py", env: { GITHUB_TOKEN: secret } }]]);
	runtime.sessionPrefs = new Map([["gdal", { root: "C:/G", env: { MY_API_TOKEN: "secret-value" } }]]);
	const withSession = buildPanelState({ runtime, rawConfig: {}, skills: [] });
	assert.equal(withSession.sessionPreferences.redactedEnv, true);
	assert.equal(withSession.sessionPreferences.runtimes.python.env.GITHUB_TOKEN, "***");
	assert.equal(withSession.sessionPreferences.tools.gdal.env.MY_API_TOKEN, "***");
	assert.equal(JSON.stringify(withSession).includes("secret-value"), false);
	assert.equal(JSON.stringify(withSession).includes(secret), false);
});

test("buildPanelState reuses an injected snapshot and /refresh probes only once", async () => {
	const snapshot = {
		checkedAt: "2026-03-04T05:06:07.000Z",
		tools: { gdal: { runtime: "osgeo4w", found: true, source: "path", root: "C:/OSGeo4W", binaries: {}, env: {}, checked: [] } },
		runtimes: { docker: { id: "docker", found: true, source: "path", path: "C:/docker", executable: "C:/docker/docker.exe", libraries: [], covers: [], checked: [] } }
	};
	let discoverCalls = 0;
	let invalidated = 0;
	const runtime = {
		config: normalizeConfig({ discovery: { cacheTtlMs: 0 } }),
		prefs: undefined,
		discovery: {
			discover(request) {
				discoverCalls += 1;
				return { snapshot, cached: request?.refresh !== true, cachedAt: snapshot.checkedAt, ttlMs: 0 };
			},
			invalidate() { invalidated += 1; }
		}
	};
	const direct = buildPanelState({ runtime, rawConfig: {}, skills: [], snapshot });
	assert.equal(discoverCalls, 0, "an injected snapshot avoids a probe");
	assert.equal(direct.discovery.checkedAt, snapshot.checkedAt);
	assert.equal(direct.discovery.available, 1);
	assert.equal(direct.discovery.runtimesAvailable, 2, "docker row from the snapshot plus workdir? only found runtimes count");
	assert.equal(buildPanelState({ runtime, rawConfig: {}, skills: [], snapshot: "bad" }).tools.length, 0);
	const handler = createPanelHandler({ runtime, rawConfig: {}, skills: [] });
	discoverCalls = 0;
	const refreshed = await call(handler, "POST", "/opengis-skill/refresh", {});
	assert.equal(refreshed.status, 200);
	assert.equal(discoverCalls, 1, "/refresh probes discovery exactly once even with cacheTtlMs 0");
	assert.equal(invalidated, 1);
	assert.equal(refreshed.json.discovery.checkedAt, snapshot.checkedAt);
	assert.equal(refreshed.json.discovery.available, 1);
	// Without a snapshot option, buildPanelState probes through discover({refresh:false}).
	discoverCalls = 0;
	buildPanelState({ runtime, rawConfig: {}, skills: [] });
	assert.equal(discoverCalls, 1);
	// A partial discovery result without a snapshot falls back to the state read path.
	const hollow = { config: normalizeConfig({}), discovery: { discover() { return {}; }, invalidate() {} } };
	const hollowHandler = createPanelHandler({ runtime: hollow, rawConfig: {}, skills: [] });
	assert.equal((await call(hollowHandler, "POST", "/opengis-skill/refresh", {})).status, 200);
	assert.equal((await call(createPanelHandler({ runtime: { config: normalizeConfig({}), discovery: { discover() { return {}; } } }, rawConfig: {}, skills: [] }), "POST", "/opengis-skill/refresh", {})).status, 200);
});

test("preferences clear/remove also clear session overlays so discovery re-reads", async () => {
	const makeSessionRuntime = (options = {}) => {
		const prefsDoc = { schemaVersion: 2, tools: {}, runtimes: {}, updatedAt: "2026-01-01T00:00:00.000Z", source: "confirmed" };
		const sessionPrefs = options.plain ? { gdal: { root: "C:/SessionGDAL" } } : new Map([["gdal", { root: "C:/SessionGDAL" }]]);
		const sessionRuntimes = options.plain ? { osgeo4w: { path: "C:/SessionOSGeo" } } : new Map([["osgeo4w", { path: "C:/SessionOSGeo" }]]);
		const counts = { cleared: 0, invalidated: 0, discovers: 0 };
		const readOverlay = (container, key) => (container instanceof Map ? container.get(key) : container[key]);
		const runtime = {
			config: normalizeConfig({}),
			prefs: {
				file: undefined,
				read: () => prefsDoc,
				clear() { prefsDoc.tools = {}; prefsDoc.runtimes = {}; return { persisted: true, error: null, doc: { ...prefsDoc } }; },
				saveTools(tools) { prefsDoc.tools = { ...tools }; return { persisted: true, error: null, doc: { ...prefsDoc } }; },
				saveRuntimes(runtimes) { prefsDoc.runtimes = { ...runtimes }; return { persisted: true, error: null, doc: { ...prefsDoc } }; }
			},
			discovery: {
				invalidate() { counts.invalidated += 1; },
				discover() {
					counts.discovers += 1;
					const tool = readOverlay(sessionPrefs, "gdal");
					const rt = readOverlay(sessionRuntimes, "osgeo4w");
					return {
						snapshot: {
							checkedAt: "2026-02-03T00:00:00.000Z",
							tools: { gdal: { runtime: "osgeo4w", found: Boolean(tool), source: tool ? "preference" : "missing", root: tool?.root ?? null, binaries: {}, env: {}, checked: [] } },
							runtimes: { osgeo4w: { id: "osgeo4w", found: Boolean(rt), source: rt ? "preference" : "missing", path: rt?.path ?? null, executable: null, root: null, libraries: ["gdal"], covers: ["gdal"], checked: [] } }
						},
						cached: false,
						cachedAt: "2026-02-03T00:00:00.000Z",
						ttlMs: 0
					};
				}
			}
		};
		runtime.sessionPrefs = sessionPrefs;
		runtime.sessionRuntimes = sessionRuntimes;
		if (options.clearFn !== false) {
			runtime.clearSessionOverrides = function () {
				counts.cleared += 1;
				if (options.clearThrows) throw new Error("clear boom");
				for (const container of [sessionPrefs, sessionRuntimes]) {
					if (container instanceof Map) container.clear();
					else for (const key of Object.keys(container)) delete container[key];
				}
			};
		}
		return { runtime, sessionPrefs, sessionRuntimes, prefsDoc, counts };
	};
	// A session-only overlay is visible in state, and removing one entry re-reads discovery without it.
	const a = makeSessionRuntime();
	const handler = createPanelHandler({ runtime: a.runtime, rawConfig: {}, skills: [] });
	const initial = await call(handler, "GET", "/opengis-skill/state");
	assert.equal(initial.status, 200);
	assert.equal(initial.json.preferences.count, 0);
	assert.equal(initial.json.sessionPreferences.count, 2);
	assert.equal(initial.json.sessionPreferences.runtimes.osgeo4w.path, "C:/SessionOSGeo");
	assert.equal(initial.json.sessionPreferences.tools.gdal.root, "C:/SessionGDAL");
	assert.equal(initial.json.runtimes.find((entry) => entry.id === "osgeo4w").found, true);
	assert.equal(initial.json.runtimes.find((entry) => entry.id === "osgeo4w").path, "C:/SessionOSGeo");
	assert.equal(initial.json.tools.find((entry) => entry.id === "gdal").found, true);
	const removedRuntime = await call(handler, "POST", "/opengis-skill/preferences", { action: "remove", runtime: "osgeo4w" });
	assert.equal(removedRuntime.status, 200);
	assert.equal(removedRuntime.json.removed, "runtime");
	assert.equal(removedRuntime.json.id, "osgeo4w");
	assert.equal(removedRuntime.json.persisted, true);
	assert.equal(a.sessionRuntimes.size, 0);
	assert.equal(a.sessionPrefs.size, 1);
	assert.equal(removedRuntime.json.state.sessionPreferences.count, 1);
	assert.equal(removedRuntime.json.state.sessionPreferences.runtimes.osgeo4w, undefined);
	assert.equal(a.counts.cleared, 0, "per-key removal uses defensive map deletion; the full-clear helper is for clear-all");
	const afterRuntimeRemove = await call(handler, "GET", "/opengis-skill/state");
	assert.equal(afterRuntimeRemove.json.runtimes.find((entry) => entry.id === "osgeo4w").found, false);
	assert.equal(afterRuntimeRemove.json.runtimes.find((entry) => entry.id === "osgeo4w").path, null);
	assert.equal(afterRuntimeRemove.json.tools.find((entry) => entry.id === "gdal").found, true);
	const removedTool = await call(handler, "POST", "/opengis-skill/preferences", { action: "remove", library: "gdal" });
	assert.equal(removedTool.status, 200);
	assert.equal(removedTool.json.removed, "tool");
	assert.equal(a.sessionPrefs.size, 0);
	assert.equal(removedTool.json.state.sessionPreferences, undefined);
	const afterToolRemove = await call(handler, "GET", "/opengis-skill/state");
	assert.equal(afterToolRemove.json.tools.find((entry) => entry.id === "gdal").found, false);
	assert.equal(afterToolRemove.json.tools.find((entry) => entry.id === "gdal").root, null);
	// Restore overlays then clear: the runtime helper is called and both maps end up empty.
	a.sessionPrefs.set("gdal", { root: "C:/SessionGDAL" });
	a.sessionRuntimes.set("osgeo4w", { path: "C:/SessionOSGeo" });
	const cleared = await call(handler, "POST", "/opengis-skill/preferences", { action: "clear" });
	assert.equal(cleared.status, 200);
	assert.equal(cleared.json.persisted, true);
	assert.equal(a.counts.cleared, 1);
	assert.equal(a.sessionPrefs.size, 0);
	assert.equal(a.sessionRuntimes.size, 0);
	assert.equal(cleared.json.state.sessionPreferences, undefined);
	assert.equal(cleared.json.state.preferences.count, 0);
	const afterClear = await call(handler, "GET", "/opengis-skill/state");
	assert.equal(afterClear.json.runtimes.find((entry) => entry.id === "osgeo4w").path, null);
	assert.equal(afterClear.json.tools.find((entry) => entry.id === "gdal").found, false);
	assert.equal(a.counts.invalidated > 0, true);
	// Store + overlay for the same entry: removing clears both, and alias resolution works on the overlay.
	const b = makeSessionRuntime();
	b.prefsDoc.tools.gdal = { root: "C:/Persisted" };
	b.prefsDoc.runtimes.osgeo4w = { path: "C:/PersistedOSGeo" };
	const handlerB = createPanelHandler({ runtime: b.runtime, rawConfig: {}, skills: [] });
	const removeBoth = await call(handlerB, "POST", "/opengis-skill/preferences", { action: "remove", runtime: "osgeo4w" });
	assert.equal(removeBoth.status, 200);
	assert.equal(removeBoth.json.persisted, true);
	assert.deepEqual(b.prefsDoc.runtimes, {});
	assert.equal(b.sessionRuntimes.size, 0);
	const removeStoreTool = await call(handlerB, "POST", "/opengis-skill/preferences", { action: "remove", library: "gdal" });
	assert.equal(removeStoreTool.status, 200);
	assert.deepEqual(b.prefsDoc.tools, {});
	assert.equal(b.sessionPrefs.size, 0);
	b.sessionRuntimes.set("qgis-ltr", { path: "C:/QGIS" });
	const removeAlias = await call(handlerB, "POST", "/opengis-skill/preferences", { action: "remove", library: "qgis-lts" });
	assert.equal(removeAlias.status, 200);
	assert.equal(removeAlias.json.removed, "runtime");
	assert.equal(removeAlias.json.id, "qgis-ltr");
	assert.equal(b.sessionRuntimes.size, 0);
	// A throwing runtime helper still leaves the defensive cleanup done and reports a warning.
	const c = makeSessionRuntime({ clearThrows: true });
	const handlerC = createPanelHandler({ runtime: c.runtime, rawConfig: {}, skills: [] });
	const clearedC = await call(handlerC, "POST", "/opengis-skill/preferences", { action: "clear" });
	assert.equal(clearedC.status, 200);
	assert.equal(clearedC.json.persisted, true);
	assert.match(clearedC.json.warning, /clear boom/u);
	assert.equal(c.sessionPrefs.size, 0);
	assert.equal(c.sessionRuntimes.size, 0);
	const stateC = await call(handlerC, "GET", "/opengis-skill/state");
	assert.equal(stateC.json.runtimes.find((entry) => entry.id === "osgeo4w").path, null);
	// Plain-object overlays without a runtime helper are cleared defensively.
	const d = makeSessionRuntime({ plain: true, clearFn: false });
	const handlerD = createPanelHandler({ runtime: d.runtime, rawConfig: {}, skills: [] });
	const stateD = await call(handlerD, "GET", "/opengis-skill/state");
	assert.equal(stateD.json.sessionPreferences.count, 2);
	const removedD = await call(handlerD, "POST", "/opengis-skill/preferences", { action: "remove", runtime: "osgeo4w" });
	assert.equal(removedD.status, 200);
	assert.equal(Object.hasOwn(d.sessionRuntimes, "osgeo4w"), false);
	assert.equal(Object.hasOwn(d.sessionPrefs, "gdal"), true);
	const clearedD = await call(handlerD, "POST", "/opengis-skill/preferences", { action: "clear" });
	assert.equal(clearedD.status, 200);
	assert.deepEqual(d.sessionPrefs, {});
	assert.deepEqual(d.sessionRuntimes, {});
	// Without overlay maps the runtime helper is used best-effort for both remove and clear.
	let helperCalls = 0;
	const helperDoc = { schemaVersion: 2, tools: {}, runtimes: { python: { path: "C:/P" } }, updatedAt: "2026-01-01T00:00:00.000Z", source: "confirmed" };
	const helperRuntime = {
		config: normalizeConfig({}),
		prefs: {
			file: undefined,
			read: () => helperDoc,
			clear() { helperDoc.runtimes = {}; return { persisted: true, error: null }; },
			saveTools() { return { persisted: true, error: null }; },
			saveRuntimes(runtimes) { helperDoc.runtimes = { ...runtimes }; return { persisted: true, error: null }; }
		},
		discovery: { discover: () => ({ snapshot: { checkedAt: null, tools: {}, runtimes: {} } }), invalidate() {} },
		clearSessionOverrides() { helperCalls += 1; }
	};
	const handlerE = createPanelHandler({ runtime: helperRuntime, rawConfig: {}, skills: [] });
	assert.equal((await call(handlerE, "POST", "/opengis-skill/preferences", { action: "remove", runtime: "python" })).status, 200);
	assert.equal(helperCalls, 1, "remove without overlay maps calls the runtime helper best-effort");
	helperDoc.runtimes = { python: { path: "C:/P" } };
	assert.equal((await call(handlerE, "POST", "/opengis-skill/preferences", { action: "clear" })).status, 200);
	assert.equal(helperCalls, 2);
	// Non-object / broken overlay containers are tolerated.
	const weirdState = buildPanelState({ runtime: makeRuntime({ sessionPrefs: 42, sessionRuntimes: new Map() }).runtime, rawConfig: {}, skills: [] });
	assert.equal(Object.hasOwn(weirdState, "sessionPreferences"), false);
	const brokenMap = new Map([["gdal", { root: "C:/x" }]]);
	brokenMap.entries = () => { throw new Error("entries boom"); };
	const brokenState = buildPanelState({ runtime: makeRuntime({ sessionPrefs: brokenMap }).runtime, rawConfig: {}, skills: [] });
	assert.equal(Object.hasOwn(brokenState, "sessionPreferences"), false);
});

test("preferences write failures return the store's effective document with persisted:false", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "opengis-panel-write-"));
	try {
		const file = join(dir, "preferences.json");
		writeFileSync(file, JSON.stringify({ schemaVersion: 2, tools: {}, runtimes: { python: { path: "C:/Python" } }, updatedAt: "2026-01-01T00:00:00.000Z", source: "confirmed" }), "utf8");
		const store = createPrefsStore({ file, io: { writeFileSync() { throw Object.assign(new Error("denied"), { code: "EACCES" }); } } });
		const { runtime } = makeRuntime();
		runtime.prefs = store;
		const handler = createPanelHandler({ runtime, rawConfig: {}, skills: [] });
		const before = await call(handler, "GET", "/opengis-skill/state");
		assert.equal(before.json.preferences.count, 1);
		assert.equal(before.json.preferences.runtimes.python.path, "C:/Python");
		const removed = await call(handler, "POST", "/opengis-skill/preferences", { action: "remove", runtime: "python" });
		assert.equal(removed.status, 200);
		assert.equal(removed.json.persisted, false);
		assert.match(removed.json.warning, /EACCES|in-memory/u);
		assert.equal(removed.json.state.preferences.count, 0, "the response state uses the store's in-memory fallback document");
		assert.deepEqual(removed.json.state.preferences.runtimes, {});
		assert.equal(removed.json.state.preferences.exists, true);
		assert.equal(store.read().runtimes.python, undefined);
		// The disk file is untouched and GET /state stays read-only (still reads the old file).
		assert.equal(JSON.parse(readFileSync(file, "utf8")).runtimes.python.path, "C:/Python");
		const after = await call(handler, "GET", "/opengis-skill/state");
		assert.equal(after.json.preferences.count, 1);
		assert.equal(after.json.preferences.runtimes.python.path, "C:/Python");
		// A following clear while in memory-fallback mode also reports persisted:false with its effective doc.
		const cleared = await call(handler, "POST", "/opengis-skill/preferences", { action: "clear" });
		assert.equal(cleared.json.persisted, false);
		assert.equal(cleared.json.state.preferences.count, 0);
		assert.match(cleared.json.warning, /in-memory/u);
		// io passthrough: a read failure is reported by readPreferencesReadOnly and does not write.
		const unreadable = buildPanelState({
			runtime,
			rawConfig: {},
			skills: [],
			io: { existsSync: () => true, readFileSync() { throw Object.assign(new Error("no read"), { code: "EACCES" }); } }
		});
		assert.match(unreadable.preferences.error, /cannot read preferences/u);
		assert.equal(unreadable.preferences.count, 0);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("POST config merges minimal tool, runtime and discovery patches and removes with null", async () => {
	const base = {
		scenario: "web",
		tools: {
			gdal: { root: "C:/OSGeo4W", binaries: { gdalinfo: "C:/OSGeo4W/bin/gdalinfo.exe" }, env: { GDAL_DATA: "C:/OSGeo4W/share/gdal" } },
			qgis: { root: "C:/QGIS" }
		},
		runtimes: {
			"qgis-ltr": "C:/QGIS",
			osgeo4w: { path: "C:/OSGeo4W", env: { GDAL_DATA: "C:/OSGeo4W/share/gdal" } },
			python: { path: "C:/Python" },
			java: "C:/JDK"
		},
		discovery: { auto: true, extraPaths: ["C:/extra"], probeTimeoutMs: 1000, cacheTtlMs: 5000 }
	};
	const calls = [];
	const editor = { async edit(entry, change) { calls.push(change(structuredClone(base), { inherited: true })); } };
	const handler = createPanelHandler({ runtime: makeRuntime().runtime, rawConfig: {}, skills: [], editor, entry: { id: "opengis-skill" } });
	// One changed tool field only touches that field; untouched tools and fields stay.
	let result = await call(handler, "POST", "/opengis-skill/config", { patch: { tools: { gdal: { root: "D:/OSGeo4W" } } } });
	assert.equal(result.status, 200);
	assert.deepEqual(calls.at(-1).tools, {
		gdal: { root: "D:/OSGeo4W", binaries: { gdalinfo: "C:/OSGeo4W/bin/gdalinfo.exe" }, env: { GDAL_DATA: "C:/OSGeo4W/share/gdal" } },
		qgis: { root: "C:/QGIS" }
	});
	assert.equal(calls.at(-1).scenario, "web");
	// null removes a field; null removes an entry; untouched fields survive.
	result = await call(handler, "POST", "/opengis-skill/config", { patch: { tools: { gdal: { env: null, binaries: null }, qgis: null } } });
	assert.equal(result.status, 200);
	assert.deepEqual(calls.at(-1).tools, { gdal: { root: "C:/OSGeo4W" } });
	// An empty entry clears it; emptying the whole map drops the field.
	result = await call(handler, "POST", "/opengis-skill/config", { patch: { tools: { gdal: { root: null, binaries: null, env: null }, qgis: null } } });
	assert.equal(result.status, 200);
	assert.equal(Object.hasOwn(calls.at(-1), "tools"), false);
	// Runtime patches merge per key; aliases resolve onto the existing canonical key; string entries upgrade to objects.
	result = await call(handler, "POST", "/opengis-skill/config", { patch: { runtimes: { "qgis-lts": { path: "D:/QGIS" }, python: { env: { PYTHONPATH: "C:/lib" } } } } });
	assert.equal(result.status, 200);
	assert.deepEqual(calls.at(-1).runtimes, {
		"qgis-ltr": { path: "D:/QGIS" },
		osgeo4w: { path: "C:/OSGeo4W", env: { GDAL_DATA: "C:/OSGeo4W/share/gdal" } },
		python: { path: "C:/Python", env: { PYTHONPATH: "C:/lib" } },
		java: "C:/JDK"
	});
	// root replaces path; deleting the only field removes the runtime key.
	result = await call(handler, "POST", "/opengis-skill/config", { patch: { runtimes: { osgeo4w: { root: "D:/OSGeo4W" }, python: { path: null } } } });
	assert.equal(result.status, 200);
	assert.deepEqual(calls.at(-1).runtimes.osgeo4w, { env: { GDAL_DATA: "C:/OSGeo4W/share/gdal" }, root: "D:/OSGeo4W" });
	assert.equal(Object.hasOwn(calls.at(-1).runtimes, "python"), false);
	// Removing all fields drops the runtime; removing via alias targets the canonical key; clearing all drops the map.
	result = await call(handler, "POST", "/opengis-skill/config", { patch: { runtimes: { osgeo4w: { path: null, env: null }, "qgis-lts": null, python: null, java: null } } });
	assert.equal(result.status, 200);
	assert.equal(Object.hasOwn(calls.at(-1), "runtimes"), false);
	// A string runtime entry replaces the entry; later object patches merge into it.
	result = await call(handler, "POST", "/opengis-skill/config", { patch: { runtimes: { java: "C:/JDK2" } } });
	assert.equal(result.status, 200);
	assert.deepEqual(calls.at(-1).runtimes.java, "C:/JDK2");
	result = await call(handler, "POST", "/opengis-skill/config", { patch: { runtimes: { java: { env: { JAVA_HOME: "C:/JDK" } } } } });
	assert.equal(result.status, 200);
	assert.deepEqual(calls.at(-1).runtimes.java, { path: "C:/JDK", env: { JAVA_HOME: "C:/JDK" } });
	// A string runtime alias replaces any existing alias for the same canonical runtime.
	result = await call(handler, "POST", "/opengis-skill/config", { patch: { runtimes: { "qgis-lts": "D:/QGIS2" } } });
	assert.equal(result.status, 200);
	assert.equal(calls.at(-1).runtimes["qgis-ltr"], undefined);
	assert.equal(calls.at(-1).runtimes["qgis-lts"], "D:/QGIS2");
	// discovery merges per subfield; null deletes one field; clearing all drops the field.
	result = await call(handler, "POST", "/opengis-skill/config", { patch: { discovery: { probeTimeoutMs: 2000 } } });
	assert.equal(result.status, 200);
	assert.deepEqual(calls.at(-1).discovery, { auto: true, extraPaths: ["C:/extra"], probeTimeoutMs: 2000, cacheTtlMs: 5000 });
	result = await call(handler, "POST", "/opengis-skill/config", { patch: { discovery: { extraPaths: null, auto: false } } });
	assert.equal(result.status, 200);
	assert.deepEqual(calls.at(-1).discovery, { auto: false, probeTimeoutMs: 1000, cacheTtlMs: 5000 });
	result = await call(handler, "POST", "/opengis-skill/config", { patch: { discovery: { auto: null, extraPaths: null, probeTimeoutMs: null, cacheTtlMs: null } } });
	assert.equal(result.status, 200);
	assert.equal(Object.hasOwn(calls.at(-1), "discovery"), false);
	// Scalar fields set and delete; remember/prefer update normally.
	result = await call(handler, "POST", "/opengis-skill/config", { patch: { scenario: null, prefer: ["qgis"], remember: { enabled: false } } });
	assert.equal(result.status, 200);
	assert.equal(Object.hasOwn(calls.at(-1), "scenario"), false);
	assert.deepEqual(calls.at(-1).prefer, ["qgis"]);
	assert.deepEqual(calls.at(-1).remember, { enabled: false });
	// Non-record tools/runtimes/discovery pass through and are rejected by config validation.
	for (const patch of [{ tools: "bad" }, { runtimes: "bad" }, { discovery: "bad" }, { remember: "bad" }]) {
		const invalid = await call(handler, "POST", "/opengis-skill/config", { patch });
		assert.equal(invalid.status, 400, JSON.stringify(patch));
		assert.equal(invalid.json.error.code, "CONFIG_REJECTED", JSON.stringify(patch));
	}
	// A non-record tools patch with an unknown library still fails validation rather than being dropped.
	const unknownTool = await call(handler, "POST", "/opengis-skill/config", { patch: { tools: { bogus: { root: "C:/x" } } } });
	assert.equal(unknownTool.status, 400);
	assert.equal(unknownTool.json.error.code, "CONFIG_REJECTED");
});

test("panel helpers tolerate malformed entries, streams, destroy failures and hostile errors", async () => {
	const { runtime } = makeRuntime();
	const editor = makeEditor();
	const handler = createPanelHandler({ runtime, rawConfig: {}, skills: [], editor: editor.editor, entry: editor.entry });
	// Non-record tool/runtime entries are passed through to validation rather than dropped.
	const badTool = await call(handler, "POST", "/opengis-skill/config", { patch: { tools: { gdal: "C:/bad" } } });
	assert.equal(badTool.status, 400);
	assert.equal(badTool.json.error.code, "CONFIG_REJECTED");
	const badRuntime = await call(handler, "POST", "/opengis-skill/config", { patch: { runtimes: { python: 123 } } });
	assert.equal(badRuntime.status, 400);
	assert.equal(badRuntime.json.error.code, "CONFIG_REJECTED");
	assert.equal(editor.calls.length, 0);
	// A request stream that fails mid-read surfaces as a structured 500 instead of hanging.
	const streamHandler = createPanelHandler({ runtime, rawConfig: {}, skills: [] });
	const streamRes = {
		status: 0,
		headers: {},
		body: "",
		writeHead(status, headers) { this.status = status; this.headers = headers; },
		end(text) { this.body = text ?? ""; }
	};
	await streamHandler({ method: "POST", url: "/opengis-skill/config", headers: { ...POST_HEADERS }, async *[Symbol.asyncIterator]() { throw new Error("stream broken"); } }, streamRes);
	assert.equal(streamRes.status, 500);
	assert.match(JSON.parse(streamRes.body).error.message, /stream broken/u);
	// A request whose destroy() throws still yields BODY_TOO_LARGE.
	const destroyThrows = await call(streamHandler, "POST", "/opengis-skill/config", undefined, {
		chunks: ["{}"],
		headers: { "content-length": String(300 * 1024) },
		req: { destroy() { throw new Error("destroy boom"); } }
	});
	assert.equal(destroyThrows.status, 413);
	// A response whose writeHead throws is destroyed and never throws out of the handler.
	const headBroken = await call(streamHandler, "GET", "/opengis-skill/state", undefined, {
		res: { writeHead() { throw new Error("head boom"); }, destroy() { this.destroyed = true; } }
	});
	assert.equal(headBroken.res.destroyed, true);
	assert.equal(headBroken.res.body, "");
	// A response whose destroy() also throws is tolerated.
	const bothBroken = await call(streamHandler, "GET", "/opengis-skill/state", undefined, {
		res: {
			writeHead(status) { this.status = status; this.headersSent = true; },
			end() { throw new Error("end boom"); },
			destroy() { throw new Error("destroy boom"); }
		}
	});
	assert.equal(bothBroken.res.status, 200);
	// Array-valued headers are read as their first element; non-string header values are ignored.
	const arrayType = await call(streamHandler, "POST", "/opengis-skill/refresh", {}, { headers: { "content-type": ["application/json"] } });
	assert.equal(arrayType.status, 200);
	const numericType = await call(streamHandler, "POST", "/opengis-skill/refresh", {}, { headers: { "content-type": 42 } });
	assert.equal(numericType.status, 415);
	const ftpOrigin = await call(streamHandler, "POST", "/opengis-skill/refresh", {}, { headers: { origin: "ftp://localhost" } });
	assert.equal(ftpOrigin.status, 403);
	// A hostile thrown object with throwing getters still yields a stable 500.
	const hostile = {};
	Object.defineProperty(hostile, "status", { get() { throw new Error("status boom"); } });
	Object.defineProperty(hostile, "code", { get() { throw new Error("code boom"); } });
	const hostileHandler = createPanelHandler({ runtime, rawConfig: {}, skills: [], editor: { async edit() { throw hostile; } }, entry: {} });
	const hostileResult = await call(hostileHandler, "POST", "/opengis-skill/config", { patch: { prefer: ["gdal"] } });
	assert.equal(hostileResult.status, 500);
	assert.equal(hostileResult.json.error.code, "INTERNAL_ERROR");
	assert.equal(hostileResult.json.error.message, "[object Object]");
	// A missing logger and a logger without warn() are both safe for unexpected errors.
	const noLogger = await call(createPanelHandler({ runtime, rawConfig: {}, skills: [], editor: { async edit() { throw new Error("boom"); } }, entry: {}, logger: {} }), "POST", "/opengis-skill/config", { patch: { prefer: ["gdal"] } });
	assert.equal(noLogger.status, 500);
	// preferences existence probing failure while answering a write failure is tolerated.
	const probeRuntime = makeRuntime();
	probeRuntime.runtime.prefs.file = "C:/missing/preferences.json";
	probeRuntime.runtime.prefs.clear = () => ({ persisted: false, error: "EACCES" });
	const probeHandler = createPanelHandler({
		runtime: probeRuntime.runtime,
		rawConfig: {},
		skills: [],
		io: { get existsSync() { throw new Error("io boom"); } }
	});
	const probeResult = await call(probeHandler, "POST", "/opengis-skill/preferences", { action: "clear" });
	assert.equal(probeResult.status, 200);
	assert.equal(probeResult.json.persisted, false);
	assert.equal(probeResult.json.state.preferences.exists, false);
	assert.match(probeResult.json.warning, /EACCES/u);
	// A string thrown from clearSessionOverrides is reported without crashing.
	const stringClear = makeRuntime();
	stringClear.runtime.clearSessionOverrides = () => { throw "clear string"; };
	stringClear.runtime.sessionPrefs = new Map([["gdal", { root: "C:/x" }]]);
	const stringHandler = createPanelHandler({ runtime: stringClear.runtime, rawConfig: {}, skills: [] });
	const stringCleared = await call(stringHandler, "POST", "/opengis-skill/preferences", { action: "clear" });
	assert.equal(stringCleared.status, 200);
	assert.match(stringCleared.json.warning, /clear string/u);
	assert.equal(stringClear.runtime.sessionPrefs.size, 0);
	// A failing delete() on a custom overlay container is reported as a warning, not a 500.
	const deleteDoc = { schemaVersion: 2, tools: {}, runtimes: {}, updatedAt: "2026-01-01T00:00:00.000Z", source: "confirmed" };
	const deleteRuntime = {
		config: normalizeConfig({}),
		prefs: { file: undefined, read: () => deleteDoc, clear() { return { persisted: true, error: null }; }, saveTools() { return { persisted: true, error: null }; }, saveRuntimes() { return { persisted: true, error: null }; } },
		sessionRuntimes: { get() { return undefined; }, entries() { return [["qgis-ltr", { path: "C:/x" }]]; }, delete() { throw new Error("delete boom"); } },
		discovery: { discover: () => ({ snapshot: { checkedAt: null, tools: {}, runtimes: {} } }), invalidate() {} }
	};
	const deleteHandler = createPanelHandler({ runtime: deleteRuntime, rawConfig: {}, skills: [] });
	const deleteResult = await call(deleteHandler, "POST", "/opengis-skill/preferences", { action: "remove", library: "qgis-lts" });
	assert.equal(deleteResult.status, 200);
	assert.match(deleteResult.json.warning, /delete boom/u);
	// registerPanelRoutes tolerates a throwing logger and a missing logger.
	assert.doesNotThrow(() => registerPanelRoutes({ register() { throw new Error("route clash"); } }));
	const silentDispose = registerPanelRoutes({ register() { throw new Error("route clash"); } }, { logger: { warn() { throw new Error("log down"); } } });
	assert.equal(typeof silentDispose, "function");
	assert.doesNotThrow(() => silentDispose());
});

test("panel clears session overrides through the real plugin runtime helper", async () => {
	let invalidated = 0;
	const prefsDoc = { schemaVersion: 2, tools: {}, runtimes: {}, updatedAt: "2026-01-01T00:00:00.000Z", source: "confirmed" };
	const runtime = createPluginRuntime({
		config: normalizeConfig({}),
		prefs: {
			file: undefined,
			read: () => prefsDoc,
			clear() { return { persisted: true, error: null }; },
			saveTools(tools) { prefsDoc.tools = { ...tools }; return { persisted: true, error: null }; },
			saveRuntimes(runtimes) { prefsDoc.runtimes = { ...runtimes }; return { persisted: true, error: null }; }
		},
		discovery: {
			discover() { return { snapshot: { checkedAt: "2026-05-06T00:00:00.000Z", tools: {}, runtimes: {} }, cached: false, cachedAt: "2026-05-06T00:00:00.000Z", ttlMs: 0 }; },
			invalidate() { invalidated += 1; }
		}
	});
	runtime.sessionRuntimes.set("osgeo4w", { path: "C:/SessionOSGeo" });
	runtime.sessionPrefs.set("gdal", { root: "C:/SessionGDAL" });
	const handler = createPanelHandler({ runtime, rawConfig: {}, skills: [] });
	const before = buildPanelState({ runtime, rawConfig: {}, skills: [] });
	assert.equal(before.sessionPreferences.count, 2);
	assert.equal(runtime.prefsView.read().runtimes.osgeo4w.path, "C:/SessionOSGeo");
	assert.equal(runtime.prefsView.read().tools.gdal.root, "C:/SessionGDAL");
	const cleared = await call(handler, "POST", "/opengis-skill/preferences", { action: "clear" });
	assert.equal(cleared.status, 200);
	assert.equal(cleared.json.persisted, true);
	assert.equal(runtime.sessionRuntimes.size, 0);
	assert.equal(runtime.sessionPrefs.size, 0);
	assert.deepEqual(runtime.prefsView.read().runtimes, {});
	assert.deepEqual(runtime.prefsView.read().tools, {});
	assert.equal(cleared.json.state.sessionPreferences, undefined);
	assert.equal(invalidated >= 1, true, "clearSessionOverrides invalidates discovery");
	// Single-entry removal through the real runtime maps also updates the merged preference view.
	runtime.sessionRuntimes.set("osgeo4w", { path: "C:/SessionOSGeo" });
	runtime.sessionPrefs.set("gdal", { root: "C:/SessionGDAL" });
	const removed = await call(handler, "POST", "/opengis-skill/preferences", { action: "remove", library: "gdal" });
	assert.equal(removed.status, 200);
	assert.equal(removed.json.removed, "tool");
	assert.equal(runtime.sessionPrefs.size, 0);
	assert.equal(runtime.prefsView.read().tools.gdal, undefined);
	assert.equal(runtime.prefsView.read().runtimes.osgeo4w.path, "C:/SessionOSGeo", "other session overlays remain");
	const afterRemove = buildPanelState({ runtime, rawConfig: {}, skills: [] });
	assert.equal(afterRemove.sessionPreferences.count, 1);
	assert.equal(afterRemove.sessionPreferences.runtimes.osgeo4w.path, "C:/SessionOSGeo");
});
