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
	assert.equal(stripRecommended(undefined), "");
	assert.equal(stripRecommended(null), "");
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
	assert.equal(buildDetail(decision, 0), "");
	// Sparse decisions and missing optional fields still render without crashing.
	const sparseDetail = buildDetail({ request: {}, selected: null, alternatives: [], missing: [], blockers: [], risks: [] });
	assert.match(sparseDetail, /\*\*任务\*\*：\(未提供任务描述\)/u);
	const noSelectedFields = buildDetail({ request: { task: "t" }, selected: { library: "x", label: "X", skill: "s", mode: "cli", binaries: {}, env: {}, usage: "u" }, environment: { x: { found: false, source: "missing", version: null, path: null } }, alternatives: [], missing: [{ library: "x", label: "X", binaries: [], pythonModules: [], nodeModules: [], checked: [] }], blockers: [], risks: [] });
	assert.match(noSelectedFields, /来源|未找到/u);
	assert.match(noSelectedFields, /已检查位置：PATH、常见安装目录/u);
	// A python/node selection renders interpreter and dependency evidence.
	const pythonDetail = buildDetail({ ...decision, selected: { ...decision.selected, mode: "python", binaries: {}, python: { interpreter: "C:/Python/python.exe", module: "geopandas", version: "1.2.0" } } });
	assert.match(pythonDetail, /Python：C:\/Python\/python\.exe 模块 geopandas v1\.2\.0/u);
	const nodeDetail = buildDetail({ ...decision, selected: { ...decision.selected, mode: "node", binaries: {}, node: { module: "leaflet", version: "1.9.4" } } });
	assert.match(nodeDetail, /Node 依赖：leaflet 1\.9\.4/u);
	// Three backticks in content escalate the fence to four.
	const tickHeavy = buildDetail({ ...decision, selected: { ...decision.selected, usage: "cmd ```triple``` tail" } });
	assert.ok(tickHeavy.includes("```` cmd ```triple``` tail ````"), "nested triple backticks use a four-backtick fence");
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
	// A non-missing card offers no fill-path option: custom text is only a note and never a path.
	const customOnly = parseConfirmationAnswer({ answers: [{ id: QUESTION_ID, custom: "C:/OSGeo4W" }] }, decision);
	assert.equal(customOnly.outcome, "skipped");
	assert.equal(customOnly.custom, "C:/OSGeo4W");
	assert.equal(customOnly.path, undefined);
	const strayFillLabel = parseConfirmationAnswer({ answers: [{ id: QUESTION_ID, selected: [OPTION.FILL_PATH], custom: "C:/OSGeo4W" }] }, decision);
	assert.equal(strayFillLabel.outcome, "skipped");
	assert.equal(strayFillLabel.path, undefined);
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
	// Missing flow keeps the fill-path behaviour, including the empty-custom case.
	const emptyCustomFill = parseConfirmationAnswer({ answers: [{ id: QUESTION_ID, selected: [], custom: "   " }] }, missingDecision);
	assert.equal(emptyCustomFill.outcome, "fill-path");
	assert.equal(emptyCustomFill.path, "");
	const missingSelectFillNoCustom = parseConfirmationAnswer({ answers: [{ id: QUESTION_ID, selected: [OPTION.FILL_PATH] }] }, missingDecision);
	assert.equal(missingSelectFillNoCustom.outcome, "fill-path");
	assert.equal(missingSelectFillNoCustom.path, "");
});

test("detail markdown keeps task, path and usage backticks inert and truncation balanced", () => {
	const TICK = String.fromCharCode(96);
	const tricky = {
		...decision,
		request: { task: "把 " + TICK + "shp" + TICK + " 转 GPKG\n并核对 \"引号\"", library: null, usage: null },
		selected: {
			...decision.selected,
			binaries: { ogr2ogr: "C:/weird " + TICK + "path" + TICK + "/bin/ogr2ogr.exe" },
			env: { GDAL_DATA: "C:/a" + TICK + "b" },
			usage: "ogr2ogr -f GPKG " + TICK + "out" + TICK + ".gpkg in.shp",
			why: ["理由包含 " + TICK + "反引号" + TICK + " 与\n换行"]
		},
		blockers: ["阻塞 " + TICK + "x" + TICK + "\n换行"],
		risks: ["风险 " + TICK + "y" + TICK]
	};
	const detail = buildDetail(tricky);
	// Every literal backtick from untrusted text is escaped; only balanced code spans remain.
	const escaped = "\\" + TICK;
	assert.ok(detail.includes("**任务**：把 " + escaped + "shp" + escaped + " 转 GPKG 并核对"), detail);
	assert.equal(detail.includes("\n"), true);
	assert.ok(detail.includes(TICK + "ogr2ogr" + TICK + " → C:/weird " + escaped + "path" + escaped + "/bin/ogr2ogr.exe"), detail);
	assert.ok(detail.includes(TICK + TICK + " ogr2ogr -f GPKG " + TICK + "out" + TICK + ".gpkg in.shp " + TICK + TICK), "usage with a backtick uses a double-backtick span");
	assert.ok(detail.includes(TICK + TICK + " GDAL_DATA=C:/a" + TICK + "b " + TICK + TICK), "env values with backticks use a double-backtick span");
	// Parse backtick runs outside escapes: a run of N backticks closes only a span opened by N.
	const balanced = (text) => {
		const stripped = text.split(escaped).join("");
		const runs = stripped.match(new RegExp(TICK + "+", "gu")) ?? [];
		let open = null;
		for (const run of runs) {
			if (open === null) open = run.length;
			else if (open === run.length) open = null;
		}
		return open === null;
	};
	assert.equal(balanced(detail), true, "all inline-code spans must be balanced: " + detail);
	// Truncation never exceeds the budget and never cuts inside a code span.
	for (const budget of [1, 5, 12, 30, 40, 80, 150, 400]) {
		const cut = buildDetail(tricky, budget);
		assert.ok(cut.length <= budget, "budget " + budget + " returned " + cut.length);
		if (detail.length > budget) assert.ok(cut.endsWith("…"));
		assert.equal(balanced(cut.slice(0, -1)), true, "budget " + budget + " cut inside an inline-code span: " + JSON.stringify(cut));
	}
});

test("missing alternatives are labelled without misleading the card", () => {
	const labelled = { ...decision, alternatives: [
		decision.alternatives[0],
		decision.alternatives[1]
	] };
	const request = buildConfirmationRequest(labelled, config);
	const labels = request.questions[0].options.map((option) => option.label);
	const missingLabel = labels.find((label) => label.startsWith("备选：QGIS"));
	assert.ok(missingLabel !== undefined);
	assert.match(missingLabel, /本机未找到，选择后需配置\/安装/u);
	assert.equal(labels.find((label) => label.startsWith("备选：GeoPandas")).includes("本机未找到"), false);
	assert.match(request.questions[0].detail, /QGIS · `qgis-process`：能力仅部分匹配；本机未找到/u);
	assert.equal(request.questions[0].detail.includes("本机未找到（本机未找到"), false, "the missing marker must not duplicate the tradeoff text");
	// Both the labelled label and the legacy bare label classify to the same alternative.
	const withMarker = classifyLabel(missingLabel, labelled);
	assert.equal(withMarker.outcome, "alternative");
	assert.equal(withMarker.library, "qgis");
	assert.equal(classifyLabel("备选：QGIS（qgis-process）", labelled).library, "qgis");
	// In the missing flow the switch label is likewise marked and still classifiable.
	const missingAltRequest = buildConfirmationRequest(missingDecision, config);
	const switchLabels = missingAltRequest.questions[0].options.map((option) => option.label).filter((label) => label.startsWith("改用其他库："));
	assert.ok(switchLabels.some((label) => label.endsWith("（本机未找到，选择后需配置/安装）")));
	for (const label of switchLabels) assert.equal(classifyLabel(label, missingDecision).outcome, "alternative");
	// Parsing a selected missing alternative keeps the alternative payload for the tool.
	const parsed = parseConfirmationAnswer({ answers: [{ id: QUESTION_ID, selected: [missingLabel] }] }, labelled);
	assert.equal(parsed.outcome, "alternative");
	assert.equal(parsed.alternative.found, false);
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
