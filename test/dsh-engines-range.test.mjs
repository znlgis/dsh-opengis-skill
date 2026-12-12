import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/**
 * Guard the "engines.dsh" declaration against the installed Harness.
 *
 * A plugin is refused outright when the running DSH version fails the range,
 * so a stale upper bound turns a working skill pack into a disabled bundle row
 * with no skill catalog at all. This test answers the two questions that
 * refusal raises, using the installed Harness itself as the oracle:
 *
 * 1. does the running version satisfy the declared range (the 0.6.0 break);
 * 2. does every version listed as verified in "dsh.compatibility" also satisfy
 *    it, so the declared evidence cannot sit outside the declared support;
 * 3. does the range still exclude the next release line, so widening the bound
 *    to fix (1) cannot silently claim 0.4.x support;
 * 4. does the running release line carry a verified entry, so a new line is not
 *    accepted on an old line's evidence.
 *
 * DSH evaluates "engines.dsh" with "semver.satisfies(runtime, range,
 * { includePrerelease: true })" (dsh-app-boot, lib/types/plugin-compatibility),
 * so this test borrows that exact call from the installed copy rather than
 * reimplementing range semantics where they would diverge. The desktop bundle
 * embeds Node (Electron) and asar is unreadable by a plain Node process, so the
 * probe re-runs under ELECTRON_RUN_AS_NODE. It skips when no installation is
 * found or when DSH_SKIP_INTEGRATION is set.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Locate the installed Harness executable for this platform.
 *
 * @returns the executable path, or undefined when Harness is not installed.
 */
function harnessExecutable() {
	const local = process.env.LOCALAPPDATA;
	if (process.platform === "win32" && local !== undefined) {
		const candidate = join(local, "Programs", "DeepSeek Harness", "DeepSeek Harness.exe");
		return existsSync(candidate) ? candidate : undefined;
	}
	if (process.platform === "darwin") {
		const candidate = "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness";
		return existsSync(candidate) ? candidate : undefined;
	}
	return undefined;
}

/**
 * Resolve the in-installation module root holding the DSH packages.
 *
 * @param executable - the Harness executable path.
 * @returns the absolute "node_modules" directory inside the asar.
 */
function asarModuleRoot(executable) {
	const resources = process.platform === "darwin"
		? join(executable, "..", "..", "..", "Resources")
		: join(executable, "..", "resources");
	return join(resources, "app.asar", "dsh", "node_modules");
}

const executable = harnessExecutable();
const skip = process.env.DSH_SKIP_INTEGRATION === "1"
	? "DSH_SKIP_INTEGRATION is set"
	: executable === undefined
		? "no DeepSeek Harness installation found"
		: false;

/**
 * Run the range probe inside the installed Harness and return its report.
 *
 * @param exe - the Harness executable to reuse as a Node runtime.
 * @param moduleRoot - the asar "node_modules" root.
 * @returns the parsed JSON report.
 */
function probe(exe, moduleRoot) {
	const scratch = mkdtempSync(join(tmpdir(), "opengis-engines-"));
	try {
		const script = join(scratch, "probe.mjs");
		writeFileSync(script, probeScript);
		const result = spawnSync(exe, [script], {
			cwd: root,
			env: {
				...process.env,
				// Run the Electron binary as a plain Node process.
				ELECTRON_RUN_AS_NODE: "1",
				OPENGIS_DSH_MODULE_ROOT: moduleRoot,
				OPENGIS_PACKAGE_JSON: join(root, "package.json")
			},
			encoding: "utf8",
			timeout: 60_000
		});
		const line = String(result.stdout ?? "").split(/\r?\n/u).reverse().find((entry) => entry.startsWith("OPENGIS_ENGINES "));
		assert.ok(line !== undefined, "the probe must emit a report: " + String(result.stdout) + String(result.stderr));
		return JSON.parse(line.slice("OPENGIS_ENGINES ".length));
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

test("engines.dsh accepts the installed DSH and the versions it claims", { skip }, () => {
	const report = probe(executable, asarModuleRoot(executable));
	assert.equal(report.ok, true, "the probe must complete: " + JSON.stringify(report));
	assert.match(report.runtimeVersion, /^\d+\.\d+\.\d+/u, "the runtime must report a semantic version");
	assert.ok(report.range.length > 0, "package.json must declare engines.dsh");
	assert.equal(
		report.runtimeSatisfied,
		true,
		"DSH " + report.runtimeVersion + " does not satisfy engines.dsh \"" + report.range + "\"; the host refuses the whole bundle, so the skill catalog disappears"
	);
	assert.deepEqual(report.unsatisfiedVerified, [], "every dsh.compatibility.verified entry must satisfy engines.dsh");
	assert.deepEqual(report.outOfRangeProbes, [], "engines.dsh must exclude the release lines it does not support");
	assert.equal(
		report.lineVerified,
		true,
		"no dsh.compatibility.verified entry shares the running release line " + report.runtimeLine + "; run the integration suite and add one"
	);
});

/**
 * The script the installed Harness runs: it prints one JSON line on stdout.
 *
 * Every verdict is computed here, inside the runtime that owns the range
 * semantics, and the outer test only asserts on the numbers.
 */
const probeScript = `
const moduleRoot = process.env.OPENGIS_DSH_MODULE_ROOT;
const packageJsonPath = process.env.OPENGIS_PACKAGE_JSON;
const report = { ok: false };
function emit() {
	console.log("OPENGIS_ENGINES " + JSON.stringify(report));
}
try {
	const { readFileSync } = await import("node:fs");
	const { join } = await import("node:path");
	const base = "file:///" + moduleRoot.replaceAll("\\\\", "/");
	const semver = (await import(base + "/semver/index.js")).default;
	const pkg = JSON.parse(readFileSync(packageJsonPath, "utf8"));
	const runtimePackage = JSON.parse(readFileSync(join(moduleRoot, "@deepseek-ai", "dsh", "package.json"), "utf8"));
	report.packageVersion = pkg.version;
	report.runtimeVersion = runtimePackage.version;
	report.range = pkg.engines?.dsh ?? "";
	// The exact call dsh-app-boot makes before it mounts a plugin row.
	const accepts = (version) => semver.satisfies(version, report.range, { includePrerelease: true });
	report.runtimeSatisfied = accepts(report.runtimeVersion);
	report.runtimeLine = report.runtimeVersion.split(".").slice(0, 2).join(".");
	const verified = Array.isArray(pkg.dsh?.compatibility?.verified) ? pkg.dsh.compatibility.verified : [];
	report.verified = verified.map((entry) => entry?.version).filter((version) => typeof version === "string");
	report.unsatisfiedVerified = report.verified.filter((version) => !accepts(version));
	report.lineVerified = report.verified.some((version) => version.split(".").slice(0, 2).join(".") === report.runtimeLine);
	// Probe the two bounds directly: the range must still reject the next
	// release line, and must reject a version below the verified lower bound.
	const major = Number.parseInt(report.runtimeLine.split(".")[0], 10);
	const probes = [
		{ version: (major + 1) + ".0.0-0", expect: false, what: "the next major line" },
		{ version: (major + 1) + ".0.0-alpha.1", expect: false, what: "a prerelease of the next major line" },
		{ version: "0.2.0-rc.1", expect: false, what: "a version below the declared lower bound" }
	];
	report.outOfRangeProbes = probes
		.filter((entry) => accepts(entry.version) !== entry.expect)
		.map((entry) => report.range + " " + (entry.expect ? "rejects " : "accepts ") + entry.version + " (" + entry.what + ")");
	report.ok = true;
} catch (error) {
	report.reason = String(error && error.stack ? error.stack : error);
}
emit();
`;
