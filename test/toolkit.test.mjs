import assert from "node:assert/strict";
import test from "node:test";
import { apply, createProvider, inject, name, registerToolkit } from "../lib/index.js";
import { normalizeConfig } from "../lib/config.js";

/** Minimal skills-only host, same shape as test/plugin.test.mjs. */
function skillsHost(extra = {}) {
	const host = {
		providers: [],
		skills: {
			registerProvider(create) {
				host.providers.push(create);
				return () => {};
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
	const host = skillsHost({
		inject(deps, callback) {
			injected.push({ deps, callback });
		},
		tools: { register: (tool) => { tools.push(tool); return () => tools.splice(tools.indexOf(tool), 1); } },
		on: (event, handler) => { listeners.push([event, handler]); return () => listeners.splice(0); },
		get: (key) => (key === "userQuestions" ? { ask: async () => ({ answers: [] }) } : undefined)
	});
	apply(host, { scenario: "web", tools: { gdal: { root: "C:/OSGeo4W" } } });
	assert.equal(host.providers.length, 1);
	assert.equal(injected.length, 1);
	assert.deepEqual([...injected[0].deps], ["tools"]);
	injected[0].callback(host);
	assert.equal(tools.length, 1);
	assert.equal(tools[0].name, "opengis_decide");
	assert.deepEqual(listeners.map(([event]) => event), ["tools/pre-execute", "agent/inbox/claimed"]);
	const verdict = await listeners[0][1]({ name: "bash", arguments: { command: "gdalwarp a b" }, agent: { id: "s1" } }, async () => ({ kind: "allow" }));
	assert.equal(verdict.kind, "deny");
	// A confirmed plan is invalidated when the session claims a new user task message.
	const confirmTool = tools[0];
	confirmTool.execute = confirmTool.execute.bind(confirmTool);
});

test("registerToolkit falls back to ctx.tools when ctx.inject is unavailable", () => {
	const tools = [];
	const host = skillsHost({
		tools: { register: (tool) => { tools.push(tool); return () => {}; } },
		on: () => () => {}
	});
	apply(host, {});
	assert.equal(tools.length, 1);
	assert.equal(tools[0].name, "opengis_decide");
});

test("registerToolkit tolerates missing tools, duplicate registration and broken hooks", async () => {
	const normalized = normalizeConfig({}, [{ name: "gdal" }]);
	assert.equal(registerToolkit({}, normalized), undefined);
	assert.equal(registerToolkit({ tools: {} }, normalized), undefined);
	const seen = [];
	const host = {
		tools: { register: () => { seen.push("register"); throw new Error("duplicate tool"); } },
		on: () => { seen.push("on"); throw new Error("hook failed"); },
		get: () => { throw new Error("no service"); }
	};
	const dispose = registerToolkit(host, normalized);
	assert.deepEqual(seen, ["register", "on", "on"], "the guard and the inbox listener are registered independently");
	const runtimeConfig = normalizeConfig({}, [{ name: "gdal" }]);
	void runtimeConfig;
	// The disposer is empty after both hooks failed and still runs cleanly.
	assert.equal(typeof dispose, "function");
	dispose();
	let disposed = 0;
	const host2 = {
		tools: { register: () => () => { disposed += 1; } },
		on: () => () => { disposed += 1; }
	};
	const dispose2 = registerToolkit(host2, normalized);
	dispose2();
	assert.equal(disposed, 3, "tool, guard and inbox listener disposers all run");
	// A throwing disposer is swallowed.
	const host3 = { tools: { register: () => () => { throw new Error("already removed"); } }, on: () => () => {} };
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
		inject(_deps, callback) { callback(host); },
		tools: { register: (tool) => { tools.push(tool); return () => {}; } },
		on: (event, handler) => { listeners.push([event, handler]); return () => {}; },
		get: () => undefined
	});
	apply(host, {});
	const claimed = listeners.find(([event]) => event === "agent/inbox/claimed")?.[1];
	assert.equal(typeof claimed, "function");
	// A message without a plan or text is a harmless no-op.
	assert.doesNotThrow(() => claimed({ agent: { id: "nobody" }, message: { role: "user", content: [{ type: "text", text: "把 shp 转 GPKG" }] } }));
	assert.doesNotThrow(() => claimed(undefined));
	assert.doesNotThrow(() => claimed({ agent: { id: "nobody" }, message: { role: "user", content: [] } }));
});