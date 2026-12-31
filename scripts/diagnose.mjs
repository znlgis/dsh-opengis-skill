#!/usr/bin/env node
/**
 * One-line diagnostic entry for the packaged bundle.
 *
 * Prints the diagnose() JSON on stdout and exits 0 only when the package is
 * healthy (missing/degraded/danglingRefs/hashMismatch are all empty); any other
 * state exits 1 so a shell gate can depend on it. "--human" prints a short
 * Chinese summary for a person instead of the raw JSON.
 *
 * Usage:
 *   node scripts/diagnose.mjs            JSON 到 stdout，healthy 为 true 退 0，否则退 1
 *   node scripts/diagnose.mjs --human    人读摘要
 *
 * The same diagnostic is reachable without this script (it is not part of the
 * published package), which is the real one-line entry point:
 *
 *   node -e "import('@dsh-gis/dsh-opengis-skill').then(m => console.log(JSON.stringify(m.diagnose(), null, 2)))"
 *
 * Zero dependencies; the only import is the package entry point.
 */

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { diagnose } from "../lib/index.js";

/**
 * Render the human summary.
 *
 * @param report - the diagnose() report.
 * @returns the complete multi-line summary.
 */
export function renderHuman(report) {
	const lines = [];
	lines.push("OpenGIS 技能包诊断（" + report.provider + " " + report.packageVersion + "）");
	lines.push("  技能总数：" + report.skills + "，当前配置可见：" + report.visible + "，目录估算：" + report.catalogTokens + " token");
	lines.push("  DSH 版本探测：" + (report.hostVersionHint === null ? "未探测到" : report.hostVersionHint));
	lines.push("  结论：" + (report.healthy ? "健康" : "存在问题"));
	for (const entry of report.missing) lines.push("  缺失技能：" + entry + "（upstream.json 有记录，assets/ 下没有）");
	for (const entry of report.degraded) lines.push("  降级技能：" + entry.skill + "（" + entry.reason + "，只会上游正文 + 通用约定）");
	for (const entry of report.danglingRefs) lines.push("  悬空引用：" + entry.from + " → " + entry.ref);
	for (const entry of report.hashMismatch) lines.push("  哈希不符：" + entry);
	for (const entry of report.problems) lines.push("  内部问题：" + entry);
	// v0.7.0 fields are optional so older/partial reports still render.
	if (report.discovery !== undefined && report.discovery !== null) {
		const discovery = report.discovery;
		lines.push("  工具发现：" + (discovery.checkedAt === null ? "未执行" : "已发现 " + discovery.available + " 个工具/运行时（自动发现：" + (discovery.auto ? "开" : "关") + "）"));
	}
	if (report.runtimes !== undefined && report.runtimes !== null) {
		const entries = Object.entries(report.runtimes);
		const found = entries.filter(([, runtime]) => runtime.found === true);
		const missing = entries.filter(([, runtime]) => runtime.found !== true).map(([id]) => id);
		if (found.length > 0) {
			lines.push("  可用运行时/套装：" + found.map(([id, runtime]) => id + "(" + runtime.source + (runtime.path ? "，" + runtime.path : "") + (runtime.version ? "，v" + runtime.version : "") + ")").join("、"));
		}
		if (missing.length > 0) lines.push("  未发现运行时/套装：" + missing.join("、"));
	}
	if (report.tools !== undefined && report.tools !== null) {
		const found = Object.entries(report.tools).filter(([, tool]) => tool.found === true);
		if (found.length > 0) lines.push("  可用工具：" + found.map(([id, tool]) => id + "(" + tool.source + (tool.root === null ? "" : "，" + tool.root) + ")").join("、"));
	}
	if (report.preferences !== undefined && report.preferences !== null) {
		const runtimeCount = report.preferences.runtimeCount ?? Object.keys(report.preferences.runtimes ?? {}).length;
		lines.push("  确认偏好：" + (report.preferences.file === null ? "未定位" : report.preferences.file) + "（已记住 " + report.preferences.count + " 项：运行时 " + runtimeCount + "、工具 " + (report.preferences.count - runtimeCount) + "）");
	}
	return lines.join("\n");
}

/**
 * Format the full CLI output for one report.
 *
 * @param report - the diagnose() report.
 * @param human - true for the human summary, false for JSON.
 * @returns the text to write to stdout.
 */
export function formatReport(report, human) {
	return human ? renderHuman(report) : JSON.stringify(report, null, 2);
}

/**
 * Run the diagnostic CLI.
 *
 * @param args - arguments after the script path.
 * @param options - injectable diagnose and output sink for tests.
 * @returns the exit code.
 */
const USAGE = "Usage: node scripts/diagnose.mjs [--human] [--help]";

/** Thrown for malformed command lines; cli() turns it into exit code 2. */
export class UsageError extends Error {
	constructor(message) {
		super(message);
		this.name = "UsageError";
	}
}

/**
 * Parse the command line strictly.
 *
 * @param args - arguments after the script path.
 * @returns {{ human: boolean, help: boolean }}.
 * @throws {UsageError} when an unknown flag or positional argument is given.
 */
export function parseArguments(args) {
	const options = { human: false, help: false };
	for (const argument of args) {
		if (argument === "--human") options.human = true;
		else if (argument === "--help" || argument === "-h") options.help = true;
		else throw new UsageError("unknown argument: " + argument);
	}
	return options;
}

export function cli(args, options = {}) {
	const write = options.log ?? ((line) => console.log(line));
	const fail = options.error ?? ((line) => console.error(line));
	let parsed;
	try {
		parsed = parseArguments(args);
	} catch (cause) {
		fail("diagnose: " + (cause instanceof Error ? cause.message : String(cause)));
		fail(USAGE);
		return 2;
	}
	if (parsed.help) {
		write(USAGE);
		return 0;
	}
	const inspect = options.diagnose ?? diagnose;
	const report = inspect();
	write(formatReport(report, parsed.human));
	return report.healthy ? 0 : 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	process.exitCode = cli(process.argv.slice(2));
}
