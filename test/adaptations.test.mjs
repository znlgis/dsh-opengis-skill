import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
	ADAPTATION_DIRECTORY,
	adaptationProblems,
	citedCoreTools,
	citedTools,
	clearDegradation,
	commonProblems,
	composeSkillContent,
	CORE_TOOLS,
	DEGRADE_ADAPTATION_MISSING,
	degradationsOf,
	inspectAdaptationSync,
	isMissingFile,
	listAdaptations,
	nestedBullets,
	OPTIONAL_TOOLS,
	readAdaptation,
	readAdaptationSync,
	readCommon,
	readCommonSync,
	recordDegradation,
	SKILL_SEPARATOR
} from "../lib/adaptations.js";
import { readSkillCatalog } from "../lib/catalog.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const adaptationRoot = join(root, ADAPTATION_DIRECTORY);
const assetsRoot = join(root, "assets");

test("composeSkillContent keeps the vendored body first and adds both guidance blocks", () => {
	const body = "# GDAL\n\nBody.";
	const adapted = composeSkillContent(body, "## DeepSeek Harness 使用建议\n\n- **加载与引用**：x", "## DeepSeek Harness 通用约定\n\n- **加载与引用**：y");
	assert.ok(adapted.startsWith(body), "the upstream body must be untouched");
	assert.ok(adapted.includes(SKILL_SEPARATOR.trim()), "a separator must divide the sections");
	const guidance = adapted.indexOf("## DeepSeek Harness 使用建议");
	const common = adapted.indexOf("## DeepSeek Harness 通用约定");
	assert.ok(guidance > body.length, "the per-skill section must follow the body");
	assert.ok(common > guidance, "the shared section must come last");
	assert.ok(adapted.endsWith("\n"), "loaded content must end with a newline");
});

test("every vendored skill has a readable adaptation starting with the required heading", () => {
	const skills = readSkillCatalog(assetsRoot);
	const manifest = JSON.parse(readFileSync(join(root, "upstream.json"), "utf8"));
	assert.equal(skills.length, manifest.skillCount, "the catalog must match the recorded upstream skill count");
	for (const skill of skills) {
		const text = readAdaptationSync(adaptationRoot, skill.name);
		assert.ok(text.startsWith("## DeepSeek Harness 使用建议"), skill.name + ".md must start with the per-skill heading");
		assert.deepEqual(adaptationProblems(skill.name, text), [], skill.name + ".md must pass its structural checks");
	}
});

test("composeSkillContent skips the per-skill block when the guidance is missing", () => {
	const body = "# GDAL\n\nBody.";
	const common = "## DeepSeek Harness 通用约定\n\n- **加载与引用**：y";
	const degraded = composeSkillContent(body, "", common);
	assert.ok(degraded.startsWith(body));
	assert.ok(degraded.includes("## DeepSeek Harness 通用约定"));
	assert.ok(!degraded.includes("\n\n\n\n"), "an empty guidance block must not leave a doubled separator");
});

test("the shared adaptation is readable and passes its checks", () => {
	const text = readCommonSync(adaptationRoot);
	assert.ok(text.startsWith("## DeepSeek Harness 通用约定"));
	assert.deepEqual(commonProblems(text), []);
});

test("listAdaptations covers common plus every skill", () => {
	const skills = readSkillCatalog(assetsRoot).map((skill) => skill.name);
	const files = listAdaptations(adaptationRoot);
	assert.deepEqual(files, ["common", ...skills].sort());
});

test("adaptationProblems rejects structural damage", () => {
	const good = [
		"## DeepSeek Harness 使用建议",
		"",
		"- **加载与引用**：先读正文。",
		"  - 再按需 `read` `reference/x.md`，先看目录再跳读。",
		"  - 相邻技能用 `skill` 加载，不 read 兄弟目录。",
		"- **执行环境**：命令走 `ops_bash`。",
		"  - Windows 原生命令走 `pwsh`。",
		"  - 长任务用后台作业，`job_output` 收日志。",
		"- **先探测版本**：`gdalinfo --version` 确认实际版本。",
		"  - 低版本没有的参数不要照抄。",
		"  - 拿不准就看 `--help`。",
		"- **验证产物**：`gdalinfo -json` 核对驱动与 CRS。",
		"  - 退出码 0 只代表命令跑过。",
		"  - 出图用 `read_image` 真看一眼。",
		"- **风险与权限**：覆盖已有数据前用 `ask_user_question` 确认。",
		"  - 凭据用环境变量，不回显到日志。",
		"  - 安装与升级前先问用户。",
		"",
		"补充说明：这段文字把文件长度补到阈值以上，让结构检查而不是长度检查决定结果。".repeat(30)
	].join("\n");
	assert.deepEqual(adaptationProblems("gdal", good), []);
	assert.ok(adaptationProblems("gdal", good.replace("## DeepSeek Harness 使用建议", "## DSH")).length > 0);
	assert.ok(adaptationProblems("gdal", good.replace("先探测版本", "版本探测")).some((problem) => problem.includes("先探测版本")));
	const reordered = [
		"## DeepSeek Harness 使用建议",
		"",
		"- **执行环境**：命令走 `ops_bash`。",
		"- **加载与引用**：`read` 参考。",
		"- **先探测版本**：`--version`。",
		"- **验证产物**：`gdalinfo`。",
		"- **风险与权限**：确认。",
		"",
		"补充说明：这段文字把文件长度补到阈值以上，让结构检查而不是长度检查决定结果。".repeat(30)
	].join("\n");
	assert.ok(
		adaptationProblems("gdal", reordered).some((problem) => problem.includes("must keep the order")),
		"required bullets out of order must be rejected"
	);
	assert.ok(adaptationProblems("gdal", good.replaceAll("`", "")).some((problem) => problem.includes("backticks")));
	const tick = String.fromCharCode(96);
	const toolFree = good.replaceAll(tick, "")
		.replace("gdalinfo --version", "--version")
		.replace("gdalinfo -json", "-json")
		.replaceAll("ops_bash", "一个 shell")
		.replaceAll("ask_user_question", "一个确认工具");
	assert.ok(
		adaptationProblems("gdal", toolFree).some((problem) => problem.includes("DeepSeek Harness tool")),
		"an adaptation that names fewer than two DSH tools must be rejected"
	);
	assert.ok(adaptationProblems("gdal", good + "\nTODO: 补全").some((problem) => problem.includes("unfinished")));
	assert.ok(adaptationProblems("gdal", good + "\n# H1").some((problem) => problem.includes("top-level heading")));
	assert.ok(adaptationProblems("gdal", "## DeepSeek Harness 使用建议\nshort").some((problem) => problem.includes("too short")));
	assert.ok(adaptationProblems("gdal", good + "\r\n").some((problem) => problem.includes("CR bytes")));
});

test("a missing per-skill guidance file degrades instead of throwing", async () => {
	const directory = mkdtempSync(join(tmpdir(), "opengis-adaptation-degrade-"));
	try {
		const degradedRoot = join(directory, "adaptations");
		mkdirSync(degradedRoot, { recursive: true });
		cpSync(join(adaptationRoot, "common.md"), join(degradedRoot, "common.md"));

		assert.equal(await readAdaptation(degradedRoot, "gdal"), "", "a missing file must read as empty guidance");
		assert.deepEqual(degradationsOf(degradedRoot), [{ skill: "gdal", reason: DEGRADE_ADAPTATION_MISSING }]);

		const inspected = inspectAdaptationSync(degradedRoot, "gdal");
		assert.equal(inspected.text, "");
		assert.equal(inspected.reason, DEGRADE_ADAPTATION_MISSING);
		assert.deepEqual(degradationsOf(degradedRoot), [{ skill: "gdal", reason: DEGRADE_ADAPTATION_MISSING }]);

		// Recovering the file clears the recorded degradation.
		cpSync(join(adaptationRoot, "gdal.md"), join(degradedRoot, "gdal.md"));
		const recovered = await readAdaptation(degradedRoot, "gdal");
		assert.ok(recovered.startsWith("## DeepSeek Harness 使用建议"));
		assert.deepEqual(degradationsOf(degradedRoot), [], "a successful read must forget the degradation");
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("malformed guidance still throws, and the synchronous variant matches", async () => {
	const directory = mkdtempSync(join(tmpdir(), "opengis-adaptation-malformed-"));
	try {
		writeFileSync(join(directory, "gdal.md"), "## 不是必需的标题\n\n- **加载与引用**：x\n");
		await assert.rejects(() => readAdaptation(directory, "gdal"), /must start with/u);
		assert.throws(() => readAdaptationSync(directory, "gdal"), /must start with/u);
		assert.throws(() => inspectAdaptationSync(directory, "gdal"), /must start with/u);
		assert.deepEqual(degradationsOf(directory), [], "a malformed file is not a degradation");
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("a malformed file after a missing read clears the stale degradation", async () => {
	const directory = mkdtempSync(join(tmpdir(), "opengis-adaptation-recover-"));
	try {
		const degradedRoot = join(directory, "adaptations");
		mkdirSync(degradedRoot, { recursive: true });
		const malformed = "## 不是必需的标题\n\n- **加载与引用**：x\n";
		const file = join(degradedRoot, "gdal.md");

		assert.equal(await readAdaptation(degradedRoot, "gdal"), "");
		assert.deepEqual(degradationsOf(degradedRoot), [{ skill: "gdal", reason: DEGRADE_ADAPTATION_MISSING }]);
		writeFileSync(file, malformed);
		await assert.rejects(() => readAdaptation(degradedRoot, "gdal"), /must start with/u);
		assert.deepEqual(degradationsOf(degradedRoot), [], "async: a present but malformed file must not leave a missing degradation");

		rmSync(file);
		const inspected = inspectAdaptationSync(degradedRoot, "gdal");
		assert.equal(inspected.reason, DEGRADE_ADAPTATION_MISSING);
		assert.deepEqual(degradationsOf(degradedRoot), [{ skill: "gdal", reason: DEGRADE_ADAPTATION_MISSING }]);
		writeFileSync(file, malformed);
		assert.throws(() => inspectAdaptationSync(degradedRoot, "gdal"), /must start with/u);
		assert.deepEqual(degradationsOf(degradedRoot), [], "inspect: a present but malformed file must clear the stale record");

		rmSync(file);
		inspectAdaptationSync(degradedRoot, "gdal");
		assert.deepEqual(degradationsOf(degradedRoot), [{ skill: "gdal", reason: DEGRADE_ADAPTATION_MISSING }]);
		writeFileSync(file, malformed);
		assert.throws(() => readAdaptationSync(degradedRoot, "gdal"), /must start with/u);
		assert.deepEqual(degradationsOf(degradedRoot), [], "sync: a present but malformed file must clear the stale record");

		rmSync(file);
		inspectAdaptationSync(degradedRoot, "gdal");
		writeFileSync(file, "## DeepSeek Harness 使用建议\n");
		assert.equal(readAdaptationSync(degradedRoot, "gdal"), "## DeepSeek Harness 使用建议");
		assert.deepEqual(degradationsOf(degradedRoot), [], "sync: a recovered file must clear the stale record");
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("bullet checks anchor at the line start and tolerate CRLF", () => {
	const heading = "## DeepSeek Harness 使用建议";
	const text = [
		heading,
		"",
		"- **加载与引用**：先读正文，再用 `read` 查参考，正文提到 - **验证产物** 只是举例。",
		"  - **验证产物**：嵌套里写 `read_image` 不算顶层条目。",
		"  - 先看目录，再按需跳读。",
		"- **执行环境**：命令走 `bash`。",
		"  - Windows 原生走 `pwsh`。",
		"  - 长任务用 `job_output` 收日志。",
		"- **先探测版本**：先看版本再决定命令。",
		"  - 低版本参数不要照抄。",
		"  - 拿不准就先看帮助。",
		"- **验证产物**：检查输出文件是否正常。",
		"  - 退出码 0 不代表结果正确。",
		"  - 出图前先确认输入存在。",
		"- **风险与权限**：覆盖前先确认。",
		"  - 凭据不进日志。",
		"  - 安装前先问用户。",
		"",
		"补充说明：这段文字把文件长度补到阈值以上，让结构检查而不是长度检查决定结果。".repeat(30)
	].join("\n");
	const problems = adaptationProblems("gdal", text);
	assert.ok(
		problems.includes('adaptations/gdal.md: "验证产物" must cite a concrete command or tool in backticks, not just prose'),
		"a nested bullet carrying the label must not satisfy the top-level verification bullet: " + problems.join(" | ")
	);
	assert.ok(
		problems.includes('adaptations/gdal.md: "先探测版本" must cite a concrete command or tool in backticks, not just prose'),
		"a prose mention of the label must not mask a prose-only probe bullet"
	);
	assert.equal(problems.some((problem) => problem.includes("must keep the order")), false, "required bullets are in order");
	assert.deepEqual(nestedBullets(text, "验证产物"), ["- 退出码 0 不代表结果正确。", "- 出图前先确认输入存在。"]);
	assert.deepEqual(nestedBullets(text, "先探测版本"), ["- 低版本参数不要照抄。", "- 拿不准就先看帮助。"]);

	const crlf = text.replaceAll("\n", "\r\n");
	const crlfProblems = adaptationProblems("gdal", crlf);
	assert.ok(crlfProblems.includes("adaptations/gdal.md: contains CR bytes; adaptations must use LF"));
	assert.equal(crlfProblems.some((problem) => problem.includes("must keep the order")), false, "CRLF must not break line-anchored order checks");
	assert.equal(crlfProblems.some((problem) => problem.includes("missing the")), false, "CRLF must not hide top-level bullets");
	assert.equal(
		crlfProblems.some((problem) => problem.includes('"验证产物" must cite a concrete command')),
		true,
		"CRLF must not make a nested duplicate look like the top-level bullet"
	);
	assert.deepEqual(nestedBullets(crlf, "先探测版本"), ["- 低版本参数不要照抄。", "- 拿不准就先看帮助。"], "sub-bullets are read from CRLF text");
});

test("commonProblems rejects a stub shared file", () => {
	assert.ok(commonProblems("## DeepSeek Harness 通用约定\n\n- **加载与引用**：x").length > 0);
	assert.deepEqual(commonProblems(readFileSync(join(adaptationRoot, "common.md"), "utf8")), []);
});

test("the tool whitelist splits core tools from optional-plugin capabilities", () => {
	// Core: tools the official distribution itself ships (verified against the
	// 0.4.0-rc.1 base bundle and the web-app presets that mount the rest).
	assert.ok(CORE_TOOLS.includes("skill"), "skill ships with the official distribution");
	assert.ok(CORE_TOOLS.includes("bash"), "the official shell consumer is bash");
	assert.ok(CORE_TOOLS.includes("read_image"), "read_image ships with the official distribution");
	assert.ok(CORE_TOOLS.includes("send_message"), "subagent control ships with the official distribution");
	// Optional: third-party plugins, opt-in bundles, and non-default presets.
	assert.ok(!CORE_TOOLS.includes("ops_bash"), "ops_bash comes from the third-party ops plugin");
	assert.ok(OPTIONAL_TOOLS.includes("ops_bash"), "ops_bash stays citable with a fallback");
	assert.ok(!CORE_TOOLS.includes("run_code"), "run_code exists only in the programmatic-tool preset");
	assert.ok(OPTIONAL_TOOLS.includes("run_code"), "run_code stays citable with a fallback");
	assert.ok(!CORE_TOOLS.includes("spawn_teammate"), "spawn_teammate belongs to a legacy Agent Teams tool");
	assert.ok(OPTIONAL_TOOLS.includes("spawn_teammate"), "legacy tool names stay citable");
	assert.ok(OPTIONAL_TOOLS.includes("windows_desktop"), "desktop control is an optional plugin");
	assert.ok(!CORE_TOOLS.includes("interrupt_agent"), "0.4.0-rc.1 presets configure subagent-control with interrupt: false");
	assert.ok(OPTIONAL_TOOLS.includes("interrupt_agent"), "interrupt_agent stays citable with a fallback");
	const text = ["`skill`", "`spawn_teammate`", "`wait_agent`", "`read`"].join(" ");
	assert.deepEqual(citedTools(text), ["skill", "spawn_teammate", "wait_agent", "read"]);
	assert.deepEqual(citedCoreTools(text), ["skill", "wait_agent", "read"], "only core tools count toward the minimum");
});

test("adaptationProblems rejects optional-only citations and prose-only probes", () => {
	const body = [
		"## DeepSeek Harness 使用建议",
		"",
		"- **加载与引用**：先读正文，再按需读参考文件。",
		"- **执行环境**：命令在 shell 里跑。",
		"- **先探测版本**：先看版本再决定命令。",
		"- **验证产物**：检查输出文件是否正常。",
		"- **风险与权限**：覆盖前先确认。",
		"",
		"补充说明：这段文字把文件长度补到阈值以上，让结构检查而不是长度检查决定结果。".repeat(30)
	].join("\n");
	assert.ok(adaptationProblems("gdal", body).some((problem) => problem.includes("core DeepSeek Harness tool")), "a file citing no tools must fail");
	const optionalOnly = body.replace("先读正文", "先读正文（会话提供了 `spawn_teammate` 时可并行）");
	assert.ok(
		adaptationProblems("gdal", optionalOnly).some((problem) => problem.includes("core DeepSeek Harness tool")),
		"optional-plugin tools must not satisfy the harness-specificity minimum"
	);
	const concrete = body
		.replace("先看版本再决定命令。", "`gdalinfo --version` 确认实际版本后再决定命令。")
		.replace("检查输出文件是否正常。", "`gdalinfo -json out.tif` 核对驱动、尺寸与 CRS。");
	assert.ok(!adaptationProblems("gdal", concrete).some((problem) => problem.includes("must cite a concrete command")), "concrete probe/verify commands satisfy the gate");
	const proseOnly = concrete.replace("`gdalinfo -json out.tif` 核对驱动、尺寸与 CRS。", "检查输出文件是否正常。");
	assert.ok(
		adaptationProblems("gdal", proseOnly).some((problem) => problem.includes('"验证产物" must cite a concrete command')),
		"a verification bullet without a backticked command must be rejected"
	);
});

test("commonProblems requires the shared guidance to cite core tools", () => {
	const text = readCommonSync(adaptationRoot);
	assert.ok(citedCoreTools(text).length >= 8, "the shared guidance must cite at least eight core tools");
	assert.deepEqual(commonProblems(text), []);
	assert.ok(
		commonProblems(text.replaceAll("`", "")).some((problem) => problem.includes("core DeepSeek Harness tool")),
		"stripping every tool citation must fail the shared guidance"
	);
});

test("a missing adaptation file is reported with its path and cause", () => {
	const directory = mkdtempSync(join(tmpdir(), "opengis-adaptation-missing-"));
	try {
		const missing = join(directory, "adaptations");
		assert.throws(() => readAdaptationSync(missing, "gdal"), (cause) => {
			assert.equal(cause.message, 'cannot read the DSH adaptation for skill "gdal": ' + join(missing, "gdal.md") + " (ENOENT; run npm run validate)");
			assert.equal(cause.cause.code, "ENOENT");
			return true;
		});
		assert.throws(() => readCommonSync(missing), (cause) => {
			assert.equal(cause.message, "cannot read the shared DSH adaptation: " + join(missing, "common.md") + " (ENOENT; run npm run validate)");
			assert.equal(cause.cause.code, "ENOENT");
			return true;
		});
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("a non-missing read failure is wrapped for sync and async readers", async () => {
	const directory = mkdtempSync(join(tmpdir(), "opengis-adaptation-failure-"));
	try {
		const name = "bad\u0000name";
		const file = join(directory, name + ".md");
		const message = 'cannot read the DSH adaptation for skill "' + name + '": ' + file + " (ERR_INVALID_ARG_VALUE; run npm run validate)";
		assert.throws(() => readAdaptationSync(directory, name), { message });
		assert.throws(() => inspectAdaptationSync(directory, name), { message });
		await assert.rejects(() => readAdaptation(directory, name), { message });
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("readCommon loads the shared guidance and reports missing or malformed files", async () => {
	assert.equal(await readCommon(adaptationRoot), readCommonSync(adaptationRoot));
	const directory = mkdtempSync(join(tmpdir(), "opengis-common-async-"));
	try {
		await assert.rejects(() => readCommon(directory), { message: "cannot read the shared DSH adaptation: " + join(directory, "common.md") + " (ENOENT; run npm run validate)" });
		writeFileSync(join(directory, "common.md"), "## 不是必需的标题\n");
		await assert.rejects(() => readCommon(directory), /shared DSH adaptation must start with/u);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("an empty adaptation file is rejected with the exact heading message", async () => {
	const directory = mkdtempSync(join(tmpdir(), "opengis-adaptation-empty-"));
	try {
		writeFileSync(join(directory, "gdal.md"), "");
		const expected = 'DSH adaptation for skill "gdal" must start with "## DeepSeek Harness 使用建议": ' + join("<adaptations>", "gdal.md");
		assert.throws(() => readAdaptationSync(directory, "gdal"), { message: expected });
		assert.throws(() => inspectAdaptationSync(directory, "gdal"), { message: expected });
		await assert.rejects(() => readAdaptation(directory, "gdal"), { message: expected });
		writeFileSync(join(directory, "common.md"), "\r\n");
		await assert.rejects(() => readCommon(directory), { message: 'shared DSH adaptation must start with "## DeepSeek Harness 通用约定"' });
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("readAdaptation and readCommon propagate a cancellation unchanged", async () => {
	const directory = mkdtempSync(join(tmpdir(), "opengis-adaptation-abort-"));
	try {
		const controller = new AbortController();
		const signal = controller.signal;
		controller.abort(new Error("caller cancelled"));
		await assert.rejects(() => readAdaptation(directory, "gdal", signal), { name: "AbortError" });
		await assert.rejects(() => readCommon(adaptationRoot, signal), { name: "AbortError" });
		assert.deepEqual(degradationsOf(directory), []);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("isMissingFile classifies only missing-path codes", () => {
	assert.equal(isMissingFile({ code: "ENOENT" }), true);
	assert.equal(isMissingFile({ code: "ENOTDIR" }), true);
	assert.equal(isMissingFile({ code: "EISDIR" }), true);
	assert.equal(isMissingFile({ code: "EACCES" }), false);
	assert.equal(isMissingFile({ code: 42 }), false);
	assert.equal(isMissingFile(undefined), false);
	assert.equal(isMissingFile(null), false);
	assert.equal(isMissingFile("ENOENT"), false);
	assert.equal(isMissingFile(new Error("boom")), false);
});

test("recordDegradation overwrites stale reasons and clearDegradation forgets silently", () => {
	const directory = mkdtempSync(join(tmpdir(), "opengis-degradation-table-"));
	try {
		const first = join(directory, "first");
		const second = join(directory, "second");
		assert.deepEqual(degradationsOf(first), []);
		recordDegradation(first, "beta", DEGRADE_ADAPTATION_MISSING);
		recordDegradation(first, "alpha", DEGRADE_ADAPTATION_MISSING);
		assert.deepEqual(degradationsOf(first), [
			{ skill: "alpha", reason: DEGRADE_ADAPTATION_MISSING },
			{ skill: "beta", reason: DEGRADE_ADAPTATION_MISSING }
		]);
		recordDegradation(first, "alpha", "replaced");
		assert.deepEqual(degradationsOf(first)[0], { skill: "alpha", reason: "replaced" });
		clearDegradation(first, "alpha");
		assert.deepEqual(degradationsOf(first), [{ skill: "beta", reason: DEGRADE_ADAPTATION_MISSING }]);
		clearDegradation(second, "nothing");
		assert.deepEqual(degradationsOf(second), []);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("listAdaptations lists markdown basenames only and rejects a missing root", () => {
	const directory = mkdtempSync(join(tmpdir(), "opengis-adaptations-list-"));
	try {
		writeFileSync(join(directory, "beta.md"), "# b");
		writeFileSync(join(directory, "alpha.md"), "# a");
		writeFileSync(join(directory, "notes.txt"), "x");
		mkdirSync(join(directory, "nested"));
		assert.deepEqual(listAdaptations(directory), ["alpha", "beta"]);
		assert.throws(() => listAdaptations(join(directory, "missing")), { code: "ENOENT" });
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("citedTools deduplicates and ignores non-whitelisted identifiers", () => {
	assert.deepEqual(citedTools("`foo` `read` `read` `READ` read"), ["read"]);
	assert.deepEqual(citedTools(""), []);
});

test("normalizeAdaptation collapses CRLF and lone CR", () => {
	const directory = mkdtempSync(join(tmpdir(), "opengis-adaptation-cr-"));
	try {
		writeFileSync(join(directory, "gdal.md"), "## DeepSeek Harness 使用建议\r\n\r- **加载与引用**：x\r");
		assert.equal(readAdaptationSync(directory, "gdal"), "## DeepSeek Harness 使用建议\n\n- **加载与引用**：x");
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("adaptationProblems enforces the character budget and the sub-bullet floors", () => {
	const heading = "## DeepSeek Harness 使用建议";
	const overdrawn = heading + "\n\n" + "x".repeat(4000);
	assert.ok(adaptationProblems("gdal", overdrawn).includes("adaptations/gdal.md: " + overdrawn.length + " characters exceeds the 4000-character budget"));
	const bare = heading + "\n\n" + "补充".repeat(600);
	const problems = adaptationProblems("gdal", bare);
	assert.ok(problems.includes("adaptations/gdal.md: needs at least 5 bullets of the form \"- **label**：…\""));
	assert.ok(problems.includes("adaptations/gdal.md: must name at least one concrete command or tool in backticks"));
	assert.ok(problems.includes("adaptations/gdal.md: carries 0 sub-bullet(s), needs at least 8 so each label breaks into concrete items"));
	const short = heading + "\n\n- **加载与引用**：" + "`read`" + " 正文。";
	assert.ok(adaptationProblems("gdal", short).includes("adaptations/gdal.md: " + short.length + " characters is too short for DSH guidance (minimum 900)"));
});

test("adaptationProblems names the labels that lack sub-bullets", () => {
	const labels = ["加载与引用", "执行环境", "先探测版本", "验证产物", "风险与权限"];
	const rows = ["## DeepSeek Harness 使用建议", ""];
	for (const [index, label] of labels.entries()) {
		rows.push("- **" + label + "**：" + "`read` 与 `bash` 一起用。");
		if (index < 3) {
			rows.push("  - 子项一 `bash`。");
			rows.push("  - 子项二 `read`。");
		}
	}
	const text = rows.join("\n") + "\n\n" + "补充说明".repeat(200);
	assert.ok(
		adaptationProblems("gdal", text).includes(
			"adaptations/gdal.md: 3 label(s) decompose into sub-bullets, needs at least 4; add two-space \"- \" items under 验证产物"
		),
		"the message must name the first label without sub-bullets"
	);
});

test("commonProblems reports every structural failure", () => {
	const text = readCommonSync(adaptationRoot);
	const label = "adaptations/common.md";
	assert.ok(commonProblems(text + "\r").includes(label + ": contains CR bytes; adaptations must use LF"));
	assert.ok(commonProblems(text.replace("## DeepSeek Harness 通用约定", "## 其它标题")).includes(label + ": must start with \"## DeepSeek Harness 通用约定\""));
	assert.ok(commonProblems(text + "\n# 顶层标题").includes(label + ": must not carry a top-level heading"));
	const short = "## DeepSeek Harness 通用约定\n";
	assert.ok(commonProblems(short).includes(label + ": " + short.length + " characters is too short for the shared guidance (minimum 2600)"));
	const long = text + "x".repeat(9000);
	assert.ok(commonProblems(long).includes(label + ": " + long.length + " characters exceeds the 9000-character budget"));
	const fewBullets = "## DeepSeek Harness 通用约定\n" + "x".repeat(3000);
	assert.ok(commonProblems(fewBullets).includes(label + ": needs at least 14 bullets of the form \"- **label**：…\""));
	assert.ok(commonProblems(text + "\nTODO 补全").includes(label + ": still contains an unfinished marker (TODO/FIXME/TBD/待补充/占位)"));
	assert.deepEqual(commonProblems(text + "\n凭据可以用占位符。"), [], "占位符 must not be treated as an unfinished marker");
});

test("commonProblems guards optional-plugin citations with a fallback", () => {
	const text = readCommonSync(adaptationRoot);
	assert.equal(
		commonProblems(text + "\n用 " + "`ops_bash`" + " 执行命令。").includes(
			"adaptations/common.md: cites optional-plugin tool(s) ops_bash without stating the fallback for sessions that do not expose them"
		),
		true
	);
	assert.equal(commonProblems(text + "\n没有 " + "`ops_bash`" + " 时退回 " + "`bash`" + "。").some((problem) => problem.includes("optional-plugin")), false);
});

test("composeSkillContent joins the blocks with exact separators", () => {
	const body = "  # GDAL\n\nBody.  ";
	const skill = "\n## DeepSeek Harness 使用建议\n\n- x\n";
	const shared = "\n## DeepSeek Harness 通用约定\n\n- y\n";
	assert.equal(composeSkillContent(body, skill, shared), "  # GDAL\n\nBody." + SKILL_SEPARATOR + "## DeepSeek Harness 使用建议\n\n- x\n\n## DeepSeek Harness 通用约定\n\n- y\n");
	assert.equal(composeSkillContent(body, "", shared), "  # GDAL\n\nBody." + SKILL_SEPARATOR + "## DeepSeek Harness 通用约定\n\n- y\n");
});
