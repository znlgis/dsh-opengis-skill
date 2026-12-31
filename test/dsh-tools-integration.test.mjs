import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

/**
 * End-to-end compatibility test for the v0.7.0 tool surface against an installed
 * DeepSeek Harness.
 *
 * Runs the packaged plugin inside the real Cordis Context with the real
 * dsh-tools ToolsService, dsh-system-prompt (minimal stand-in), and
 * dsh-user-questions services from the installed app.asar, then verifies:
 * - ctx.tools.register accepts the raw opengis_decide definition and the
 *   guidance section is registered with the tool;
 * - the read-only inspect path returns the discovery snapshot;
 * - tools/pre-execute denies an unconfirmed GIS command with the actionable
 *   reason, allows read-only probes, and allows a command matching a confirmed
 *   plan;
 * - userQuestions.ask confirmation records the plan and unblocks the guard;
 * - disposing the plugin fiber removes the tool and the listener.
 *
 * Skips when no Harness installation is found or DSH_SKIP_INTEGRATION=1.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function harnessExecutable() {
	const local = process.env.LOCALAPPDATA;
	const candidates =
		process.platform === "win32" && local !== undefined
			? [join(local, "Programs", "DeepSeek Harness", "DeepSeek Harness.exe")]
			: process.platform === "darwin"
				? ["/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness"]
				: [];
	return candidates.find((candidate) => existsSync(candidate));
}

function asarModuleRoot(executable) {
	const resources = process.platform === "darwin" ? join(executable, "..", "..", "..", "Resources") : join(executable, "..", "resources");
	return join(resources, "app.asar", "dsh", "node_modules");
}

const executable = harnessExecutable();
const skip = process.env.DSH_SKIP_INTEGRATION === "1" ? "DSH_SKIP_INTEGRATION is set" : executable === undefined ? "no DeepSeek Harness installation found" : false;

test("the real DSH tool pipeline accepts opengis_decide and the guard", { skip }, () => {
	const scratch = mkdtempSync(join(tmpdir(), "opengis-dsh-tools-"));
	try {
		const script = join(scratch, "harness.mjs");
		writeFileSync(script, harnessScript);
		const result = spawnSync(executable, ["--expose-internals", script], {
			cwd: root,
			env: {
				...process.env,
				ELECTRON_RUN_AS_NODE: "1",
				OPENGIS_DSH_MODULE_ROOT: asarModuleRoot(executable),
				OPENGIS_PLUGIN_ENTRY: pathToFileURL(join(root, "lib", "index.js")).href,
				OPENGIS_SCRATCH: scratch
			},
			encoding: "utf8",
			timeout: 120_000
		});
		const report = parseReport(result.stdout);
		assert.ok(result.status === 0, "the harness run must exit cleanly: " + result.stdout + result.stderr);
		assert.equal(report.ok, true, "the harness run must report success: " + JSON.stringify(report));
		assert.equal(report.registered, true, "opengis_decide must be registered on ctx.tools");
		assert.equal(report.guidance, true, "the tool guidance section must be registered");
		assert.equal(report.inspected, true, "inspect: true must return the snapshot through the real pipeline");
		assert.equal(report.unknownBlocked, true, "an unconfirmed GIS command must be denied");
		assert.equal(report.probeAllowed, true, "a read-only probe must pass");
		assert.equal(report.confirmed, true, "the confirmation card answer must produce a confirmed plan");
		assert.equal(report.guardAllowedAfterConfirm, true, "the confirmed plan must unblock the guard");
		assert.equal(report.runCodeAllowed, true, "run_code must never be blocked by the guard");
		assert.equal(report.disposed, true, "disposing the plugin fiber must remove the tool");
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
});

function parseReport(stdout) {
	const line = String(stdout ?? "")
		.split(/\r?\n/u)
		.reverse()
		.find((entry) => entry.startsWith("OPENGIS_REPORT "));
	if (line === undefined) return { ok: false, reason: "no report line", stdout: String(stdout).slice(0, 2000) };
	try {
		return JSON.parse(line.slice("OPENGIS_REPORT ".length));
	} catch (cause) {
		return { ok: false, reason: "unparsable report: " + cause.message };
	}
}

const harnessScript = `
const moduleRoot = process.env.OPENGIS_DSH_MODULE_ROOT;
const pluginEntry = process.env.OPENGIS_PLUGIN_ENTRY;
const report = { ok: false };
function emit() {
	console.log("OPENGIS_REPORT " + JSON.stringify(report));
}
try {
	const base = "file:///" + moduleRoot.replaceAll("\\\\", "/") + "/@deepseek-ai/";
	const { Context } = await import(base + "cordis/lib/index.js");
	const { ToolsService } = await import(base + "dsh-tools/lib/index.js");
	const { NativeToolRegistry } = await import(base + "dsh-tool-registry-native/lib/index.js");
	const { UserQuestionService } = await import(base + "dsh-user-questions/lib/index.js");
	const { SkillRegistry } = await import(base + "dsh-skill/lib/index.js");
	const ctx = new Context();
	new SkillRegistry(ctx);
	const sections = [];
	ctx.provide("systemPrompt", {
		tools: () => () => {},
		section(section) { sections.push(section); return () => { const index = sections.indexOf(section); if (index !== -1) sections.splice(index, 1); }; },
		getSectionOrder: () => 5000
	});
	new ToolsService(ctx);
	ctx.tools.setRoot(new NativeToolRegistry("integration"));
	new UserQuestionService(ctx);
	const plugin = await import(pluginEntry);
	ctx.on("user-questions/request", async () => ({ answers: [
		{ id: "opengis-plan", selected: ["采用主选：GDAL/OGR（gdal） (Recommended)"] },
		{ id: "opengis-remember", selected: ["不记住 (Recommended)"] }
	] }));
	const fiber = await ctx.plugin({ name: plugin.name, inject: plugin.inject, apply: plugin.apply }, { tools: { gdal: {} }, discovery: { auto: true, extraPaths: [], probeTimeoutMs: 3000, cacheTtlMs: 300000 }, prefer: ["gdal"], remember: { enabled: true } });
	await new Promise((resolve) => setTimeout(resolve, 150));
	report.registered = ctx.tools.get("opengis_decide") !== undefined;
	const definition = ctx.tools.get("opengis_decide");
	report.guidance = definition !== undefined && definition.guidance !== undefined && sections.some((section) => section.name === "tool:opengis_decide");
	// Pseudo bash tool so the pre-execute guard sees real executions.
	let ran = 0;
	ctx.tools.register({
		name: "bash",
		description: "integration probe shell",
		parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
		output: { schema: { oneOf: [{ type: "string" }, { type: "null" }] }, render: (_args, value) => [{ type: "text", text: String(value) }] },
		host: "independent",
		async execute() { ran += 1; return "ran"; }
	});
	const agent = { id: "session-integration", session: { id: "session-integration", header: { origin: undefined } } };
	ctx.provide("agents", { get: (id) => (id === agent.id ? agent : undefined) });
	const run = (args) => ctx.tools.execute({ calls: [{ type: "tool-call", id: "c" + Math.random().toString(36).slice(2), name: args.name, arguments: args.arguments }], signal: new AbortController().signal, agent });
	const inspectResult = await run({ name: "opengis_decide", arguments: { inspect: true } });
	report.inspected = inspectResult.results[0]?.result?.isError === false && inspectResult.results[0]?.result?.value?.status === "inspected" && inspectResult.results[0]?.result?.value?.inspect?.tools?.gdal?.found !== undefined;
	const blocked = await run({ name: "bash", arguments: { command: "gdalwarp -t_srs EPSG:4326 in.tif out.tif" } });
	report.unknownBlocked = blocked.results[0]?.result?.isError === true && String(blocked.results[0]?.result?.content?.[0]?.text ?? "").includes("opengis_decide");
	const probe = await run({ name: "bash", arguments: { command: "gdalinfo --version" } });
	report.probeAllowed = probe.results[0]?.result?.isError === false && ran === 1;
	const confirm = await run({ name: "opengis_decide", arguments: { task: "用 GDAL 把这个 Shapefile 转成 GeoPackage" } });
	report.confirmed = confirm.results[0]?.result?.isError === false && confirm.results[0]?.result?.value?.status === "confirmed";
	const allowed = await run({ name: "bash", arguments: { command: "ogr2ogr -f GPKG out.gpkg in.shp" } });
	report.guardAllowedAfterConfirm = allowed.results[0]?.result?.isError === false && ran === 2;
	// run_code is never blocked even though nothing registers it.
	const fakeRunCode = await ctx.tools.execute({ calls: [{ type: "tool-call", id: "rc1", name: "run_code", arguments: { code: "gdalwarp x" } }], signal: new AbortController().signal });
	report.runCodeAllowed = fakeRunCode.results[0]?.result?.isError === true && !String(fakeRunCode.results[0]?.result?.content?.[0]?.text ?? "").includes("opengis_decide");
	fiber.dispose();
	await new Promise((resolve) => setTimeout(resolve, 50));
	report.disposed = ctx.tools.get("opengis_decide") === undefined;
	report.ok = true;
} catch (error) {
	report.error = String((error && error.stack) || error);
}
emit();
`;