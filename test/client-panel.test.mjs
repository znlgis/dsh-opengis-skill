import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

/**
 * Behavior tests for the browser half (client.js).
 *
 * The file is a classic script that registers a lazy factory on
 * window.__ModuleLoader__, so it is executed inside a vm context rather than
 * imported: that mirrors the DSH Web client and keeps the browser bundle out
 * of Node's coverage denominator (the coverage gate measures Host modules).
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLIENT_FILE = join(root, "client.js");
const SOURCE = readFileSync(CLIENT_FILE, "utf8");
const packageJson = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const PACKAGE_NAME = "@dsh-gis/dsh-opengis-skill";

/** Load the module face from a fresh vm context with injectable globals. */
function loadClient(globals = {}) {
	let registration;
	const extraWindow = globals.window && typeof globals.window === "object" ? globals.window : {};
	const { window: _ignoredWindow, ...restGlobals } = globals;
	const sandbox = {
		window: { ...extraWindow, __ModuleLoader__: { load(entry) { registration = entry; } } },
		document: undefined,
		navigator: undefined,
		fetch: undefined,
		setTimeout,
		clearTimeout,
		AbortController,
		console,
		...restGlobals
	};
	vm.runInNewContext(SOURCE, sandbox, { filename: "client.js" });
	assert.ok(registration !== undefined, "client.js must register with window.__ModuleLoader__");
	return { registration, sandbox };
}

/** Minimal React shim with a fixed-order hook cursor and runnable effects. */
function createFakeReact() {
	const hooks = [];
	const effects = [];
	let cursor = 0;
	const cleanups = [];
	const React = {
		createElement(type, props, ...children) {
			return { type, props: props ?? {}, children: children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false) };
		},
		useState(initial) {
			const index = cursor++;
			if (hooks.length <= index) hooks[index] = typeof initial === "function" ? initial() : initial;
			return [hooks[index], (value) => { hooks[index] = typeof value === "function" ? value(hooks[index]) : value; }];
		},
		useEffect(fn) {
			const index = cursor++;
			if (hooks.length <= index) { hooks[index] = true; effects.push({ fn, index }); }
		},
		useRef(initial) {
			const index = cursor++;
			if (hooks.length <= index) hooks[index] = { current: initial };
			return hooks[index];
		}
	};
	return {
		React,
		begin() { cursor = 0; },
		flushEffects() {
			const pending = effects.splice(0);
			for (const entry of pending) {
				const cleanup = entry.fn();
				if (typeof cleanup === "function") cleanups.push(cleanup);
			}
		},
		cleanup() { for (const fn of cleanups.splice(0)) fn(); }
	};
}

/** Build the module face with a fake require and return helpers. */
function instantiate(globals = {}) {
	const { registration, sandbox } = loadClient(globals);
	const fake = createFakeReact();
	const moduleFace = registration.factory((name) => {
		if (name === "react") return fake.React;
		throw new Error("unexpected require: " + name);
	});
	return { registration, sandbox, fake, moduleFace };
}

/** Walk a createElement tree. */
function walk(node, visit) {
	if (node === null || node === undefined || node === false) return;
	if (Array.isArray(node)) { for (const child of node) walk(child, visit); return; }
	if (typeof node !== "object") return;
	if (typeof node.type === "function") {
		const rendered = node.type({ ...(node.props ?? {}), children: node.children });
		walk(rendered, visit);
		return;
	}
	visit(node);
	for (const child of node.children ?? []) walk(child, visit);
}

/** Collect the text content of one tree. */
function textOf(node) {
	const parts = [];
	const visit = (value) => {
		if (value === null || value === undefined || value === false) return;
		if (typeof value === "string" || typeof value === "number") { parts.push(String(value)); return; }
		if (Array.isArray(value)) { for (const child of value) visit(child); return; }
		if (typeof value.type === "function") { visit(value.type({ ...(value.props ?? {}), children: value.children })); return; }
		for (const child of value.children ?? []) visit(child);
	};
	visit(node);
	return parts.join(" ");
}

/** Find the first element whose text includes the needle and that has the given prop. */
function findByText(node, needle, prop = "onClick") {
	let match = null;
	walk(node, (element) => {
		if (match !== null) return;
		if (element.props && typeof element.props[prop] === "function" && textOf(element).includes(needle)) match = element;
	});
	return match;
}

/** Wait until pending promise chains settle. */
async function settle() {
	await new Promise((resolve) => setTimeout(resolve, 0));
	await new Promise((resolve) => setTimeout(resolve, 0));
}

const SAMPLE_STATE = {
	ok: true,
	plugin: { name: PACKAGE_NAME, version: "0.9.0", routePrefix: "/opengis-skill" },
	catalog: { scenario: "web", groups: ["data"], skills: [], exclude: ["pdal"], total: 45, visible: 3 },
	options: {
		scenarios: ["web", "server", "data", "all"],
		groups: ["desktop", "data", "web"],
		groupDescriptions: { web: "Web" },
			libraries: [{ id: "gdal", label: "GDAL/OGR", runtime: "osgeo4w" }, { id: "qgis", label: "QGIS", runtime: "qgis" }, { id: "docker", label: "Docker", runtime: "docker" }],
			runtimes: [
				{ id: "python", label: "Python 解释器", kind: "language", skills: 5 },
				{ id: "java", label: "Java 运行时（JDK/JRE）", kind: "language", skills: 4 },
				{ id: "dotnet", label: ".NET 运行时/SDK", kind: "language", skills: 7 },
				{ id: "docker", label: "Docker CLI", kind: "container", skills: 6 },
				{ id: "node", label: "Node 依赖工作区", kind: "node", skills: 8 },
				{ id: "osgeo4w", label: "OSGeo4W 安装根目录", kind: "bundle", skills: 8 },
				{ id: "qgis", label: "QGIS（正式版）", kind: "bundle", skills: 3 },
				{ id: "qgis-ltr", label: "QGIS LTS（长期支持版）", kind: "bundle", skills: 3 }
			],
			categories: [{ id: "bundle", label: "OSGeo4W 套装" }, { id: "qgis", label: "QGIS 套装" }, { id: "service", label: "容器与服务" }],
			skills: ["gdal", "qgis", "pdal"]
		},
		config: {
			runtimes: { osgeo4w: { path: "C:/OSGeo4W", env: { GDAL_DATA: "C:/OSGeo4W/share/gdal" } }, "qgis-ltr": "C:/Program Files/QGIS 3.44.15", node: { path: "C:/ws" } },
			tools: { gdal: { root: "C:/OSGeo4W", binaries: { gdalinfo: "C:/OSGeo4W/bin/gdalinfo.exe" }, env: { GDAL_DATA: "C:/OSGeo4W/share/gdal" } } },
		discovery: { auto: false, extraPaths: ["C:/extra"], probeTimeoutMs: 2000, cacheTtlMs: 60000 },
		prefer: ["gdal"],
		remember: { enabled: false },
		error: null
	},
	discovery: { checkedAt: "2026-01-02T00:00:00.000Z", auto: false, extraPaths: ["C:/extra"], probeTimeoutMs: 2000, cacheTtlMs: 60000, available: 2, runtimesAvailable: 4, sources: { path: 1, missing: 1 }, runtimeSources: { config: 1, "known-dir": 1, missing: 6 } },
	runtimes: [
		{ id: "python", label: "Python 解释器", kind: "language", category: "python", found: false, source: "missing", path: null, executable: null, root: null, prefix: null, workdir: null, version: null, libraries: [], covers: ["shapely"], skills: 5, checked: [], error: null, configured: null },
		{ id: "java", label: "Java 运行时（JDK/JRE）", kind: "language", category: "java", found: true, source: "known-dir", path: "C:/JDK/bin/java.exe", executable: "C:/JDK/bin/java.exe", root: "C:/JDK", prefix: null, workdir: null, version: "25.0.5", libraries: ["geotools"], covers: ["geotools"], skills: 4, checked: ["C:/JDK/bin"], error: null, configured: null },
		{ id: "dotnet", label: ".NET 运行时/SDK", kind: "language", category: "dotnet", found: false, source: "missing", path: null, executable: null, root: null, prefix: null, workdir: null, version: null, libraries: [], covers: [], skills: 7, checked: [], error: "not found", configured: null },
		{ id: "docker", label: "Docker CLI", kind: "container", category: "service", found: false, source: "missing", path: null, executable: null, root: null, prefix: null, workdir: null, version: null, libraries: [], covers: ["postgis"], skills: 6, checked: [], error: null, configured: null },
		{ id: "node", label: "Node 依赖工作区", kind: "node", category: "node", found: true, source: "config", path: "C:/ws", executable: null, root: "C:/ws", prefix: null, workdir: "C:/ws", version: null, libraries: [], covers: [], skills: 8, checked: ["C:/ws"], error: null, configured: { path: "C:/ws" } },
		{ id: "osgeo4w", label: "OSGeo4W 安装根目录", kind: "bundle", category: "bundle", found: true, source: "config", path: "C:/OSGeo4W", executable: "C:/OSGeo4W/bin/gdalinfo.exe", root: "C:/OSGeo4W", prefix: null, workdir: null, version: null, libraries: ["gdal"], covers: ["gdal"], skills: 8, checked: ["C:/OSGeo4W"], error: null, configured: { path: "C:/OSGeo4W" } },
		{ id: "qgis", label: "QGIS（正式版）", kind: "bundle", category: "qgis", found: false, source: "missing", path: null, executable: null, root: null, prefix: null, workdir: null, version: null, libraries: [], covers: ["qgis"], skills: 3, checked: [], error: null, configured: null },
		{ id: "qgis-ltr", label: "QGIS LTS（长期支持版）", kind: "bundle", category: "qgis", found: true, source: "config", path: "C:/QGIS/apps/qgis-ltr/bin/qgis_process.exe", executable: "C:/QGIS/apps/qgis-ltr/bin/qgis_process.exe", root: "C:/QGIS", prefix: "C:/QGIS/apps/qgis-ltr", workdir: null, version: "3.44.17", libraries: ["qgis"], covers: ["qgis"], skills: 3, checked: ["C:/Program Files/QGIS 3.44.15"], error: null, configured: "C:/Program Files/QGIS 3.44.15" }
	],
	categories: [
		{ id: "bundle", label: "OSGeo4W 套装", description: "一个 OSGeo4W 根目录", runtimes: [], libraries: [{ id: "gdal", label: "GDAL/OGR", runtime: "osgeo4w", found: true, source: "path", root: "C:/OSGeo4W", binaries: { gdalinfo: { path: "C:/OSGeo4W/bin/gdalinfo.exe", version: "3.13.4" } }, python: null, node: null, images: {}, env: {}, checked: ["config"], error: null }], skills: 8, found: true },
		{ id: "qgis", label: "QGIS 套装", description: "QGIS 正式版与 LTS", runtimes: [], libraries: [{ id: "qgis", label: "QGIS", runtime: "qgis-ltr", found: true, source: "config", root: "C:/QGIS", binaries: { qgis_process: { path: "C:/QGIS/apps/qgis-ltr/bin/qgis_process.exe", version: "3.44.17" } }, python: { interpreter: "C:/QGIS/bin/python.exe", module: "qgis", version: "3.44.17" }, node: null, images: {}, env: {}, checked: [], error: "qgis_process not found" }], skills: 3, found: true },
		{ id: "service", label: "容器与服务", description: "由 Docker 提供", runtimes: [], libraries: [{ id: "geoserver", label: "GeoServer", runtime: "docker", found: false, source: "missing", root: null, binaries: {}, python: null, node: null, images: { "docker.osgeo.org/geoserver": { present: false, id: null }, geoserver: { present: false, id: null } }, env: {}, checked: [], error: null }], skills: 2, found: false }
	],
	services: {
		docker: { id: "docker", found: false, source: "missing", executable: null, path: null, version: null },
		services: [
			{ skill: "geoserver", library: "geoserver", label: "GeoServer", images: [{ image: "docker.osgeo.org/geoserver", present: false, id: null }, { image: "geoserver", present: false, id: null }], shared: ["geoserver", "geoserver-rest-api"], found: false, source: "missing" }
		]
	},
	tools: [
		{ id: "gdal", label: "GDAL/OGR", runtime: "osgeo4w", found: true, source: "path", root: "C:/OSGeo4W", binaries: { gdalinfo: { path: "C:/OSGeo4W/bin/gdalinfo.exe", version: "3.13.4" } }, python: null, node: null, images: {}, env: { GDAL_DATA: "C:/OSGeo4W/share/gdal" }, checked: ["config", "C:/OSGeo4W/bin"], error: null },
		{ id: "qgis", label: "QGIS", runtime: "qgis-ltr", found: false, source: "missing", root: null, binaries: {}, python: { version: "3.12" }, node: null, images: {}, env: {}, checked: ["C:/QGIS"], error: "qgis_process not found" }
	],
	preferences: { file: "C:/Users/x/.dsh/plugin-data/opengis-skill/preferences.json", exists: true, error: null, runtimes: { python: { path: "C:/Python/python.exe" }, "qgis-ltr": { path: "C:/QGIS-LTR" } }, tools: { gdal: { root: "C:/OSGeo4W" } }, count: 3, runtimeCount: 2, toolCount: 1 },
	editable: { config: true, preferences: true, reason: null }
};

test("package.json declares the web client module the same way as the DSH template", () => {
	assert.equal(packageJson.exports["./client"], "./client.js");
	assert.equal(packageJson.files.includes("client.js"), true, "client.js must be shipped");
	assert.equal(packageJson.dsh.client.platform, "web");
	assert.equal(packageJson.dsh.client.immediately, true);
	assert.equal(Array.isArray(packageJson.dsh.client.inject), true);
	assert.equal(packageJson.dsh.client.inject.includes("@deepseek-ai/dsh-client-ui-conversation"), true);
	assert.equal(packageJson.dsh.client.inject.includes("@deepseek-ai/dsh-client-ui-settings"), true);
	assert.deepEqual(packageJson.dsh.client.external, []);
	const { registration } = loadClient();
	assert.equal(registration.id, packageJson.name);
	assert.equal(typeof registration.factory, "function");
});

test("the module face exposes inject slots and apply", () => {
	const { moduleFace } = instantiate();
	assert.deepEqual([...moduleFace.inject], ["slots"]);
	assert.equal(typeof moduleFace.apply, "function");
	assert.equal(typeof moduleFace.__test.Panel, "function");
	assert.equal(typeof moduleFace.__test.detectLang, "function");
});

test("apply injects the stylesheet and registers the bundle config slot under the package key", () => {
	const appended = [];
	const removed = [];
	const head = { appendChild(node) { node.parentNode = head; appended.push(node); }, removeChild(node) { removed.push(node); node.parentNode = null; } };
	const document = {
		head,
		documentElement: { lang: "zh-CN" },
		createElement(tag) { return { tag, dataset: {}, textContent: "" }; }
	};
	const effects = [];
	const ctx = {
		get(name) { return name === "slots" ? { inject(name, factory) { effects.push(["inject", name, factory]); return factory(); }, register(options, component) { effects.push(["register", options, component]); return () => effects.push(["dispose-slot"]); } } : undefined; },
		effect(fn, label) { return fn(); },
		logger: { warn() {} }
	};
	const { moduleFace } = instantiate({ document });
	moduleFace.apply(ctx);
	assert.equal(appended.length, 1);
	assert.equal(appended[0].tag, "style");
	assert.equal(appended[0].dataset.plugin, PACKAGE_NAME);
	assert.match(appended[0].textContent, /\.ogis-panel/u);
	const inject = effects.find((entry) => entry[0] === "inject");
	assert.equal(inject[1], "plugins.bundle.config");
	const register = effects.find((entry) => entry[0] === "register");
	assert.equal(register[1].name, "plugins.bundle.config");
	assert.equal(register[1].key, PACKAGE_NAME);
	assert.equal(typeof register[2], "function");
	// The injected style is removed when the effect disposer runs.
	const disposers = [];
	const ctx2 = {
		get: () => ({ inject: (_name, factory) => factory(), register: () => () => {} }),
		effect(fn) { disposers.push(fn()); }
	};
	moduleFace.apply(ctx2);
	assert.equal(typeof disposers[0], "function");
	disposers[0]();
	assert.equal(removed.length, 1);
});

test("apply without document still mounts the slot and a throwing style setup is contained", () => {
	const warnings = [];
	const registered = [];
	const ctx = {
		get: () => ({ inject: (_name, factory) => factory(), register: (options) => { registered.push(options); return () => {}; } }),
		logger: { warn: (message) => warnings.push(String(message)) }
	};
	const { moduleFace } = instantiate({ document: undefined });
	assert.doesNotThrow(() => moduleFace.apply(ctx));
	assert.equal(registered.length, 1);
	assert.equal(registered[0].key, PACKAGE_NAME);
	assert.equal(warnings.length, 0);
	// createElement throws: warn and keep going.
	const throwingDocument = { head: {}, createElement() { throw new Error("no dom"); } };
	const { moduleFace: m2 } = instantiate({ document: throwingDocument });
	assert.doesNotThrow(() => m2.apply(ctx));
	assert.equal(registered.length, 2);
	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /style injection failed/u);
	// A style removal that throws is swallowed.
	const badHead = {
		appendChild(node) { node.parentNode = { removeChild() { throw new Error("gone"); } }; },
		removeChild() {}
	};
	const disposers = [];
	const { moduleFace: m3 } = instantiate({ document: { head: badHead, createElement: () => ({ dataset: {}, textContent: "" }) } });
	m3.apply({ get: () => ({ inject: (_n, f) => f(), register: () => () => {} }), effect: (fn) => disposers.push(fn()) });
	assert.doesNotThrow(() => disposers[0]());
});

test("apply degrades safely without a slots service or a working registration", () => {
	const warnings = [];
	const ctx = { get: () => undefined, logger: { warn: (message) => warnings.push(String(message)) } };
	const { moduleFace } = instantiate();
	assert.doesNotThrow(() => moduleFace.apply(ctx));
	assert.equal(warnings.length, 1);
	assert.match(warnings[0], /slots service unavailable/u);
	// ctx.slots fallback is used when get() returns nothing.
	const registered = [];
	moduleFace.apply({ slots: { inject: (_n, f) => f(), register: (options) => { registered.push(options); return () => {}; } }, logger: { warn() {} } });
	assert.equal(registered.length, 1);
	// No get() and no slots: warn once, no throw.
	const warnings2 = [];
	assert.doesNotThrow(() => moduleFace.apply({ logger: { warn: (message) => warnings2.push(String(message)) } }));
	assert.equal(warnings2.length, 1);
	// A throwing ctx.get falls back to ctx.slots.
	const warnings3 = [];
	moduleFace.apply({ get() { throw new Error("no service"); }, slots: { inject: (_n, f) => f(), register: () => () => {} }, logger: { warn: (message) => warnings3.push(String(message)) } });
	assert.equal(warnings3.length, 0);
	// slots.inject throws: warned, not rethrown.
	const warnings4 = [];
	const throwingInject = { get: () => ({ inject() { throw new Error("inject boom"); }, register() { return () => {}; } }), logger: { warn: (message) => warnings4.push(String(message)) } };
	assert.doesNotThrow(() => moduleFace.apply(throwingInject));
	assert.match(warnings4[0], /bundle config inject failed/u);
	// slots.register throws: warned, disposer returned.
	const warnings5 = [];
	const throwingRegister = { get: () => ({ inject: (_n, f) => f(), register() { throw new Error("register boom"); } }), logger: { warn: (message) => warnings5.push(String(message)) } };
	assert.doesNotThrow(() => moduleFace.apply(throwingRegister));
	assert.match(warnings5[0], /bundle config mount failed/u);
	// A missing logger never breaks apply.
	assert.doesNotThrow(() => moduleFace.apply({ get: () => undefined }));
	// effect() that throws inside style setup is not treated as a mount failure.
	const warnings6 = [];
	const ctxEffectThrows = { get: () => undefined, effect() { throw new Error("effect boom"); }, logger: { warn: (message) => warnings6.push(String(message)) } };
	assert.throws(() => moduleFace.apply(ctxEffectThrows), /effect boom/u);
});

test("detectLang follows ctx.locale, the locale service, html lang and navigator", () => {
	const { moduleFace } = instantiate();
	const detect = moduleFace.__test.detectLang;
	assert.equal(detect(undefined), "zh");
	assert.equal(detect({ locale: "zh-CN" }), "zh");
	assert.equal(detect({ locale: "en-US" }), "en");
	assert.equal(detect({ locale: "fr-FR" }), "en");
	assert.equal(detect({ get: (name) => (name === "locale" ? { getLocale: () => ({ active: "en-GB" }) } : undefined) }), "en");
	assert.equal(detect({ get: () => ({ getLocale: () => ({ locale: "zh" }) }) }), "zh");
	assert.equal(detect({ get: () => ({ locale: "en" }) }), "en");
	assert.equal(detect({ get: () => ({ getLocale: () => ({}) }) }), "zh");
	assert.equal(detect({ get: () => ({ locale: "zh-TW" }) }), "zh");
	assert.equal(detect({ get: () => ({}) }), "zh");
	const { moduleFace: withHtml } = instantiate({ document: { documentElement: { lang: "en-US" } }, navigator: { language: "zh-CN" } });
	assert.equal(withHtml.__test.detectLang({}), "en");
	const { moduleFace: withNav } = instantiate({ document: { documentElement: { lang: "" } }, navigator: { language: "zh-CN" } });
	assert.equal(withNav.__test.detectLang({}), "zh");
	const { moduleFace: withNavEn } = instantiate({ document: { documentElement: {} }, navigator: { language: "en-US" } });
	assert.equal(withNavEn.__test.detectLang({}), "en");
	const { moduleFace: withNoLocale } = instantiate({ document: { documentElement: {} }, navigator: {} });
	assert.equal(withNoLocale.__test.detectLang({}), "zh");
	const throwingGet = { get() { throw new Error("boom"); }, locale: 42 };
	assert.equal(detect(throwingGet), "zh");
});

test("translate returns localized strings and falls back cleanly", () => {
	const { moduleFace } = instantiate();
	const { translate } = moduleFace.__test;
	assert.equal(translate("zh", "title"), "OpenGIS 技能包设置");
	assert.equal(translate("en", "title"), "OpenGIS Skills settings");
	assert.equal(translate("en", "save"), "Save configuration");
	assert.equal(translate("fr", "title"), "OpenGIS 技能包设置");
	assert.equal(translate("en", "doesNotExist"), "doesNotExist");
	assert.equal(translate("zh", "sourceLabels")["known-dir"], "常见安装目录");
	assert.equal(translate("en", "sourceLabels").preference, "Remembered");
});

test("form helpers parse lists and maps and build a normalized patch", () => {
	const { moduleFace } = instantiate();
	const { parseLines, parseMap, formatMap, makeDraft, buildPatch } = moduleFace.__test;
	assert.deepEqual([...parseLines("a\nb, c\n\nd")], ["a", "b", "c", "d"]);
	assert.deepEqual([...parseLines("")], []);
	assert.deepEqual([...parseLines(undefined)], []);
	assert.deepEqual({ ...parseMap("A=1\nB = 2\n\nbadline\n=empty\nC=\nD=x=y") }, { A: "1", B: "2", C: "", D: "x=y" });
	assert.deepEqual({ ...parseMap("") }, {});
	assert.deepEqual({ ...parseMap(null) }, {});
	assert.equal(formatMap({ A: "1", B: "2" }), "A=1\nB=2");
	assert.equal(formatMap(undefined), "");
	assert.equal(makeDraft(null), null);
	assert.equal(makeDraft({}), null);
	const draft = makeDraft(SAMPLE_STATE);
	assert.equal(draft.scenario, "web");
	assert.equal(draft.groups, "data");
	assert.equal(draft.skills, "");
	assert.equal(draft.exclude, "pdal");
	assert.equal(draft.auto, false);
	assert.equal(draft.extraPaths, "C:/extra");
	assert.equal(draft.probeTimeoutMs, "2000");
	assert.equal(draft.cacheTtlMs, "60000");
	assert.equal(draft.prefer, "gdal");
	assert.equal(draft.remember, false);
	assert.equal(draft.tools.gdal.root, "C:/OSGeo4W");
	assert.equal(draft.tools.gdal.binaries, "gdalinfo=C:/OSGeo4W/bin/gdalinfo.exe");
	assert.equal(draft.tools.gdal.env, "GDAL_DATA=C:/OSGeo4W/share/gdal");
	assert.equal(draft.addTool, "");
	assert.equal(draft.runtimes.osgeo4w.path, "C:/OSGeo4W");
	assert.equal(draft.runtimes.osgeo4w.env, "GDAL_DATA=C:/OSGeo4W/share/gdal");
	assert.equal(draft.runtimes["qgis-ltr"].path, "C:/Program Files/QGIS 3.44.15");
	assert.equal(draft.runtimes["qgis-ltr"].env, "");
	assert.equal(draft.runtimes.node.path, "C:/ws");
	assert.equal(draft.runtimes.python.path, "");
	assert.equal(draft.runtimes.java.env, "");
	// Defaults when discovery/remember chunks are missing.
	const sparse = makeDraft({ catalog: {}, config: {}, runtimes: [] });
	assert.equal(sparse.auto, true);
	assert.equal(sparse.probeTimeoutMs, "3000");
	assert.equal(sparse.cacheTtlMs, "300000");
	assert.equal(sparse.remember, true);
	assert.equal(sparse.extraPaths, "");
	assert.equal(sparse.scenario, "");
	assert.deepEqual(JSON.parse(JSON.stringify(sparse.runtimes)), {});
	// Options-only state synthesizes runtime slots from options.runtimes even without state.runtimes.
	const optionsOnly = makeDraft({ catalog: {}, config: {}, options: { runtimes: [{ id: "python" }, { id: "java" }, "qgis"] } });
	assert.deepEqual(Object.keys(optionsOnly.runtimes), ["python", "java", "qgis"]);
	assert.equal(optionsOnly.runtimes.python.path, "");
	// A draft with empty maps builds nulls so the raw fields are removed.
	const cleared = {
		scenario: "", groups: "", skills: "", exclude: "", auto: true, extraPaths: "", probeTimeoutMs: "abc", cacheTtlMs: "", prefer: "", remember: true,
		runtimes: { python: { path: "  ", env: "" }, java: { path: "", env: "" } },
		tools: { gdal: { root: "  ", binaries: "", env: "" } }
	};
	assert.deepEqual(JSON.parse(JSON.stringify(buildPatch(cleared))), {
		scenario: null, groups: null, skills: null, exclude: null,
		discovery: { auto: true, extraPaths: [], probeTimeoutMs: 3000, cacheTtlMs: 300000 },
		prefer: [], remember: { enabled: true }, runtimes: null, tools: null
	});
	assert.deepEqual(JSON.parse(JSON.stringify(buildPatch(null))), {});
	const patch = buildPatch(draft);
	assert.deepEqual(JSON.parse(JSON.stringify(patch)), {
		scenario: "web", groups: ["data"], skills: null, exclude: ["pdal"],
		discovery: { auto: false, extraPaths: ["C:/extra"], probeTimeoutMs: 2000, cacheTtlMs: 60000 },
		prefer: ["gdal"], remember: { enabled: false },
		runtimes: {
			osgeo4w: { path: "C:/OSGeo4W", env: { GDAL_DATA: "C:/OSGeo4W/share/gdal" } },
			"qgis-ltr": "C:/Program Files/QGIS 3.44.15",
			node: "C:/ws"
		},
		tools: { gdal: { root: "C:/OSGeo4W", binaries: { gdalinfo: "C:/OSGeo4W/bin/gdalinfo.exe" }, env: { GDAL_DATA: "C:/OSGeo4W/share/gdal" } } }
	});
	// Runtime-only entries (env without a path, or a path only) keep their shape.
	const runtimeOnly = buildPatch({
		scenario: "", groups: "", skills: "", exclude: "", auto: true, extraPaths: "", probeTimeoutMs: "3000", cacheTtlMs: "300000", prefer: "", remember: true,
		runtimes: { java: { path: "", env: "JAVA_HOME=C:/JDK" }, dotnet: { path: "C:/dotnet", env: "" } },
		tools: {}
	});
	assert.deepEqual(JSON.parse(JSON.stringify(runtimeOnly.runtimes)), { java: { env: { JAVA_HOME: "C:/JDK" } }, dotnet: "C:/dotnet" });
	assert.equal(runtimeOnly.tools, null);
});

test("Panel renders loading, loaded tabs, save, refresh and preference actions", async () => {
	const requests = [];
	const responses = [];
	const fetch = async (url, init) => {
		requests.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
		const next = responses.shift();
		if (next instanceof Error) throw next;
		return { ok: next.status < 400, status: next.status, text: async () => JSON.stringify(next.body) };
	};
	const { moduleFace, fake } = instantiate({ fetch, window: { confirm: () => true } });
	const Panel = moduleFace.__test.Panel;
	const ctx = { get: () => undefined, logger: { warn() {} } };
	const render = () => {
		fake.begin();
		const tree = Panel({ ctx });
		return tree;
	};
	// First render: loading state with the title and disabled save.
	responses.push({ status: 200, body: SAMPLE_STATE });
	let tree = render();
	assert.match(textOf(tree), /OpenGIS 技能包设置/u);
	assert.match(textOf(tree), /正在读取设置/u);
	fake.flushEffects();
	await settle();
	// Loaded state: title, chips, tabs and catalog content.
	tree = render();
	let text = textOf(tree);
	// The default tab is now the runtime-first "运行时与工具" page.
	assert.match(text, /运行时与工具/u);
	assert.match(text, /已发现运行时: 4 \/ 8/u);
	assert.match(text, /已发现工具\/运行时: 2/u);
	assert.match(text, /本机未发现: 1/u);
	assert.match(text, /自动发现关闭/u);
	assert.match(text, /OSGeo4W 安装根目录/u);
	assert.match(text, /C:\/OSGeo4W/u);
	assert.equal(requests[0].url, "/opengis-skill/state");
	assert.equal(requests[0].method, "GET");
	// Runtime rows show status, actual path, version, coverage, configured state and clear buttons.
	assert.match(text, /检测到/u);
	assert.match(text, /未检测到/u);
	assert.match(text, /覆盖技能: 8/u);
	assert.match(text, /已显式配置/u);
	assert.match(text, /3\.44\.17/u);
	assert.match(text, /C:\/QGIS\/apps\/qgis-ltr\/bin\/qgis_process\.exe/u);
	let qgisLtrRow = null;
	walk(tree, (element) => { if (qgisLtrRow === null && element.props && element.props.className === "ogis-tool-row" && textOf(element).includes("QGIS LTS")) qgisLtrRow = element; });
	assert.ok(qgisLtrRow !== null, "the QGIS LTS runtime row is rendered");
	const clearRuntimeButton = findByText(qgisLtrRow, "清除此项");
	assert.ok(clearRuntimeButton !== null, "configured runtimes expose a clear action");
	// Edit a runtime input and a QA env textarea; the draft feeds the save patch.
	let runtimeInput = null;
	let runtimeTextarea = null;
	walk(tree, (element) => {
		if (runtimeInput === null && element.type === "input" && element.props && element.props.value === "C:/Program Files/QGIS 3.44.15" && typeof element.props.onChange === "function") runtimeInput = element;
		if (runtimeTextarea === null && element.type === "textarea" && element.props && typeof element.props.onChange === "function") runtimeTextarea = element;
	});
	assert.ok(runtimeInput !== null && runtimeTextarea !== null);
	runtimeInput.props.onChange({ target: { value: "D:/QGIS 3.44" } });
	// Edit the OSGeo4W env textarea (first textarea whose draft value mentions GDAL_DATA), then restore it.
	let osgeoTextarea = null;
	walk(tree, (element) => { if (osgeoTextarea === null && element.type === "textarea" && element.props && element.props.value === "GDAL_DATA=C:/OSGeo4W/share/gdal" && typeof element.props.onChange === "function") osgeoTextarea = element; });
	assert.ok(osgeoTextarea !== null, "the configured OSGeo4W env textarea is rendered");
	osgeoTextarea.props.onChange({ target: { value: "GDAL_DATA=D:/gdal" } });
	tree = render();
	let osgeoEdited = null;
	walk(tree, (element) => { if (osgeoEdited === null && element.type === "textarea" && element.props && element.props.value === "GDAL_DATA=D:/gdal" && typeof element.props.onChange === "function") osgeoEdited = element; });
	assert.ok(osgeoEdited !== null, "editing a runtime env textarea updates the draft");
	osgeoEdited.props.onChange({ target: { value: "GDAL_DATA=C:/OSGeo4W/share/gdal" } });
	tree = render();
	tree = render();
	let editedValue = null;
	walk(tree, (element) => { if (editedValue === null && element.type === "input" && element.props && element.props.value === "D:/QGIS 3.44") editedValue = element.props.value; });
	assert.equal(editedValue, "D:/QGIS 3.44", "editing a runtime path updates the draft");
	// Restore the original value for the save assertion below.
	editedValue = null;
	walk(tree, (element) => { if (editedValue === null && element.type === "input" && element.props && element.props.value === "D:/QGIS 3.44" && typeof element.props.onChange === "function") editedValue = element; });
	editedValue.props.onChange({ target: { value: "C:/Program Files/QGIS 3.44.15" } });
	tree = render();
	// Clearing a runtime empties its draft fields.
	clearRuntimeButton.props.onClick();
	tree = render();
	text = textOf(tree);
	let clearedStillPresent = false;
	walk(tree, (element) => { if (element.type === "input" && element.props && element.props.value === "C:/Program Files/QGIS 3.44.15") clearedStillPresent = true; });
	assert.equal(clearedStillPresent, false, "cleared runtime path leaves the draft");
	// Switch to every tab so each render branch is exercised.
	for (const label of ["技能目录", "本机工具状态", "服务与镜像", "已记住的偏好"]) {
		const tabButton = findByText(tree, label);
		assert.ok(tabButton !== null, "tab button must exist: " + label);
		tabButton.props.onClick();
		tree = render();
		text = textOf(tree);
	}
	assert.match(text, /已记住的偏好/u);
	assert.match(text, /preferences\.json/u);
	assert.match(text, /C:\/OSGeo4W/u);
	// Remembered runtimes and tools are grouped separately, with runtime remove/clear actions.
	assert.match(text, /按运行时记住（runtimes）/u);
	assert.match(text, /按库覆盖（tools，高级）/u);
	assert.match(text, /运行时 2 \/ 库覆盖 1/u);
	assert.match(text, /C:\/Python\/python\.exe/u);
	// Back to the catalog tab: the advanced discovery section holds the discovery fields.
	const catalogTab = findByText(tree, "技能目录");
	catalogTab.props.onClick();
	tree = render();
	assert.match(textOf(tree), /技能目录/u);
	assert.match(textOf(tree), /高级：发现策略与偏好/u);
	let switchNode = null;
	walk(tree, (element) => {
		if (switchNode === null && element.type === "button" && element.props && element.props.role === "switch" && element.props["aria-label"] === "启用自动发现" && typeof element.props.onClick === "function") switchNode = element;
	});
	assert.ok(switchNode !== null);
	switchNode.props.onClick();
	tree = render();
	let textarea = null;
	walk(tree, (element) => { if (textarea === null && element.type === "textarea" && element.props && typeof element.props.onChange === "function") textarea = element; });
	assert.ok(textarea !== null);
	// Save: POST /config with the built patch.
	responses.push({ status: 200, body: { ok: true, saved: true, reloading: true } });
	const saveButton = findByText(tree, "保存配置");
	assert.ok(saveButton !== null);
	saveButton.props.onClick();
	await settle();
	const configRequest = requests.find((entry) => entry.url === "/opengis-skill/config");
	assert.ok(configRequest !== undefined, "save must POST to /config");
	assert.equal(configRequest.method, "POST");
	assert.equal(configRequest.body.patch.scenario, "web");
	assert.equal(configRequest.body.patch.discovery.auto, true);
	assert.equal(JSON.stringify(configRequest.body.patch.runtimes), JSON.stringify({ node: "C:/ws", osgeo4w: { path: "C:/OSGeo4W", env: { GDAL_DATA: "C:/OSGeo4W/share/gdal" } } }), "cleared qgis-ltr is omitted; untouched runtimes are saved as-is");
	tree = render();
	assert.match(textOf(tree), /配置已保存/u);
	// Refresh tools: POST /refresh and state replaced.
	responses.length = 0;
	responses.push({ status: 200, body: SAMPLE_STATE });
	const refreshButton = findByText(tree, "重新探测工具");
	assert.ok(refreshButton !== null);
	refreshButton.props.onClick();
	await settle();
	assert.equal(requests.some((entry) => entry.url === "/opengis-skill/refresh" && entry.method === "POST"), true);
	tree = render();
	assert.match(textOf(tree), /已完成本机工具探测/u);
	// Preferences remove and clear.
	const prefsTab = findByText(tree, "已记住的偏好");
	prefsTab.props.onClick();
	tree = render();
	responses.push({ status: 200, body: { ok: true, persisted: true, state: { ...SAMPLE_STATE, preferences: { ...SAMPLE_STATE.preferences, tools: { qgis: { root: "C:/QGIS" } }, count: 1 } } } });
	// Runtime entries come first: the first Remove button belongs to the python runtime.
	const firstRemoveButton = findByText(tree, "移除");
	assert.ok(firstRemoveButton !== null);
	firstRemoveButton.props.onClick();
	await settle();
	let prefsRequests = requests.filter((entry) => entry.url === "/opengis-skill/preferences");
	assert.deepEqual(prefsRequests.at(-1).body, { action: "remove", runtime: "python" });
	tree = render();
	assert.match(textOf(tree), /已移除偏好/u);
	// The per-library override row's Remove button posts the library id.
	responses.length = 0;
	responses.push({ status: 200, body: { ok: true, persisted: true, state: { ...SAMPLE_STATE, preferences: { ...SAMPLE_STATE.preferences, tools: {}, count: 2 } } } });
	let gdalPrefsRow = null;
	walk(tree, (element) => { if (gdalPrefsRow === null && element.props && element.props.className === "ogis-tool-row" && textOf(element).includes("gdal") === false && textOf(element).includes("根目录: C:/QGIS")) gdalPrefsRow = element; });
	assert.ok(gdalPrefsRow !== null, "the remembered per-library override row is rendered");
	const removeButton = findByText(gdalPrefsRow, "移除");
	assert.ok(removeButton !== null);
	removeButton.props.onClick();
	await settle();
	prefsRequests = requests.filter((entry) => entry.url === "/opengis-skill/preferences");
	assert.deepEqual(prefsRequests.at(-1).body, { action: "remove", library: "qgis" });
	tree = render();
	assert.match(textOf(tree), /已移除偏好/u);
	// Runtime remove buttons post the runtime id.
	responses.length = 0;
	responses.push({ status: 200, body: { ok: true, persisted: true, state: { ...SAMPLE_STATE, preferences: { ...SAMPLE_STATE.preferences, runtimes: { "qgis-ltr": { path: "C:/QGIS-LTR" } }, runtimeCount: 1, count: 2 } } } });
	let qgisPrefsRow = null;
	walk(tree, (element) => { if (qgisPrefsRow === null && element.props && element.props.className === "ogis-tool-row" && textOf(element).includes("qgis-ltr")) qgisPrefsRow = element; });
	const removeRuntimeButton = findByText(qgisPrefsRow, "移除");
	removeRuntimeButton.props.onClick();
	await settle();
	prefsRequests = requests.filter((entry) => entry.url === "/opengis-skill/preferences");
	assert.deepEqual(prefsRequests.at(-1).body, { action: "remove", runtime: "qgis-ltr" });
	tree = render();
	assert.match(textOf(tree), /已移除偏好：qgis-ltr/u);
	// Clear all preferences uses window.confirm and posts the clear action.
	// The panel state still lists one preference until the server answers, so
	// the clear button remains available right after the remove notice.
	responses.push({ status: 200, body: { ok: true, persisted: true, state: { ...SAMPLE_STATE, preferences: { ...SAMPLE_STATE.preferences, tools: {}, count: 0 } } } });
	const clearButton = findByText(tree, "清空全部偏好");
	assert.ok(clearButton !== null);
	clearButton.props.onClick();
	await settle();
	const clearRequest = requests.filter((entry) => entry.url === "/opengis-skill/preferences").at(-1);
	assert.deepEqual(clearRequest.body, { action: "clear" });
	tree = render();
	assert.match(textOf(tree), /已清空偏好/u);
	// Save and refresh failure paths surface notices instead of crashing.
	responses.length = 0;
	responses.push(new Error("network down"));
	const failingRefresh = findByText(tree, "重新探测工具");
	failingRefresh.props.onClick();
	await settle();
	tree = render();
	assert.match(textOf(tree), /network down/u);
	// Initial-load failure renders the error panel and retry reloads.
	responses.push(new Error("state down"));
	responses.push({ status: 200, body: SAMPLE_STATE });
	const second = instantiate({ fetch });
	const Panel2 = second.moduleFace.__test.Panel;
	const render2 = () => { second.fake.begin(); return Panel2({ ctx }); };
	let tree2 = render2();
	second.fake.flushEffects();
	await settle();
	tree2 = render2();
	assert.match(textOf(tree2), /读取设置失败/u);
	assert.match(textOf(tree2), /state down/u);
	const retryButton = findByText(tree2, "重试");
	assert.ok(retryButton !== null);
	retryButton.props.onClick();
	await settle();
	tree2 = render2();
	assert.match(textOf(tree2), /技能目录/u);
	fake.cleanup();
	second.fake.cleanup();
});

test("Panel covers advanced tools editing, confirm cancel and service images", async () => {
	const requests = [];
	let answer = SAMPLE_STATE;
	const confirmResult = false;
	const fetch = async (url, init) => {
		requests.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
		return { ok: true, status: 200, text: async () => JSON.stringify(answer) };
	};
	const { moduleFace, fake } = instantiate({ fetch, window: { confirm: () => confirmResult } });
	const Panel = moduleFace.__test.Panel;
	const render = () => { fake.begin(); return Panel({ ctx: { get: () => undefined } }); };
	let tree = render();
	fake.flushEffects();
	await settle();
	tree = render();
	const tabTo = (label) => { const button = findByText(tree, label); assert.ok(button !== null, "tab: " + label); button.props.onClick(); tree = render(); };
	// Runtimes tab: add a per-library override inside the advanced section and remove it.
	tabTo("运行时与工具");
	assert.match(textOf(tree), /高级：按库覆盖（tools）/u);
	assert.ok(findByText(tree, "添加库") !== null);
	let addSelect = null;
	walk(tree, (element) => { if (addSelect === null && element.type === "select" && element.props && typeof element.props.onChange === "function") addSelect = element; });
	assert.ok(addSelect !== null);
	addSelect.props.onChange({ target: { value: "qgis" } });
	tree = render();
	findByText(tree, "添加库").props.onClick();
	tree = render();
	let toolRow = null;
	walk(tree, (element) => { if (toolRow === null && element.props && element.props.className === "ogis-tool-row" && textOf(element).includes("qgis · QGIS")) toolRow = element; });
	assert.ok(toolRow !== null, "the added library row appears in the advanced section");
	let rootInput = null;
	walk(toolRow, (element) => { if (rootInput === null && element.type === "input" && element.props && typeof element.props.onChange === "function") rootInput = element; });
	assert.ok(rootInput !== null);
	rootInput.props.onChange({ target: { value: "C:/CustomQGIS" } });
	tree = render();
	// Save posts the added per-library override together with the runtime entries.
	const save = findByText(tree, "保存配置");
	save.props.onClick();
	await settle();
	const configRequest = requests.filter((entry) => entry.url === "/opengis-skill/config").at(-1);
	assert.equal(configRequest.body.patch.tools.gdal.root, "C:/OSGeo4W");
	assert.equal(configRequest.body.patch.tools.qgis.root, "C:/CustomQGIS");
	// Removing the added override takes it out of the next patch.
	tree = render();
	toolRow = null;
	walk(tree, (element) => { if (toolRow === null && element.props && element.props.className === "ogis-tool-row" && textOf(element).includes("qgis · QGIS")) toolRow = element; });
	findByText(toolRow, "移除").props.onClick();
	tree = render();
	// Re-query the save button from the fresh tree after the draft update.
	findByText(tree, "保存配置").props.onClick();
	await settle();
	tree = render();
	const afterRemove = requests.filter((entry) => entry.url === "/opengis-skill/config").at(-1);
	assert.equal(Object.hasOwn(afterRemove.body.patch.tools, "qgis"), false);
	// Status tab renders categorized runtimes and libraries including the per-tool error note.
	answer = { ...SAMPLE_STATE, categories: SAMPLE_STATE.categories.map((category) => category.id === "qgis" ? { ...category, runtimes: SAMPLE_STATE.runtimes.filter((entry) => entry.id === "qgis" || entry.id === "qgis-ltr") } : category) };
	const second = instantiate({ fetch });
	const render2 = () => { second.fake.begin(); return second.moduleFace.__test.Panel({ ctx: { get: () => undefined } }); };
	let tree2 = render2();
	second.fake.flushEffects();
	await settle();
	tree2 = render2();
	findByText(tree2, "本机工具状态").props.onClick();
	tree2 = render2();
	const statusText = textOf(tree2);
	assert.match(statusText, /QGIS 套装/u);
	assert.match(statusText, /QGIS LTS（长期支持版）/u);
	assert.match(statusText, /3\.44\.17/u);
	assert.match(statusText, /技能数: 8/u);
	assert.match(statusText, /qgis_process not found/u);
	assert.match(statusText, /缺失/u);
	assert.match(statusText, /容器与服务/u);
	// Services tab: Docker status, unknown image state without Docker, and image rows.
	findByText(tree2, "服务与镜像").props.onClick();
	tree2 = render2();
	const servicesText = textOf(tree2);
	assert.match(servicesText, /Docker CLI/u);
	assert.match(servicesText, /未检测到 Docker/u);
	assert.match(servicesText, /docker\.osgeo\.org\/geoserver/u);
	assert.match(servicesText, /未探测（需 Docker CLI）/u);
	assert.match(servicesText, /不会自动拉取/u);
	// With Docker present and images present/missing the row shows per-image status.
	answer = {
		...SAMPLE_STATE,
		services: {
			docker: { id: "docker", found: true, source: "path", executable: "C:/Docker/docker.exe", version: "27.0" },
			services: [
				{ skill: "geoserver", library: "geoserver", label: "GeoServer", images: [{ image: "docker.osgeo.org/geoserver", present: true, id: "sha256:1" }, { image: "geoserver", present: false, id: null }], shared: ["geoserver", "geoserver-rest-api"], found: true, source: "path" },
				{ skill: "opendronemap", library: "opendronemap", label: "OpenDroneMap", images: [], shared: ["opendronemap"], found: false, source: "missing" }
			]
		}
	};
	const third = instantiate({ fetch, window: { confirm: () => confirmResult } });
	const render3 = () => { third.fake.begin(); return third.moduleFace.__test.Panel({ ctx: { get: () => undefined } }); };
	let tree3 = render3();
	third.fake.flushEffects();
	await settle();
	tree3 = render3();
	findByText(tree3, "服务与镜像").props.onClick();
	tree3 = render3();
	const dockerText = textOf(tree3);
	assert.match(dockerText, /Docker 可用/u);
	assert.match(dockerText, /27\.0/u);
	assert.match(dockerText, /镜像存在/u);
	assert.match(dockerText, /镜像缺失/u);
	assert.match(dockerText, /该服务没有镜像要求/u);
	// Preferences: declining the confirm dialog must not send a request.
	findByText(tree3, "已记住的偏好").props.onClick();
	tree3 = render3();
	const before = requests.length;
	const confirmButton = findByText(tree3, "清空全部偏好");
	assert.ok(confirmButton !== null);
	confirmButton.props.onClick();
	await settle();
	assert.equal(requests.length, before, "cancelling the confirm dialog sends no request");
	// Read-only state disables editing controls on every tab.
	answer = { ...SAMPLE_STATE, editable: { config: false, preferences: false, reason: null } };
	const fourth = instantiate({ fetch });
	const render4 = () => { fourth.fake.begin(); return fourth.moduleFace.__test.Panel({ ctx: { get: () => undefined } }); };
	let tree4 = render4();
	fourth.fake.flushEffects();
	await settle();
	tree4 = render4();
	for (const label of ["服务与镜像", "本机工具状态", "技能目录", "已记住的偏好", "运行时与工具"]) {
		findByText(tree4, label).props.onClick();
		tree4 = render4();
		assert.ok(textOf(tree4).length > 0);
		assert.equal(findByText(tree4, "保存配置").props.disabled, true, "save stays disabled when read-only on " + label);
	}
	fake.cleanup();
	second.fake.cleanup();
	third.fake.cleanup();
	fourth.fake.cleanup();
});

test("Panel shows the no-editor notice and handles error responses from /state", async () => {
	const fetch = async () => ({ ok: false, status: 400, text: async () => JSON.stringify({ ok: false, error: { code: "X", message: "bad state" } }) });
	const { moduleFace, fake } = instantiate({ fetch });
	const Panel = moduleFace.__test.Panel;
	const render = () => { fake.begin(); return Panel({ ctx: { get: () => undefined } }); };
	let tree = render();
	fake.flushEffects();
	await settle();
	tree = render();
	assert.match(textOf(tree), /bad state/u);
	fake.cleanup();
	// Non-editable state renders the warning banner and disables save.
	const fetch2 = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ ...SAMPLE_STATE, editable: { config: false, preferences: false, reason: "no editor" } }) });
	const second = instantiate({ fetch: fetch2 });
	const Panel2 = second.moduleFace.__test.Panel;
	const render2 = () => { second.fake.begin(); return Panel2({ ctx: { get: () => undefined } }); };
	let tree2 = render2();
	second.fake.flushEffects();
	await settle();
	tree2 = render2();
	assert.match(textOf(tree2), /当前宿主不支持从面板保存配置/u);
	const save = findByText(tree2, "保存配置");
	assert.equal(save.props.disabled, true);
	second.fake.cleanup();
});
