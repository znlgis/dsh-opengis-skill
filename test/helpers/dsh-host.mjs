/**
 * Shared DeepSeek Harness host detection for the integration tests.
 *
 * The desktop bundle embeds Node (Electron) and ships the DSH packages inside
 * "app.asar", which a plain Node process cannot read as a directory. The
 * integration tests therefore re-run a probe script under ELECTRON_RUN_AS_NODE
 * with the installed executable; this helper resolves that executable and the
 * "node_modules" root inside the archive for every supported platform.
 *
 * Pure path helpers accept an explicit platform, so the Windows, macOS and
 * Linux expectations can be unit-tested on any host without an installation.
 * Host resolution accepts DSH_EXECUTABLE / DSH_INSTALL_DIR overrides; a missing
 * host skips the integration tests by default and fails them loudly when
 * DSH_REQUIRE_INTEGRATION=1 or when an explicit override does not resolve.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

/** Environment variable that skips the integration tests outright. */
export const SKIP_ENV = "DSH_SKIP_INTEGRATION";

/** Environment variable that turns a missing host into a failing test run. */
export const REQUIRE_ENV = "DSH_REQUIRE_INTEGRATION";

/** Explicit executable override; a path that does not exist fails the suite. */
export const EXECUTABLE_ENV = "DSH_EXECUTABLE";

/** Explicit install/resources/archive override; an invalid path fails the suite. */
export const INSTALL_DIR_ENV = "DSH_INSTALL_DIR";

/** Default line prefix of the JSON report a probe script prints. */
export const REPORT_PREFIX = "OPENGIS_REPORT";

/** Executable names shipped by the Linux distributions. */
const LINUX_EXECUTABLE_NAMES = Object.freeze(["deepseek-harness", "DeepSeek Harness", "dsh"]);

/**
 * Return the path flavour that matches one platform id.
 *
 * @param platform - "win32", "darwin" or any POSIX platform id.
 * @returns "node:path".win32 on Windows, "node:path".posix otherwise.
 */
export function platformPath(platform = process.platform) {
	return platform === "win32" ? path.win32 : path.posix;
}

/**
 * Resolve the "resources" directory that holds "app.asar" for an executable.
 *
 * Windows and Linux keep "resources" next to the executable; the macOS bundle
 * keeps it two levels above "Contents/MacOS/<executable>".
 *
 * @param executable - the installed executable path.
 * @param platform - platform id (defaults to process.platform).
 * @returns the absolute resources directory.
 */
export function resourcesDir(executable, platform = process.platform) {
	const p = platformPath(platform);
	return platform === "darwin" ? p.join(executable, "..", "..", "Resources") : p.join(executable, "..", "resources");
}

/**
 * Resolve the "node_modules" directory holding the DSH packages inside the
 * installed archive.
 *
 * @param executable - the installed executable path.
 * @param platform - platform id (defaults to process.platform).
 * @returns the absolute "node_modules" root inside app.asar.
 */
export function asarModuleRoot(executable, platform = process.platform) {
	return platformPath(platform).join(resourcesDir(executable, platform), "app.asar", "dsh", "node_modules");
}

/**
 * Split an install-directory override into the resources directory it denotes.
 *
 * Accepts the install root, the resources directory, the app.asar archive, a
 * directory inside the archive (the form DSH_INSTALL_DIR uses in diagnose.js),
 * or a macOS ".app"/"Contents" directory.
 *
 * @param installDir - the DSH_INSTALL_DIR value.
 * @param platform - platform id.
 * @returns the resources directory implied by the override.
 */
export function resourcesFromInstallDir(installDir, platform = process.platform) {
	const p = platformPath(platform);
	const normalized = String(installDir).replace(/[\\/]+$/u, "");
	const segments = normalized.split(/[\\/]+/u);
	const asarIndex = segments.lastIndexOf("app.asar");
	if (asarIndex !== -1) {
		const prefix = segments.slice(0, asarIndex).join(platform === "win32" ? "\\" : "/");
		return prefix.length === 0 ? p.sep : prefix;
	}
	const base = p.basename(normalized);
	if (base === "resources") return normalized;
	if (base === "Contents") return p.join(normalized, "Resources");
	if (base.endsWith(".app")) return p.join(normalized, "Contents", "Resources");
	return p.join(normalized, "resources");
}

/**
 * List the executable paths next to one resources directory.
 *
 * @param resources - the absolute resources directory.
 * @param platform - platform id.
 * @returns candidate executable paths, most specific first.
 */
export function executablesForResources(resources, platform = process.platform) {
	const p = platformPath(platform);
	if (platform === "win32") return [p.join(resources, "..", "DeepSeek Harness.exe")];
	if (platform === "darwin") return [p.join(resources, "..", "MacOS", "DeepSeek Harness")];
	return LINUX_EXECUTABLE_NAMES.map((name) => p.join(resources, "..", name));
}

/**
 * List the default executable locations for one platform, consistently with
 * lib/diagnose.js resourcesCandidates().
 *
 * @param environment - environment variables to read.
 * @param platform - platform id.
 * @param home - home directory used for the Linux user install.
 * @returns candidate executable paths in search order.
 */
export function executableCandidates(environment = process.env, platform = process.platform, home = homedir()) {
	const p = platformPath(platform);
	const candidates = [];
	const add = (value) => {
		if (typeof value === "string" && value.length > 0 && !candidates.includes(value)) candidates.push(value);
	};
	if (platform === "win32") {
		const local = environment.LOCALAPPDATA;
		if (typeof local === "string" && local.length > 0) add(p.join(local, "Programs", "DeepSeek Harness", "DeepSeek Harness.exe"));
	} else if (platform === "darwin") {
		add("/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness");
	} else {
		for (const root of [p.join(home, ".local", "share", "deepseek-harness"), "/opt/DeepSeek Harness"]) {
			for (const name of LINUX_EXECUTABLE_NAMES) add(p.join(root, name));
		}
	}
	return candidates;
}

/** Read one trimmed, non-empty environment value. */
function envValue(environment, key) {
	const value = environment?.[key];
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Locate the installed DeepSeek Harness executable and its module root.
 *
 * Resolution order: DSH_EXECUTABLE (explicit), DSH_INSTALL_DIR (explicit),
 * then the platform defaults. An explicit override that does not resolve is
 * reported as an error (explicit: true) instead of silently falling back.
 *
 * @param options - optional { environment, platform, home, exists } overrides
 *   used by the self-tests.
 * @returns { ok: true, executable, moduleRoot, resources, source } or
 *   { ok: false, explicit, reason }.
 */
export function locateHarness(options = {}) {
	const environment = options.environment ?? process.env;
	const platform = options.platform ?? process.platform;
	const home = options.home ?? homedir();
	const exists = options.exists ?? existsSync;
	const p = platformPath(platform);
	const explicitExecutable = envValue(environment, EXECUTABLE_ENV);
	const installDir = envValue(environment, INSTALL_DIR_ENV);
	let overrideResources;
	if (installDir !== undefined) {
		overrideResources = resourcesFromInstallDir(installDir, platform);
		if (!exists(p.join(overrideResources, "app.asar"))) {
			return { ok: false, explicit: true, reason: INSTALL_DIR_ENV + " does not point at a DeepSeek Harness resources directory: " + installDir };
		}
	}
	if (explicitExecutable !== undefined) {
		if (!exists(explicitExecutable)) {
			return { ok: false, explicit: true, reason: EXECUTABLE_ENV + " points at a missing DeepSeek Harness executable: " + explicitExecutable };
		}
		const resources = overrideResources ?? resourcesDir(explicitExecutable, platform);
		const moduleRoot = overrideResources === undefined ? asarModuleRoot(explicitExecutable, platform) : p.join(overrideResources, "app.asar", "dsh", "node_modules");
		return { ok: true, executable: explicitExecutable, moduleRoot, resources, source: EXECUTABLE_ENV };
	}
	if (overrideResources !== undefined) {
		const executable = executablesForResources(overrideResources, platform).find((candidate) => exists(candidate));
		if (executable === undefined) {
			return { ok: false, explicit: true, reason: INSTALL_DIR_ENV + " has no DeepSeek Harness executable next to " + overrideResources };
		}
		return { ok: true, executable, moduleRoot: p.join(overrideResources, "app.asar", "dsh", "node_modules"), resources: overrideResources, source: INSTALL_DIR_ENV };
	}
	let executableSeen = false;
	for (const candidate of executableCandidates(environment, platform, home)) {
		if (!exists(candidate)) continue;
		executableSeen = true;
		const resources = resourcesDir(candidate, platform);
		if (!exists(p.join(resources, "app.asar"))) continue;
		return { ok: true, executable: candidate, moduleRoot: asarModuleRoot(candidate, platform), resources, source: "platform" };
	}
	return {
		ok: false,
		explicit: false,
		reason: executableSeen ? "DeepSeek Harness executable found but resources/app.asar is missing" : "no DeepSeek Harness installation found"
	};
}

/**
 * Decide whether the integration tests skip, run, or fail on a missing host.
 *
 * DSH_SKIP_INTEGRATION=1 always wins. Without a host the suite skips by
 * default, fails when DSH_REQUIRE_INTEGRATION=1, and also fails when an
 * explicit DSH_EXECUTABLE / DSH_INSTALL_DIR override is invalid.
 *
 * @param host - the locateHarness() result.
 * @param options - optional { environment } override used by the self-tests.
 * @returns false to run, or the skip reason string.
 * @throws when the integration host is required or an override is invalid.
 */
export function integrationSkip(host, options = {}) {
	const environment = options.environment ?? process.env;
	if (environment[SKIP_ENV] === "1") return SKIP_ENV + " is set";
	if (host?.ok === true) return false;
	const reason = host?.reason ?? "no DeepSeek Harness installation found";
	if (environment[REQUIRE_ENV] === "1") {
		throw new Error("DSH integration required but unavailable: " + reason + "; install DeepSeek Harness or set " + EXECUTABLE_ENV + " / " + INSTALL_DIR_ENV);
	}
	if (host?.explicit === true) {
		throw new Error("DSH integration host override is invalid: " + reason + "; fix or unset " + EXECUTABLE_ENV + " / " + INSTALL_DIR_ENV);
	}
	return reason;
}

/**
 * Extract the JSON report line a probe script prints.
 *
 * @param stdout - the child process stdout.
 * @param prefix - the report marker prefix.
 * @returns the parsed report, or a failure object when no report was written.
 */
export function parseReport(stdout, prefix = REPORT_PREFIX) {
	const line = String(stdout ?? "").split(/\r?\n/u).reverse().find((entry) => entry.startsWith(prefix + " "));
	if (line === undefined) return { ok: false, reason: "no report line", stdout: String(stdout ?? "").slice(0, 2000) };
	try {
		return JSON.parse(line.slice(prefix.length + 1));
	} catch (cause) {
		return { ok: false, reason: "unparsable report: " + cause.message };
	}
}

/**
 * Run one probe script inside the installed Harness (as Electron's Node) and
 * parse its report line.
 *
 * @param host - the locateHarness() result with ok: true.
 * @param script - the complete ESM probe script source.
 * @param options - optional { cwd, env, pluginEntry, reportPrefix, timeout, scriptName,
 *   scratchPrefix }.
 * @returns { status, stdout, stderr, error, report }.
 */
export function runHarnessScript(host, script, options = {}) {
	if (host?.ok !== true) throw new Error("cannot run the Harness probe: " + (host?.reason ?? "no host resolved"));
	const scratch = mkdtempSync(path.join(tmpdir(), options.scratchPrefix ?? "opengis-dsh-"));
	try {
		const scriptPath = path.join(scratch, options.scriptName ?? "harness.mjs");
		writeFileSync(scriptPath, script);
		const env = {
			...process.env,
			// Run the Electron binary as a plain Node process.
			ELECTRON_RUN_AS_NODE: "1",
			OPENGIS_DSH_MODULE_ROOT: host.moduleRoot,
			...(options.pluginEntry === undefined ? {} : { OPENGIS_PLUGIN_ENTRY: options.pluginEntry }),
			...(options.env ?? {})
		};
		const result = spawnSync(host.executable, [scriptPath], {
			cwd: options.cwd ?? process.cwd(),
			env,
			encoding: "utf8",
			timeout: options.timeout ?? 120_000
		});
		return {
			status: result.status,
			stdout: result.stdout ?? "",
			stderr: result.stderr ?? "",
			error: result.error,
			report: parseReport(result.stdout, options.reportPrefix ?? REPORT_PREFIX)
		};
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}
