/**
 * Confirmation card construction and answer parsing for opengis_decide.
 *
 * The card reuses ctx.userQuestions.ask (the same service behind the
 * ask_user_question tool): a primary question with the plan detail and up to
 * five options, plus a second "remember this preference?" question when the
 * config allows it. Option labels are stable so the answer can be parsed back
 * into a decision outcome.
 *
 * Degradation: a delegated (subagent) caller or a host without userQuestions
 * is detected before calling ask(), and an answerer error is mapped to a
 * structured failure instead of crashing the tool.
 *
 * @module @dsh-gis/dsh-opengis-skill/confirm
 */

/** Inline-code delimiter used in the markdown detail. */
const TICK = String.fromCharCode(96);

/** Stable question ids echoed by the answer. */
export const QUESTION_ID = "opengis-plan";
export const REMEMBER_ID = "opengis-remember";

/** Stable option label prefixes. */
export const OPTION = Object.freeze({
	FILL_PATH: "填写已有安装路径",
	INSTALL_RETRY: "安装后重试",
	CANCEL: "取消",
	REMEMBER_NO: "不记住",
	REMEMBER_YES: "记住（下次优先使用）",
	PRIMARY_PREFIX: "采用主选：",
	ALTERNATIVE_PREFIX: "备选：",
	SWITCH_PREFIX: "改用其他库：",
	RECOMMENDED_SUFFIX: " (Recommended)"
});

/** Maximum characters of the markdown detail shown in the card. */
export const DETAIL_MAX_CHARS = 1800;

/** Maximum options on the primary question. */
export const MAX_OPTIONS = 5;

/**
 * Strip a trailing "(Recommended)" suffix the UI may drop or keep.
 *
 * @param label - the option label.
 * @returns the label without the suffix.
 */
export function stripRecommended(label) {
	return String(label ?? "")
		.replace(/\s*\(Recommended\)\s*$/u, "")
		.trim();
}

/**
 * Build the primary option label for a selected plan.
 *
 * @param selected - decision.selected.
 * @returns the label, marked recommended.
 */
export function primaryLabel(selected) {
	return OPTION.PRIMARY_PREFIX + selected.label + "（" + selected.skill + "）" + OPTION.RECOMMENDED_SUFFIX;
}

/**
 * Build the option label for one alternative.
 *
 * @param alternative - decision.alternatives entry.
 * @returns the label.
 */
export function alternativeLabel(alternative) {
	return OPTION.ALTERNATIVE_PREFIX + alternative.label + "（" + alternative.skill + "）" + (alternative.found === false ? MISSING_ALTERNATIVE_SUFFIX : "");
}

/**
 * Build the "switch library" label for one alternative in the missing flow.
 *
 * @param alternative - decision.alternatives entry.
 * @returns the label.
 */
export function switchLabel(alternative) {
	return OPTION.SWITCH_PREFIX + alternative.label + "（" + alternative.skill + "）" + (alternative.found === false ? MISSING_ALTERNATIVE_SUFFIX : "");
}

/** Marker appended to option labels for alternatives that were not found on this host. */
const MISSING_ALTERNATIVE_SUFFIX = "（本机未找到，选择后需配置/安装）";

/** Collapse newlines and escape literal backticks so plain text stays inert in markdown. */
function plain(text) {
	return String(text)
		.replace(/\r?\n/gu, " ")
		.replaceAll(TICK, "\\" + TICK)
		.trim();
}

/** Wrap one literal in a safe inline-code span (dynamic fence when it contains backticks). */
function code(text) {
	const value = String(text)
		.replace(/\r?\n/gu, " ")
		.trim();
	if (!value.includes(TICK)) return TICK + value + TICK;
	let fence = TICK + TICK;
	while (value.includes(fence)) fence += TICK;
	return fence + " " + value + " " + fence;
}

/**
 * Find inline-code spans (opening/closing backtick runs of equal length).
 *
 * @param text - markdown source.
 * @returns pairs of [start, end] character offsets (end exclusive).
 */
function codeSpans(text) {
	const spans = [];
	let index = 0;
	while (index < text.length) {
		if (text[index] !== TICK) {
			index += 1;
			continue;
		}
		let backslashes = 0;
		for (let cursor = index - 1; cursor >= 0 && text[cursor] === "\\"; cursor -= 1) backslashes += 1;
		if (backslashes % 2 === 1) {
			index += 1;
			continue;
		}
		let runEnd = index;
		while (runEnd < text.length && text[runEnd] === TICK) runEnd += 1;
		const run = runEnd - index;
		let search = runEnd;
		let close = -1;
		while (search < text.length) {
			const next = text.indexOf(TICK, search);
			if (next === -1) break;
			let end = next;
			while (end < text.length && text[end] === TICK) end += 1;
			if (end - next === run) {
				close = end;
				break;
			}
			search = end;
		}
		if (close === -1) {
			index = runEnd;
			continue;
		}
		spans.push([index, close]);
		index = close;
	}
	return spans;
}

/**
 * Truncate markdown to a character budget without splitting inline-code spans
 * or leaving an unbalanced backtick run; prefers cutting at a line boundary.
 *
 * @param text - markdown source.
 * @param max - maximum returned length including the trailing ellipsis.
 * @returns the truncated (or original) text.
 */
function clampMarkdown(text, max) {
	if (max <= 0) return "";
	if (text.length <= max) return text;
	const budget = max - 1;
	let cut = budget;
	const newline = text.lastIndexOf("\n", budget);
	if (newline > 0) {
		cut = newline;
	} else {
		for (const [start, end] of codeSpans(text)) {
			if (cut > start && cut < end) {
				cut = start;
				break;
			}
		}
		if (cut > 0) {
			const unit = text.charCodeAt(cut - 1);
			if (unit >= 0xd800 && unit <= 0xdbff) cut -= 1;
		}
		cut = text.slice(0, cut).replace(/\s+$/u, "").replace(/\\+$/u, "").length;
	}
	return text.slice(0, Math.max(0, cut)) + "…";
}

/**
 * Build the markdown detail for the confirmation card.
 *
 * @param decision - the decision object from lib/advisor.js.
 * @param maxLength - character budget (default DETAIL_MAX_CHARS).
 * @returns markdown text with task, primary choice, environment evidence,
 *   usage, alternatives, skill and missing items.
 */
export function buildDetail(decision, maxLength = DETAIL_MAX_CHARS) {
	const lines = [];
	const request = decision.request ?? {};
	const task = request.task ?? "(未提供任务描述)";
	lines.push("**任务**：" + plain(task));
	lines.push("");
	const selected = decision.selected;
	if (selected !== null && selected !== undefined) {
		lines.push("**主选**：" + plain(selected.label) + " · 技能 " + code(selected.skill) + "（" + plain(selected.mode) + "）");
		if (Array.isArray(selected.why) && selected.why.length > 0) lines.push("- 理由：" + selected.why.map(plain).join("；"));
		const evidence = [];
		const binaries = Object.entries(selected.binaries ?? {});
		const record = decision.environment?.[selected.library];
		if (binaries.length > 0) {
			for (const [binary, path] of binaries.slice(0, 4)) {
				const version = record?.version ?? null;
				evidence.push(code(binary) + " → " + plain(path) + (version !== null ? "（v" + plain(version) + "）" : ""));
			}
		} else if (record !== undefined) {
			evidence.push((record.found ? "来源：" + plain(record.source) : "未找到") + (record.version !== null && record.version !== undefined ? "，版本 " + plain(record.version) : "") + (record.path !== null && record.path !== undefined ? "，路径 " + plain(record.path) : ""));
		}
		if (selected.mode === "python" && selected.python !== undefined) evidence.push("Python：" + plain(selected.python.interpreter) + " 模块 " + plain(selected.python.module) + " v" + plain(selected.python.version));
		if (selected.mode === "node" && selected.node !== undefined) evidence.push("Node 依赖：" + plain(selected.node.module) + " " + plain(selected.node.version));
		if (evidence.length > 0) lines.push("- 本机环境：" + evidence.join("；"));
		const env = Object.entries(selected.env ?? {});
		if (env.length > 0) lines.push("- 子进程环境：" + env.map(([name, value]) => code(name + "=" + value)).join(" "));
		lines.push("- 具体用法：" + code(selected.usage));
		lines.push("- 将加载技能：" + code(selected.skill));
	}
	if (Array.isArray(decision.alternatives) && decision.alternatives.length > 0) {
		lines.push("");
		lines.push("**备选**：");
		for (const alternative of decision.alternatives) {
			const tradeoff = plain(alternative.tradeoff);
			const missingMark = alternative.found === false && !/未找到/u.test(tradeoff) ? MISSING_ALTERNATIVE_SUFFIX : "";
			lines.push("- " + plain(alternative.label) + " · " + code(alternative.skill) + "：" + tradeoff + missingMark);
		}
	}
	if (Array.isArray(decision.missing) && decision.missing.length > 0) {
		lines.push("");
		lines.push("**缺失项**（本次探测范围内未找到，不等于未安装）：");
		for (const item of decision.missing) {
			const targets = [...(item.binaries ?? []), ...(item.pythonModules ?? []), ...(item.nodeModules ?? [])].map(plain);
			lines.push("- " + plain(item.label) + (targets.length > 0 ? "（" + targets.join(" / ") + "）" : ""));
			if (typeof item.runtimeEntry === "string" && item.runtimeEntry.length > 0) lines.push("  - 运行时候选：" + code(item.runtimeEntry) + "（“运行时与工具”页或 cordis.patch.yml，配置一次覆盖同运行时全部技能）");
			if (item.installHint) lines.push("  - 安装建议：" + plain(item.installHint));
			lines.push("  - 已检查位置：" + ((item.checked ?? []).length > 0 ? item.checked.map(plain).join("；") : "PATH、常见安装目录、Python/Node 绑定"));
		}
	}
	if (Array.isArray(decision.blockers) && decision.blockers.length > 0) {
		lines.push("");
		lines.push("**阻塞项**：");
		for (const blocker of decision.blockers) lines.push("- " + plain(blocker));
	}
	if (Array.isArray(decision.risks) && decision.risks.length > 0) {
		lines.push("");
		lines.push("**风险项**：");
		for (const risk of decision.risks) lines.push("- " + plain(risk));
	}
	return clampMarkdown(lines.join("\n"), maxLength);
}

/**
 * Build the userQuestions.ask request (one or two questions).
 *
 * @param decision - the decision object.
 * @param config - the normalized plugin config (uses remember.enabled).
 * @returns { questions } ready for userQuestions.ask.
 */
export function buildConfirmationRequest(decision, config) {
	const options = [];
	const selected = decision.selected;
	const missing = Array.isArray(decision.missing) && decision.missing.length > 0;
	const alternatives = Array.isArray(decision.alternatives) ? decision.alternatives : [];
	if (missing) {
		const runtimeLine = selected !== null && selected !== undefined && typeof selected.runtime === "string" && selected.runtime.length > 0 ? selected.runtime : null;
		options.push({ label: OPTION.FILL_PATH + OPTION.RECOMMENDED_SUFFIX, description: "在下方输入框填写已安装的根目录或可执行文件路径，校验存在后使用" + (runtimeLine === null ? "" : "；会按运行时 " + runtimeLine + " 记住，同运行时/套装的技能共用") });
		options.push({ label: OPTION.INSTALL_RETRY, description: "安装完成后重试：强制刷新本机发现缓存并重新评估" });
		for (const alternative of alternatives.slice(0, 2)) options.push({ label: switchLabel(alternative), description: alternative.tradeoff });
		options.push({ label: OPTION.CANCEL, description: "不执行，也不记住任何偏好" });
	} else {
		if (selected !== null && selected !== undefined) options.push({ label: primaryLabel(selected), description: "按主选方案的库、路径与用法执行" });
		for (const alternative of alternatives.slice(0, 2)) options.push({ label: alternativeLabel(alternative), description: alternative.tradeoff });
		options.push({ label: OPTION.CANCEL, description: "不执行，也不记住任何偏好" });
	}
	const limited = options.slice(0, MAX_OPTIONS);
	const question = missing ? "主选工具在本机未发现，请选择处理方式：" : "是否按上述方案执行？";
	const questions = [
		{
			id: QUESTION_ID,
			header: "确认 GIS 方案",
			question,
			detail: buildDetail(decision),
			options: limited
		}
	];
	const rememberAllowed = config?.remember?.enabled !== false && !missing && selected !== null && selected !== undefined;
	if (rememberAllowed) {
		const runtimeHint = typeof selected.runtime === "string" && selected.runtime.length > 0 ? "按运行时（" + selected.runtime + "）记住，同运行时/套装的技能下次直接可用" : "按工具记住";
		questions.push({
			id: REMEMBER_ID,
			header: "记住偏好",
			question: "是否记住这次确认的路径/偏好（" + runtimeHint + "；后续任务优先于 PATH/常见目录，静态配置仍优先）？",
			detail: "选择“记住”才会写入插件偏好文件（runtimes 按运行时保存，tools 按库保存）；不保存任何密码或 token。",
			options: [
				{ label: OPTION.REMEMBER_NO + OPTION.RECOMMENDED_SUFFIX, description: "仅在本次会话有效" },
				{ label: OPTION.REMEMBER_YES, description: "写入 $DSH_HOME/plugin-data/opengis-skill/preferences.json" }
			]
		});
	}
	return { questions };
}

/**
 * Parse one label into an outcome relative to the decision.
 *
 * @param label - the selected label (with or without "(Recommended)").
 * @param decision - the decision object.
 * @returns { outcome, library?, skill?, alternative? }.
 */
export function classifyLabel(label, decision) {
	const cleaned = stripRecommended(label);
	if (cleaned === OPTION.CANCEL) return { outcome: "cancel" };
	if (cleaned === OPTION.FILL_PATH) return { outcome: "fill-path" };
	if (cleaned === OPTION.INSTALL_RETRY) return { outcome: "install-retry" };
	const alternatives = Array.isArray(decision.alternatives) ? decision.alternatives : [];
	const selected = decision.selected;
	if (selected !== null && selected !== undefined) {
		const expectedPrimary = stripRecommended(primaryLabel(selected));
		if (cleaned === expectedPrimary || cleaned === OPTION.PRIMARY_PREFIX + selected.label + "（" + selected.skill + "）" || cleaned === OPTION.PRIMARY_PREFIX + selected.label) {
			return { outcome: "primary", library: selected.library, skill: selected.skill };
		}
	}
	for (const alternative of alternatives) {
		const baseAlternative = OPTION.ALTERNATIVE_PREFIX + alternative.label + "（" + alternative.skill + "）";
		const baseSwitch = OPTION.SWITCH_PREFIX + alternative.label + "（" + alternative.skill + "）";
		for (const candidate of [stripRecommended(alternativeLabel(alternative)), stripRecommended(switchLabel(alternative)), baseAlternative, baseSwitch, OPTION.ALTERNATIVE_PREFIX + alternative.label, OPTION.SWITCH_PREFIX + alternative.label]) {
			if (cleaned === candidate) return { outcome: "alternative", library: alternative.library, skill: alternative.skill, alternative };
		}
	}
	return { outcome: "unknown", label: cleaned };
}

/**
 * Parse the answers of the confirmation card into an outcome plus remember flag.
 *
 * @param answer - the userQuestions.ask result ({ answers }).
 * @param decision - the original decision object.
 * @returns { outcome, library?, skill?, custom?, path?, remember, raw }.
 */
export function parseConfirmationAnswer(answer, decision) {
	const items = Array.isArray(answer?.answers) ? answer.answers : [];
	const planItem = items.find((item) => item.id === QUESTION_ID);
	const rememberItem = items.find((item) => item.id === REMEMBER_ID);
	const remember = rememberItem !== undefined && Array.isArray(rememberItem.selected) && rememberItem.selected.some((label) => stripRecommended(label) === OPTION.REMEMBER_YES);
	if (planItem === undefined) return { outcome: "skipped", remember: false, raw: answer };
	const selected = Array.isArray(planItem.selected) ? planItem.selected : [];
	const rawCustom = typeof planItem.custom === "string" ? planItem.custom : undefined;
	const custom = rawCustom !== undefined && rawCustom.trim().length > 0 ? rawCustom.trim() : undefined;
	const missing = Array.isArray(decision.missing) && decision.missing.length > 0;
	// In the missing flow an empty "fill path" custom answer is still that choice, so the
	// tool can report that the supplied path is empty instead of treating it as a skip.
	if (missing && selected.length === 0 && rawCustom !== undefined) return { outcome: "fill-path", path: rawCustom.trim(), custom: rawCustom, remember: false, raw: answer };
	if (missing) {
		// Missing flow: a custom answer fills the install path unless the user picked an
		// explicit action (retry/alternative/cancel), which wins over the path text.
		if (selected.length === 0) return { outcome: "skipped", remember: false, raw: answer };
		const classified = classifyLabel(selected[0], decision);
		if (classified.outcome === "install-retry" || classified.outcome === "alternative" || classified.outcome === "cancel") {
			return { ...classified, ...(custom !== undefined ? { custom } : {}), remember, raw: answer };
		}
		if (classified.outcome === "fill-path" || custom !== undefined) {
			const path = custom ?? "";
			return { outcome: "fill-path", path, ...(custom !== undefined ? { custom } : {}), remember, raw: answer };
		}
		return { ...classified, remember, raw: answer };
	}
	// Non-missing flow: the card never offers a fill-path option, so custom text is an
	// invalid/extra note rather than a path; it must never trigger a preference write.
	if (selected.length === 0) {
		if (rawCustom !== undefined) return { outcome: "skipped", ...(custom !== undefined ? { custom } : {}), note: custom ?? rawCustom.trim(), remember: false, raw: answer };
		return { outcome: "skipped", remember: false, raw: answer };
	}
	const classified = classifyLabel(selected[0], decision);
	if (classified.outcome === "fill-path") return { outcome: "skipped", ...(custom !== undefined ? { custom } : {}), remember: false, raw: answer };
	if (classified.outcome === "alternative" && classified.alternative !== undefined) {
		return { outcome: "alternative", library: classified.library, skill: classified.skill, alternative: classified.alternative, ...(custom !== undefined ? { custom } : {}), remember, raw: answer };
	}
	return { ...classified, ...(custom !== undefined ? { custom } : {}), remember, raw: answer };
}

/**
 * Report whether an agent is a delegated subagent that cannot ask the user.
 *
 * @param agent - exec.agent, possibly undefined.
 * @returns whether the agent is a subagent.
 */
export function isDelegatedAgent(agent) {
	return agent?.session?.header?.origin === "subagent";
}

/**
 * Ask the confirmation card through ctx.userQuestions.ask, mapping failures to a
 * structured result instead of throwing.
 *
 * @param options - { userQuestions, request, agent?, signal?, callId? }.
 * @returns { ok: true, answers } or { ok: false, degraded, code?, message? }.
 */
export async function askConfirmation(options) {
	const { userQuestions, request, agent, signal, callId } = options ?? {};
	if (isDelegatedAgent(agent)) return { ok: false, degraded: "delegated-caller", message: "子代理无法直接询问用户，请把草案返回给父代理后再请用户确认。" };
	if (userQuestions === undefined || userQuestions === null || typeof userQuestions.ask !== "function") {
		return { ok: false, degraded: "no-user-questions", message: "当前会话没有 userQuestions 服务，无法弹出确认卡片；请把草案交给用户确认。" };
	}
	try {
		const askRequest = { questions: request.questions };
		if (agent !== undefined) askRequest.agent = agent;
		if (signal !== undefined) askRequest.signal = signal;
		if (typeof callId === "string" && callId.length > 0) askRequest.wait = { callId };
		const answer = await userQuestions.ask(askRequest);
		return { ok: true, answers: answer };
	} catch (error) {
		const code = typeof error?.code === "string" ? error.code : undefined;
		const message = error instanceof Error ? error.message : String(error);
		if (code === "DELEGATED_CALLER" || code === "CALLER_NOT_LIVE") return { ok: false, degraded: "delegated-caller", code, message };
		if (code === "NO_PROVIDER") return { ok: false, degraded: "no-provider", code, message };
		if (code === "ASK_CANCELLED") return { ok: false, degraded: "ask-cancelled", code, message };
		if (code === "ASK_ABORTED" || signal?.aborted === true) return { ok: false, degraded: "aborted", code, message };
		return { ok: false, degraded: "ask-failed", code, message };
	}
}
