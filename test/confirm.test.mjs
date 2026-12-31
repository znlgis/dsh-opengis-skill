import assert from "node:assert/strict";
import test from "node:test";
import { DETAIL_MAX_CHARS, MAX_OPTIONS, OPTION, QUESTION_ID, REMEMBER_ID, alternativeLabel, askConfirmation, buildConfirmationRequest, buildDetail, classifyLabel, isDelegatedAgent, parseConfirmationAnswer, primaryLabel, stripRecommended, switchLabel } from "../lib/confirm.js";

const config = { remember: { enabled: true } };
const decision = {
	status: "needs-confirmation",
	request: { task: "把 shp 转 GPKG", library: null, usage: null },
	selected: { library: "gdal", label: "GDAL/OGR", skill: "gdal", mode: "cli", binaries: { ogr2ogr: "C:/OSGeo4W/bin/ogr2ogr.exe" }, env: { GDAL_DATA: "C:/OSGeo4W/share/gdal" }, usage: "ogr2ogr -f GPKG out.gpkg in.shp", why: ["任务能力：vector-convert", "本机已安装且版本匹配"] },
	alternatives: [
		{ library: "geopandas", label: "GeoPandas", skill: "geopandas", found: true, source: "python-import", tradeoff: "可覆盖 1 项任务能力；本机可用" },
		{ library: "qgis", label: "QGIS", skill: "qgis-process", found: false, source: "missing", tradeoff: "能力仅部分匹配；本机未找到" }
	],
	environment: { gdal: { found: true, source: "config", version: "3.13.4", path: "C:/OSGeo4W/bin/ogr2ogr.exe", root: "C:/OSGeo4W" } },
	missing: [],
	blockers: [],
	risks: [],
	next: "请用户确认"
};
const missingDecision = {
	...decision,
	status: "needs-confirmation",
	request: { task: "用 QGIS 做缓冲区", library: "qgis", usage: null },
	selected: { library: "qgis", label: "QGIS", skill: "qgis-process", mode: "cli", binaries: {}, env: {}, usage: "qgis_process list --json", why: [] },
	environment: { qgis: { found: false, source: "missing", version: null, path: null, root: null } },
	missing: [{ library: "qgis", label: "QGIS", kind: "cli", binaries: ["qgis_process"], pythonModules: [], nodeModules: [], images: [], checked: ["PATH", "python-import"], installHint: "安装 QGIS（OSGeo4W 或官方安装包）" }],
	blockers: ["QGIS 在本机未发现（已检查：PATH; python-import）。"]
};

test("option labels and recommended suffix handling are stable", () => {
	assert.equal(QUESTION_ID, "opengis-plan");
	assert.equal(REMEMBER_ID, "opengis-remember");
	assert.equal(stripRecommended("采用主选：GDAL/OGR（gdal） (Recommended)"), "采用主选：GDAL/OGR（gdal）");
	assert.equal(stripRecommended("取消"), "取消");
	assert.equal(primaryLabel(decision.selected), "采用主选：GDAL/OGR（gdal） (Recommended)");
	assert.equal(alternativeLabel(decision.alternatives[0]), "备选：GeoPandas（geopandas）");
	assert.equal(switchLabel(decision.alternatives[0]), "改用其他库：GeoPandas（geopandas）");
	assert.equal(MAX_OPTIONS, 5);
	assert.equal(DETAIL_MAX_CHARS, 1800);
});

test("detail markdown carries task, choice, evidence, usage, alternatives and skill", () => {
	const detail = buildDetail(decision);
	assert.match(detail, /\*\*任务\*\*：把 shp 转 GPKG/u);
	assert.match(detail, /\*\*主选\*\*：GDAL\/OGR · 技能 `gdal`（cli）/u);
	assert.match(detail, /理由：任务能力：vector-convert/u);
	assert.match(detail, /`ogr2ogr` → C:\/OSGeo4W\/bin\/ogr2ogr\.exe（v3\.13\.4）/u);
	assert.match(detail, /GDAL_DATA=C:\/OSGeo4W\/share\/gdal/u);
	assert.match(detail, /具体用法：`ogr2ogr -f GPKG out\.gpkg in\.shp`/u);
	assert.match(detail, /将加载技能：`gdal`/u);
	assert.match(detail, /\*\*备选\*\*：/u);
	assert.match(detail, /GeoPandas · `geopandas`：可覆盖 1 项任务能力/u);
	assert.ok(detail.length <= DETAIL_MAX_CHARS);
	const long = buildDetail(decision, 40);
	assert.ok(long.length <= 40);
	assert.ok(long.endsWith("…"));
	// Missing flow includes checked locations and install hints.
	const missingDetail = buildDetail(missingDecision);
	assert.match(missingDetail, /缺失项/u);
	assert.match(missingDetail, /已检查位置：PATH；python-import/u);
	assert.match(missingDetail, /安装建议：安装 QGIS/u);
	assert.match(missingDetail, /阻塞项/u);
	assert.equal(missingDetail.includes("风险项"), false, "no risks in fixture");
});

test("confirmation request keeps options bounded and adds the remember question", () => {
	const request = buildConfirmationRequest(decision, config);
	assert.equal(request.questions.length, 2);
	const [primary, remember] = request.questions;
	assert.equal(primary.id, QUESTION_ID);
	assert.equal(primary.header, "确认 GIS 方案");
	assert.ok(primary.detail.length > 0);
	assert.equal(primary.options.length, 4);
	assert.equal(primary.options[0].label, primaryLabel(decision.selected));
	assert.equal(primary.options[0].label.endsWith("(Recommended)"), true);
	assert.ok(primary.options[1].label.startsWith("备选："));
	assert.equal(primary.options[primary.options.length - 1].label, OPTION.CANCEL);
	assert.equal(remember.id, REMEMBER_ID);
	assert.deepEqual(remember.options.map((option) => option.label), [OPTION.REMEMBER_NO + " (Recommended)", OPTION.REMEMBER_YES]);
	const disabled = buildConfirmationRequest(decision, { remember: { enabled: false } });
	assert.equal(disabled.questions.length, 1, "remember disabled hides the second question");
	const missingRequest = buildConfirmationRequest(missingDecision, config);
	const missingOptions = missingRequest.questions[0].options.map((option) => option.label);
	assert.equal(missingOptions[0], OPTION.FILL_PATH + " (Recommended)");
	assert.equal(missingOptions[1], OPTION.INSTALL_RETRY);
	assert.ok(missingOptions.some((label) => label.startsWith("改用其他库：GeoPandas")));
	assert.equal(missingOptions[missingOptions.length - 1], OPTION.CANCEL);
	assert.equal(missingRequest.questions.length, 1, "missing flow does not ask to remember up front");
	assert.ok(missingRequest.questions[0].question.includes("未发现"));
	// At most five options even with many alternatives.
	const many = { ...decision, alternatives: [1, 2, 3, 4, 5].map((index) => ({ library: "l" + index, label: "L" + index, skill: "s" + index, found: false, source: "missing", tradeoff: "x" })) };
	assert.equal(buildConfirmationRequest({ ...many, missing: [{ library: "qgis" }] }, config).questions[0].options.length, MAX_OPTIONS);
	// Without the missing flow there are primary + 2 alternatives + cancel.
	assert.equal(buildConfirmationRequest(many, config).questions[0].options.length, 4);
});

test("classifyLabel and parseConfirmationAnswer map labels to outcomes", () => {
	assert.deepEqual(classifyLabel("取消", decision), { outcome: "cancel" });
	assert.deepEqual(classifyLabel("填写已有安装路径 (Recommended)", decision), { outcome: "fill-path" });
	assert.deepEqual(classifyLabel("安装后重试", decision), { outcome: "install-retry" });
	assert.deepEqual(classifyLabel(primaryLabel(decision.selected), decision), { outcome: "primary", library: "gdal", skill: "gdal" });
	assert.deepEqual(classifyLabel("采用主选：GDAL/OGR（gdal）", decision), { outcome: "primary", library: "gdal", skill: "gdal" });
	assert.deepEqual(classifyLabel("采用主选：GDAL/OGR", decision), { outcome: "primary", library: "gdal", skill: "gdal" });
	assert.equal(classifyLabel(alternativeLabel(decision.alternatives[0]), decision).library, "geopandas");
	assert.equal(classifyLabel(switchLabel(decision.alternatives[0]), decision).outcome, "alternative");
	assert.equal(classifyLabel("备选：GeoPandas", decision).library, "geopandas");
	assert.equal(classifyLabel("something else", decision).outcome, "unknown");
	const primary = parseConfirmationAnswer({ answers: [{ id: QUESTION_ID, selected: [primaryLabel(decision.selected)] }, { id: REMEMBER_ID, selected: [OPTION.REMEMBER_YES] }] }, decision);
	assert.equal(primary.outcome, "primary");
	assert.equal(primary.library, "gdal");
	assert.equal(primary.remember, true);
	assert.equal(primary.skill, "gdal");
	const alt = parseConfirmationAnswer({ answers: [{ id: QUESTION_ID, selected: [alternativeLabel(decision.alternatives[0])] }, { id: REMEMBER_ID, selected: [OPTION.REMEMBER_NO] }] }, decision);
	assert.equal(alt.outcome, "alternative");
	assert.equal(alt.library, "geopandas");
	assert.equal(alt.skill, "geopandas");
	assert.equal(alt.alternative.library, "geopandas");
	assert.equal(alt.remember, false);
	const cancelled = parseConfirmationAnswer({ answers: [{ id: QUESTION_ID, selected: ["取消"] }] }, decision);
	assert.equal(cancelled.outcome, "cancel");
	assert.equal(cancelled.remember, false);
	const skipped = parseConfirmationAnswer({ answers: [{ id: QUESTION_ID, selected: [] }] }, decision);
	assert.equal(skipped.outcome, "skipped");
	const noAnswer = parseConfirmationAnswer({ answers: [{ id: "other", selected: ["x"] }] }, decision);
	assert.equal(noAnswer.outcome, "skipped");
	assert.equal(parseConfirmationAnswer(undefined, decision).outcome, "skipped");
	assert.equal(parseConfirmationAnswer({ answers: [{ id: QUESTION_ID, custom: "C:/OSGeo4W" }] }, decision).outcome, "fill-path");
	const customPrimary = parseConfirmationAnswer({ answers: [{ id: QUESTION_ID, selected: [primaryLabel(decision.selected)], custom: "补充说明" }] }, decision);
	assert.equal(customPrimary.outcome, "primary");
	assert.equal(customPrimary.custom, "补充说明");
	const customRetry = parseConfirmationAnswer({ answers: [{ id: QUESTION_ID, selected: ["安装后重试"], custom: "C:/QGIS" }] }, missingDecision);
	assert.equal(customRetry.outcome, "install-retry");
	const customCancel = parseConfirmationAnswer({ answers: [{ id: QUESTION_ID, selected: ["取消"], custom: "C:/QGIS" }] }, missingDecision);
	assert.equal(customCancel.outcome, "cancel");
	const missingFill = parseConfirmationAnswer({ answers: [{ id: QUESTION_ID, selected: [], custom: "C:/Program Files/QGIS 3.44" }] }, missingDecision);
	assert.equal(missingFill.outcome, "fill-path");
	assert.equal(missingFill.path, "C:/Program Files/QGIS 3.44");
	const missingOption = parseConfirmationAnswer({ answers: [{ id: QUESTION_ID, selected: [OPTION.INSTALL_RETRY] }] }, missingDecision);
	assert.equal(missingOption.outcome, "install-retry");
	const missingSelectFill = parseConfirmationAnswer({ answers: [{ id: QUESTION_ID, selected: [OPTION.FILL_PATH + " (Recommended)"], custom: "D:/QGIS" }] }, missingDecision);
	assert.equal(missingSelectFill.outcome, "fill-path");
	assert.equal(missingSelectFill.path, "D:/QGIS");
	const unknown = parseConfirmationAnswer({ answers: [{ id: QUESTION_ID, selected: ["???"] }] }, decision);
	assert.equal(unknown.outcome, "unknown");
});

test("askConfirmation delegates to userQuestions and degrades gracefully", async () => {
	const request = buildConfirmationRequest(decision, config);
	assert.equal(isDelegatedAgent({ session: { header: { origin: "subagent" } } }), true);
	assert.equal(isDelegatedAgent({ session: { header: {} } }), false);
	assert.equal(isDelegatedAgent(undefined), false);
	const delegated = await askConfirmation({ userQuestions: { ask: () => { throw new Error("should not ask"); } }, request, agent: { session: { header: { origin: "subagent" } } } });
	assert.equal(delegated.ok, false);
	assert.equal(delegated.degraded, "delegated-caller");
	const none = await askConfirmation({ userQuestions: undefined, request });
	assert.equal(none.ok, false);
	assert.equal(none.degraded, "no-user-questions");
	const badService = await askConfirmation({ userQuestions: { ask: 42 }, request });
	assert.equal(badService.degraded, "no-user-questions");
	const agent = { id: "a" };
	const signal = new AbortController().signal;
	let received;
	const ok = await askConfirmation({ userQuestions: { ask: async (req) => { received = req; return { answers: [{ id: QUESTION_ID, selected: [primaryLabel(decision.selected)] }] }; } }, request, agent, signal, callId: "call-7" });
	assert.equal(ok.ok, true);
	assert.equal(received.agent, agent);
	assert.equal(received.signal, signal);
	assert.equal(received.wait.callId, "call-7");
	assert.equal(received.questions, request.questions);
	const noAgent = await askConfirmation({ userQuestions: { ask: async (req) => { received = req; return { answers: [] }; } }, request });
	assert.equal(noAgent.ok, true);
	assert.equal(Object.hasOwn(received, "agent"), false);
	assert.equal(Object.hasOwn(received, "wait"), false);
	const cases = [
		[{ code: "DELEGATED_CALLER", message: "delegated" }, "delegated-caller"],
		[{ code: "CALLER_NOT_LIVE", message: "not live" }, "delegated-caller"],
		[{ code: "NO_PROVIDER", message: "none" }, "no-provider"],
		[{ code: "ASK_CANCELLED", message: "closed" }, "ask-cancelled"],
		[{ code: "ASK_ABORTED", message: "aborted" }, "aborted"],
		[{ code: "PROVIDER_ERROR", message: "bad" }, "ask-failed"],
		[new Error("plain failure"), "ask-failed"]
	];
	for (const [error, expected] of cases) {
		const result = await askConfirmation({ userQuestions: { ask: async () => { throw Object.assign(error, { code: error.code }); } }, request });
		assert.equal(result.ok, false);
		assert.equal(result.degraded, expected, JSON.stringify(error));
	}
	const abortedSignal = new AbortController();
	abortedSignal.abort();
	const aborted = await askConfirmation({ userQuestions: { ask: async () => { throw new Error("late"); } }, request, signal: abortedSignal.signal });
	assert.equal(aborted.degraded, "aborted");
});