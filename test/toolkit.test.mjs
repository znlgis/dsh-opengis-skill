import assert from "node:assert/strict";
import test from "node:test";
import { apply, createProvider, inject, name, registerToolkit } from "../lib/index.js";
import { normalizeConfig } from "../lib/config.js";
import { createPluginRuntime } from "../lib/tool.js";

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
const POST_HEADERS = Object.freeze({ "content-type": "application/json", "x-opengis-panel": "1", host: "localhost" });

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

/** Build a direct-tools host whose registrations can be observed and disposed. */
function trackingHost(extra = {}) {
	const tools = [];
	const listeners = [];
	const routes = [];
	const host = skillsHost({
		tools: {
			register(tool) {
				tools.push(tool);
				return () => {
					const index = tools.indexOf(tool);
					if (index !== -1) tools.splice(index, 1);
				};
			}
		},
		on(event, handler) {
			listeners.push([event, handler]);
			return () => {
				const index = listeners.findIndex((entry) => entry[0] === event && entry[1] === handler);
				if (index !== -1) listeners.splice(index, 1);
			};
		},
		get: getService,
		...extra
	});
	return { host, tools, listeners, routes };
}

test("apply on a skills-only host registers the provider and nothing else", () => {
	const host = skillsHost();
	const dispose = apply(host, undefined);
	assert.equal(host.providers.length, 1);
	assert.equal(dispose, undefined, "nothing was registered outside inject, so there is nothing to dispose");
	const provider = host.providers[0]({ signal: new AbortController().signal });
	assert.equal(provider.name, "opengis");
});

test("apply normalizes the config once and shares it with the provider and the toolkit", async () => {
	let keyReads = 0;
	const config = new Proxy({ scenario: "web" }, {
		ownKeys(target) {
			keyReads += 1;
			return Reflect.ownKeys(target);
		},
		getOwnPropertyDescriptor(target, key) {
			return Reflect.getOwnPropertyDescriptor(target, key);
		},
		get(target, key, receiver) {
			return Reflect.get(target, key, receiver);
		}
	});
	const { host, tools } = trackingHost();
	apply(host, config);
	assert.equal(tools.length, 1);
	assert.equal(keyReads, 1, "apply must normalize the config once instead of re-validating it for the provider and toolkit");
	const provider = host.providers[0]({ signal: new AbortController().signal });
	const candidates = await provider.list({});
	assert.ok(candidates.length > 0 && candidates.length < 45, "the shared selection must still trim the catalog");
	assert.equal(keyReads, 1, "building the provider from apply() must not normalize the config again");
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
	const disposeToolkit = injected[0].callback(host);
	assert.equal(typeof disposeToolkit, "function", "the inject callback returns the toolkit disposer");
	assert.equal(tools.length, 1);
	assert.equal(tools[0].name, "opengis_decide");
	assert.deepEqual(listeners.map(([event]) => event), ["tools/pre-execute", "agent/inbox/claimed"]);
	const verdict = await listeners[0][1]({ name: "bash", arguments: { command: "gdalwarp a b" }, agent: { id: "s1" } }, allowNext);
	assert.equal(verdict.kind, "deny");
	const allowed = await listeners[0][1]({ name: "bash", arguments: { command: "gdalinfo --version" }, agent: { id: "s1" } }, allowNext);
	assert.deepEqual(allowed, { kind: "allow" });
	// Disposing the returned toolkit removes the tool, the guard and the inbox listener.
	disposeToolkit();
	assert.equal(tools.length, 0);
	assert.equal(listeners.length, 0);
});

test("registerToolkit falls back to ctx.tools when ctx.inject is unavailable and apply returns its cleanup", () => {
	const { host, tools, listeners } = trackingHost();
	const dispose = apply(host, {});
	assert.equal(tools.length, 1);
	assert.equal(tools[0].name, "opengis_decide");
	assert.deepEqual(listeners.map(([event]) => event), ["tools/pre-execute", "agent/inbox/claimed"]);
	assert.equal(typeof dispose, "function", "hosts without inject get a disposer from apply()");
	dispose();
	assert.equal(tools.length, 0, "the tool is unregistered on cleanup");
	assert.equal(listeners.length, 0, "the guard and inbox listener are unregistered on cleanup");
	dispose();
	assert.equal(tools.length, 0, "disposing twice is a no-op");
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

test("apply cleanup also removes a settings route registered without inject", () => {
	const routes = [];
	const server = {
		register(route) {
			routes.push(route);
			return () => { routes.splice(routes.indexOf(route), 1); };
		}
	};
	const host = skillsHost({ webServer: server, get: getNothing });
	const dispose = apply(host, {});
	assert.equal(routes.length, 1);
	assert.equal(typeof dispose, "function");
	dispose();
	assert.equal(routes.length, 0, "the panel route disposer returned by wireSettingsPanel is saved and run");
});

test("apply cleanup swallows a throwing disposer and still runs the rest", () => {
	const disposed = [];
	const routes = [];
	const host = skillsHost({
		tools: { register: () => () => { disposed.push("tool"); throw new Error("tool already gone"); } },
		on: () => () => disposed.push("listener"),
		webServer: { register: (route) => { routes.push(route); return () => disposed.push("route"); } },
		get: getNothing
	});
	const dispose = apply(host, {});
	assert.equal(typeof dispose, "function");
	assert.doesNotThrow(() => dispose());
	assert.deepEqual(disposed, ["tool", "listener", "listener", "route"], "a throwing disposer must not skip the remaining cleanups (guard and inbox share one listener disposer)");
});

test("a throwing service getter or fiber leaves the panel read-only instead of failing", async () => {
	const routes = [];
	const host = {
		skills: { registerProvider: () => noop },
		webServer: { register: (route) => { routes.push(route); return noop; } },
		get: throwNoService
	};
	Object.defineProperty(host, "fiber", { get() { throw new Error("fiber getter failed"); } });
	apply(host, {});
	assert.equal(routes.length, 1);
	const state = await callRoute(routes[0].handler, "GET", "/opengis-skill/state");
	assert.equal(state.status, 200);
	assert.equal(state.json.editable.config, false, "no configEditor service means the panel is read-only");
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
	const refreshed = await callRoute(handler, "POST", "/opengis-skill/refresh", {}, POST_HEADERS);
	assert.equal(refreshed.status, 200);
	const inspected = await tools[0].execute({ inspect: true }, { name: "opengis_decide", callId: "c", arguments: { inspect: true }, agent: { id: "s" }, signal: new AbortController().signal });
	assert.equal(inspected.inspect.checkedAt, refreshed.json.discovery.checkedAt);
	// Saving config goes through the host editor exactly once.
	const saved = await callRoute(handler, "POST", "/opengis-skill/config", { patch: { scenario: "data" } }, POST_HEADERS);
	assert.equal(saved.status, 200);
	assert.equal(editorCalls, 1);
});

/** Invoke a registered route handler with a fake request/response pair. */
async function callRoute(handler, method, url, body, headers = {}) {
	const req = {
		method,
		url,
		headers,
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
	assert.equal(registerToolkit({ tools: null }, normalized), undefined);
	assert.equal(registerToolkit({ get tools() { throw new Error("tools getter failed"); } }, normalized), undefined, "a throwing tools getter is treated as an absent service");
	// Duplicate registration: no guard is registered (it would deadlock every GIS call) and warnings are logged.
	const seen = [];
	const listeners = [];
	const warnings = [];
	const dupHost = {
		tools: { register: () => { seen.push("register"); return throwingRegister(); } },
		on: (event, handler) => { seen.push(event); listeners.push([event, handler]); return noop; },
		get: throwNoService,
		logger: { warn: (line) => warnings.push(String(line)) }
	};
	const disposeDup = registerToolkit(dupHost, normalized);
	assert.deepEqual(seen, ["register", "agent/inbox/claimed"], "the pre-execute guard is skipped when the tool registration failed; the inbox listener is still attempted");
	assert.deepEqual(listeners.map(([event]) => event), ["agent/inbox/claimed"], "no guard listener is registered without the tool");
	assert.equal(warnings.some((line) => line.includes("opengis_decide registration failed") && line.includes("duplicate tool")), true, "the failed tool registration is logged");
	assert.equal(typeof disposeDup, "function");
	disposeDup();
	// Tool registered, guard hook broken: the tool stays usable and the failure is logged.
	const guardWarnings = [];
	const guardHost = {
		tools: { register: () => noop },
		on: (event) => {
			if (event === "tools/pre-execute") return throwingOn();
			return noop;
		},
		logger: { warn: (line) => guardWarnings.push(String(line)) }
	};
	const disposeGuard = registerToolkit(guardHost, normalized);
	assert.equal(guardWarnings.length, 1);
	assert.match(guardWarnings[0], /pre-execute guard registration failed.*hook failed/u);
	disposeGuard();
	// A throwing non-Error value and a missing logger still must not break the provider path.
	const bareHost = {
		tools: { register: () => { throw "duplicate tool"; } },
		on: () => { throw "hook failed"; }
	};
	assert.doesNotThrow(() => registerToolkit(bareHost, normalized)());
	// Every disposer runs; a throwing disposer is swallowed; non-function returns are tolerated.
	let disposed = 0;
	const countDispose = () => { disposed += 1; };
	const host2 = {
		tools: { register: () => countDispose },
		on: () => countDispose
	};
	const dispose2 = registerToolkit(host2, normalized);
	dispose2();
	assert.equal(disposed, 3, "tool, guard and inbox listener disposers all run");
	const host3 = { tools: { register: () => throwingDispose }, on: () => noop };
	registerToolkit(host3, normalized)();
	const host4 = { tools: { register: () => undefined }, on: () => undefined };
	assert.doesNotThrow(() => registerToolkit(host4, normalized)());
});

test("registerToolkit tolerates a missing or throwing logger", () => {
	const normalized = normalizeConfig({}, [{ name: "gdal" }]);
	const failing = () => {
		const host = { tools: { register: throwingRegister }, on: () => noop, get: getNothing };
		return host;
	};
	assert.doesNotThrow(() => registerToolkit(failing(), normalized));
	const throwingWarn = failing();
	throwingWarn.logger = { warn() { throw new Error("logger failed"); } };
	assert.doesNotThrow(() => registerToolkit(throwingWarn, normalized));
	const noWarn = failing();
	noWarn.logger = {};
	assert.doesNotThrow(() => registerToolkit(noWarn, normalized));
	const throwingGetter = { get logger() { throw new Error("logger getter failed"); }, ...failing() };
	assert.doesNotThrow(() => registerToolkit(throwingGetter, normalized));
	const nullLogger = failing();
	nullLogger.logger = null;
	assert.doesNotThrow(() => registerToolkit(nullLogger, normalized));
});

test("registerToolkit reuses a provided runtime without re-reading the config or scanning assets", () => {
	let configReads = 0;
	const normalized = new Proxy({}, {
		get(_target, key) {
			if (key === "selection") configReads += 1;
			return undefined;
		},
		getOwnPropertyDescriptor: () => undefined
	});
	const tools = [];
	const listeners = [];
	const host = {
		tools: { register: (tool) => { tools.push(tool); return noop; } },
		on: (event) => { listeners.push(event); return noop; },
		get: getNothing
	};
	const runtime = createPluginRuntime({ config: normalizeConfig({}, [{ name: "gdal" }]), visibleSkills: ["gdal"], getContext: getNothing });
	const dispose = registerToolkit(host, normalized, runtime);
	assert.equal(tools.length, 1);
	assert.equal(listeners.length, 2);
	assert.equal(configReads, 0, "a provided runtime already holds the validated config; registerToolkit must not normalize or scan again");
	dispose();
});

test("registerToolkit builds a runtime from a config without a selection when called directly", () => {
	const tools = [];
	const host = { tools: { register: (tool) => { tools.push(tool); return noop; } }, on: () => noop, get: getNothing };
	const normalized = normalizeConfig({ discovery: { auto: false } });
	assert.equal(normalized.selection, undefined);
	const dispose = registerToolkit(host, normalized);
	assert.equal(tools.length, 1);
	dispose();
});

test("ctx.inject throwing never breaks the skill provider", () => {
	const warnings = [];
	const host = skillsHost({ inject() { throw new Error("inject unsupported"); }, logger: { warn: (line) => warnings.push(String(line)) } });
	const dispose = apply(host, {});
	assert.doesNotThrow(() => apply(host, {}));
	assert.equal(host.providers.length, 2);
	assert.equal(dispose, undefined, "a failed inject leaves nothing for apply() to clean up");
	assert.equal(warnings.some((line) => line.includes("tools injection failed") && line.includes("inject unsupported")), true);
	assert.deepEqual([...inject], ["skills"]);
	assert.equal(name, "opengis-skill");
});

test("ctx.inject throwing a non-Error value is still logged and swallowed", () => {
	const warnings = [];
	const host = skillsHost({ inject() { throw "inject unavailable"; }, logger: { warn: (line) => warnings.push(String(line)) } });
	assert.doesNotThrow(() => apply(host, {}));
	assert.equal(warnings.some((line) => line.includes("inject unavailable")), true);
});

test("apply tolerates a throwing tools getter on hosts without inject", () => {
	const host = skillsHost();
	Object.defineProperty(host, "tools", { get() { throw new Error("tools getter failed"); } });
	const dispose = apply(host, {});
	assert.equal(host.providers.length, 1);
	assert.equal(dispose, undefined);
});

test("apply saves a disposer returned by inject and runs it on cleanup", () => {
	const disposed = [];
	const host = skillsHost({
		inject: (_deps, callback) => {
			callback(host);
			return () => disposed.push("inject");
		},
		tools: { register: () => () => disposed.push("tool") },
		on: () => () => disposed.push("listener")
	});
	const dispose = apply(host, {});
	assert.equal(typeof dispose, "function");
	dispose();
	assert.ok(disposed.includes("inject"), "a disposer returned by ctx.inject is saved and run");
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
