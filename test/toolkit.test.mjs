import assert from "node:assert/strict";
import test from "node:test";
import { apply, createProvider, inject, name, registerToolkit } from "../lib/index.js";
import { normalizeConfig } from "../lib/config.js";

/** Shared no-op callbacks: one named function per role keeps coverage accounting honest. */
const noop = () => {};
const allowNext = async () => ({ kind: "allow" });
const emptyPrefs = { read: () => ({ tools: {} }) };
const userQuestionsStub = { ask: async () => ({ answers: [] }) };
const getService = (key) => (key === "userQuestions" ? userQuestionsStub : undefined);
const getNothing = () => undefined;
const throwNoService = () => { throw new Error("no service"); };
const throwingRegister = () => { throw new Error("duplicate tool"); };
const throwingOn = () => { throw new Error("hook failed"); };
const throwingDispose = () => { throw new Error("already removed"); };

/** Minimal skills-only host, same shape as test/plugin.test.mjs. */
function skillsHost(extra = {}) {
	const host = {
		providers: [],
		skills: {
			registerProvider(create) {
				host.providers.push(create);
				return noop;
			}
		},
		...extra
	};
	return host;
}

test("apply on a skills-only host registers the provider and nothing else", () => {
	const host = skillsHost();
	apply(host, undefined);
	assert.equal(host.providers.length, 1);
	const provider = host.providers[0]({ signal: new AbortController().signal });
	assert.equal(provider.name, "opengis");
});

test("apply with inject wires the toolkit once tools are available", async () => {
	const tools = [];
	const listeners = [];
	const injected = [];
	const disposeTool = () => tools.splice(tools.indexOf(tools[0]), 1);
	const disposeListener = () => listeners.splice(0);
	const host = skillsHost({
		inject(deps, callback) {
			injected.push({ deps, callback });
		},
		tools: { register: (tool) => { tools.push(tool); return disposeTool; } },
		on: (event, handler) => { listeners.push([event, handler]); return disposeListener; },
		get: getService
	});
	apply(host, { scenario: "web", tools: { gdal: { root: "C:/OSGeo4W" } } });
	assert.equal(host.providers.length, 1);
	assert.equal(injected.length, 2, "apply injects the toolkit and the optional webServer-backed settings panel");
	assert.deepEqual([...injected[0].deps], ["tools"]);
	assert.deepEqual([...injected[1].deps], ["webServer"]);
	injected[0].callback(host);
	assert.equal(tools.length, 1);
	assert.equal(tools[0].name, "opengis_decide");
	assert.deepEqual(listeners.map(([event]) => event), ["tools/pre-execute", "agent/inbox/claimed"]);
	const verdict = await listeners[0][1]({ name: "bash", arguments: { command: "gdalwarp a b" }, agent: { id: "s1" } }, allowNext);
	assert.equal(verdict.kind, "deny");
	const allowed = await listeners[0][1]({ name: "bash", arguments: { command: "gdalinfo --version" }, agent: { id: "s1" } }, allowNext);
	assert.deepEqual(allowed, { kind: "allow" });
	// Removing the tool through its disposer leaves the provider independent.
	host.tools.register = (tool) => { tools.push(tool); return disposeTool; };
	disposeTool();
	assert.equal(tools.length, 0);
});

test("registerToolkit falls back to ctx.tools when ctx.inject is unavailable", () => {
	const tools = [];
	const host = skillsHost({
		tools: { register: (tool) => { tools.push(tool); return noop; } },
		on: () => noop
	});
	apply(host, {});
	assert.equal(tools.length, 1);
	assert.equal(tools[0].name, "opengis_decide");
	assert.equal(typeof createProvider, "function");
	assert.deepEqual(emptyPrefs.read(), { tools: {} });
});

test("apply keeps the configured tools/discovery/preference fields visible to the tool", async () => {
	const tools = [];
	const host = skillsHost({
		tools: { register: (tool) => { tools.push(tool); return noop; } },
		on: () => noop,
		get: getNothing
	});
	apply(host, { scenario: "web", tools: { gdal: { root: "C:/OSGeo4W" } }, discovery: { auto: false, extraPaths: ["C:/extra"], probeTimeoutMs: 1234, cacheTtlMs: 60000 }, prefer: ["gdal"], remember: { enabled: false } });
	assert.equal(tools.length, 1);
	const result = await tools[0].execute({ inspect: true }, { name: "opengis_decide", callId: "c", arguments: { inspect: true }, agent: { id: "s" }, signal: new AbortController().signal });
	assert.equal(result.status, "inspected");
	assert.equal(result.inspect.config.error, undefined, "the normalized config (with its derived selection) must not be rejected by the runtime");
	assert.equal(result.inspect.config.discovery.auto, false);
	assert.deepEqual([...result.inspect.config.discovery.extraPaths], ["C:/extra"]);
	assert.equal(result.inspect.config.discovery.probeTimeoutMs, 1234);
	assert.equal(result.inspect.config.discovery.cacheTtlMs, 60000);
	assert.deepEqual([...result.inspect.config.prefer], ["gdal"]);
	assert.deepEqual(result.inspect.config.tools, { gdal: { root: "C:/OSGeo4W" } });
	assert.equal(result.inspect.config.remember.enabled, false);
});

test("apply exposes a working settings route when the host provides webServer", () => {
	const routes = [];
	const server = { register(route) { routes.push(route); return noop; } };
	let effects = 0;
	const host = skillsHost({
		webServer: server,
		get: getNothing,
		effect(fn) { effects += 1; return fn(); }
	});
	apply(host, { tools: { gdal: { root: "C:/OSGeo4W" } }, discovery: { auto: false } });
	assert.equal(routes.length, 1);
	assert.equal(routes[0].kind, "prefix");
	assert.equal(routes[0].path, "/opengis-skill");
	assert.equal(routes[0].auth, "required");
	assert.equal(typeof routes[0].handler, "function");
	assert.equal(effects, 1, "the route is registered once through ctx.effect when the host exposes effect");
});

test("the panel runtime shares state with the toolkit runtime", async () => {
	const tools = [];
	const routes = [];
	let editorCalls = 0;
	const editor = { async edit(_entry, change) { editorCalls += 1; return change({}, {}); } };
	const host = skillsHost({
		tools: { register: (tool) => { tools.push(tool); return noop; } },
		on: () => noop,
		get: (name) => (name === "configEditor" ? editor : undefined),
		get webServer() { return { register: (route) => { routes.push(route); return noop; } }; },
		fiber: { entry: { id: "opengis-skill" } }
	});
	apply(host, { tools: { gdal: { root: "C:/OSGeo4W" } }, discovery: { auto: false }, prefer: ["gdal"] });
	assert.equal(tools.length, 1);
	assert.equal(routes.length, 1);
	const handler = routes[0].handler;
	const state = await callRoute(handler, "GET", "/opengis-skill/state");
	assert.equal(state.status, 200);
	assert.equal(state.json.editable.config, true);
	assert.equal(state.json.config.discovery.auto, false);
	assert.equal(state.json.config.error, null);
	// Refresh updates the same runtime the tool reads through inspect.
	const refreshed = await callRoute(handler, "POST", "/opengis-skill/refresh", {});
	assert.equal(refreshed.status, 200);
	const inspected = await tools[0].execute({ inspect: true }, { name: "opengis_decide", callId: "c", arguments: { inspect: true }, agent: { id: "s" }, signal: new AbortController().signal });
	assert.equal(inspected.inspect.checkedAt, refreshed.json.discovery.checkedAt);
	// Saving config goes through the host editor exactly once.
	const saved = await callRoute(handler, "POST", "/opengis-skill/config", { patch: { scenario: "data" } });
	assert.equal(saved.status, 200);
	assert.equal(editorCalls, 1);
});

/** Invoke a registered route handler with a fake request/response pair. */
async function callRoute(handler, method, url, body) {
	const req = {
		method,
		url,
		async *[Symbol.asyncIterator]() {
			if (body !== undefined) yield Buffer.from(JSON.stringify(body), "utf8");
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
	return { status: res.status, json: res.body ? JSON.parse(res.body) : null };
}

test("registerToolkit tolerates missing tools, duplicate registration and broken hooks", () => {
	const normalized = normalizeConfig({}, [{ name: "gdal" }]);
	assert.equal(registerToolkit({}, normalized), undefined);
	assert.equal(registerToolkit({ tools: {} }, normalized), undefined);
	const seen = [];
	const host = {
		tools: { register: () => { seen.push("register"); return throwingRegister(); } },
		on: () => { seen.push("on"); return throwingOn(); },
		get: throwNoService
	};
	const dispose = registerToolkit(host, normalized);
	assert.deepEqual(seen, ["register", "on", "on"], "the guard and the inbox listener are registered independently");
	assert.equal(typeof dispose, "function");
	dispose();
	let disposed = 0;
	const countDispose = () => { disposed += 1; };
	const host2 = {
		tools: { register: () => countDispose },
		on: () => countDispose
	};
	const dispose2 = registerToolkit(host2, normalized);
	dispose2();
	assert.equal(disposed, 3, "tool, guard and inbox listener disposers all run");
	// A throwing disposer is swallowed.
	const host3 = { tools: { register: () => throwingDispose }, on: () => noop };
	registerToolkit(host3, normalized)();
});

test("ctx.inject throwing never breaks the skill provider", () => {
	const host = skillsHost({ inject() { throw new Error("inject unsupported"); } });
	assert.doesNotThrow(() => apply(host, {}));
	assert.equal(host.providers.length, 1);
	assert.deepEqual([...inject], ["skills"]);
	assert.equal(name, "opengis-skill");
});

test("the inbox listener invalidates the session plan on a new user message", async () => {
	const listeners = [];
	const tools = [];
	const host = skillsHost({
		inject: (_deps, callback) => { callback(host); },
		tools: { register: (tool) => { tools.push(tool); return noop; } },
		on: (event, handler) => { listeners.push([event, handler]); return noop; },
		get: getNothing
	});
	apply(host, {});
	const claimed = listeners.find(([event]) => event === "agent/inbox/claimed")?.[1];
	assert.equal(typeof claimed, "function");
	// A message without a session plan or text is a harmless no-op.
	assert.doesNotThrow(() => claimed({ agent: { id: "nobody" }, message: { role: "user", content: [{ type: "text", text: "把 shp 转 GPKG" }] } }));
	assert.doesNotThrow(() => claimed(undefined));
	assert.doesNotThrow(() => claimed({ agent: { id: "nobody" }, message: { role: "user", content: [] } }));
	assert.equal(tools.length, 1);
});
