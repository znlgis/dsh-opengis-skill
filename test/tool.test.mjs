import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
	// Each tool instance gets its own preferences file unless a test pins one, so
	// remembered paths cannot leak from one scenario into another.
	makeTool.counter = (makeTool.counter ?? 0) + 1;
	const dataRoot = overrides.dataRoot ?? join(fx.base, "dsh-" + makeTool.counter);
	const runtime = createPluginRuntime({
		config,
		environment: { PATH: "" },
		platform: "win32",
		home: join(fx.base, "home"),
		dataRoot,
		...(overrides.prefs === undefined ? {} : { prefs: overrides.prefs }),
		cwd: fx.base,
		knownDirs: [],
		prefsMemory: overrides.prefsMemory,
		getContext: overrides.getContext ?? (() => ({ userQuestions: overrides.noUserQuestions === true ? undefined : userQuestions })),
		// The default runner only fakes --version probes: module-import probes (-c) must
		// fail so a host Python installation cannot make missing tools look discovered.
		run: overrides.run ?? ((exe, args) => (args[0] === "-c" ? { status: 1, stdout: "", stderr: "" } : { status: 0, stdout: "tool 3.13.4", stderr: "" })),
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
	assert.equal(existsSync(runtime.prefs.file), true);
	const remembered = createPrefsStore({ file: runtime.prefs.file }).read();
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
	// Configure both libraries so the alternative is actually found and can be confirmed.
	const { tool, runtime, userQuestions } = makeTool(fx, { config: { tools: { gdal: { root: fx.gdalRoot }, qgis: { root: fx.qgisRoot } }, prefer: ["gdal"], remember: { enabled: true } } });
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

test("a missing alternative returns a draft without recording or remembering", async () => {
	const fx = fixture(test);
	// Only GDAL is configured; QGIS is missing and the offered alternative (GeoPandas) is missing too.
	const { tool, runtime, userQuestions } = makeTool(fx, { config: { tools: { gdal: { root: fx.gdalRoot } }, prefer: ["gdal"], remember: { enabled: true } } });
	userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [OPTION.CANCEL] }] };
	await tool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	const card = userQuestions.calls[0];
	const missingAlternative = card.questions[0].options.find((option) => option.label.startsWith("改用其他库：") && option.label.includes("本机未找到"));
	assert.ok(missingAlternative !== undefined, "missing alternatives are labelled in the card");
	assert.equal((await tool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}, { id: "s-cancel", session: { id: "s-cancel", header: {} } }))).status, "cancelled");
	userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [missingAlternative.label] }, { id: REMEMBER_ID, selected: [OPTION.REMEMBER_YES] }] };
	const draft = await tool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}, { id: "s-missing-alt", session: { id: "s-missing-alt", header: {} } }));
	assert.equal(draft.status, "needs-confirmation");
	assert.equal(draft.reason, "alternative-missing");
	assert.equal(draft.draft, true);
	assert.equal(draft.remembered, false);
	assert.equal(draft.persisted, false);
	assert.ok(draft.missing.length > 0, "the missing alternative is reported");
	assert.ok(draft.blockers.length > 0, "the missing alternative has blockers");
	assert.equal(draft.selected.library !== "qgis", true);
	runtime.intent.get("s-cancel");
	assert.equal(runtime.intent.get("s-missing-alt"), undefined, "a missing alternative must not be recorded");
	assert.equal(createPrefsStore({ file: runtime.prefs.file }).read().runtimes.python, undefined);
	assert.deepEqual([...runtime.sessionPrefs.entries()], []);
	assert.deepEqual([...runtime.sessionRuntimes.entries()], []);
});

test("switching libraries drops the original library's explicit usage instead of inheriting it", async () => {
	const fx = fixture(test);
	const { tool, runtime, userQuestions } = makeTool(fx, { config: { tools: { gdal: { root: fx.gdalRoot } }, prefer: ["gdal"], remember: { enabled: true } } });
	userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [OPTION.CANCEL] }] };
	const task = "用 qgis_process run native:buffer -- --INPUT=in.gpkg --DISTANCE=100 --OUTPUT=out.gpkg 做缓冲区";
	await tool.execute({ task, library: "qgis" }, execFor({}));
	const card = userQuestions.calls[0];
	const switchOption = card.questions[0].options.find((option) => option.label.startsWith("改用其他库："));
	assert.ok(switchOption !== undefined);
	userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [switchOption.label] }] };
	const switched = await tool.execute({ task, library: "qgis" }, execFor({}, { id: "s-usage", session: { id: "s-usage", header: {} } }));
	assert.equal(switched.status, "confirmed");
	assert.equal(switched.selected.library, "gdal");
	assert.equal(switched.selected.usage.includes("qgis_process"), false, "an alternative must not inherit the locked library's usage");
	assert.equal(switched.blockers.length, 0);
	assert.equal(runtime.intent.get("s-usage").usage.includes("qgis_process"), false);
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
	const fx2 = fixture(test);
	const bad = makeTool(fx2, { config: { tools: {}, prefer: [], remember: { enabled: true } } });
	bad.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [], custom: join(fx2.base, "nope") }] };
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
	// switching to an alternative library that is missing stays a draft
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
	assert.match(switchOption.label, /本机未找到/u, "a missing alternative is labelled in the card");
	assert.equal(fresh.status, "cancelled");
	switchTool.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [switchOption.label] }] };
	const switched = await switchDecide.execute({ task: "用 QGIS 做缓冲区" }, execFor({}, { id: "session-switch-2", session: { id: "session-switch-2", header: { origin: undefined } } }));
	assert.equal(switched.status, "needs-confirmation");
	assert.equal(switched.reason, "alternative-missing");
	assert.equal(switched.draft, true);
	assert.equal(switched.selected.library !== "qgis", true);
	assert.equal(switchTool.runtime.intent.get("session-switch-2"), undefined, "a missing alternative must not be recorded");
	// A found alternative in the missing flow confirms and records that library.
	const foundSwitch = makeTool(fx, { config: { tools: { gdal: { root: fx.gdalRoot } }, prefer: [], remember: { enabled: true } } });
	foundSwitch.runtime.discovery = { discover: () => ({ snapshot: { checkedAt: "t", tools: { qgis: { found: false, source: "missing", binaries: {}, checked: ["PATH"] }, gdal: { found: true, source: "config", root: fx.gdalRoot, binaries: { gdalinfo: { path: join(fx.gdalBin, "gdalinfo.exe"), version: "3.13.4" }, ogr2ogr: { path: join(fx.gdalBin, "ogr2ogr.exe"), version: "3.13.4" } }, env: {}, checked: [] } } }, cached: true, cachedAt: "t", ttlMs: 1000 }) };
	const foundDecide = createDecideTool(foundSwitch.runtime);
	foundSwitch.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [OPTION.CANCEL] }] };
	await foundDecide.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	const foundCard = foundSwitch.userQuestions.calls[0];
	const foundOption = foundCard.questions[0].options.find((option) => option.label.startsWith("改用其他库："));
	assert.ok(foundOption !== undefined && foundOption.label.startsWith("改用其他库：GDAL"), "a found alternative is offered without the missing marker");
	assert.equal(foundOption.label.includes("本机未找到"), false);
	foundSwitch.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [foundOption.label] }] };
	const foundSwitched = await foundDecide.execute({ task: "用 QGIS 做缓冲区" }, execFor({}, { id: "s-found-alt", session: { id: "s-found-alt", header: {} } }));
	assert.equal(foundSwitched.status, "confirmed");
	assert.equal(foundSwitched.selected.library, "gdal");
	assert.equal(foundSwitched.selected.usage.length > 0, true);
	assert.equal(foundSwitch.runtime.intent.get("s-found-alt").library, "gdal");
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
	// Paired quotes and surrounding whitespace are stripped before stat.
	assert.deepEqual(resolveUserPath('  "' + exe + '"  ', "qgis"), { ok: true, kind: "binary", path: exe });
	assert.deepEqual(resolveUserPath("  '" + exe + "'  ", "qgis"), { ok: true, kind: "binary", path: exe });
	const wrapper = join(binDir, "qgis_process-qgis-ltr.bat");
	writeFileSync(wrapper, "");
	assert.deepEqual(resolveUserPath(wrapper, "qgis"), { ok: true, kind: "binary", path: wrapper });
	const byRoot = resolveUserPath(root, "qgis");
	assert.deepEqual(byRoot, { ok: true, kind: "root", path: root });
	const byBin = resolveUserPath(binDir, "qgis");
	assert.deepEqual(byBin, { ok: true, kind: "root", path: root }, "a bin directory resolves to its install root");
	const plainDir = join(base, "plain");
	mkdirSync(plainDir, { recursive: true });
	assert.deepEqual(resolveUserPath(plainDir, "qgis"), { ok: true, kind: "root", path: plainDir });
	// Empty, whitespace, control-character and URL inputs are rejected, never resolved to the cwd.
	for (const bad of [undefined, null, "", "   ", "C:/a\nC:/b", "C:/a\u0000b", "http://example.com/qgis", "https://example.com", "file:///C:/QGIS"]) {
		const rejected = resolveUserPath(bad, "qgis");
		assert.equal(rejected.ok, false, JSON.stringify(bad));
		assert.equal(typeof rejected.error, "string");
		assert.match(rejected.error, /为空或过长|控制字符|URL/u, JSON.stringify(bad));
	}
	// A file that is not an executable owned by the target library is rejected.
	const notepad = join(base, "notepad.exe");
	writeFileSync(notepad, "");
	const wrongBinary = resolveUserPath(notepad, "qgis");
	assert.equal(wrongBinary.ok, false);
	assert.match(wrongBinary.error, /不是 qgis 对应的可执行文件/u);
	assert.match(wrongBinary.error, /qgis_process/u);
	assert.equal(resolveUserPath(notepad, "gdal").ok, false, "notepad is not a GDAL executable either");
	const gdalInfo = join(base, "gdalinfo.exe");
	writeFileSync(gdalInfo, "");
	assert.equal(resolveUserPath(gdalInfo, "gdal").ok, true);
	// Node libraries require a workspace directory, never an executable file.
	const nodeFile = resolveUserPath(notepad, "leaflet");
	assert.equal(nodeFile.ok, false);
	assert.match(nodeFile.error, /需要工作区目录/u);
	assert.deepEqual(resolveUserPath(plainDir, "leaflet"), { ok: true, kind: "root", path: plainDir });
	// Docker owns docker(.exe) plus the service executables; a directory containing docker.exe is a root.
	const dockerDir = join(base, "dockerdir");
	mkdirSync(dockerDir, { recursive: true });
	writeFileSync(join(dockerDir, "docker.exe"), "");
	assert.deepEqual(resolveUserPath(dockerDir, "docker"), { ok: true, kind: "root", path: dockerDir });
	// An unreadable directory is reported instead of silently accepted.
	const unreadable = resolveUserPath(plainDir, "qgis", { statSync: () => ({ isFile: () => false, isDirectory: () => true }), readdirSync: () => { throw new Error("denied"); } });
	assert.equal(unreadable.ok, false);
	assert.match(unreadable.error, /目录不可读/u);
	const unreadableFile = resolveUserPath(exe, "qgis", { statSync: () => ({ isFile: () => true, isDirectory: () => false }), accessSync: () => { throw Object.assign(new Error("denied"), { code: "EACCES" }); } });
	assert.equal(unreadableFile.ok, false);
	assert.match(unreadableFile.error, /路径不可读/u);
	const statThrows = resolveUserPath(exe, "qgis", { statSync: () => { throw Object.assign(new Error("denied"), { code: "EACCES" }); } });
	assert.equal(statThrows.ok, false);
	assert.match(statThrows.error, /路径不存在或不可读/u);
	// A virtual root reported only through existsSync is accepted as a root.
	const fallbackExists = resolveUserPath(join(base, "virtual"), "qgis", { statSync: () => undefined, existsSync: () => true });
	assert.equal(fallbackExists.ok, true);
	const fallbackMissing = resolveUserPath(join(base, "virtual2"), "qgis", { statSync: () => undefined, existsSync: () => false });
	assert.equal(fallbackMissing.ok, false);
	assert.equal(resolveUserPath(plainDir, "unknown-lib").ok, true, "a plain directory is accepted as a root");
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
	const prefsStub = { read: () => ({ tools: {}, runtimes: {} }), readOnly: () => ({ doc: { tools: {}, runtimes: {} }, exists: false, error: null }), remember: () => ({ persisted: false, error: "EACCES", rejected: ["MY_TOKEN"] }), file: undefined };
	const { tool, runtime } = makeTool(fx, {
		config: { tools: { gdal: { root: fx.gdalRoot } }, prefer: ["gdal"] },
		prefs: prefsStub,
		userQuestions: { calls: [], async ask() { this.calls.push(1); return { answers: [{ id: QUESTION_ID, selected: ["采用主选：GDAL/OGR（gdal） (Recommended)"] }, { id: REMEMBER_ID, selected: [OPTION.REMEMBER_YES] }] }; } }
	});
	const result = await tool.execute({ task: "把 shp 转 GPKG" }, execFor({}));
	assert.equal(result.status, "confirmed");
	assert.equal(result.remembered, false);
	assert.equal(result.persisted, false);
	assert.equal(result.rememberError, "EACCES");
	assert.deepEqual(result.rejectedEnv, ["MY_TOKEN"]);
	// The preference still falls back to the plugin-instance memory overlay for this session.
	assert.equal(runtime.sessionRuntimes.get("osgeo4w").path, fx.gdalRoot);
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
	// A host call without an agent cannot be recorded, so the tool must not claim success.
	const noAgent = makeTool(fx);
	noAgent.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: ["采用主选：GDAL/OGR（gdal） (Recommended）"] }].map((item) => item) };
	noAgent.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: ["采用主选：GDAL/OGR（gdal） (Recommended)"] }] };
	const noAgentExec = { name: TOOL_NAME, callId: "c-noagent", arguments: {}, agent: undefined, signal: new AbortController().signal };
	const noAgentResult = await noAgent.tool.execute({ task: "把 shp 转 GPKG" }, noAgentExec);
	assert.equal(noAgentResult.status, "needs-confirmation");
	assert.equal(noAgentResult.reason, "record-failed");
	assert.equal(noAgentResult.draft, true);
	assert.equal(noAgentResult.confirmedAt, null);
	assert.equal(noAgent.runtime.intent.size, 0);
	// Direct plan without an agent cannot be recorded either.
	const directNoAgent = makeTool(fx);
	const directResult = await directNoAgent.tool.execute({ task: "用 gdalwarp -t_srs EPSG:3857 把 in.tif 重投影" }, noAgentExec);
	assert.equal(directResult.status, "needs-confirmation");
	assert.equal(directResult.reason, "record-failed");
	assert.equal(directResult.confirmedAt, null);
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
	const stored = createPrefsStore({ file: byBinary.runtime.prefs.file }).read();
	assert.equal(stored.runtimes.qgis.path, join(fx.qgisBin, "qgis_process.exe"));
	assert.deepEqual(stored.tools, {}, "a filled runtime path is remembered as a runtime, not a per-library override");
	assert.equal(binaryResult.rememberedRuntime.runtime, "qgis");
	assert.equal(binaryResult.persisted, true);
	assert.equal(binaryResult.remembered, true);
	// A path to a directory without the executables still confirms via root inference when the bin layout matches.
	const byRoot = makeTool(fx, { config: { tools: {}, prefer: [], remember: { enabled: false } }, prefsMemory: true });
	byRoot.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [], custom: fx.qgisRoot }] };
	const rootResult = await byRoot.tool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	assert.equal(rootResult.status, "confirmed");
	assert.equal(rootResult.remembered, false, "remember.enabled=false must not persist a filled path");
	assert.equal(rootResult.persisted, false);
	// The path is still usable for this plugin instance via the in-memory overlay only.
	assert.equal(byRoot.runtime.prefs.file, undefined, "prefsMemory has no file to write");
	assert.equal(byRoot.runtime.sessionRuntimes.get("qgis").path, fx.qgisRoot);
	assert.equal(byRoot.runtime.sessionPrefs.get("qgis").root, fx.qgisRoot);
	const storedRoot = createPrefsStore({ dataRoot: join(fx.base, "dsh") }).read().runtimes.qgis;
	assert.equal(storedRoot === undefined || storedRoot.root !== fx.qgisRoot, true, "nothing may be written when remembering is disabled");
	// A path that does not make the tool discoverable keeps the plan as a draft.
	const stillMissing = makeTool(fx, { config: { tools: {}, prefer: [] } });
	const stillMissingTool = createDecideTool({ ...stillMissing.runtime, discovery: { discover: (request) => ({ snapshot: { checkedAt: request?.refresh ? "t2" : "t1", tools: { qgis: { found: false, source: "missing", binaries: {}, checked: [request?.refresh ? "second" : "first"] } } }, cached: false, cachedAt: "t", ttlMs: 1000 }) } });
	const baseDir = join(fx.base, "empty-dir");
	const { mkdirSync: mk } = await import("node:fs");
	mk(fx.base, { recursive: true });
	mk(baseDir, { recursive: true });
	stillMissing.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [], custom: baseDir }] };
	const missingAgain = await stillMissingTool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	assert.equal(missingAgain.status, "needs-confirmation");
	assert.equal(missingAgain.reason, "fill-path");
	assert.equal(missingAgain.draft, true);
	assert.equal(missingAgain.persisted, false);
	assert.match(missingAgain.next, /未写入偏好/u);
	assert.equal(missingAgain.next.includes("已校验并记住路径"), false, "a failed path validation must not claim it was remembered");
	assert.equal(stillMissing.runtime.sessionPrefs.size, 0, "a failed fill-path leaves no session preference behind");
	assert.equal(stillMissing.runtime.sessionRuntimes.size, 0, "a failed fill-path leaves no session runtime behind");
	assert.equal(existsSync(stillMissing.runtime.prefs.file), false, "a failed fill-path writes no preferences file");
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
	// Remembering a found alternative choice records the alternative and reports success.
	const altRemember = makeTool(fx, { config: { tools: { gdal: { root: fx.gdalRoot } }, prefer: [], remember: { enabled: true } } });
	altRemember.runtime.discovery = { discover: () => ({ snapshot: { checkedAt: "t", tools: { qgis: { found: false, source: "missing", binaries: {}, checked: ["PATH"] }, gdal: { found: true, source: "config", root: fx.gdalRoot, binaries: { gdalinfo: { path: join(fx.gdalBin, "gdalinfo.exe"), version: "3.13.4" }, ogr2ogr: { path: join(fx.gdalBin, "ogr2ogr.exe"), version: "3.13.4" } }, env: {}, checked: [] } } }, cached: true, cachedAt: "t", ttlMs: 1000 }) };
	const altRememberTool = createDecideTool(altRemember.runtime);
	altRemember.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [OPTION.CANCEL] }] };
	await altRememberTool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	const card = altRemember.userQuestions.calls[0];
	const switchOption = card.questions[0].options.find((option) => option.label.startsWith("改用其他库："));
	altRemember.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [switchOption.label] }, { id: REMEMBER_ID, selected: [OPTION.REMEMBER_YES] }] };
	const rememberedAlt = await altRememberTool.execute({ task: "用 QGIS 做缓冲区" }, execFor({ id: "s-alt", session: { id: "s-alt", header: {} } }));
	assert.equal(rememberedAlt.status, "confirmed");
	assert.equal(rememberedAlt.remembered, true);
	assert.equal(rememberedAlt.persisted, true);
	assert.match(rememberedAlt.next, /已记住该运行时（OSGeo4W 安装根目录）偏好/u);
	assert.equal(rememberedAlt.rememberedRuntime.runtime, "osgeo4w");
	assert.equal(existsSync(altRemember.runtime.prefs.file), true);
	const altStored = createPrefsStore({ file: altRemember.runtime.prefs.file }).read();
	assert.equal(altStored.runtimes.osgeo4w.path, fx.gdalRoot);
	// Nothing is written as a per-library override.
	assert.deepEqual(altStored.tools, {});
	assert.equal(rememberedAlt.selected.library, "gdal");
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
	// resolveUserPath rejects empty input and a throwing stat instead of resolving to the cwd.
	assert.equal(resolveUserPath(undefined, "qgis").ok, false);
	assert.equal(resolveUserPath(fx.qgisRoot, "qgis", { statSync: () => { throw new Error("EACCES"); }, existsSync: () => true }).ok, false);
	// The default runtime context has no userQuestions service.
	const runtime = createPluginRuntime({ config: { tools: { gdal: { root: fx.gdalRoot } } }, environment: { PATH: "" }, platform: "win32", home: join(fx.base, "home"), dataRoot: join(fx.base, "dsh"), run: (_exe, args) => (args[0] === "-c" ? { status: 1, stdout: "", stderr: "" } : { status: 0, stdout: "3.13.4", stderr: "" }) });
	assert.deepEqual(runtime.getContext(), { userQuestions: undefined });
	const draft = await createDecideTool(runtime).execute({ task: "把 shp 转 GPKG" }, execFor({}));
	assert.equal(draft.status, "needs-confirmation");
	assert.equal(draft.degraded, "no-user-questions");
	// A missing discovered root (no root field) still remembers the plan without a root entry.
	const sparsePrefs = { read: () => ({ tools: {}, runtimes: {} }), readOnly: () => ({ doc: { tools: {}, runtimes: {} }, exists: false, error: null }), remember: (_lib, entry) => { sparse.rememberedEntry = entry; return { persisted: true, error: null, rejected: [] }; }, file: undefined };
	const sparse = makeTool(fx, { config: { tools: { gdal: { root: fx.gdalRoot } }, prefer: [], remember: { enabled: true } }, prefs: sparsePrefs });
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

test("a path whose persistence fails falls back to the in-memory overlay and reports the error", async () => {
	const fx = fixture(test);
	const failingPrefs = {
		read: () => ({ tools: {}, runtimes: {} }),
		readOnly: () => ({ doc: { tools: {}, runtimes: {} }, exists: false, error: null }),
		rememberRuntime: () => ({ persisted: false, error: "EACCES", rejected: ["MY_TOKEN"] }),
		remember: () => ({ persisted: false, error: "EACCES", rejected: ["MY_TOKEN"] }),
		file: undefined
	};
	const { tool, runtime, userQuestions } = makeTool(fx, { config: { tools: {}, prefer: [], remember: { enabled: true } }, prefs: failingPrefs });
	userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [], custom: fx.qgisRoot }] };
	const result = await tool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	assert.equal(result.status, "confirmed");
	assert.equal(result.remembered, false);
	assert.equal(result.persisted, false);
	assert.equal(result.rememberError, "EACCES");
	assert.deepEqual(result.rejectedEnv, ["MY_TOKEN"]);
	assert.equal(result.rememberedRuntime.runtime, "qgis");
	assert.equal(result.rememberedRuntime.persisted, false);
	// The validated path remains usable for this plugin instance through the overlay only.
	assert.equal(runtime.sessionRuntimes.get("qgis").path, fx.qgisRoot);
	assert.equal(runtime.sessionPrefs.get("qgis").root, fx.qgisRoot);
	assert.match(result.next, /仅本会话内存生效|已按你填写的路径校验并使用/u);
	assert.equal(runtime.intent.get("session-1").library, "qgis");
});

test("a remembered fill-path reports persisted/rejectedEnv and remember.enabled=false never persists", async () => {
	const fx = fixture(test);
	const ok = makeTool(fx, { config: { tools: {}, prefer: [], remember: { enabled: true } } });
	ok.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [], custom: fx.qgisRoot }] };
	const confirmed = await ok.tool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	assert.equal(confirmed.status, "confirmed");
	assert.equal(confirmed.remembered, true);
	assert.equal(confirmed.persisted, true);
	assert.deepEqual(confirmed.rejectedEnv, []);
	assert.equal(confirmed.rememberError, undefined);
	assert.match(confirmed.next, /已写入偏好/u);
	const stored = createPrefsStore({ file: ok.runtime.prefs.file }).read();
	assert.equal(stored.runtimes.qgis.path, fx.qgisRoot);
	assert.deepEqual([...ok.runtime.sessionRuntimes.entries()], [], "a persisted path needs no session overlay");
	// remember.enabled=false validates first and then writes only the in-memory overlay.
	const disabled = makeTool(fx, { config: { tools: {}, prefer: [], remember: { enabled: false } } });
	disabled.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [], custom: fx.qgisRoot }] };
	const memoryOnly = await disabled.tool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	assert.equal(memoryOnly.status, "confirmed");
	assert.equal(memoryOnly.remembered, false);
	assert.equal(memoryOnly.persisted, false);
	assert.match(memoryOnly.next, /remember\.enabled=false/u);
	assert.equal(disabled.runtime.sessionRuntimes.get("qgis").path, fx.qgisRoot);
	assert.equal(existsSync(disabled.runtime.prefs.file), false, "remember.enabled=false must not write the preferences file");
	// A failing validation with remember.enabled=false must not leave any session overlay behind.
	const disabledBad = makeTool(fx, { config: { tools: {}, prefer: [], remember: { enabled: false } } });
	disabledBad.runtime.discovery = { discover: () => ({ snapshot: { checkedAt: "t", tools: { qgis: { found: false, source: "missing", binaries: {}, checked: ["PATH"] } } }, cached: true, cachedAt: "t", ttlMs: 1000 }) };
	const badTool = createDecideTool(disabledBad.runtime);
	disabledBad.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [], custom: fx.qgisRoot }] };
	const failed = await badTool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	assert.equal(failed.status, "needs-confirmation");
	assert.equal(failed.reason, "fill-path");
	assert.equal(disabledBad.runtime.sessionRuntimes.size, 0);
	assert.equal(disabledBad.runtime.sessionPrefs.size, 0);
});

test("accepting an alternative with blockers stays a draft and records nothing", async () => {
	const fx = fixture(test);
	const { tool, runtime, userQuestions } = makeTool(fx, { config: { tools: { gdal: { root: fx.gdalRoot } }, prefer: [], remember: { enabled: true } } });
	// The alternative is found but below the minimum supported version, so it has a blocker.
	runtime.discovery = {
		discover: () => ({
			snapshot: {
				checkedAt: "t",
				tools: {
					qgis: { found: false, source: "missing", binaries: {}, checked: ["PATH"] },
					gdal: { found: true, source: "config", root: fx.gdalRoot, binaries: { gdalinfo: { path: join(fx.gdalBin, "gdalinfo.exe"), version: "2.4.0" }, ogr2ogr: { path: join(fx.gdalBin, "ogr2ogr.exe"), version: "2.4.0" } }, env: {}, checked: [] }
				}
			},
			cached: true,
			cachedAt: "t",
			ttlMs: 1000
		})
	};
	const toolWithOld = createDecideTool(runtime);
	userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [OPTION.CANCEL] }] };
	await toolWithOld.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	const card = userQuestions.calls[0];
	const gdalOption = card.questions[0].options.find((option) => option.label.startsWith("改用其他库：GDAL"));
	assert.ok(gdalOption !== undefined);
	userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [gdalOption.label] }, { id: REMEMBER_ID, selected: [OPTION.REMEMBER_YES] }] };
	const result = await toolWithOld.execute({ task: "用 QGIS 做缓冲区" }, execFor({}, { id: "s-blocked", session: { id: "s-blocked", header: {} } }));
	assert.equal(result.status, "needs-confirmation");
	assert.equal(result.draft, true);
	assert.equal(result.reason, "alternative-blocked");
	assert.equal(result.remembered, false);
	assert.equal(result.persisted, false);
	assert.equal(result.selected.library, "gdal");
	assert.ok(result.blockers.some((blocker) => /最低版本/u.test(blocker)));
	assert.equal(result.next.includes("未记录"), true);
	assert.equal(runtime.intent.get("s-blocked"), undefined);
	assert.equal(existsSync(runtime.prefs.file), false);
});

test("clearSessionOverrides empties both overlays, invalidates discovery and reports counts", async () => {
	const fx = fixture(test);
	const { tool, runtime, userQuestions } = makeTool(fx, { config: { tools: {}, prefer: [], remember: { enabled: false } } });
	let invalidations = 0;
	const originalInvalidate = runtime.discovery.invalidate.bind(runtime.discovery);
	runtime.discovery.invalidate = () => {
		invalidations += 1;
		originalInvalidate();
	};
	const toolWithInvalidate = createDecideTool(runtime);
	userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [], custom: fx.qgisRoot }] };
	const result = await toolWithInvalidate.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	assert.equal(result.status, "confirmed");
	assert.equal(runtime.sessionRuntimes.size, 1);
	assert.equal(runtime.sessionPrefs.size, 1);
	// A second fill-path adds another library entry so counts cover both maps.
	const second = makeTool(fx, { config: { tools: {}, prefer: [], remember: { enabled: false } } });
	second.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [], custom: fx.qgisRoot }] };
	await second.tool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	second.runtime.sessionPrefs.set("gdal", { root: fx.gdalRoot });
	const counts = second.runtime.clearSessionOverrides();
	assert.deepEqual(counts, { prefs: 2, runtimes: 1, total: 3 });
	assert.equal(second.runtime.sessionPrefs.size, 0);
	assert.equal(second.runtime.sessionRuntimes.size, 0);
	assert.equal(typeof second.runtime.clearSessionOverrides, "function");
	// The merged view no longer exposes cleared entries.
	assert.deepEqual(second.runtime.prefsView.read().tools, {});
	assert.deepEqual(second.runtime.prefsView.read().runtimes, {});
	// clearSessionOverrides invalidates the discovery cache of the runtime it belongs to.
	assert.equal(typeof runtime.clearSessionOverrides, "function");
	const cleared = runtime.clearSessionOverrides();
	assert.equal(cleared.total, 2);
	assert.equal(invalidations >= 1, true);
	assert.equal(runtime.sessionRuntimes.size, 0);
	assert.equal(runtime.sessionPrefs.size, 0);
});

test("buildInspect is read-only on corrupt preferences and redacts credential env values", async () => {
	const fx = fixture(test);
	// Corrupt preferences file: inspect must not create a backup or rewrite it.
	const dataRoot = join(fx.base, "dsh-corrupt");
	const prefsDir = join(dataRoot, "plugin-data", "opengis-skill");
	mkdirSync(prefsDir, { recursive: true });
	const prefsFile = join(prefsDir, "preferences.json");
	writeFileSync(prefsFile, "{broken json", "utf8");
	const runtime = createPluginRuntime({
		config: { tools: { gdal: { root: fx.gdalRoot } }, prefer: ["gdal"] },
		environment: { PATH: "" },
		platform: "win32",
		home: join(fx.base, "home"),
		dataRoot,
		knownDirs: [],
		run: (exe, args) => (args[0] === "-c" ? { status: 1, stdout: "", stderr: "" } : { status: 0, stdout: "tool 3.13.4", stderr: "" })
	});
	const tool = createDecideTool(runtime);
	const inspected = await tool.execute({ inspect: true }, execFor({ inspect: true }));
	assert.equal(inspected.status, "inspected");
	assert.equal(existsSync(prefsFile + ".bak"), false, "inspect must not back up a corrupt preferences file");
	assert.equal(readFileSync(prefsFile, "utf8"), "{broken json", "a corrupt file must stay untouched");
	assert.match(inspected.inspect.preferences.error, /corrupt/u);
	assert.deepEqual(inspected.inspect.preferences.tools, {});
	assert.deepEqual(inspected.inspect.preferences.runtimes, {});
	assert.equal(inspected.inspect.preferences.file, prefsFile);
	// Snapshot/config/preferences env values that look like credentials are masked, structure kept.
	const redacted = buildInspect({
		config: {
			runtimes: { python: { path: "C:/Python/python.exe", env: { PYTHONPATH: "C:/libs", MY_TOKEN: "secret-token" } } },
			tools: { gdal: { root: "C:/OSGeo4W", env: { GDAL_DATA: "C:/gdal", GDAL_HTTP_HEADER: "Authorization: Basic abc", API_KEY: "secret-key" } } },
			discovery: { auto: true, extraPaths: [], probeTimeoutMs: 3000, cacheTtlMs: 300000 },
			prefer: [],
			remember: { enabled: true }
		},
		snapshot: {
			checkedAt: "t",
			tools: {
				gdal: { found: true, source: "config", binaries: { gdalinfo: { path: "C:/OSGeo4W/bin/gdalinfo.exe", version: "3.13.4" } }, env: { GDAL_DATA: "C:/gdal", MY_TOKEN: "secret-env", HTTPS_PROXY: "http://user:pass@host" }, checked: [] }
			}
		},
		preferences: { tools: { gdal: { root: "C:/OSGeo4W", env: { GDAL_DATA: "C:/gdal", MY_TOKEN: "secret-pref" } } }, runtimes: { python: { path: "C:/Python", env: { PYTHONPATH: "C:/libs", API_KEY: "secret-pref-key" } } } }
	});
	assert.equal(redacted.tools.gdal.env.GDAL_DATA, "C:/gdal");
	assert.equal(redacted.tools.gdal.env.MY_TOKEN, "***");
	assert.equal(redacted.tools.gdal.env.HTTPS_PROXY, "***");
	assert.equal(redacted.config.tools.gdal.env.GDAL_DATA, "C:/gdal");
	assert.equal(redacted.config.tools.gdal.env.API_KEY, "***");
	assert.equal(redacted.config.tools.gdal.env.GDAL_HTTP_HEADER, "***");
	assert.equal(redacted.config.runtimes.python.env.PYTHONPATH, "C:/libs");
	assert.equal(redacted.config.runtimes.python.env.MY_TOKEN, "***");
	assert.equal(redacted.preferences.tools.gdal.env.MY_TOKEN, "***");
	assert.equal(redacted.preferences.runtimes.python.env.API_KEY, "***");
	assert.equal(redacted.preferences.count, 2);
	assert.equal(redacted.preferences.tools.gdal.root, "C:/OSGeo4W");
	assert.equal(redacted.config.runtimes.python.path, "C:/Python/python.exe");
	const serialized = JSON.stringify(redacted);
	for (const secret of ["secret-token", "secret-key", "secret-env", "secret-pref", "secret-pref-key", "user:pass"]) assert.equal(serialized.includes(secret), false, secret + " must not leak");
});

test("a non-missing card ignores custom text instead of persisting it as a path", async () => {
	const fx = fixture(test);
	const { tool, runtime, userQuestions } = makeTool(fx);
	const weirdDir = join(fx.base, "typed-note-dir");
	mkdirSync(weirdDir, { recursive: true });
	userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [], custom: weirdDir }] };
	const result = await tool.execute({ task: "把 shp 转 GPKG" }, execFor({}));
	assert.equal(result.status, "cancelled");
	assert.equal(runtime.intent.size, 0);
	assert.equal(existsSync(runtime.prefs.file), false, "custom text on a non-missing card must never be persisted");
	assert.equal(runtime.sessionPrefs.size, 0);
	assert.equal(runtime.sessionRuntimes.size, 0);
});

test("buildInspect read-only fallbacks cover plain stores, files and corrupt snapshots", () => {
	const fx = fixture(test);
	const config = normalizeConfig({});
	const dataRoot = join(fx.base, "dsh-inspect-files");
	const prefsDir = join(dataRoot, "plugin-data", "opengis-skill");
	mkdirSync(prefsDir, { recursive: true });
	const corrupt = join(prefsDir, "preferences.json");
	writeFileSync(corrupt, "{oops", "utf8");
	// A preferences store with only read(): with a file path the read-only reader wins and never backs up.
	const readOnlyStore = { read: () => ({ tools: { gdal: { root: "C:/stale" } }, runtimes: {} }), file: corrupt };
	const fromFile = buildInspect({ config, snapshot: {}, preferences: readOnlyStore, preferencesFile: corrupt });
	assert.match(fromFile.preferences.error, /corrupt/u);
	assert.deepEqual(fromFile.preferences.tools, {});
	assert.equal(existsSync(corrupt + ".bak"), false);
	assert.equal(readFileSync(corrupt, "utf8"), "{oops");
	// Without a file path the store's own read() is used.
	const fromStore = buildInspect({ config, snapshot: {}, preferences: readOnlyStore });
	assert.equal(fromStore.preferences.tools.gdal.root, "C:/stale");
	assert.equal(fromStore.preferences.error, undefined);
	// A preferences object with neither read nor readOnly is treated as the document.
	const fromDocument = buildInspect({ config, snapshot: {}, preferences: { tools: { gdal: { root: "C:/doc" } } } });
	assert.equal(fromDocument.preferences.tools.gdal.root, "C:/doc");
	// No preferences object but a file path: read-only reader is used directly.
	const fromBareFile = buildInspect({ config, snapshot: {}, preferences: undefined, preferencesFile: corrupt });
	assert.match(fromBareFile.preferences.error, /corrupt/u);
	assert.deepEqual(fromBareFile.preferences.tools, {});
	// A preferences store exposing readOnly() is preferred even without a file.
	const readOnlyViews = {
		readOnly: () => ({ doc: { tools: { qgis: { root: "C:/qgis" } }, runtimes: {} }, exists: true, error: "EACCES" }),
		file: "C:/prefs.json"
	};
	const fromView = buildInspect({ config, snapshot: {}, preferences: readOnlyViews, preferencesFile: "C:/prefs.json" });
	assert.equal(fromView.preferences.tools.qgis.root, "C:/qgis");
	assert.equal(fromView.preferences.error, "EACCES");
	// A store without readOnly/read yields the empty document structure.
	const emptyStore = buildInspect({ config, snapshot: {}, preferences: {}, io: {} });
	assert.deepEqual(emptyStore.preferences.tools, {});
	assert.deepEqual(emptyStore.preferences.runtimes, {});
	assert.equal(emptyStore.skills.count, 45);
});

test("prefsView falls back to read() when the injected store has no readOnly", async () => {
	const fx = fixture(test);
	const store = { read: () => ({ tools: {}, runtimes: { python: { path: "C:/py" } } }), remember: () => ({ persisted: true, error: null, rejected: [] }), file: undefined };
	const { tool, runtime } = makeTool(fx, { config: { tools: { gdal: { root: fx.gdalRoot } }, prefer: ["gdal"] }, prefs: store });
	assert.deepEqual(runtime.prefsView.read().runtimes, { python: { path: "C:/py" } });
	assert.deepEqual(runtime.prefsView.readOnly().doc.runtimes, { python: { path: "C:/py" } });
	assert.equal(runtime.prefsView.readOnly().exists, false);
	const inspected = await tool.execute({ inspect: true }, execFor({ inspect: true }));
	assert.equal(inspected.inspect.preferences.runtimes.python.path, "C:/py");
	assert.equal(inspected.inspect.preferences.file, null);
});

test("alternative re-evaluation strips explicit usage arguments and keeps unrelated backticks", async () => {
	const fx = fixture(test);
	const { tool, runtime, userQuestions } = makeTool(fx, { config: { tools: { gdal: { root: fx.gdalRoot } }, prefer: ["gdal"], remember: { enabled: true } } });
	const task = "用 `qgis_process run native:buffer -- --INPUT=in.gpkg` 对 `普通说明` 做缓冲区";
	userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [OPTION.CANCEL] }] };
	await tool.execute({ task, library: "qgis", usage: "qgis_process run native:buffer -- --INPUT=in.gpkg" }, execFor({}));
	const card = userQuestions.calls[0];
	const switchOption = card.questions[0].options.find((option) => option.label.startsWith("改用其他库："));
	assert.ok(switchOption !== undefined);
	userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [switchOption.label] }] };
	const result = await tool.execute({ task, library: "qgis", usage: "qgis_process run native:buffer -- --INPUT=in.gpkg" }, execFor({}, { id: "s-usage-2", session: { id: "s-usage-2", header: {} } }));
	assert.equal(result.status, "confirmed");
	assert.equal(result.selected.library, "gdal");
	assert.equal(result.selected.usage.includes("qgis_process"), false);
	assert.equal(result.blockers.length, 0);
	assert.equal(runtime.intent.get("s-usage-2").usage.includes("qgis_process"), false);
});

test("a throwing intent store or missing agent turns confirmations into record-failed drafts", async () => {
	const fx = fixture(test);
	const throwingIntent = { record() { throw new Error("intent storage unavailable"); } };
	const runtime = createPluginRuntime({
		config: { tools: { gdal: { root: fx.gdalRoot } }, prefer: ["gdal"], remember: { enabled: true } },
		intent: throwingIntent,
		environment: { PATH: "" },
		platform: "win32",
		home: join(fx.base, "home"),
		dataRoot: join(fx.base, "dsh-intent"),
		knownDirs: [],
		getContext: () => ({ userQuestions: { ask: async () => ({ answers: [{ id: QUESTION_ID, selected: ["采用主选：GDAL/OGR（gdal） (Recommended)"] }] }) } }),
		run: (exe, args) => (args[0] === "-c" ? { status: 1, stdout: "", stderr: "" } : { status: 0, stdout: "tool 3.13.4", stderr: "" })
	});
	const tool = createDecideTool(runtime);
	const primary = await tool.execute({ task: "把 shp 转 GPKG" }, execFor({}));
	assert.equal(primary.status, "needs-confirmation");
	assert.equal(primary.reason, "record-failed");
	assert.equal(primary.draft, true);
	assert.equal(primary.remembered, false);
	// A throwing intent store also covers the direct-plan guard.
	const direct = await tool.execute({ task: "用 gdalwarp -t_srs EPSG:3857 把 in.tif 重投影" }, execFor({}));
	assert.equal(direct.status, "needs-confirmation");
	assert.equal(direct.reason, "record-failed");
	// A valid fill-path without an agent cannot be recorded, so nothing is persisted.
	const fillNoAgent = makeTool(fx, { config: { tools: {}, prefer: [], remember: { enabled: true } } });
	fillNoAgent.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [], custom: fx.qgisRoot }] };
	const noAgentExec = { name: TOOL_NAME, callId: "c-fill-noagent", arguments: {}, agent: undefined, signal: new AbortController().signal };
	const fillResult = await fillNoAgent.tool.execute({ task: "用 QGIS 做缓冲区" }, noAgentExec);
	assert.equal(fillResult.status, "needs-confirmation");
	assert.equal(fillResult.reason, "record-failed");
	assert.equal(fillResult.draft, true);
	assert.equal(fillResult.persisted, false);
	assert.equal(fillResult.next.includes("未写入偏好"), true);
	assert.equal(existsSync(fillNoAgent.runtime.prefs.file), false);
	assert.equal(fillNoAgent.runtime.sessionPrefs.size, 0);
	assert.equal(fillNoAgent.runtime.sessionRuntimes.size, 0);
	// A found alternative without an agent is also not recorded.
	const altNoAgent = makeTool(fx, { config: { tools: { gdal: { root: fx.gdalRoot } }, prefer: [], remember: { enabled: true } } });
	altNoAgent.runtime.discovery = { discover: () => ({ snapshot: { checkedAt: "t", tools: { qgis: { found: false, source: "missing", binaries: {}, checked: ["PATH"] }, gdal: { found: true, source: "config", root: fx.gdalRoot, binaries: { gdalinfo: { path: join(fx.gdalBin, "gdalinfo.exe"), version: "3.13.4" }, ogr2ogr: { path: join(fx.gdalBin, "ogr2ogr.exe"), version: "3.13.4" } }, env: {}, checked: [] } } }, cached: true, cachedAt: "t", ttlMs: 1000 }) };
	const altNoAgentTool = createDecideTool(altNoAgent.runtime);
	altNoAgent.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [OPTION.CANCEL] }] };
	await altNoAgentTool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	const altCard = altNoAgent.userQuestions.calls[0];
	const gdalOption = altCard.questions[0].options.find((option) => option.label.startsWith("改用其他库：GDAL"));
	altNoAgent.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [gdalOption.label] }] };
	const altResult = await altNoAgentTool.execute({ task: "用 QGIS 做缓冲区" }, noAgentExec);
	assert.equal(altResult.status, "needs-confirmation");
	assert.equal(altResult.reason, "record-failed");
	assert.equal(altResult.draft, true);
	assert.equal(altResult.confirmedAt, null);
	assert.equal(existsSync(altNoAgent.runtime.prefs.file), false);
});

test("primary and alternative remember failures fall back to the session overlay", async () => {
	const fx = fixture(test);
	// Primary: a Docker service has no runtime-level path, so the overlay stores the tool entry.
	const failing = { read: () => ({ tools: {}, runtimes: {} }), readOnly: () => ({ doc: { tools: {}, runtimes: {} }, exists: false, error: null }), remember: () => ({ persisted: false, error: "EACCES", rejected: [] }), file: undefined };
	const serviceRuntime = createPluginRuntime({
		config: { tools: {}, prefer: ["postgis"], remember: { enabled: true } },
		prefs: failing,
		environment: { PATH: "" },
		platform: "win32",
		home: join(fx.base, "home"),
		dataRoot: join(fx.base, "dsh-service"),
		knownDirs: [],
		getContext: () => ({ userQuestions: { ask: async () => ({ answers: [{ id: QUESTION_ID, selected: ["采用主选：PostGIS（postgis） (Recommended)"] }, { id: REMEMBER_ID, selected: [OPTION.REMEMBER_YES] }] }) } }),
		run: (exe, args) => (args[0] === "-c" ? { status: 1, stdout: "", stderr: "" } : { status: 0, stdout: "tool 3.13.4", stderr: "" })
	});
	serviceRuntime.discovery = { discover: () => ({ snapshot: { checkedAt: "t", tools: { postgis: { found: true, source: "config", root: fx.base, binaries: { psql: { path: "C:/pg/psql.exe", version: "16.0" } }, env: {}, checked: [] }, docker: { found: true, source: "config", binaries: { docker: { path: "C:/Docker/docker.exe", version: "27.0" } }, env: {}, checked: [] } } }, cached: true, cachedAt: "t", ttlMs: 1000 }) };
	const serviceTool = createDecideTool(serviceRuntime);
	const primary = await serviceTool.execute({ task: "用 PostGIS 建空间库" }, execFor({}));
	assert.equal(primary.status, "confirmed");
	assert.equal(primary.remembered, false);
	assert.equal(primary.rememberError, "EACCES");
	assert.equal(primary.rememberedRuntime, undefined, "Docker services are not remembered as a runtime");
	const overlaid = serviceRuntime.sessionPrefs.get("postgis");
	assert.ok(overlaid !== undefined, "the fallback writes a per-library overlay entry");
	assert.equal(overlaid.root, fx.base);
	assert.equal(overlaid.binaries.psql, "C:/pg/psql.exe");
	// Alternative: a found GDAL alternative remembers via rememberRuntime, whose failure writes the runtime overlay.
	const alt = makeTool(fx, { config: { tools: { gdal: { root: fx.gdalRoot } }, prefer: [], remember: { enabled: true } }, prefs: failing });
	alt.runtime.discovery = { discover: () => ({ snapshot: { checkedAt: "t", tools: { qgis: { found: false, source: "missing", binaries: {}, checked: ["PATH"] }, gdal: { found: true, source: "config", root: fx.gdalRoot, binaries: { gdalinfo: { path: join(fx.gdalBin, "gdalinfo.exe"), version: "3.13.4" }, ogr2ogr: { path: join(fx.gdalBin, "ogr2ogr.exe"), version: "3.13.4" } }, env: {}, checked: [] } } }, cached: true, cachedAt: "t", ttlMs: 1000 }) };
	const altTool = createDecideTool(alt.runtime);
	alt.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [OPTION.CANCEL] }] };
	await altTool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	const card = alt.userQuestions.calls[0];
	const gdalOption = card.questions[0].options.find((option) => option.label.startsWith("改用其他库：GDAL"));
	alt.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [gdalOption.label] }, { id: REMEMBER_ID, selected: [OPTION.REMEMBER_YES] }] };
	const altResult = await altTool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}, { id: "s-alt-fail", session: { id: "s-alt-fail", header: {} } }));
	assert.equal(altResult.status, "confirmed");
	assert.equal(altResult.remembered, false);
	assert.equal(altResult.persisted, false);
	assert.equal(altResult.rememberError, "EACCES");
	assert.equal(altResult.rememberedRuntime.runtime, "osgeo4w");
	assert.equal(alt.runtime.sessionRuntimes.get("osgeo4w").path, fx.gdalRoot);
	assert.match(altResult.next, /偏好未能持久化/u);
});

test("fill-path for a service library persists through prefs.remember and falls back on failure", async () => {
	const fx = fixture(test);
	const serviceDir = join(fx.base, "pg");
	mkdirSync(serviceDir, { recursive: true });
	const psqlExe = join(serviceDir, "psql.exe");
	writeFileSync(psqlExe, "");
	const makeServiceTool = (prefs) => {
		const runtime = createPluginRuntime({
			config: { tools: {}, prefer: [], remember: { enabled: true } },
			prefs,
			environment: { PATH: "" },
			platform: "win32",
			home: join(fx.base, "home"),
			dataRoot: join(fx.base, "dsh-fill-service"),
			knownDirs: [],
			getContext: () => ({ userQuestions: { calls: [], answer: { answers: [{ id: QUESTION_ID, selected: [], custom: psqlExe }] }, async ask(request) { this.calls.push(request); return this.answer; } } }),
			run: (exe, args) => (args[0] === "-c" ? { status: 1, stdout: "", stderr: "" } : { status: 0, stdout: "tool 3.13.4", stderr: "" })
		});
		let refreshes = 0;
		runtime.discovery = {
			discover: (request) => {
				if (request?.refresh === true) refreshes += 1;
				const found = refreshes > 0;
				return { snapshot: { checkedAt: "t", tools: { postgis: found ? { found: true, source: "preference", root: serviceDir, binaries: { psql: { path: psqlExe, version: "16.0" } }, env: {}, checked: [] } : { found: false, source: "missing", binaries: {}, checked: ["PATH"] } } }, cached: false, cachedAt: "t", ttlMs: 1000 };
			}
		};
		return { runtime, tool: createDecideTool(runtime) };
	};
	// Successful persistence via prefs.remember (no rememberRuntime): the Docker runtime has no runtime path.
	const saved = { tools: {}, runtimes: {} };
	const okPrefs = {
		read: () => saved,
		readOnly: () => ({ doc: saved, exists: false, error: null }),
		remember: (library, entry) => {
			saved.tools[library] = { ...(saved.tools[library] ?? {}), ...entry };
			return { persisted: true, error: null, rejected: [] };
		},
		file: join(fx.base, "ok-prefs.json")
	};
	const ok = makeServiceTool(okPrefs);
	const okResult = await ok.tool.execute({ task: "用 PostGIS 建空间库" }, execFor({}));
	assert.equal(okResult.status, "confirmed");
	assert.equal(okResult.selected.library, "postgis");
	assert.equal(okResult.remembered, true);
	assert.equal(okResult.persisted, true);
	assert.equal(okResult.rememberedRuntime, undefined);
	assert.equal(saved.tools.postgis.root, serviceDir);
	assert.equal(saved.tools.postgis.binaries.psql, psqlExe);
	// A failing prefs.remember falls back to the per-library memory overlay and reports the error.
	const failPrefs = { read: () => ({ tools: {}, runtimes: {} }), readOnly: () => ({ doc: { tools: {}, runtimes: {} }, exists: false, error: null }), remember: () => ({ persisted: false, error: "EROFS", rejected: ["MY_TOKEN"] }), file: undefined };
	const failed = makeServiceTool(failPrefs);
	const failedResult = await failed.tool.execute({ task: "用 PostGIS 建空间库" }, execFor({}));
	assert.equal(failedResult.status, "confirmed");
	assert.equal(failedResult.remembered, false);
	assert.equal(failedResult.persisted, false);
	assert.equal(failedResult.rememberError, "EROFS");
	assert.deepEqual(failedResult.rejectedEnv, ["MY_TOKEN"]);
	assert.equal(failed.runtime.sessionPrefs.get("postgis").root, serviceDir);
	assert.match(failedResult.next, /偏好未能持久化/u);
});

test("clearSessionOverrides works without a discovery invalidate method", () => {
	const fx = fixture(test);
	const runtime = createPluginRuntime({
		config: { tools: {}, prefer: [] },
		environment: { PATH: "" },
		platform: "win32",
		home: join(fx.base, "home"),
		dataRoot: join(fx.base, "dsh-noinvalidate"),
		discovery: { discover: () => ({ snapshot: { checkedAt: "t", tools: {} }, cached: true, cachedAt: "t", ttlMs: 1000 }) }
	});
	runtime.sessionPrefs.set("gdal", { root: "C:/gdal" });
	runtime.sessionRuntimes.set("python", { path: "C:/py" });
	const counts = runtime.clearSessionOverrides();
	assert.deepEqual(counts, { prefs: 1, runtimes: 1, total: 2 });
	assert.equal(runtime.sessionPrefs.size, 0);
	assert.equal(runtime.sessionRuntimes.size, 0);
});

test("alternative re-evaluation covers probe-only backticks and missing runtime roots", async () => {
	const fx = fixture(test);
	// The task mentions a probe in backticks (not usage) plus a real usage argument.
	const { tool, runtime, userQuestions } = makeTool(fx, { config: { tools: { gdal: { root: fx.gdalRoot } }, prefer: [], remember: { enabled: true } } });
	const task = "先核对 `gdalinfo --version` 再切换备选库";
	userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [OPTION.CANCEL] }] };
	await tool.execute({ task, library: "qgis", usage: "qgis_process run native:buffer -- --INPUT=in.gpkg" }, execFor({}));
	const card = userQuestions.calls[0];
	const option = card.questions[0].options.find((entry) => entry.label.startsWith("改用其他库：GDAL"));
	assert.ok(option !== undefined);
	userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [option.label] }] };
	const result = await tool.execute({ task, library: "qgis", usage: "qgis_process run native:buffer -- --INPUT=in.gpkg" }, execFor({}, { id: "s-probe", session: { id: "s-probe", header: {} } }));
	assert.equal(result.status, "confirmed");
	assert.equal(result.selected.library, "gdal");
	assert.equal(result.selected.usage.includes("qgis_process"), false);
	// A found python alternative has no discovered root; a rememberRuntime failure writes the tool overlay.
	const pyPrefs = {
		read: () => ({ tools: {}, runtimes: {} }),
		readOnly: () => ({ doc: { tools: {}, runtimes: {} }, exists: false, error: null }),
		rememberRuntime: () => ({ persisted: false, error: null }),
		remember: () => ({ persisted: false, error: "unused" }),
		file: undefined
	};
	const py = makeTool(fx, { config: { tools: {}, prefer: [], remember: { enabled: true } }, prefs: pyPrefs });
	py.runtime.discovery = {
		discover: () => ({
			snapshot: {
				checkedAt: "t",
				tools: {
					qgis: { found: false, source: "missing", binaries: {}, checked: ["PATH"] },
					shapely: { found: true, source: "python-import", binaries: {}, python: { interpreter: "C:/Python/python.exe", module: "shapely", version: "2.2.0" }, env: {}, checked: [] }
				}
			},
			cached: true,
			cachedAt: "t",
			ttlMs: 1000
		})
	};
	const pyTool = createDecideTool(py.runtime);
	py.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [OPTION.CANCEL] }] };
	await pyTool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	const pyCard = py.userQuestions.calls[0];
	const pyOption = pyCard.questions[0].options.find((entry) => entry.label.startsWith("改用其他库：Shapely"));
	assert.ok(pyOption !== undefined);
	py.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [pyOption.label] }, { id: REMEMBER_ID, selected: [OPTION.REMEMBER_YES] }] };
	const pyResult = await pyTool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}, { id: "s-py", session: { id: "s-py", header: {} } }));
	assert.equal(pyResult.status, "confirmed");
	assert.equal(pyResult.selected.library, "shapely");
	assert.equal(pyResult.remembered, false);
	assert.equal(pyResult.rememberedRuntime.runtime, "python");
	assert.equal(pyResult.rememberedRuntime.path, undefined);
	assert.equal(pyResult.rememberError, "偏好未能写入，已回退为仅本会话内存生效。", "a null error still reports the memory fallback");
	assert.equal(py.runtime.sessionPrefs.get("shapely").binaries.python, undefined);
	assert.ok(py.runtime.sessionPrefs.get("shapely") !== undefined, "a runtime without a root falls back to a tool overlay");
	assert.deepEqual(py.runtime.prefsView.read().tools.shapely, { binaries: {}, env: {} });
});

test("fill-path covers rememberRuntime with roots, null errors and existing overlay restoration", async () => {
	const fx = fixture(test);
	// rememberRuntime succeeds with a root and reports no rejected env vars.
	const ok = makeTool(fx, { config: { tools: {}, prefer: [], remember: { enabled: true } } });
	ok.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [], custom: fx.qgisRoot }] };
	const okResult = await ok.tool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	assert.equal(okResult.status, "confirmed");
	assert.equal(okResult.remembered, true);
	assert.deepEqual(okResult.rejectedEnv, []);
	// rememberRuntime fails with a null error and without rejected: the tool reports the fallback.
	const emptyRejectPrefs = { read: () => ({ tools: {}, runtimes: {} }), readOnly: () => ({ doc: { tools: {}, runtimes: {} }, exists: false, error: null }), rememberRuntime: () => ({ persisted: false, error: null }), file: undefined };
	const failed = makeTool(fx, { config: { tools: {}, prefer: [], remember: { enabled: true } }, prefs: emptyRejectPrefs });
	failed.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [], custom: fx.qgisRoot }] };
	const failedResult = await failed.tool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	assert.equal(failedResult.status, "confirmed");
	assert.equal(failedResult.remembered, false);
	assert.equal(failedResult.rememberedRuntime.persisted, false);
	assert.equal(failedResult.rememberError, "偏好未能写入，已回退为仅本会话内存生效。");
	assert.deepEqual(failedResult.rejectedEnv, []);
	assert.equal(failed.runtime.sessionRuntimes.get("qgis").path, fx.qgisRoot);
	assert.equal(failed.runtime.sessionPrefs.get("qgis").root, fx.qgisRoot);
	// A second fill-path with an existing overlay restores the previous overlay values on failure.
	const realPrefs = createPrefsStore({ dataRoot: join(fx.base, "dsh-restore") });
	const restore = makeTool(fx, { config: { tools: {}, prefer: [], remember: { enabled: true } }, prefs: realPrefs });
	const emptyDir = join(fx.base, "empty-again");
	mkdirSync(emptyDir, { recursive: true });
	const seen = [];
	const realDiscovery = restore.runtime.discovery;
	restore.runtime.discovery = {
		discover: (request) => {
			seen.push(request);
			return { snapshot: { checkedAt: "t", tools: { qgis: { found: false, source: "missing", binaries: {}, checked: ["PATH"] } } }, cached: false, cachedAt: "t", ttlMs: 1000 };
		},
		invalidate: () => {
			realDiscovery.invalidate();
		}
	};
	const restoreTool = createDecideTool(restore.runtime);
	restore.runtime.sessionRuntimes.set("qgis", { path: fx.qgisRoot });
	restore.runtime.sessionPrefs.set("qgis", { root: fx.qgisRoot });
	restore.userQuestions.answer = { answers: [{ id: QUESTION_ID, selected: [], custom: emptyDir }] };
	const restored = await restoreTool.execute({ task: "用 QGIS 做缓冲区" }, execFor({}));
	assert.equal(restored.status, "needs-confirmation");
	assert.equal(restored.reason, "fill-path");
	assert.equal(restore.runtime.sessionRuntimes.get("qgis").path, fx.qgisRoot, "a failed validation restores the previous runtime overlay");
	assert.equal(restore.runtime.sessionPrefs.get("qgis").root, fx.qgisRoot, "a failed validation restores the previous tool overlay");
	assert.equal(seen.some((request) => request.refresh === true), true);
	assert.equal(realPrefs.read().runtimes.qgis, undefined, "the failed path is not persisted");
});

test("a record without confirmedAt falls back to the current time and blank prefs read as empty", async () => {
	const fx = fixture(test);
	const customIntent = { record: (_agent, plan) => ({ ...plan, confirmedAt: undefined }) };
	const runtime = createPluginRuntime({
		config: { tools: { gdal: { root: fx.gdalRoot } }, prefer: ["gdal"], remember: { enabled: false } },
		intent: customIntent,
		environment: { PATH: "" },
		platform: "win32",
		home: join(fx.base, "home"),
		dataRoot: join(fx.base, "dsh-noconfirmed"),
		knownDirs: [],
		getContext: () => ({ userQuestions: { ask: async () => ({ answers: [{ id: QUESTION_ID, selected: ["采用主选：GDAL/OGR（gdal） (Recommended)"] }] }) } }),
		run: (exe, args) => (args[0] === "-c" ? { status: 1, stdout: "", stderr: "" } : { status: 0, stdout: "tool 3.13.4", stderr: "" })
	});
	const tool = createDecideTool(runtime);
	const result = await tool.execute({ task: "把 shp 转 GPKG" }, execFor({}));
	assert.equal(result.status, "confirmed");
	assert.equal(typeof result.confirmedAt, "string");
	assert.equal(Number.isNaN(Date.parse(result.confirmedAt)), false);
	// A runtime whose prefs store has neither readOnly nor read uses the empty document.
	const blankRuntime = createPluginRuntime({
		config: { tools: {}, prefer: [] },
		prefs: { remember: () => ({ persisted: true, error: null, rejected: [] }), file: undefined },
		environment: { PATH: "" },
		platform: "win32",
		home: join(fx.base, "home"),
		dataRoot: join(fx.base, "dsh-blank"),
		discovery: { discover: () => ({ snapshot: { checkedAt: "t", tools: {} }, cached: true, cachedAt: "t", ttlMs: 1000 }) }
	});
	assert.deepEqual(blankRuntime.prefsView.read(), { schemaVersion: 2, tools: {}, runtimes: {}, updatedAt: new Date(0).toISOString(), source: "confirmed" });
	const inspected = await createDecideTool(blankRuntime).execute({ inspect: true }, execFor({ inspect: true }));
	assert.deepEqual(inspected.inspect.preferences.tools, {});
	assert.deepEqual(inspected.inspect.preferences.runtimes, {});
	// A store whose read() returns a non-object also falls back to the empty document.
	const nullReadRuntime = createPluginRuntime({
		config: { tools: {}, prefer: [] },
		prefs: { read: () => null, file: undefined },
		environment: { PATH: "" },
		platform: "win32",
		home: join(fx.base, "home"),
		dataRoot: join(fx.base, "dsh-nullread"),
		discovery: { discover: () => ({ snapshot: { checkedAt: "t", tools: {} }, cached: true, cachedAt: "t", ttlMs: 1000 }) }
	});
	assert.deepEqual(nullReadRuntime.prefsView.read().tools, {});
});
