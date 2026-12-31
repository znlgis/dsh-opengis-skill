import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	EXECUTABLE_ENV,
	INSTALL_DIR_ENV,
	REQUIRE_ENV,
	SKIP_ENV,
	asarModuleRoot,
	integrationSkip,
	locateHarness,
	resourcesDir,
	resourcesFromInstallDir,
	runHarnessScript
} from "./helpers/dsh-host.mjs";

/**
 * End-to-end compatibility test against an installed DeepSeek Harness.
 *
 * The unit tests mirror the registry contract; this one runs the packaged
 * provider inside the real "@deepseek-ai/dsh-skill" SkillRegistry that ships in
 * an installed Harness, so a host-side contract change (a stricter candidate
 * validator, a renamed provider method, a changed "list()" return shape) fails
 * here instead of in a user session.
 *
 * The Harness desktop bundle embeds Node (Electron) and keeps its packages in
 * "app.asar", which a plain Node process cannot read. The test therefore re-runs
 * itself under ELECTRON_RUN_AS_NODE against the installed executable. Host
 * detection is shared in test/helpers/dsh-host.mjs: DSH_EXECUTABLE and
 * DSH_INSTALL_DIR override the install path, DSH_SKIP_INTEGRATION=1 skips, and
 * DSH_REQUIRE_INTEGRATION=1 turns a missing host into a test failure instead of
 * a silent skip (plain CI without DSH keeps skipping by default).
 *
 * The path helpers are also unit-tested with explicit Windows/macOS/Linux
 * expectations so the macOS "Contents/Resources" layout is guarded everywhere.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const host = locateHarness();
const skip = integrationSkip(host);

test("the real DSH skill registry accepts the packaged provider", { skip }, () => {
	const result = runHarnessScript(host, harnessScript, {
		cwd: root,
		pluginEntry: pathToFileURL(join(root, "lib", "index.js")).href,
		timeout: 120_000
	});
	const report = result.report;
	assert.ok(result.status === 0, "the harness run must exit cleanly: " + result.stdout + result.stderr);
	assert.equal(report.ok, true, "the harness run must report success: " + JSON.stringify(report));
	assert.equal(report.listed, 45, "the registry must observe all 45 bundled skills");
	assert.ok(report.loadedChars > 0, "a loaded skill must carry its body");
	assert.equal(report.hasGuidance, true, "the loaded body must carry the per-skill DSH guidance");
	assert.equal(report.hasCommon, true, "the loaded body must carry the shared DSH guidance");
	assert.equal(report.unknownUndefined, true, "an unknown skill must resolve undefined");
	assert.equal(report.abortPropagates, true, "a cancelled lookup must reject with its reason");
	assert.equal(report.duplicateProviderRejected, true, "the registry must keep provider names unique");
});

test("asarModuleRoot resolves the macOS Resources directory two levels above the executable", () => {
	assert.equal(
		asarModuleRoot("/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness", "darwin"),
		"/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules"
	);
	assert.equal(resourcesDir("/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness", "darwin"), "/Applications/DeepSeek Harness.app/Contents/Resources");
	assert.equal(resourcesDir("C:\\Users\\tester\\AppData\\Local\\Programs\\DeepSeek Harness\\DeepSeek Harness.exe", "win32"), "C:\\Users\\tester\\AppData\\Local\\Programs\\DeepSeek Harness\\resources");
	assert.equal(
		asarModuleRoot("C:\\Users\\tester\\AppData\\Local\\Programs\\DeepSeek Harness\\DeepSeek Harness.exe", "win32"),
		"C:\\Users\\tester\\AppData\\Local\\Programs\\DeepSeek Harness\\resources\\app.asar\\dsh\\node_modules"
	);
	assert.equal(
		asarModuleRoot("/home/tester/.local/share/deepseek-harness/deepseek-harness", "linux"),
		"/home/tester/.local/share/deepseek-harness/resources/app.asar/dsh/node_modules"
	);
});

test("resourcesFromInstallDir accepts install roots, resources, archives and archive-internal directories", () => {
	assert.equal(resourcesFromInstallDir("C:\\DSH", "win32"), "C:\\DSH\\resources");
	assert.equal(resourcesFromInstallDir("C:\\DSH\\resources", "win32"), "C:\\DSH\\resources");
	assert.equal(resourcesFromInstallDir("C:\\DSH\\resources\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh", "win32"), "C:\\DSH\\resources");
	assert.equal(resourcesFromInstallDir("/Applications/DeepSeek Harness.app", "darwin"), "/Applications/DeepSeek Harness.app/Contents/Resources");
	assert.equal(resourcesFromInstallDir("/Applications/DeepSeek Harness.app/Contents", "darwin"), "/Applications/DeepSeek Harness.app/Contents/Resources");
	assert.equal(resourcesFromInstallDir("/opt/DeepSeek Harness/resources/", "linux"), "/opt/DeepSeek Harness/resources");
	assert.equal(resourcesFromInstallDir("/opt/DeepSeek Harness/resources/app.asar/dsh", "linux"), "/opt/DeepSeek Harness/resources");
});

/** Build a fake exists() that reports exactly the listed paths as present. */
function existsIn(...paths) {
	const present = new Set(paths);
	return (candidate) => present.has(candidate);
}

test("locateHarness resolves Windows, macOS and Linux installations without touching the local host", () => {
	const win = locateHarness({
		environment: { LOCALAPPDATA: "C:\\Users\\tester\\AppData\\Local" },
		platform: "win32",
		exists: existsIn(
			"C:\\Users\\tester\\AppData\\Local\\Programs\\DeepSeek Harness\\DeepSeek Harness.exe",
			"C:\\Users\\tester\\AppData\\Local\\Programs\\DeepSeek Harness\\resources\\app.asar"
		)
	});
	assert.equal(win.ok, true);
	assert.equal(win.executable, "C:\\Users\\tester\\AppData\\Local\\Programs\\DeepSeek Harness\\DeepSeek Harness.exe");
	assert.equal(win.moduleRoot, "C:\\Users\\tester\\AppData\\Local\\Programs\\DeepSeek Harness\\resources\\app.asar\\dsh\\node_modules");
	const mac = locateHarness({
		environment: {},
		platform: "darwin",
		exists: existsIn("/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness", "/Applications/DeepSeek Harness.app/Contents/Resources/app.asar")
	});
	assert.equal(mac.ok, true);
	assert.equal(mac.moduleRoot, "/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules");
	const linuxUser = locateHarness({
		environment: {},
		platform: "linux",
		home: "/home/tester",
		exists: existsIn("/home/tester/.local/share/deepseek-harness/deepseek-harness", "/home/tester/.local/share/deepseek-harness/resources/app.asar")
	});
	assert.equal(linuxUser.ok, true);
	assert.equal(linuxUser.executable, "/home/tester/.local/share/deepseek-harness/deepseek-harness");
	assert.equal(linuxUser.moduleRoot, "/home/tester/.local/share/deepseek-harness/resources/app.asar/dsh/node_modules");
	const linuxOpt = locateHarness({
		environment: {},
		platform: "linux",
		home: "/home/tester",
		exists: existsIn("/opt/DeepSeek Harness/deepseek-harness", "/opt/DeepSeek Harness/resources/app.asar")
	});
	assert.equal(linuxOpt.ok, true);
	assert.equal(linuxOpt.executable, "/opt/DeepSeek Harness/deepseek-harness");
});

test("locateHarness honours DSH_EXECUTABLE and DSH_INSTALL_DIR overrides and rejects invalid paths", () => {
	const explicit = locateHarness({
		environment: { DSH_EXECUTABLE: "/custom/dsh" },
		platform: "linux",
		home: "/home/tester",
		exists: existsIn("/custom/dsh")
	});
	assert.equal(explicit.ok, true);
	assert.equal(explicit.executable, "/custom/dsh");
	assert.equal(explicit.moduleRoot, "/custom/resources/app.asar/dsh/node_modules");
	const install = locateHarness({
		environment: { DSH_INSTALL_DIR: "/opt/DeepSeek Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh" },
		platform: "linux",
		home: "/home/tester",
		exists: existsIn("/opt/DeepSeek Harness/deepseek-harness", "/opt/DeepSeek Harness/resources/app.asar")
	});
	assert.equal(install.ok, true);
	assert.equal(install.executable, "/opt/DeepSeek Harness/deepseek-harness");
	assert.equal(install.moduleRoot, "/opt/DeepSeek Harness/resources/app.asar/dsh/node_modules");
	const missingExecutable = locateHarness({ environment: { DSH_EXECUTABLE: "/missing/dsh" }, platform: "linux", home: "/home/tester", exists: () => false });
	assert.equal(missingExecutable.ok, false);
	assert.equal(missingExecutable.explicit, true);
	assert.match(missingExecutable.reason, /DSH_EXECUTABLE/u);
	const missingInstall = locateHarness({ environment: { DSH_INSTALL_DIR: "/missing/resources" }, platform: "linux", home: "/home/tester", exists: () => false });
	assert.equal(missingInstall.ok, false);
	assert.equal(missingInstall.explicit, true);
	assert.match(missingInstall.reason, /DSH_INSTALL_DIR/u);
	const noExecutableNextToInstall = locateHarness({
		environment: { DSH_INSTALL_DIR: "/missing/resources" },
		platform: "linux",
		home: "/home/tester",
		exists: existsIn("/missing/resources/app.asar")
	});
	assert.equal(noExecutableNextToInstall.ok, false);
	assert.match(noExecutableNextToInstall.reason, /no DeepSeek Harness executable/u);
	const executableWithoutAsar = locateHarness({
		environment: {},
		platform: "linux",
		home: "/home/tester",
		exists: existsIn("/home/tester/.local/share/deepseek-harness/deepseek-harness")
	});
	assert.equal(executableWithoutAsar.ok, false);
	assert.equal(executableWithoutAsar.explicit, false);
	assert.match(executableWithoutAsar.reason, /app\.asar is missing/u);
});

test("integrationSkip skips by default, honours DSH_SKIP_INTEGRATION, and fails loudly when required", () => {
	const missing = locateHarness({ environment: {}, platform: "linux", home: "/home/tester", exists: () => false });
	assert.equal(missing.ok, false);
	assert.equal(typeof integrationSkip(missing, { environment: {} }), "string", "a missing host skips by default");
	assert.equal(integrationSkip(missing, { environment: { [SKIP_ENV]: "1" } }), "DSH_SKIP_INTEGRATION is set");
	assert.equal(integrationSkip(missing, { environment: { [SKIP_ENV]: "1", [REQUIRE_ENV]: "1" } }), "DSH_SKIP_INTEGRATION is set", "an explicit skip still wins");
	assert.throws(() => integrationSkip(missing, { environment: { [REQUIRE_ENV]: "1" } }), /DSH integration required but unavailable/u);
	assert.throws(() => integrationSkip(missing, { environment: { [REQUIRE_ENV]: "1" } }), /DSH_EXECUTABLE.*DSH_INSTALL_DIR/u);
	assert.equal(integrationSkip({ ok: true, executable: "/x", moduleRoot: "/y" }, { environment: { [REQUIRE_ENV]: "1" } }), false);
	const invalidOverride = { ok: false, explicit: true, reason: EXECUTABLE_ENV + " points at a missing DeepSeek Harness executable: /missing" };
	assert.throws(() => integrationSkip(invalidOverride, { environment: {} }), /host override is invalid.*DSH_EXECUTABLE/u);
	assert.equal(integrationSkip(undefined, { environment: {} }), "no DeepSeek Harness installation found");
});

test("DSH_REQUIRE_INTEGRATION=1 with an invalid DSH_EXECUTABLE fails the real test run instead of skipping", { skip: process.env.OPENGIS_INTEGRATION_SELFTEST === "1" ? "inner self-test run" : false }, () => {
	const scratch = mkdtempSync(join(tmpdir(), "opengis-require-"));
	try {
		const environment = { ...process.env };
		// Drop the outer node:test context so the child runs as an ordinary
		// "node --test" process instead of being skipped as a recursive run.
		for (const key of [SKIP_ENV, REQUIRE_ENV, EXECUTABLE_ENV, INSTALL_DIR_ENV, "OPENGIS_INTEGRATION_SELFTEST", "NODE_TEST_CONTEXT", "NODE_TEST_IPC"]) delete environment[key];
		const missingExecutable = join(scratch, "missing", "DeepSeek Harness.exe");
		const run = (extra) => spawnSync(process.execPath, ["--test", fileURLToPath(import.meta.url)], {
			cwd: root,
			env: { ...environment, OPENGIS_INTEGRATION_SELFTEST: "1", ...extra },
			encoding: "utf8",
			timeout: 60_000
		});
		const required = run({ [REQUIRE_ENV]: "1", [EXECUTABLE_ENV]: missingExecutable });
		assert.notEqual(required.status, 0, "require mode must fail when the host is missing: " + required.stdout + required.stderr);
		assert.match(String(required.stdout + required.stderr), /DSH integration required but unavailable|DSH_EXECUTABLE/u);
		const invalid = run({ [EXECUTABLE_ENV]: missingExecutable });
		assert.notEqual(invalid.status, 0, "an explicit but invalid DSH_EXECUTABLE must fail loudly even without require: " + invalid.stdout + invalid.stderr);
		assert.match(String(invalid.stdout + invalid.stderr), /host override is invalid|DSH_EXECUTABLE/u);
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
});

/** The script the installed Harness runs; it reports one JSON line on stdout. */
const harnessScript = `
const moduleRoot = process.env.OPENGIS_DSH_MODULE_ROOT;
const pluginEntry = process.env.OPENGIS_PLUGIN_ENTRY;
const report = { ok: false };
function emit() {
	console.log("OPENGIS_REPORT " + JSON.stringify(report));
}
try {
	const { Context } = await import("file:///" + moduleRoot.replaceAll("\\\\", "/") + "/@deepseek-ai/cordis/lib/index.js");
	const { SkillRegistry } = await import("file:///" + moduleRoot.replaceAll("\\\\", "/") + "/@deepseek-ai/dsh-skill/lib/index.js");
	const ctx = new Context();
	new SkillRegistry(ctx);
	const plugin = await import(pluginEntry);
	await ctx.plugin({ name: plugin.name, inject: plugin.inject, apply: plugin.apply }, {});
	const listed = await ctx.skills.list();
	report.listed = listed.length;
	const definition = await ctx.skills.get("gdal");
	report.loadedChars = definition === undefined ? 0 : definition.content.length;
	report.hasGuidance = definition !== undefined && definition.content.includes("## DeepSeek Harness 使用建议");
	report.hasCommon = definition !== undefined && definition.content.includes("## DeepSeek Harness 通用约定");
	report.unknownUndefined = (await ctx.skills.get("not-a-bundled-skill")) === undefined;
	const controller = new AbortController();
	controller.abort(new Error("cancelled"));
	try {
		await ctx.skills.get("gdal", { signal: controller.signal });
		report.abortPropagates = false;
	} catch {
		report.abortPropagates = true;
	}
	let duplicateRejected = false;
	try {
		await ctx.plugin({ name: "opengis-duplicate", inject: ["skills"], apply(inner) {
			inner.skills.registerProvider(() => ({ name: "opengis", list: () => Promise.resolve([]), get: () => Promise.resolve(undefined) }));
		} }, {});
	} catch {
		duplicateRejected = true;
	}
	report.duplicateProviderRejected = duplicateRejected;
	report.ok = true;
} catch (error) {
	report.error = String(error && error.stack || error);
}
emit();
`;
