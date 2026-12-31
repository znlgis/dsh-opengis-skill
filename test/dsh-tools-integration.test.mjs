import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { integrationSkip, locateHarness, runHarnessScript } from "./helpers/dsh-host.mjs";

/**
 * End-to-end compatibility test for the v0.7.0 tool surface against an installed
 * DeepSeek Harness.
 *
 * Runs the packaged plugin inside the real Cordis Context with the real
 * dsh-tools ToolsService, dsh-system-prompt SystemPrompt and dsh-user-questions
 * services from the installed app.asar, then verifies:
 * - ctx.tools.register accepts the raw opengis_decide definition and its
 *   guidance section is registered in the real systemPrompt service;
 * - the read-only inspect path returns the accepted config and discovery
 *   snapshot (assertions do not depend on whether GIS tools exist locally);
 * - tools/pre-execute denies an unconfirmed GIS command with the actionable
 *   reason, allows read-only probes, and allows a command matching a confirmed
 *   plan;
 * - userQuestions.ask confirmation records the plan and unblocks the guard;
 * - disposing the plugin fiber removes the tool, its guidance section and the
 *   pre-execute listener (an unconfirmed GIS command then runs).
 *
 * Host detection is shared in test/helpers/dsh-host.mjs: DSH_EXECUTABLE /
 * DSH_INSTALL_DIR override the install path, DSH_SKIP_INTEGRATION=1 skips, and
 * DSH_REQUIRE_INTEGRATION=1 fails the suite when no host is found.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const host = locateHarness();
const skip = integrationSkip(host);

test("the real DSH tool pipeline accepts opengis_decide and the guard", { skip }, () => {
	const result = runHarnessScript(host, harnessScript, {
		cwd: root,
		pluginEntry: pathToFileURL(join(root, "lib", "index.js")).href,
		timeout: 120_000
	});
	const report = result.report;
	assert.ok(result.status === 0, "the harness run must exit cleanly: " + result.stdout + result.stderr);
	assert.equal(report.ok, true, "the harness run must report success: " + JSON.stringify(report));
	assert.equal(report.registered, true, "opengis_decide must be registered on ctx.tools");
	assert.equal(report.guidance, true, "the tool guidance section must be registered in the real systemPrompt service");
	assert.equal(report.inspected, true, "inspect: true must return the snapshot through the real pipeline");
	assert.equal(report.configAccepted, true, "the normalized config must be accepted without a configError");
	assert.equal(report.unknownBlocked, true, "an unconfirmed GIS command must be denied");
	assert.equal(report.probeAllowed, true, "a read-only probe must pass");
	assert.equal(report.confirmed, true, "the confirmation card answer must produce a confirmed plan");
	assert.equal(report.guardAllowedAfterConfirm, true, "the confirmed plan must unblock the guard");
	assert.equal(report.runCodeAllowed, true, "run_code must never be blocked by the guard");
	assert.equal(report.disposed, true, "disposing the plugin fiber must remove the tool");
	assert.equal(report.guidanceDisposed, true, "disposing the plugin fiber must remove the guidance section");
	assert.equal(report.listenerDisposed, true, "disposing the plugin fiber must remove the pre-execute guard listener");
});

const harnessScript = `
const moduleRoot = process.env.OPENGIS_DSH_MODULE_ROOT;
const pluginEntry = process.env.OPENGIS_PLUGIN_ENTRY;
const report = { ok: false };
function emit() {
	console.log("OPENGIS_REPORT " + JSON.stringify(report));
}
// Poll instead of sleeping a fixed amount: slow machines only wait longer.
async function waitFor(predicate, timeoutMs = 20_000, intervalMs = 10) {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		if (await predicate()) return true;
		if (Date.now() >= deadline) return false;
		await new Promise((resolve) => setTimeout(resolve, intervalMs));
	}
}
try {
	const base = "file:///" + moduleRoot.replaceAll("\\\\", "/") + "/@deepseek-ai/";
	const { Context } = await import(base + "cordis/lib/index.js");
	const { ToolsService } = await import(base + "dsh-tools/lib/index.js");
	const { NativeToolRegistry } = await import(base + "dsh-tool-registry-native/lib/index.js");
	const { UserQuestionService } = await import(base + "dsh-user-questions/lib/index.js");
	const { SkillRegistry } = await import(base + "dsh-skill/lib/index.js");
	const { SystemPrompt } = await import(base + "dsh-system-prompt/lib/index.js");
	const ctx = new Context();
	new SkillRegistry(ctx);
	// Real SystemPrompt service with minimal config accessors; ToolsService
	// registers each tool's guidance as a section on it and disposes it with the tool.
	const systemPrompt = new SystemPrompt(ctx, {
		includeHarnessIdentity: { get: () => true },
		includeRuntimeContext: { get: () => true },
		personaPrefix: { get: () => "" },
		personaSuffix: { get: () => "" },
		toolOrder: { get: () => undefined }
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
	await waitFor(() => ctx.tools.get("opengis_decide") !== undefined && systemPrompt.layers.global.sections.has("tool:opengis_decide"));
	report.registered = ctx.tools.get("opengis_decide") !== undefined;
	const definition = ctx.tools.get("opengis_decide");
	report.guidance = definition !== undefined && definition.guidance !== undefined && systemPrompt.layers.global.sections.has("tool:opengis_decide");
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
	const inspected = inspectResult.results[0]?.result;
	const inspectValue = inspected?.value;
	// Assertions use fields independent of whether GIS tools exist on this machine.
	const inspectConfig = inspectValue?.inspect?.config;
	// buildInspect() omits "error" when configError is null; assert that plus a
	// known library entry whose found flag is a boolean, not a fixed value.
	report.configAccepted = inspected?.isError === false && inspectValue?.status === "inspected" && typeof inspectConfig === "object" && inspectConfig !== null && Object.hasOwn(inspectConfig, "error") === false;
	report.inspected = report.configAccepted && inspectConfig.discovery?.auto === true && typeof inspectValue?.inspect?.tools?.gdal?.found === "boolean" && typeof inspectValue?.inspect?.checkedAt === "string";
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
	// Dispose the fiber and wait for the tool, its guidance and its guard listener to go.
	await fiber.dispose();
	await waitFor(() => ctx.tools.get("opengis_decide") === undefined && !systemPrompt.layers.global.sections.has("tool:opengis_decide"));
	report.disposed = ctx.tools.get("opengis_decide") === undefined;
	report.guidanceDisposed = !systemPrompt.layers.global.sections.has("tool:opengis_decide");
	// With the listener gone an unconfirmed GIS command must run again.
	const afterDispose = await run({ name: "bash", arguments: { command: "gdalwarp -t_srs EPSG:4326 in.tif out.tif" } });
	report.listenerDisposed = afterDispose.results[0]?.result?.isError === false && ran === 3;
	report.ok = true;
} catch (error) {
	report.error = String((error && error.stack) || error);
}
emit();
`;
