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
	plugin: { name: PACKAGE_NAME, version: "0.8.0", routePrefix: "/opengis-skill" },
	catalog: { scenario: "web", groups: ["data"], skills: [], exclude: ["pdal"], total: 45, visible: 3 },
	options: {
		scenarios: ["web", "server", "data", "all"],
		groups: ["desktop", "data", "web"],
		groupDescriptions: { web: "Web" },
		libraries: [{ id: "gdal", label: "GDAL/OGR" }, { id: "qgis", label: "QGIS" }, { id: "docker", label: "Docker" }],
		skills: ["gdal", "qgis", "pdal"]
	},
	config: {
		tools: { gdal: { root: "C:/OSGeo4W", binaries: { gdalinfo: "C:/OSGeo4W/bin/gdalinfo.exe" }, env: { GDAL_DATA: "C:/OSGeo4W/share/gdal" } } },
		discovery: { auto: false, extraPaths: ["C:/extra"], probeTimeoutMs: 2000, cacheTtlMs: 60000 },
		prefer: ["gdal"],
		remember: { enabled: false },
		error: null
	},
	discovery: { checkedAt: "2026-01-02T00:00:00.000Z", auto: false, extraPaths: ["C:/extra"], probeTimeoutMs: 2000, cacheTtlMs: 60000, available: 1, sources: { path: 1, missing: 2 } },
	tools: [
		{ id: "gdal", label: "GDAL/OGR", found: true, source: "path", root: "C:/OSGeo4W", binaries: { gdalinfo: { path: "C:/OSGeo4W/bin/gdalinfo.exe", version: "3.13.4" } }, python: null, node: null, images: {}, env: { GDAL_DATA: "C:/OSGeo4W/share/gdal" }, checked: ["config", "C:/OSGeo4W/bin"], error: null },
		{ id: "qgis", label: "QGIS", found: false, source: "missing", root: null, binaries: {}, python: { version: "3.12" }, node: null, images: {}, env: {}, checked: ["C:/QGIS"], error: "qgis_process not found" }
	],
	preferences: { file: "C:/Users/x/.dsh/plugin-data/opengis-skill/preferences.json", exists: true, error: null, tools: { gdal: { root: "C:/OSGeo4W" } }, count: 1 },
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
	// Defaults when discovery/remember chunks are missing.
	const sparse = makeDraft({ catalog: {}, config: {} });
	assert.equal(sparse.auto, true);
	assert.equal(sparse.probeTimeoutMs, "3000");
	assert.equal(sparse.cacheTtlMs, "300000");
	assert.equal(sparse.remember, true);
	assert.equal(sparse.extraPaths, "");
	assert.equal(sparse.scenario, "");
	// A draft with empty maps builds nulls so the raw fields are removed.
	const cleared = {
		scenario: "", groups: "", skills: "", exclude: "", auto: true, extraPaths: "", probeTimeoutMs: "abc", cacheTtlMs: "", prefer: "", remember: true,
		tools: { gdal: { root: "  ", binaries: "", env: "" } }
	};
	assert.deepEqual(JSON.parse(JSON.stringify(buildPatch(cleared))), {
		scenario: null, groups: null, skills: null, exclude: null,
		discovery: { auto: true, extraPaths: [], probeTimeoutMs: 3000, cacheTtlMs: 300000 },
		prefer: [], remember: { enabled: true }, tools: null
	});
	assert.deepEqual(JSON.parse(JSON.stringify(buildPatch(null))), {});
	const patch = buildPatch(draft);
	assert.deepEqual(JSON.parse(JSON.stringify(patch)), {
		scenario: "web", groups: ["data"], skills: null, exclude: ["pdal"],
		discovery: { auto: false, extraPaths: ["C:/extra"], probeTimeoutMs: 2000, cacheTtlMs: 60000 },
		prefer: ["gdal"], remember: { enabled: false },
		tools: { gdal: { root: "C:/OSGeo4W", binaries: { gdalinfo: "C:/OSGeo4W/bin/gdalinfo.exe" }, env: { GDAL_DATA: "C:/OSGeo4W/share/gdal" } } }
	});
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
	assert.match(text, /技能目录/u);
	assert.match(text, /已发现工具\/运行时: 1/u);
	assert.match(text, /本机未发现: 1/u);
	assert.match(text, /自动发现关闭/u);
	assert.match(text, /技能目录/u);
	assert.equal(requests[0].url, "/opengis-skill/state");
	assert.equal(requests[0].method, "GET");
	// Switch to every tab so each render branch is exercised.
	for (const label of ["发现策略与偏好", "按库指定路径", "本机工具状态", "已记住的偏好"]) {
		const tabButton = findByText(tree, label);
		assert.ok(tabButton !== null, "tab button must exist: " + label);
		tabButton.props.onClick();
		tree = render();
		text = textOf(tree);
	}
	assert.match(text, /已记住的偏好/u);
	assert.match(text, /preferences\.json/u);
	assert.match(text, /C:\/OSGeo4W/u);
	// Back to discovery and toggle fields.
	const discoveryTab = findByText(tree, "发现策略与偏好");
	discoveryTab.props.onClick();
	tree = render();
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
	const removeButton = findByText(tree, "移除");
	assert.ok(removeButton !== null);
	removeButton.props.onClick();
	await settle();
	const prefsRequest = requests.find((entry) => entry.url === "/opengis-skill/preferences");
	assert.deepEqual(prefsRequest.body, { action: "remove", library: "gdal" });
	tree = render();
	assert.match(textOf(tree), /已移除偏好/u);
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
