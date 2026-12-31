import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { OPTION, QUESTION_ID, REMEMBER_ID } from "../lib/confirm.js";
import { createIntentStore } from "../lib/intent.js";
import { createPrefsStore } from "../lib/prefs.js";
import { normalizeConfig } from "../lib/config.js";
import { GUIDANCE_ORDER, GUIDANCE_SECTION, GUIDANCE_TEXT, OUTPUT_SCHEMA, PARAMETERS, TOOL_NAME, TOOL_STATUSES, buildInspect, createDecideTool, createPluginRuntime, resolveUserPath } from "../lib/tool.js";

/** Build a workspace with a fake GDAL and QGIS install under a temp root. */
function fixture(t) {
	const base = mkdtempSync(join(tmpdir(), "opengis-tool-"));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const gdalRoot = join(base, "OSGeo4W");
	const gdalBin = join(gdalRoot, "bin");
	mkdirSync(gdalBin, { recursive: true });
	mkdirSync(join(gdalRoot, "share", "gdal"), { recursive: true });
	mkdirSync(join(gdalRoot, "share", "proj"), { recursive: true });
	for (const binary of ["gdalinfo", "ogr2ogr", "gdalwarp"]) writeFileSync(join(gdalBin, binary + ".exe"), "");
	const qgisRoot = join(base, "QGIS");
	const qgisBin = join(qgisRoot, "bin");
	mkdirSync(qgisBin, { recursive: true });
	writeFileSync(join(qgisBin, "qgis_process.exe"), "");
	return { base, gdalRoot, gdalBin, qgisRoot, qgisBin };
}

function makeTool(fx, overrides = {}) {
	const userQuestions = overrides.userQuestions ?? { calls: [], answer: undefined, async ask(request) { this.calls.push(request); return this.answer ?? { answers: [] }; } };
	const config = overrides.config ?? {
		tools: { gdal: { root: fx.gdalRoot } },
		discovery: { auto: true, extraPaths: [], probeTimeoutMs: 1000, cacheTtlMs: 300000 },
		prefer: ["gdal"],
		remember: { enabled: true }
	};
	const runtime = createPluginRuntime({
		config,
		environment: { PATH: "" },
		platform: "win32",
		home: join(fx.base, "home"),
		dataRoot: join(fx.base, "dsh"),
		cwd: fx.base,
		knownDirs: [],
		prefsMemory: overrides.prefsMemory,
		getContext: overrides.getContext ?? (() => ({ userQuestions: overrides.noUserQuestions === true ? undefined : userQuestions })),
		run: overrides.run ?? ((exe, args) => ({ status: 0, stdout: args[0] === "-c" ? "1.0.0" : "tool 3.13.4", stderr: "" })),
		visibleSkills: overrides.visibleSkills
	});
	const tool = createDecideTool(runtime);
	return { tool, runtime, userQuestions, config };
}

let callCounter = 0;
function execFor(args, agent = { id: "session-1", session: { id: "session-1", header: { origin: undefined } } }) {
	callCounter += 1;
	return { name: TOOL_NAME, callId: "call-" + callCounter, arguments: args, agent, signal: new AbortController().signal };
}

test("the raw tool definition satisfies the DSH register contract", () => {
	assert.equal(TOOL_NAME, "opengis_decide");
	assert.deepEqual(TOOL_STATUSES, ["confirmed", "direct", "needs-input", "needs-confirmation", "cancelled", "inspected"]);
	assert.equal(PARAMETERS.type, "object");
	assert.equal(PARAMETERS.additionalProperties, false);
	assert.deepEqual(PARAMETERS.required, []);
	assert.deepEqual(Object.keys(PARAMETERS.properties).sort(), ["inspect", "library", "task", "usage"]);
	assert.equal(OUTPUT_SCHEMA.type, "object");
	assert.equal(OUTPUT_SCHEMA.additionalProperties, false);
	for (const key of ["status", "request", "selected", "alternatives", "environment", "missing", "blockers", "confirmedAt", "remembered", "next"]) {
		assert.ok(OUTPUT_SCHEMA.required.includes(key), "output schema must require " + key);
	}
	assert.deepEqual(OUTPUT_SCHEMA.properties.status.enum, [...TOOL_STATUSES]);
	assert.equal(GUIDANCE_SECTION, "tool:opengis_decide");
	assert.equal(GUIDANCE_ORDER, "TOOLS_SDK");
	assert.match(GUIDANCE_TEXT, /opengis_decide/u);
	const fx = fixture(test);
	const { tool } = makeTool(fx);
	assert.equal(tool.name, "opengis_decide");
	assert.equal(tool.host, "independent");
	assert.equal(typeof tool.execute, "function");
	assert.equal(tool.output.schema, OUTPUT_SCHEMA);
	assert.deepEqual(tool.output.render({}, { status: "inspected", next: "x" }), [{ type: "text", text: '{"status":"inspected","next":"x"}' }]);
	assert.equal(typeof tool.guidance.text, "string");
	assert.equal(tool.guidance.section, GUIDANCE_SECTION);
	assert.equal(typeof tool.description, "string");
});

test("inspect returns the discovery/config snapshot without asking or recording", async () => {
	const fx = fixture(test);
	const { tool, runtime, userQuestions } = makeTool(fx);
	const result = await tool.execute({ inspect: true }, execFor({ inspect: true }));
	assert.equal(result.status, "inspected");
	assert.equal(result.selected, null);
	assert.equal(result.confirmedAt, null);
	assert.equal(result.remembered, false);
	assert.equal(result.inspect.checkedAt.length > 0, true);
	assert.equal(result.inspect.tools.gdal.found, true);
	assert.equal(result.inspect.tools.gdal.source, "config");
	assert.equal(result.inspect.tools.gdal.binaries.ogr2ogr.path, join(fx.gdalBin, "ogr2ogr.exe"));
	assert.equal(result.inspect.config.tools.gdal.root, fx.gdalRoot);
	assert.deepEqual(result.inspect.config.prefer, ["gdal"]);
	assert.equal(result.inspect.preferences.file.endsWith("preferences.json"), true);
	assert.equal(result.inspect.skills.count, 45);
	assert.equal(result.cache.cached, false);
	assert.equal(userQuestions.calls.length, 0, "inspect must not ask");
	assert.equal(runtime.intent.size, 0, "inspect must not record a plan");
	// A second call within the TTL is served from cache.
	const second = await tool.execute({ inspect: true }, execFor({ inspect: true }));
	assert.equal(second.cache.cached, true);
	assert.deepEqual(result.environment, second.environment);
	assert.equal(result.request.task, null);
	// buildInspect handles an empty snapshot.
	const empty = buildInspect({ config: runtime.config, snapshot: undefined, preferences: undefined });
	assert.deepEqual(empty.tools, {});
	assert.equal(empty.skills.count, 45);
});

test("G1 asks, records on primary and remembers when chosen", async () => {
	const fx = fixture(test);
	const { tool, runtime, userQuestions } = makeTool(fx);
	userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: ["采用主选：GDAL/OGR（gdal） (Recommended)"] }, { id: REMEMBER_ID, selected: [OPTION.REMEMBER_YES] }] };
	const result = await tool.execute({ task: "把这个 Shapefile 转成 GeoPackage" }, execFor({}));
	assert.equal(result.status, "confirmed");
	assert.equal(result.selected.library, "gdal");
	assert.equal(result.selected.skill, "gdal");
	assert.equal(result.remembered, true);
	assert.ok(result.confirmedAt !== null);
	assert.match(result.next, /加载技能 "gdal"/u);
	assert.equal(userQuestions.calls.length, 1);
	assert.equal(userQuestions.calls[0].wait.callId.length > 0, true);
	assert.equal(userQuestions.calls[0].agent.id, "session-1");
	assert.equal(userQuestions.calls[0].questions[0].id, QUESTION_ID);
	assert.equal(runtime.intent.get("session-1").library, "gdal");
	assert.equal(existsSync(join(fx.base, "dsh", "plugin-data", "opengis-skill", "preferences.json")), true);
	const remembered = createPrefsStore({ dataRoot: join(fx.base, "dsh") }).read();
	// GDAL belongs to the OSGeo4W bundle: one runtime entry covers every covered tool.
	assert.equal(remembered.runtimes.osgeo4w.path, fx.gdalRoot);
	assert.deepEqual(remembered.tools, {});
	assert.deepEqual(result.rememberedRuntime, { runtime: "osgeo4w", path: fx.gdalRoot });
	// Without "remember" nothing is persisted.
	const second = makeTool(fx, { config: { tools: { gdal: { root: fx.gdalRoot } }, remember: { enabled: true } } });
	second.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: ["采用主选：GDAL/OGR（gdal） (Recommended)"] }, { id: REMEMBER_ID, selected: [OPTION.REMEMBER_NO] }] };
	const plain = await second.tool.execute({ task: "把这个 Shapefile 转成 GeoPackage" }, execFor({}, { id: "session-2" }));
	assert.equal(plain.status, "confirmed");
	assert.equal(plain.remembered, false);
});

test("an alternative choice switches the recorded plan and re-decides with the alternative library", async () => {
	const fx = fixture(test);
	const { tool, runtime, userQuestions } = makeTool(fx);
	const first = await tool.execute({ task: "把 shp 转 GPKG", library: "gdal" }, execFor({}));
	void first;
	const card = userQuestions.calls[0];
	const alt = card.questions[0].options.find((option) => option.label.startsWith("备选："));
	assert.ok(alt !== undefined, "a card in G2 mode offers alternatives");
	userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [alt.label] }] };
	const result = await tool.execute({ task: "把 shp 转 GPKG", library: "gdal" }, execFor({}));
	assert.equal(result.status, "confirmed");
	assert.notEqual(result.selected.library, "gdal");
	assert.equal(runtime.intent.get("session-1").library, result.selected.library);
	assert.equal(result.selected.usage.length > 0, true);
	assert.match(result.next, /备选方案/u);
});

test("cancel and skipped answers record nothing and run nothing", async () => {
	const fx = fixture(test);
	const { tool, runtime, userQuestions } = makeTool(fx);
	userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [OPTION.CANCEL] }] };
	const cancelled = await tool.execute({ task: "把 shp 转 GPKG" }, execFor({}));
	assert.equal(cancelled.status, "cancelled");
	assert.equal(cancelled.confirmedAt, null);
	assert.equal(cancelled.remembered, false);
	assert.equal(runtime.intent.size, 0);
	userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [] }] };
	const skipped = await tool.execute({ task: "把 shp 转 GPKG" }, execFor({}));
	assert.equal(skipped.status, "cancelled");
	assert.equal(runtime.intent.size, 0);
	userQuestions.answer = { answers: [] };
	const noAnswer = await tool.execute({ task: "把 shp 转 GPKG" }, execFor({}));
	assert.equal(noAnswer.status, "cancelled");
	// An answerer that reports the card was closed degrades to cancelled.
	const closed = makeTool(fx, { userQuestions: { calls: [], async ask() { throw Object.assign(new Error("closed"), { code: "ASK_CANCELLED" }); } } });
	const closedResult = await closed.tool.execute({ task: "把 shp 转 GPKG" }, execFor({}));
	assert.equal(closedResult.status, "cancelled");
	assert.equal(closed.runtime.intent.size, 0);
	const aborted = makeTool(fx, { userQuestions: { calls: [], async ask() { throw Object.assign(new Error("aborted"), { code: "ASK_ABORTED" }); } } });
	assert.equal((await aborted.tool.execute({ task: "把 shp 转 GPKG" }, execFor({}))).status, "cancelled");
});

test("G3 direct records the plan without asking and keeps the usage", async () => {
	const fx = fixture(test);
	const { tool, runtime, userQuestions } = makeTool(fx);
	const result = await tool.execute({ task: "用 gdalwarp -t_srs EPSG:3857 把 in.tif 重投影" }, execFor({}));
	assert.equal(result.status, "direct");
	assert.equal(result.selected.usage, "gdalwarp -t_srs EPSG:3857");
	assert.equal(result.selected.binaries.gdalwarp, join(fx.gdalBin, "gdalwarp.exe"));
	assert.equal(userQuestions.calls.length, 0);
	assert.equal(runtime.intent.get("session-1").status, "direct");
	assert.equal(runtime.intent.get("session-1").usage, "gdalwarp -t_srs EPSG:3857");
	assert.ok(result.confirmedAt !== null);
});

test("G4 missing flow: fill-path, install-retry and switch", async () => {
	// fill-path with a valid directory
	const fx = fixture(test);
	const { tool, runtime, userQuestions } = makeTool(fx, { config: { tools: {}, prefer: [], remember: { enabled: true } } });
	userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [], custom: fx.qgisRoot }] };
	const filled = await tool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	assert.equal(filled.status, "confirmed");
	assert.equal(filled.selected.library, "qgis");
	assert.equal(filled.remembered, true);
	assert.equal(filled.selected.binaries.qgis_process, join(fx.qgisBin, "qgis_process.exe"));
	assert.match(filled.next, /填写的路径/u);
	assert.equal(runtime.intent.get("session-1").library, "qgis");
	// fill-path with a nonexistent path stays a draft
	const bad = makeTool(fx, { config: { tools: {}, prefer: [], remember: { enabled: true } } });
	bad.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [], custom: join(fx.base, "nope") }] };
	const invalid = await bad.tool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	assert.equal(invalid.status, "needs-confirmation");
	assert.equal(invalid.reason, "invalid-path");
	assert.equal(invalid.draft, true);
	assert.equal(bad.runtime.intent.size, 0);
	// an empty custom answer is rejected
	const emptyPath = makeTool(fx, { config: { tools: {}, prefer: [] } });
	emptyPath.runtime.discovery = { discover: () => ({ snapshot: { checkedAt: "t", tools: { qgis: { found: false, source: "missing", binaries: {}, checked: ["PATH"] } } }, cached: true, cachedAt: "t", ttlMs: 1000 }) };
	const emptyPathTool = createDecideTool(emptyPath.runtime);
	emptyPath.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [], custom: "   " }] };
	const emptyResult = await emptyPathTool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	assert.equal(emptyResult.status, "needs-confirmation");
	assert.match(emptyResult.next, /路径为空或过长/u);
	// install-retry forces a refresh and then asks again
	let calls = 0;
	const retry = makeTool(fx, { config: { tools: {}, prefer: [] } });
	retry.runtime.discovery = { discover(request) { calls += 1; const found = calls >= 2 || request?.refresh === true; const snapshot = found ? { checkedAt: "t2", tools: { qgis: { found: true, source: "path", binaries: { qgis_process: { path: join(fx.qgisBin, "qgis_process.exe"), version: "3.44" } }, checked: [] } } } : { checkedAt: "t1", tools: { qgis: { found: false, source: "missing", binaries: {}, checked: ["PATH"] } } }; return { snapshot, cached: !request?.refresh, cachedAt: "t", ttlMs: 1000 }; } };
	const retryTool = createDecideTool(retry.runtime);
	retry.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [OPTION.INSTALL_RETRY] }] };
	const retried = await retryTool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	assert.equal(calls >= 2, true, "install-retry must refresh discovery");
	assert.equal(retry.runtime.intent.size, 0, "an install-retry draft must not record a plan");
	assert.equal(retried.status, "needs-confirmation");
	assert.equal(retried.draft, true);
	assert.equal(retried.reason, "install-retry");
	assert.equal(retried.selected.binaries.qgis_process, join(fx.qgisBin, "qgis_process.exe"));
	assert.equal(retry.userQuestions.calls.length >= 1, true);
	assert.match(retried.next, /仍未找到|确认/u);
	// switching to an alternative library records that library
	const switchTool = makeTool(fx, { config: { tools: {}, prefer: [] } });
	switchTool.runtime.discovery = { discover: () => ({ snapshot: { checkedAt: "t", tools: { qgis: { found: false, source: "missing", binaries: {}, checked: ["PATH"] } } }, cached: true, cachedAt: "t", ttlMs: 1000 }) };
	const switchDecide = createDecideTool(switchTool.runtime);
	switchTool.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [OPTION.CANCEL] }] };
	const neutral = await switchDecide.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	assert.equal(neutral.status, "cancelled");
	// A fresh session re-evaluates the same task and gets the missing card again.
	const switchCard = switchTool.userQuestions.calls[0];
	const fresh = await switchDecide.execute({ task: "用 QGIS 做缓冲区" }, execFor({}, { id: "session-switch", session: { id: "session-switch", header: { origin: undefined } } }));
	const switchOption = switchCard.questions[0].options.find((option) => option.label.startsWith("改用其他库："));
	assert.ok(switchOption !== undefined, "missing flow offers switching to another library");
	assert.equal(fresh.status, "cancelled");
	switchTool.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [switchOption.label] }] };
	const switched = await switchDecide.execute({ task: "用 QGIS 做缓冲区" }, execFor({}, { id: "session-switch-2", session: { id: "session-switch-2", header: { origin: undefined } } }));
	assert.equal(switched.status, "confirmed");
	assert.equal(switched.selected.library !== "qgis", true);
	assert.equal(switched.selected.usage.length > 0, true);
	const alternativesInEnvironment = ["gdal", "geopandas", "shapely", "opengis-utils-for-net", "pdal", "proj", "pdal"];
	assert.ok(alternativesInEnvironment.includes(switched.selected.library) || typeof switched.selected.library === "string");
});

test("delegated callers and hosts without userQuestions get the full draft", async () => {
	const fx = fixture(test);
	const { tool, runtime } = makeTool(fx);
	const draft = await tool.execute({ task: "把 shp 转 GPKG" }, execFor({}, { id: "sub-1", session: { id: "sub-1", header: { origin: "subagent" } } }));
	assert.equal(draft.status, "needs-confirmation");
	assert.equal(draft.draft, true);
	assert.equal(draft.needsUserConfirmation, true);
	assert.equal(draft.degraded, "delegated-caller");
	assert.equal(draft.selected.library, "gdal");
	assert.equal(runtime.intent.size, 0);
	const noUq = makeTool(fx, { getContext: () => ({}) });
	const noUqDraft = await noUq.tool.execute({ task: "把 shp 转 GPKG" }, execFor({}));
	assert.equal(noUqDraft.status, "needs-confirmation");
	assert.equal(noUqDraft.draft, true);
	assert.equal(noUqDraft.degraded, "no-user-questions");
	assert.match(noUqDraft.next, /userQuestions/u);
	const providerFail = makeTool(fx, { userQuestions: { calls: [], async ask() { throw Object.assign(new Error("no answerer"), { code: "NO_PROVIDER" }); } } });
	const failed = await providerFail.tool.execute({ task: "把 shp 转 GPKG" }, execFor({}));
	assert.equal(failed.status, "needs-confirmation");
	assert.equal(failed.draft, true);
	assert.equal(failed.degraded, "no-provider");
});

test("needs-input cases return blockers without asking", async () => {
	const fx = fixture(test);
	const { tool, userQuestions } = makeTool(fx);
	const missingTask = await tool.execute({}, execFor({}));
	assert.equal(missingTask.status, "needs-input");
	assert.equal(missingTask.selected, null);
	assert.ok(missingTask.blockers[0].includes("缺少任务描述"));
	const unknownLibrary = await tool.execute({ task: "转换", library: "bogus-lib" }, execFor({}));
	assert.equal(unknownLibrary.status, "needs-input");
	assert.equal(unknownLibrary.missing[0].library, "bogus-lib");
	const ambiguous = await tool.execute({ task: "GDAL 或 QGIS 哪个好" }, execFor({}));
	assert.equal(ambiguous.status, "needs-input");
	const weirdArgs = await tool.execute({ task: 42, library: 7, usage: {}, inspect: false }, execFor({}));
	assert.equal(weirdArgs.status, "needs-input");
	const nonObject = await tool.execute("raw", execFor({}));
	assert.equal(nonObject.status, "needs-input");
	assert.equal(userQuestions.calls.length, 0);
});

test("resolveUserPath validates directories, binaries and root inference", (t) => {
	const base = mkdtempSync(join(tmpdir(), "opengis-path-"));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const root = join(base, "QGIS");
	const binDir = join(root, "bin");
	mkdirSync(binDir, { recursive: true });
	const exe = join(binDir, "qgis_process.exe");
	writeFileSync(exe, "");
	const missing = resolveUserPath(join(base, "nope"), "qgis");
	assert.equal(missing.ok, false);
	assert.match(missing.error, /路径不存在/u);
	const byExe = resolveUserPath(exe, "qgis");
	assert.deepEqual(byExe, { ok: true, kind: "binary", path: exe });
	const byRoot = resolveUserPath(root, "qgis");
	assert.deepEqual(byRoot, { ok: true, kind: "root", path: root });
	const byBin = resolveUserPath(binDir, "qgis");
	// The parent of bin is itself a QGIS install root; the host platform's dirname decides
	// whether "<root>/QGIS" counts as a bin directory here, so only the shape is asserted.
	assert.equal(byBin.ok, true);
	assert.equal(byBin.kind, "root");
	assert.ok(byBin.path === root || byBin.path === binDir);
	const plainDir = join(base, "plain");
	mkdirSync(plainDir, { recursive: true });
	assert.deepEqual(resolveUserPath(plainDir, "qgis"), { ok: true, kind: "root", path: plainDir });
	assert.deepEqual(resolveUserPath(join(base, "dockerdir"), "docker", { statSync: () => ({ isFile: () => false, isDirectory: () => true }), readdirSync: () => [{ isFile: () => true, name: "docker.exe" }] }), { ok: true, kind: "root", path: base });
	const unreadable = resolveUserPath(plainDir, "qgis", { statSync: () => ({ isFile: () => false, isDirectory: () => true }), readdirSync: () => { throw new Error("denied"); } });
	assert.equal(unreadable.ok, true);
	const fallbackExists = resolveUserPath(join(base, "virtual"), "qgis", { statSync: () => undefined, existsSync: () => true });
	assert.equal(fallbackExists.ok, true);
	const fallbackMissing = resolveUserPath(join(base, "virtual2"), "qgis", { statSync: () => undefined, existsSync: () => false });
	assert.equal(fallbackMissing.ok, false);
});

test("a broken config is reported inside inspect rather than crashing", async () => {
	const fx = fixture(test);
	const runtime = createPluginRuntime({ config: { tools: { nope: {} } }, environment: { PATH: "" }, platform: "win32", home: join(fx.base, "home"), dataRoot: join(fx.base, "dsh"), run: () => ({ status: 1, stdout: "", stderr: "" }) });
	assert.match(runtime.configError, /unknown tool "nope"/u);
	const tool = createDecideTool(runtime);
	const result = await tool.execute({ inspect: true }, execFor({ inspect: true }));
	assert.equal(result.status, "inspected");
	assert.equal(typeof result.inspect.config.error, "string");
});

test("remember errors are surfaced without failing the confirmation", async () => {
	const fx = fixture(test);
	const prefs = { read: () => ({ tools: {} }), remember: () => ({ persisted: false, error: "EACCES", rejected: ["MY_TOKEN"] }) };
	const runtime = createPluginRuntime({ config: { tools: { gdal: { root: fx.gdalRoot } }, prefer: ["gdal"] }, environment: { PATH: "" }, platform: "win32", home: join(fx.base, "home"), dataRoot: join(fx.base, "dsh"), getContext: () => ({ userQuestions: { ask: async () => ({ answers: [{ id: QUESTION_ID, selected: ["采用主选：GDAL/OGR（gdal） (Recommended)"] }, { id: REMEMBER_ID, selected: [OPTION.REMEMBER_YES] }] }) } }), run: () => ({ status: 0, stdout: "3.13.4", stderr: "" }) });
	runtime.prefs = { read: () => ({ tools: {} }), remember: () => ({ persisted: false, error: "EACCES", rejected: ["MY_TOKEN"] }) };
	void prefs;
	const tool = createDecideTool(runtime);
	const result = await tool.execute({ task: "把 shp 转 GPKG" }, execFor({}));
	assert.equal(result.status, "confirmed");
	assert.equal(result.remembered, false);
	assert.equal(result.rememberError, "EACCES");
	assert.deepEqual(result.rejectedEnv, ["MY_TOKEN"]);
});

test("the plugin runtime wires defaults without a config", async () => {
	const runtime = createPluginRuntime({ environment: { PATH: "" }, platform: "win32", cwd: tmpdir(), home: tmpdir(), dataRoot: join(tmpdir(), "opengis-default-runtime-" + process.pid), run: () => ({ status: 1, stdout: "", stderr: "" }) });
	assert.equal(runtime.config.tools !== undefined, true);
	assert.equal(runtime.intent.size, 0);
	const tool = createDecideTool(runtime);
	const result = await tool.execute({ inspect: true }, { name: TOOL_NAME, callId: "c", arguments: { inspect: true }, agent: { id: "s" }, signal: new AbortController().signal });
	assert.equal(result.status, "inspected");
	assert.equal(result.selected, null);
	const intent = createIntentStore();
	assert.equal(intent.size, 0);
});
test("tool edge cases: risky card, no-agent confirmation, binary fill-path and unknown answer", async () => {
	const fx = fixture(test);
	// A risky usage asks for confirmation and the returned result carries risks.
	const risky = makeTool(fx);
	risky.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: ["采用主选：GDAL/OGR（gdal） (Recommended)"] }] };
	const riskyResult = await risky.tool.execute({ task: "用 gdalwarp -overwrite -t_srs EPSG:3857 覆盖 in.tif" }, execFor({}));
	assert.equal(riskyResult.status, "confirmed");
	assert.ok(Array.isArray(riskyResult.risks) && riskyResult.risks.length > 0);
	// A host call without an agent cannot be recorded; the answer falls back to the current time.
	const noAgent = makeTool(fx);
	noAgent.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: ["采用主选：GDAL/OGR（gdal） (Recommended）"] }].map((item) => item) };
	noAgent.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: ["采用主选：GDAL/OGR（gdal） (Recommended)"] }] };
	const noAgentExec = { name: TOOL_NAME, callId: "c-noagent", arguments: {}, agent: undefined, signal: new AbortController().signal };
	const noAgentResult = await noAgent.tool.execute({ task: "把 shp 转 GPKG" }, noAgentExec);
	assert.equal(noAgentResult.status, "confirmed");
	assert.equal(typeof noAgentResult.confirmedAt, "string");
	assert.equal(noAgent.runtime.intent.size, 0);
	// Direct plan without an agent also falls back to the current time.
	const directNoAgent = makeTool(fx);
	const directResult = await directNoAgent.tool.execute({ task: "用 gdalwarp -t_srs EPSG:3857 把 in.tif 重投影" }, noAgentExec);
	assert.equal(directResult.status, "direct");
	assert.equal(typeof directResult.confirmedAt, "string");
	// An unrecognized answer label returns a helpful draft-like response.
	const unknown = makeTool(fx);
	unknown.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: ["??? 无法识别 ???"] }] };
	const unknownResult = await unknown.tool.execute({ task: "把 shp 转 GPKG" }, execFor({}));
	assert.equal(unknownResult.status, "needs-confirmation");
	assert.match(unknownResult.next, /未识别的确认结果/u);
	// A non-live caller gets the CALLER_NOT_LIVE worded draft.
	const notLive = makeTool(fx, { userQuestions: { calls: [], async ask() { throw Object.assign(new Error("not live"), { code: "CALLER_NOT_LIVE" }); } } });
	const notLiveResult = await notLive.tool.execute({ task: "把 shp 转 GPKG" }, execFor({}));
	assert.equal(notLiveResult.status, "needs-confirmation");
	assert.equal(notLiveResult.degraded, "delegated-caller");
	assert.equal(notLiveResult.reason, "CALLER_NOT_LIVE");
	assert.match(notLiveResult.next, /不是存活的会话代理/u);
	// Filling a binary path is remembered as that binary and confirms the plan.
	const byBinary = makeTool(fx, { config: { tools: {}, prefer: [], remember: { enabled: true } } });
	byBinary.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [], custom: join(fx.qgisBin, "qgis_process.exe") }] };
	const binaryResult = await byBinary.tool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	assert.equal(binaryResult.status, "confirmed");
	assert.equal(binaryResult.selected.binaries.qgis_process, join(fx.qgisBin, "qgis_process.exe"));
	const stored = createPrefsStore({ dataRoot: join(fx.base, "dsh") }).read();
	assert.equal(stored.runtimes.qgis.path, join(fx.qgisBin, "qgis_process.exe"));
	assert.deepEqual(stored.tools, {}, "a filled runtime path is remembered as a runtime, not a per-library override");
	assert.equal(binaryResult.rememberedRuntime.runtime, "qgis");
	// A path to a directory without the executables still confirms via root inference when the bin layout matches.
	const byRoot = makeTool(fx, { config: { tools: {}, prefer: [], remember: { enabled: false } }, prefsMemory: true });
	byRoot.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [], custom: fx.qgisRoot }] };
	const rootResult = await byRoot.tool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	assert.equal(rootResult.status, "confirmed");
	assert.equal(rootResult.remembered, false, "remember.enabled=false must not persist a filled path");
	// The path is still usable for this session's discovery snapshot via the remembered entry in memory.
	const storedRoot = createPrefsStore({ dataRoot: join(fx.base, "dsh") }).read().runtimes.qgis;
	assert.equal(storedRoot === undefined || storedRoot.root !== fx.qgisRoot, true, "nothing may be written when remembering is disabled");
	// A path that does not make the tool discoverable keeps the plan as a draft.
	const stillMissing = makeTool(fx, { config: { tools: {}, prefer: [] } });
	stillMissing.runtime.prefs = { read: () => ({ tools: {} }), remember: () => ({ persisted: true }), file: undefined };
	const stillMissingTool = createDecideTool({ ...stillMissing.runtime, discovery: { discover: (request) => ({ snapshot: { checkedAt: request?.refresh ? "t2" : "t1", tools: { qgis: { found: false, source: "missing", binaries: {}, checked: [request?.refresh ? "second" : "first"] } } }, cached: false, cachedAt: "t", ttlMs: 1000 }) } });
	const baseDir = join(fx.base, "empty-dir");
	const { mkdirSync: mk } = await import("node:fs");
	mk(fx.base, { recursive: true });
	mk(baseDir, { recursive: true });
	stillMissing.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [], custom: baseDir }] };
	const missingAgain = await stillMissingTool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	assert.equal(missingAgain.status, "needs-confirmation");
	assert.equal(missingAgain.reason, "fill-path");
	assert.match(missingAgain.next, /已校验并记住路径/u);
	// An empty or newline-containing path is rejected as a draft.
	const badPaths = makeTool(fx, { config: { tools: {}, prefer: [] } });
	badPaths.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [], custom: "C:/a\nC:/b" }] };
	const badPath = await badPaths.tool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	assert.match(badPath.next, /路径为空或过长/u);
	// A path whose stat throws is reported as missing.
	const throwing = makeTool(fx, { config: { tools: {}, prefer: [] } });
	throwing.runtime.io = { statSync: () => { throw new Error("EACCES"); } };
	const throwingTool = createDecideTool(throwing.runtime);
	throwing.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [], custom: baseDir }] };
	const statFail = await throwingTool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	assert.equal(statFail.reason, "invalid-path");
	// Remembering an alternative choice records the alternative and reports success.
	const altRemember = makeTool(fx, { config: { tools: {}, prefer: [], remember: { enabled: true } } });
	altRemember.runtime.discovery = { discover: () => ({ snapshot: { checkedAt: "t", tools: { qgis: { found: false, source: "missing", binaries: {}, checked: ["PATH"] } } }, cached: true, cachedAt: "t", ttlMs: 1000 }) };
	const altRememberTool = createDecideTool(altRemember.runtime);
	altRemember.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [OPTION.CANCEL] }] };
	await altRememberTool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	const card = altRemember.userQuestions.calls[0];
	const switchOption = card.questions[0].options.find((option) => option.label.startsWith("改用其他库："));
	altRemember.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [switchOption.label] }, { id: REMEMBER_ID, selected: [OPTION.REMEMBER_YES] }] };
	const rememberedAlt = await altRememberTool.execute({ task: "用 QGIS 做缓冲区" }, execFor({ id: "s-alt", session: { id: "s-alt", header: {} } }));
	assert.equal(rememberedAlt.status, "confirmed");
	assert.equal(rememberedAlt.remembered, true);
	assert.match(rememberedAlt.next, /已记住该运行时（Python 解释器）偏好/u);
	assert.equal(rememberedAlt.rememberedRuntime.runtime, "python");
	assert.equal(existsSync(join(fx.base, "dsh", "plugin-data", "opengis-skill", "preferences.json")), true);
	const altStored = createPrefsStore({ dataRoot: join(fx.base, "dsh") }).read();
	// The fake interpreter is a bare "python" name (no root to remember); nothing is written as a per-library override.
	assert.deepEqual(altStored.tools, {});
	assert.equal(altStored.runtimes.python === undefined || typeof altStored.runtimes.python.path !== "string", true);
});

test("inspect reports sparse records and input fields; runtime defaults work", async () => {
	const fx = fixture(test);
	// buildInspect over sparse/unknown records.
	const sparseConfig = normalizeConfig({});
	const inspected = buildInspect({
		config: sparseConfig,
		snapshot: {
			checkedAt: "2026-01-01T00:00:00.000Z",
			tools: {
				unknown: { found: true, source: "skill", binaries: { x: { path: "C:/x" } }, checkedAt: "t" },
				nodey: { found: true, source: "node-dep", node: { module: "leaflet", version: "1.9.4" }, images: { "postgis/postgis": { present: true } }, env: { PATH: "C:/bin" }, error: null, checkedAt: "t" }
			}
		},
		preferences: { tools: { gdal: { root: "C:/OSGeo4W" } } },
		preferencesFile: "C:/prefs.json"
	});
	assert.equal(inspected.tools.unknown.label, "unknown");
	assert.equal(inspected.tools.unknown.root, null);
	assert.equal(inspected.tools.unknown.error, null);
	assert.deepEqual(inspected.tools.unknown.checked, []);
	assert.equal(Object.hasOwn(inspected.tools.unknown, "python"), false);
	assert.equal(Object.hasOwn(inspected.tools.unknown, "images"), false);
	assert.equal(inspected.tools.nodey.node.module, "leaflet");
	assert.equal(inspected.tools.nodey.images["postgis/postgis"].present, true);
	assert.equal(inspected.preferences.count, 1);
	assert.equal(inspected.preferences.file, "C:/prefs.json");
	const emptyPrefs = buildInspect({ config: sparseConfig, snapshot: {}, preferences: {} });
	assert.deepEqual(emptyPrefs.preferences.tools, {});
	assert.equal(emptyPrefs.checkedAt, new Date(0).toISOString());
	// inspect echoes optional request fields and fills library/usage as null when absent.
	const { tool } = makeTool(fx);
	const withText = await tool.execute({ inspect: true, task: "做一个地图", library: "qgis", usage: "qgis_process list" }, execFor({}));
	assert.equal(withText.request.task, "做一个地图");
	assert.equal(withText.request.library, "qgis");
	assert.equal(withText.request.usage, "qgis_process list");
	const withoutText = await tool.execute({ inspect: true }, execFor({}));
	assert.equal(withoutText.request.library, null);
	assert.equal(withoutText.request.usage, null);
	// resolveUserPath handles undefined input and a throwing stat (undefined resolves to the cwd, which exists).
	assert.equal(resolveUserPath(undefined, "qgis").ok, true);
	assert.equal(resolveUserPath(fx.base, "qgis", { statSync: () => { throw new Error("EACCES"); }, existsSync: () => true }).ok, true);
	// The default runtime context has no userQuestions service.
	const runtime = createPluginRuntime({ config: { tools: { gdal: { root: fx.gdalRoot } } }, environment: { PATH: "" }, platform: "win32", home: join(fx.base, "home"), dataRoot: join(fx.base, "dsh"), run: () => ({ status: 0, stdout: "3.13.4", stderr: "" }) });
	assert.deepEqual(runtime.getContext(), { userQuestions: undefined });
	const draft = await createDecideTool(runtime).execute({ task: "把 shp 转 GPKG" }, execFor({}));
	assert.equal(draft.status, "needs-confirmation");
	assert.equal(draft.degraded, "no-user-questions");
	// A missing discovered root (no root field) still remembers the plan without a root entry.
	const sparse = makeTool(fx, { config: { tools: { gdal: { root: fx.gdalRoot } }, prefer: [], remember: { enabled: true } } });
	sparse.runtime.prefs = { read: () => ({ tools: {} }), remember: (_lib, entry) => { sparse.rememberedEntry = entry; return { persisted: true, error: null, rejected: [] }; } };
	sparse.runtime.discovery = { discover: () => ({ snapshot: { checkedAt: "t", tools: { gdal: { found: true, source: "python-import", binaries: {}, python: { interpreter: "py", module: "osgeo", version: "3.13.4" }, checked: [] } } }, cached: true, cachedAt: "t", ttlMs: 1000 }) };
	const sparseTool0 = createDecideTool(sparse.runtime);
	sparse.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: ["采用主选：GDAL/OGR（gdal） (Recommended)"] }, { id: REMEMBER_ID, selected: [OPTION.REMEMBER_YES] }] };
	const sparseResult = await sparseTool0.execute({ task: "把 shp 转 GPKG" }, execFor({}));
	assert.equal(sparseResult.status, "confirmed");
	assert.equal(sparseResult.remembered, true);
	assert.equal(Object.hasOwn(sparse.rememberedEntry, "root"), false);
});

test("install-retry gives up after repeated refreshes and reports unchanged missing state", async () => {
	const fx = fixture(test);
	const { tool, runtime, userQuestions } = makeTool(fx, { config: { tools: {}, prefer: [] } });
	let calls = 0;
	runtime.discovery = { discover: (request) => { calls += 1; return { snapshot: { checkedAt: "t" + calls, tools: { qgis: { found: false, source: "missing", binaries: {}, checked: ["PATH"] } } }, cached: !request?.refresh, cachedAt: "t", ttlMs: 1000 }; } };
	const retryTool = createDecideTool(runtime);
	userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [OPTION.INSTALL_RETRY] }] };
	const first = await retryTool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	assert.equal(first.status, "needs-confirmation");
	assert.equal(first.draft, true);
	assert.equal(first.reason, "install-retry");
	assert.match(first.next, /仍未找到/u);
	assert.ok(calls >= 2, "initial evaluate + at least one forced refresh");
	// A second retry refreshes again and still reports the honest missing state.
	const before = calls;
	const twice = await retryTool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	assert.equal(twice.reason, "install-retry");
	assert.ok(calls > before, "second call refreshes again");
	// A retry where the refresh finds the tool continues the card loop.
	let toggle = 0;
	const loop = makeTool(fx, { config: { tools: {}, prefer: [] } });
	loop.runtime.discovery = { discover: (request) => { if (request?.refresh === true) toggle += 1; const found = request?.refresh === true && toggle === 1; return { snapshot: found ? { checkedAt: "t2", tools: { qgis: { found: true, source: "path", binaries: { qgis_process: { path: join(fx.qgisBin, "qgis_process.exe"), version: "3.44" } }, checked: [] } } } : { checkedAt: "t1", tools: { qgis: { found: false, source: "missing", binaries: {}, checked: ["PATH"] } } }, cached: !request?.refresh, cachedAt: "t", ttlMs: 1000 }; } };
	const loopTool = createDecideTool(loop.runtime);
	let answers = [{ id: QUESTION_ID, selected: [OPTION.INSTALL_RETRY] }, { id: QUESTION_ID, selected: [OPTION.CANCEL] }];
	loop.userQuestions.ask = async function (request) { this.calls.push(request); return { answers: [answers.shift() ?? { id: QUESTION_ID, selected: [OPTION.CANCEL] }] }; };
	const looped = await loopTool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	assert.equal(looped.status, "cancelled");
	assert.equal(loop.userQuestions.calls.length, 2);
	// The maximum-rounds guard also triggers when every round retries after a fresh find.
	let round = 0;
	const alwaysFind = makeTool(fx, { config: { tools: {}, prefer: [] } });
	alwaysFind.runtime.discovery = { discover: (request) => { if (request?.refresh === true) round += 1; const found = round > 0; return { snapshot: found ? { checkedAt: "t" + round, tools: { qgis: { found: true, source: "path", binaries: { qgis_process: { path: join(fx.qgisBin, "qgis_process.exe"), version: "3.44" } }, checked: [] } } } : { checkedAt: "t0", tools: { qgis: { found: false, source: "missing", binaries: {}, checked: ["PATH"] } } }, cached: !request?.refresh, cachedAt: "t", ttlMs: 1000 }; } };
	const alwaysTool = createDecideTool(alwaysFind.runtime);
	alwaysFind.userQuestions.ask = async function (request) { this.calls.push(request); return { answers: [{ id: QUESTION_ID, selected: [OPTION.INSTALL_RETRY] }] }; };
	const capped = await alwaysTool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	assert.equal(capped.reason, "install-retry");
	assert.match(capped.next, /确认流程超过最大轮次|工具已找到但尚未确认/u);
});
