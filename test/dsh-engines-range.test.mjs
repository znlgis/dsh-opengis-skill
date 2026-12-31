import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { integrationSkip, locateHarness, runHarnessScript } from "./helpers/dsh-host.mjs";

/**
 * Guard the "engines.dsh" declaration against the installed Harness.
 *
 * A plugin is refused outright when the running DSH version fails the range,
 * so a stale upper bound turns a working skill pack into a disabled bundle row
 * with no skill catalog at all. This test answers the questions that refusal
 * raises, using the installed Harness itself as the oracle:
 *
 * 1. does the running version satisfy the declared range;
 * 2. does every version listed as verified in "dsh.compatibility" also satisfy
 *    it, so the declared evidence cannot sit outside the declared support;
 * 3. does the range still exclude the next release line (0.5.0-0,
 *    0.5.0-alpha.1, 0.5.0) and the next major line, so widening the bound to
 *    fix (1) cannot silently claim the next line;
 * 4. does the running release line carry a verified entry, so a new line is not
 *    accepted on an old line's evidence.
 *
 * DSH evaluates "engines.dsh" with "semver.satisfies(runtime, range,
 * { includePrerelease: true })" (dsh-app-boot, lib/types/plugin-compatibility),
 * so the installed branch borrows that exact call from the installed copy rather
 * than reimplementing range semantics where they would diverge. The desktop
 * bundle embeds Node (Electron) and app.asar is unreadable by a plain Node
 * process, so the probe re-runs under ELECTRON_RUN_AS_NODE. It skips when no
 * installation is found (DSH_REQUIRE_INTEGRATION=1 turns that into a failure).
 *
 * The pure-Node tests below never need an installed host: they evaluate the
 * same package.json declarations with a small semver subset, so the next-line
 * upper bound and the assumed/verified separation are guarded in CI even when
 * the installed probe is skipped.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const host = locateHarness();
const skip = integrationSkip(host);

/** Parse "major.minor.patch[-prerelease]" into comparable parts. */
function parseSemver(version) {
	const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/u.exec(String(version).trim());
	if (match === null) throw new Error('invalid semantic version "' + version + '"');
	return {
		major: Number(match[1]),
		minor: Number(match[2]),
		patch: Number(match[3]),
		prerelease: match[4] === undefined ? [] : match[4].split(".")
	};
}

/** Compare two prerelease identifiers per semver 2.0.0 section 11. */
function compareIdentifiers(left, right) {
	const leftNumeric = /^\d+$/u.test(left);
	const rightNumeric = /^\d+$/u.test(right);
	if (leftNumeric && rightNumeric) return Number(left) - Number(right);
	if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
	return left < right ? -1 : left > right ? 1 : 0;
}

/** Compare two semantic versions; negative when left < right. */
function compareSemver(left, right) {
	const a = typeof left === "string" ? parseSemver(left) : left;
	const b = typeof right === "string" ? parseSemver(right) : right;
	for (const key of ["major", "minor", "patch"]) {
		if (a[key] !== b[key]) return a[key] - b[key];
	}
	if (a.prerelease.length === 0 || b.prerelease.length === 0) {
		if (a.prerelease.length === b.prerelease.length) return 0;
		return a.prerelease.length === 0 ? 1 : -1;
	}
	for (let index = 0; index < Math.max(a.prerelease.length, b.prerelease.length); index += 1) {
		if (a.prerelease[index] === undefined) return -1;
		if (b.prerelease[index] === undefined) return 1;
		const diff = compareIdentifiers(a.prerelease[index], b.prerelease[index]);
		if (diff !== 0) return diff;
	}
	return 0;
}

/**
 * Evaluate the comparator subset used by engines.dsh / dsh.compatibility (for
 * example ">=0.2.0-rc.2 <0.5.0-0") with includePrerelease semantics: every
 * comparator is compared literally, prereleases included.
 */
function satisfies(version, range) {
	const tokens = String(range).trim().split(/\s+/u).filter((token) => token.length > 0);
	if (tokens.length === 0) throw new Error("empty version range");
	for (const token of tokens) {
		const match = /^(>=|<=|>|<|=)?(.+)$/u.exec(token);
		if (match === null) throw new Error('unsupported version comparator "' + token + '"');
		const operator = match[1] ?? "=";
		const order = compareSemver(version, match[2]);
		const ok =
			operator === ">=" ? order >= 0 :
			operator === "<=" ? order <= 0 :
			operator === ">" ? order > 0 :
			operator === "<" ? order < 0 :
			order === 0;
		if (!ok) return false;
	}
	return true;
}

/**
 * Build the out-of-range probes for one running DSH version.
 *
 * Besides the next major line, the range must reject the next release line
 * derived from the running version (0.4.x -> 0.5.0-0 / 0.5.0-alpha.1 / 0.5.0):
 * a bound widened to "<0.6.0-0" would otherwise accept 0.5.x and stay green.
 * The function is serialized into the probe script, so keep it self-contained.
 */
function buildOutOfRangeProbes(runtimeVersion) {
	const [majorText, minorText] = String(runtimeVersion).split(".");
	const major = Number.parseInt(majorText, 10);
	const minor = Number.parseInt(minorText, 10);
	const nextMinor = major + "." + (minor + 1) + ".0";
	const nextMajor = major + 1 + ".0.0";
	return [
		{ version: nextMinor + "-0", expect: false, what: "the next release line" },
		{ version: nextMinor + "-alpha.1", expect: false, what: "a prerelease of the next release line" },
		{ version: nextMinor, expect: false, what: "the next release line" },
		{ version: nextMajor + "-0", expect: false, what: "the next major line" },
		{ version: nextMajor + "-alpha.1", expect: false, what: "a prerelease of the next major line" },
		{ version: "0.2.0-rc.1", expect: false, what: "a version below the declared lower bound" }
	];
}

test("engines.dsh (pure Node) accepts every verified version and rejects the next release line", () => {
	const range = pkg.engines?.dsh;
	assert.equal(typeof range, "string");
	assert.ok(range.length > 0);
	const verified = (pkg.dsh?.compatibility?.verified ?? []).map((entry) => entry.version);
	assert.ok(verified.length >= 4, "package.json must list the verified versions");
	for (const version of ["0.2.2-rc.5", "0.3.0-rc.1", "0.4.0-rc.1", "0.4.0-rc.2"]) {
		assert.equal(satisfies(version, range), true, "engines.dsh " + range + " must accept verified " + version);
	}
	for (const version of verified) {
		assert.equal(satisfies(version, range), true, "engines.dsh " + range + " must accept verified " + version);
	}
	for (const version of ["0.5.0-0", "0.5.0-alpha.1", "0.5.0", "0.6.0-0", "1.0.0-0"]) {
		assert.equal(satisfies(version, range), false, "engines.dsh " + range + " must reject " + version);
	}
	assert.equal(satisfies("0.2.0-rc.2", range), true, "the lower bound itself is accepted");
	assert.equal(satisfies("0.2.0-rc.1", range), false, "a version below the declared lower bound is rejected");
});

test("the pure-Node semver oracle follows prerelease precedence and the includePrerelease comparator semantics", () => {
	assert.ok(compareSemver("0.5.0-0", "0.5.0-alpha.1") < 0);
	assert.ok(compareSemver("0.5.0-alpha.1", "0.5.0") < 0);
	assert.ok(compareSemver("0.4.0-rc.1", "0.4.0-rc.2") < 0);
	assert.ok(compareSemver("0.4.0-rc.2", "0.4.0") < 0);
	assert.ok(compareSemver("0.2.2-rc.5", "0.3.0-rc.1") < 0);
	assert.ok(compareSemver("0.4.0-rc.1", "0.4.0-0") > 0);
	assert.equal(compareSemver("0.4.0-rc.2", "0.4.0-rc.2"), 0);
	assert.equal(satisfies("0.5.0-alpha.1", ">=0.2.0-rc.2 <0.5.0-0"), false);
	assert.equal(satisfies("0.4.0-rc.2", ">=0.2.0-rc.2 <0.5.0-0"), true);
	assert.throws(() => parseSemver("not-a-version"), /invalid semantic version/u);
	assert.throws(() => satisfies("0.4.0", ""), /empty version range/u);
});

test("dsh.compatibility.assumed ranges never cover a verified version", () => {
	const assumed = pkg.dsh?.compatibility?.assumed ?? [];
	const verified = (pkg.dsh?.compatibility?.verified ?? []).map((entry) => entry.version);
	assert.ok(assumed.length > 0, "package.json must document the assumed ranges");
	assert.ok(verified.length > 0);
	for (const entry of assumed) {
		assert.equal(typeof entry.range, "string", "every assumed entry needs a range");
		assert.ok(entry.range.trim().length > 0);
		for (const version of verified) {
			assert.equal(
				satisfies(version, entry.range),
				false,
				"assumed range " + entry.range + " must not claim verified " + version + "; shrink the range or remove the recorded evidence"
			);
		}
	}
});

test("out-of-range probes cover the next release line (0.5.x) and the next major line", () => {
	const probes = buildOutOfRangeProbes("0.4.0-rc.2");
	const versions = probes.map((entry) => entry.version);
	for (const version of ["0.5.0-0", "0.5.0-alpha.1", "0.5.0", "1.0.0-0", "1.0.0-alpha.1", "0.2.0-rc.1"]) {
		assert.ok(versions.includes(version), "probes must include " + version + ": " + versions.join(", "));
	}
	assert.equal(probes.every((entry) => entry.expect === false), true);
	for (const entry of probes) assert.equal(satisfies(entry.version, pkg.engines.dsh), entry.expect, entry.version + " probe expectation must match the declared range");
	const nextLine = buildOutOfRangeProbes("0.3.0-rc.1").map((entry) => entry.version);
	for (const version of ["0.4.0-0", "0.4.0-alpha.1", "0.4.0", "1.0.0-0"]) assert.ok(nextLine.includes(version), "0.3 runtime probes must include " + version);
});

test("engines.dsh accepts the installed DSH and the versions it claims", { skip }, () => {
	const result = runHarnessScript(host, probeScript, {
		cwd: root,
		env: { OPENGIS_PACKAGE_JSON: join(root, "package.json") },
		reportPrefix: "OPENGIS_ENGINES",
		timeout: 60_000
	});
	const report = result.report;
	assert.ok(result.status === 0, "the probe must exit cleanly: " + result.stdout + result.stderr);
	assert.equal(report.ok, true, "the probe must complete: " + JSON.stringify(report));
	assert.match(report.runtimeVersion, /^\d+\.\d+\.\d+/u, "the runtime must report a semantic version");
	assert.ok(report.range.length > 0, "package.json must declare engines.dsh");
	assert.equal(
		report.runtimeSatisfied,
		true,
		"DSH " + report.runtimeVersion + " does not satisfy engines.dsh \"" + report.range + "\"; the host refuses the whole bundle, so the skill catalog disappears"
	);
	assert.deepEqual(report.unsatisfiedVerified, [], "every dsh.compatibility.verified entry must satisfy engines.dsh");
	assert.deepEqual(report.verifiedAccepted, report.verified, "every verified version must be accepted one by one (expect true)");
	assert.ok(report.verified.length > 0, "the probe must see the verified entries");
	assert.deepEqual(
		report.outOfRangeProbeVersions,
		buildOutOfRangeProbes(report.runtimeVersion).map((entry) => entry.version),
		"the installed probe must test the next release line and the next major line"
	);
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
 * semantics, and the outer test only asserts on the numbers. The probe list
 * comes from the same pure function the pure-Node tests exercise.
 */
const probeScript = `
const buildOutOfRangeProbes = ${buildOutOfRangeProbes.toString()};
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
	report.verifiedAccepted = report.verified.filter((version) => accepts(version));
	report.lineVerified = report.verified.some((version) => version.split(".").slice(0, 2).join(".") === report.runtimeLine);
	// Probe the bounds directly: the range must reject the next release line,
	// the next major line, and a version below the verified lower bound.
	const probes = buildOutOfRangeProbes(report.runtimeVersion);
	report.outOfRangeProbeVersions = probes.map((entry) => entry.version);
	report.outOfRangeProbes = probes
		.filter((entry) => accepts(entry.version) !== entry.expect)
		.map((entry) => report.range + " " + (entry.expect ? "rejects " : "accepts ") + entry.version + " (" + entry.what + ")");
	report.ok = true;
} catch (error) {
	report.reason = String(error && error.stack ? error.stack : error);
}
emit();
`;
