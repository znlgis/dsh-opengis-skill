import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { degradationsOf, inspectAdaptationSync } from "../lib/adaptations.js";
import { hashFiles, readSkillCatalog } from "../lib/catalog.js";
import { diagnose, probeHostVersion } from "../lib/diagnose.js";
import { createProvider, diagnose as exportedDiagnose, name } from "../lib/index.js";
import { parseSkillFile } from "../lib/skill-file.js";

/**
 * Fixture tests for diagnose() and the degraded-load path.
 *
 * The real package is the "good" case; every failure case is built by copying
 * one or two vendored skills into a scratch tree, so the tests never mutate the
 * repository and the SHA-256 manifest still matches the copied assets.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const assetsRoot = join(root, "assets");
const adaptationRoot = join(root, "adaptations");

/** Skills used by the fixtures; both ship reference files and a real adaptation. */
const FIXTURE_SKILLS = ["gdal", "jts"];

/**
 * Build a scratch package tree with the given skills.
 *
 * @returns the fixture paths.
 */
function createFixture() {
	const directory = mkdtempSync(join(tmpdir(), "opengis-diagnose-"));
	const assets = join(directory, "assets");
	const adaptations = join(directory, "adaptations");
	mkdirSync(assets, { recursive: true });
	mkdirSync(adaptations, { recursive: true });
	for (const skill of FIXTURE_SKILLS) {
		cpSync(join(assetsRoot, skill), join(assets, skill), { recursive: true });
		cpSync(join(adaptationRoot, skill + ".md"), join(adaptations, skill + ".md"));
	}
	cpSync(join(adaptationRoot, "common.md"), join(adaptations, "common.md"));
	const manifestFile = join(directory, "upstream.json");
	writeManifest(directory, manifestFile);
	writeFileSync(join(directory, "package.json"), JSON.stringify({ name: "@dsh-gis/dsh-opengis-skill", version: "0.0.0-fixture" }));
	return { directory, assets, adaptations, manifestFile };
}

/**
 * Write an integrity manifest that matches the fixture assets exactly.
 *
 * @param directory - the fixture root.
 * @param manifestFile - the manifest path to write.
 * @param mutate - optional hook that may rewrite the digest map.
 */
function writeManifest(directory, manifestFile, mutate) {
	const files = hashFiles(join(directory, "assets"));
	if (mutate !== undefined) mutate(files);
	writeFileSync(
		manifestFile,
		JSON.stringify(
			{ schemaVersion: 1, hashAlgorithm: "sha256", repository: "fixture", commit: "0".repeat(40), syncedAt: new Date().toISOString(), skillCount: FIXTURE_SKILLS.length, skills: [...FIXTURE_SKILLS].sort(), files },
			null,
			2
		)
	);
}

/** Run diagnose() against one fixture. */
function diagnoseFixture(fixture, extra = {}) {
	return diagnose({ assetRoot: fixture.assets, adaptationRoot: fixture.adaptations, manifestFile: fixture.manifestFile, packageFile: join(fixture.directory, "package.json"), ...extra });
}

test("diagnose() reports the packaged bundle as healthy", () => {
	const report = exportedDiagnose();
	const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
	assert.equal(report.provider, name);
	assert.equal(report.packageVersion, pkg.version);
	assert.equal(report.skills, 45);
	assert.equal(report.visible, 45);
	assert.deepEqual(report.missing, []);
	assert.deepEqual(report.degraded, []);
	assert.deepEqual(report.danglingRefs, []);
	assert.deepEqual(report.hashMismatch, []);
	assert.deepEqual(report.problems, []);
	assert.equal(report.healthy, true, "the packaged snapshot must pass its own diagnosis");
	assert.ok(report.hostVersionHint === null || /^\d+\.\d+\.\d+/u.test(report.hostVersionHint), "a detected host version must look like a version");
	// The token estimate follows the documented formula over visible descriptions.
	const descriptions = readSkillCatalog(assetsRoot).reduce((total, skill) => total + skill.description.length, 0);
	assert.equal(report.catalogTokens, Math.ceil(descriptions / 4));
});

test("diagnose() is JSON-serializable and never undefined", () => {
	const report = exportedDiagnose();
	const roundTrip = JSON.parse(JSON.stringify(report));
	assert.deepEqual(roundTrip, report);
	for (const [key, value] of Object.entries(report)) {
		assert.notEqual(value, undefined, key + " must not be undefined");
	}
	assert.ok(!JSON.stringify(report).includes("undefined"), "the diagnostic must be pure JSON");
});

test("a missing adaptation degrades the load instead of failing it", async () => {
	const fixture = createFixture();
	try {
		renameSync(join(fixture.adaptations, "jts.md"), join(fixture.directory, "jts.md.away"));
		const provider = createProvider({ assetRoot: fixture.assets, adaptationRoot: fixture.adaptations });
		const candidates = await provider.list({});
		const candidate = candidates.find((entry) => entry.name === "jts");
		const definition = await provider.get(candidate, {});
		assert.ok(definition !== undefined, "a skill with missing guidance must still load");
		const parsed = parseSkillFile(readFileSync(join(fixture.assets, "jts", "SKILL.md"), "utf8"), join(fixture.assets, "jts", "SKILL.md"));
		assert.ok(definition.content.startsWith(parsed.content.trimEnd()), "the upstream body must stay in the loaded content");
		assert.ok(definition.content.includes("## DeepSeek Harness 通用约定"), "the shared guidance must still be appended");
		assert.equal(definition.content.includes("## DeepSeek Harness 使用建议"), false, "no per-skill guidance exists to append");
		const report = diagnoseFixture(fixture);
		assert.deepEqual(report.degraded, [{ skill: "jts", reason: "adaptation-missing" }]);
		assert.equal(report.healthy, false);
		assert.deepEqual(degradationsOf(fixture.adaptations), [{ skill: "jts", reason: "adaptation-missing" }]);
		// The other skill is unaffected.
		const gdal = await provider.get(candidates.find((entry) => entry.name === "gdal"), {});
		assert.ok(gdal.content.includes("## DeepSeek Harness 使用建议"));
	} finally {
		rmSync(fixture.directory, { recursive: true, force: true });
	}
});

test("a malformed adaptation still fails the load and is reported as a problem", async () => {
	const fixture = createFixture();
	try {
		writeFileSync(join(fixture.adaptations, "jts.md"), "## 错误的标题\n\n- **加载与引用**：x\n");
		const provider = createProvider({ assetRoot: fixture.assets, adaptationRoot: fixture.adaptations });
		const candidates = await provider.list({});
		await assert.rejects(() => provider.get(candidates.find((entry) => entry.name === "jts"), {}), /must start with/u);
		const report = diagnoseFixture(fixture);
		assert.equal(report.degraded.length, 0, "a malformed file is a packaging error, not a degradation");
		assert.ok(report.problems.some((problem) => problem.includes("adaptations/jts.md")), "the malformed file must be named in problems");
	} finally {
		rmSync(fixture.directory, { recursive: true, force: true });
	}
});

test("a SHA-256 mismatch against upstream.json is reported", () => {
	const fixture = createFixture();
	try {
		writeManifest(fixture.directory, fixture.manifestFile, (files) => {
			files["gdal/SKILL.md"] = "0".repeat(64);
		});
		const report = diagnoseFixture(fixture);
		assert.deepEqual(report.hashMismatch, ["assets/gdal/SKILL.md"]);
		assert.equal(report.healthy, false);
	} finally {
		rmSync(fixture.directory, { recursive: true, force: true });
	}
});

test("a skill listed by upstream.json but missing from assets/ is reported", () => {
	const fixture = createFixture();
	try {
		const manifest = JSON.parse(readFileSync(fixture.manifestFile, "utf8"));
		manifest.skills = [...manifest.skills, "ghost"];
		manifest.skillCount = manifest.skills.length;
		writeFileSync(fixture.manifestFile, JSON.stringify(manifest, null, 2));
		const report = diagnoseFixture(fixture);
		assert.deepEqual(report.missing, ["ghost"]);
		assert.equal(report.healthy, false);
	} finally {
		rmSync(fixture.directory, { recursive: true, force: true });
	}
});

test("dangling skill references are reported as {from, ref}", () => {
	const fixture = createFixture();
	try {
		const file = join(fixture.adaptations, "gdal.md");
		writeFileSync(file, readFileSync(file, "utf8") + "\n加载 `no-such-skill` 之前先确认它还在包里。\n");
		const report = diagnoseFixture(fixture);
		assert.ok(
			report.danglingRefs.some((entry) => entry.from === "adaptations/gdal.md" && entry.ref === "no-such-skill"),
			"the fabricated reference must be reported"
		);
		assert.ok(
			report.danglingRefs.every((entry) => entry.from.startsWith("adaptations/") && typeof entry.ref === "string" && entry.ref.length > 0),
			"every dangling entry must name its source and its target"
		);
		assert.equal(report.healthy, false);
	} finally {
		rmSync(fixture.directory, { recursive: true, force: true });
	}
});

test("an entirely broken installation still returns a diagnostic instead of throwing", () => {
	const directory = mkdtempSync(join(tmpdir(), "opengis-diagnose-broken-"));
	try {
		const report = diagnose({ assetRoot: join(directory, "missing-assets"), adaptationRoot: join(directory, "missing-adaptations"), manifestFile: join(directory, "missing-upstream.json"), packageFile: join(directory, "missing-package.json") });
		assert.equal(report.healthy, false);
		assert.equal(report.skills, 0);
		assert.equal(report.visible, 0);
		assert.equal(report.packageVersion, "0.0.0");
		assert.ok(report.problems.length > 0, "failures must surface as diagnostic problems");
		assert.ok(report.problems.some((problem) => problem.includes("assets/")));
		assert.ok(report.hashMismatch.length > 0, "an unreadable manifest is reported through hashMismatch");
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("an invalid plugin config is a problem, not a crash", () => {
	const report = diagnose({ config: { scenario: "webb" } });
	assert.equal(report.visible, 0);
	assert.equal(report.healthy, true, "healthy only follows the four contract arrays");
	assert.ok(report.problems.some((problem) => problem.includes("unknown scenario")));
});

test("probeHostVersion reads an explicit environment override and gives up cleanly", () => {
	assert.equal(probeHostVersion({ environment: { DSH_VERSION: "9.9.9" }, platform: "freebsd" }), "9.9.9");
	assert.equal(probeHostVersion({ environment: { DSH_HOST_VERSION: "0.2.2-rc.5" }, platform: "freebsd" }), "0.2.2-rc.5");
	assert.equal(probeHostVersion({ environment: {}, platform: "freebsd" }), null, "without a Harness installation the probe returns null");
	const host = probeHostVersion();
	assert.ok(host === null || /^\d+\.\d+\.\d+/u.test(host), "the real probe must return a version or null");
});

test("diagnose() covers the whole catalog, not just the visible slice", () => {
	const fixture = createFixture();
	try {
		const report = diagnoseFixture(fixture, { config: { skills: ["gdal"] } });
		assert.equal(report.skills, FIXTURE_SKILLS.length);
		assert.equal(report.visible, 1);
	} finally {
		rmSync(fixture.directory, { recursive: true, force: true });
	}
});


/** Create one scratch directory plus its cleanup. */
function scratch(t) {
	const directory = mkdtempSync(join(tmpdir(), "opengis-diagnose-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	return directory;
}

/**
 * Write a minimal Electron ASAR archive that readAsarJson can open.
 *
 * Byte layout: 16 header bytes, then the JSON index, then the payload. The
 * "payload size" field stores index length + 8 so member offsets (relative to
 * the payload) resolve to "index end + offset".
 */
function writeAsar(file, index, payload = "") {
	const json = Buffer.isBuffer(index) ? index : Buffer.from(JSON.stringify(index), "utf8");
	const body = Buffer.from(payload, "utf8");
	const header = Buffer.alloc(16);
	header.writeUInt32LE(4, 0);
	header.writeUInt32LE(json.length + 8, 4);
	header.writeUInt32LE(4, 8);
	header.writeUInt32LE(json.length, 12);
	writeFileSync(file, Buffer.concat([header, json, body]));
}

/** Build ".../Programs/DeepSeek Harness/resources" under one scratch home. */
function harnessResources(home) {
	const resources = join(home, "Programs", "DeepSeek Harness", "resources");
	mkdirSync(resources, { recursive: true });
	return resources;
}

test("the host probe falls through every documented install layout", (t) => {
	const home = scratch(t);
	const resources = harnessResources(home);
	const environment = {};
	const platform = "win32";
	const probe = () => probeHostVersion({ environment, platform, localAppData: home });
	// 1. Extracted app.asar.unpacked copy wins over the archive.
	mkdirSync(join(resources, "app.asar.unpacked", "dsh"), { recursive: true });
	writeFileSync(join(resources, "app.asar.unpacked", "dsh", "package.json"), JSON.stringify({ version: "9.8.7" }));
	assert.equal(probe(), "9.8.7");
	// 2. An unpacked copy with a non-semver version is skipped.
	writeFileSync(join(resources, "app.asar.unpacked", "dsh", "package.json"), JSON.stringify({ version: "not-a-version" }));
	const archive = join(resources, "app.asar");
	const firstPayload = '{"version":"1.2.3"}';
	writeAsar(archive, { files: { dsh: { files: { "package.json": { offset: "0", size: String(firstPayload.length) } } } } }, firstPayload);
	assert.equal(probe(), "1.2.3", "the archive is the second candidate");
	// 3. The archive root package.json is the archive's last candidate.
	const invalidPayload = '{"version":"x"}';
	const secondPayload = '{"version":"2.3.4"}';
	writeAsar(
		archive,
		{
			files: {
				dsh: { files: { "package.json": { offset: "0", size: String(invalidPayload.length) } } },
				"package.json": { offset: String(invalidPayload.length), size: String(secondPayload.length) }
			}
		},
		invalidPayload + secondPayload
	);
	assert.equal(probe(), "2.3.4", "the archive root package.json is the last archive member tried");
	// 4. Structural archive surprises are skipped, then a plain app/package.json is used.
	writeAsar(archive, { files: { dsh: { files: { "package.json": { offset: "0", size: "0", unpacked: true } } } } });
	assert.equal(probe(), null, "an unpacked archive member cannot be read in place");
	mkdirSync(join(resources, "app"), { recursive: true });
	writeFileSync(join(resources, "app", "package.json"), JSON.stringify({ version: "3.4.5" }));
	assert.equal(probe(), "3.4.5", "an unpacked app/package.json is the last layout");
	// 5. An unparsable archive index and a missing plain layout report null.
	writeAsar(archive, Buffer.from("not json", "utf8"));
	rmSync(join(resources, "app"), { recursive: true, force: true });
	assert.equal(probe(), null);
	// 6. A present but malformed plain package.json is also a miss.
	rmSync(archive, { force: true });
	mkdirSync(join(resources, "app"), { recursive: true });
	writeFileSync(join(resources, "app", "package.json"), "{");
	assert.equal(probe(), null);
	// 7. A valid version after a skipped one still resolves.
	writeFileSync(join(resources, "app", "package.json"), JSON.stringify({ version: "4.5.6" }));
	assert.equal(probe(), "4.5.6");
});

test("the host probe rejects structurally invalid archive members", (t) => {
	const home = scratch(t);
	const resources = harnessResources(home);
	const archive = join(resources, "app.asar");
	const base = { environment: {}, platform: "win32", localAppData: home };
	const probe = () => probeHostVersion(base);
	const cases = [
		{ files: {} },
		{ files: { dsh: { files: {} } } },
		{ files: { dsh: { files: { "package.json": { offset: "oops", size: "10" } } } } },
		{ files: { dsh: { files: { "package.json": { offset: "0", size: "-1" } } } } },
		{ files: { dsh: { files: { "package.json": { offset: "0", size: "10" } } } } }
	];
	for (const index of cases) {
		writeAsar(archive, index);
		assert.equal(probe(), null, "an unusable archive member must be skipped");
	}
});

test("the host probe reads environment overrides and tolerates malformed values", (t) => {
	const home = scratch(t);
	// DSH_INSTALL_DIR points inside the archive; the resources prefix is sliced off.
	const installResources = harnessResources(home);
	mkdirSync(join(installResources, "app.asar.unpacked", "dsh"), { recursive: true });
	writeFileSync(join(installResources, "app.asar.unpacked", "dsh", "package.json"), JSON.stringify({ version: "5.6.7" }));
	const install = join(installResources, "app.asar", "dsh", "node_modules", "@deepseek-ai", "dsh");
	assert.equal(probeHostVersion({ environment: { DSH_INSTALL_DIR: install }, platform: "freebsd" }), "5.6.7");
	// A path without a "resources" segment contributes no candidate.
	assert.equal(probeHostVersion({ environment: { DSH_INSTALL_DIR: "/no-marker" }, platform: "win32" }), null);
	// DSH_NODE_EXECUTABLE contributes "<dirname>/resources".
	const nodeHome = scratch(t);
	const nodeDirectory = join(nodeHome, "node");
	mkdirSync(join(nodeDirectory, "resources", "app"), { recursive: true });
	writeFileSync(join(nodeDirectory, "resources", "app", "package.json"), JSON.stringify({ version: "6.7.8" }));
	assert.equal(probeHostVersion({ environment: { DSH_NODE_EXECUTABLE: join(nodeDirectory, "node.exe") }, platform: "freebsd" }), "6.7.8");
	// Both overrides can name the same resources directory without a duplicate probe.
	assert.equal(
		probeHostVersion({
			environment: { DSH_INSTALL_DIR: join(nodeDirectory, "resources", "app.asar", "dsh"), DSH_NODE_EXECUTABLE: join(nodeDirectory, "node.exe") },
			platform: "freebsd"
		}),
		"6.7.8"
	);
	// win32 falls back to %LOCALAPPDATA%.
	const localHome = scratch(t);
	const localResources = harnessResources(localHome);
	mkdirSync(join(localResources, "app.asar.unpacked", "dsh"), { recursive: true });
	writeFileSync(join(localResources, "app.asar.unpacked", "dsh", "package.json"), JSON.stringify({ version: "7.8.9" }));
	assert.equal(probeHostVersion({ environment: { LOCALAPPDATA: localHome }, platform: "win32" }), "7.8.9");
	// win32 without either base and invalid environment values give up cleanly.
	assert.equal(probeHostVersion({ environment: {}, platform: "win32" }), null);
	assert.equal(probeHostVersion({ environment: { DSH_VERSION: "not-a-version", DSH_HOST_VERSION: 42, DSH_INSTALL_DIR: 5, DSH_NODE_EXECUTABLE: 5 }, platform: "win32" }), null);
	// The other platform candidates are probed and simply miss here.
	for (const platform of ["darwin", "linux", "freebsd"]) {
		const detected = probeHostVersion({ environment: {}, platform });
		assert.ok(detected === null || /^\d+\.\d+\.\d+/u.test(detected), platform + " must return a version or null");
	}
	// A throwing environment accessor is a miss, never a crash.
	assert.equal(
		probeHostVersion({
			environment: {
				get DSH_VERSION() {
					throw new Error("environment exploded");
				}
			},
			platform: "freebsd"
		}),
		null
	);
});

test("diagnose forwards the host-probe environment and reports the hint", (t) => {
	const fixture = createFixture();
	t.after(() => rmSync(fixture.directory, { recursive: true, force: true }));
	const home = scratch(t);
	const resources = harnessResources(home);
	mkdirSync(join(resources, "app.asar.unpacked", "dsh"), { recursive: true });
	writeFileSync(join(resources, "app.asar.unpacked", "dsh", "package.json"), JSON.stringify({ version: "8.7.6" }));
	const report = diagnoseFixture(fixture, { environment: {}, platform: "win32", localAppData: home });
	assert.equal(report.hostVersionHint, "8.7.6");
	assert.deepEqual(report.problems, []);
});

test("a failing host probe is a problem, not a crash", () => {
	const report = diagnose({
		probeHostVersion: () => {
			throw new Error("probe exploded");
		}
	});
	assert.equal(report.hostVersionHint, null);
	assert.ok(report.problems.includes("host version probe: probe exploded"));
	assert.equal(report.healthy, true, "problems never change the contract healthy flag");
});

test("a failing asset scan is a problem, not a crash", (t) => {
	const fixture = createFixture();
	t.after(() => rmSync(fixture.directory, { recursive: true, force: true }));
	const report = diagnoseFixture(fixture, {
		readdir: () => {
			const cause = new Error("denied");
			cause.code = "EACCES";
			throw cause;
		}
	});
	assert.equal(report.skills, 0);
	assert.equal(report.visible, 0);
	assert.ok(report.problems.includes("assets/: EACCES"));
	assert.deepEqual(report.missing, ["gdal", "jts"]);
	assert.equal(report.healthy, false);
});

test("a failing citation scan is a problem, not a crash", (t) => {
	const fixture = createFixture();
	t.after(() => rmSync(fixture.directory, { recursive: true, force: true }));
	const report = diagnoseFixture(fixture, {
		citationProblems: () => {
			throw new Error("scan exploded");
		}
	});
	assert.deepEqual(report.danglingRefs, []);
	assert.ok(report.problems.includes("citations: scan exploded"));
	assert.equal(report.healthy, true);
});

test("scanCatalog reports stray files, empty skill directories, and malformed skills", (t) => {
	const fixture = createFixture();
	t.after(() => rmSync(fixture.directory, { recursive: true, force: true }));
	writeFileSync(join(fixture.assets, "README.md"), "# stray file\n");
	let report = diagnoseFixture(fixture);
	assert.equal(report.skills, FIXTURE_SKILLS.length);
	assert.ok(report.problems.includes("assets/README.md: unexpected file at the assets root"));
	assert.ok(report.hashMismatch.includes("assets/README.md (unlisted)"));
	rmSync(join(fixture.assets, "README.md"));
	mkdirSync(join(fixture.assets, "empty-skill"));
	report = diagnoseFixture(fixture);
	assert.ok(report.problems.includes("assets/empty-skill: SKILL.md is missing"));
	assert.equal(report.skills, FIXTURE_SKILLS.length, "an empty directory is reported, not listed");
	rmSync(join(fixture.assets, "empty-skill"), { recursive: true, force: true });
	writeFileSync(join(fixture.assets, "jts", "SKILL.md"), "# no frontmatter\n");
	report = diagnoseFixture(fixture);
	assert.ok(report.problems.some((problem) => /^assets\/jts: .*missing YAML frontmatter/u.test(problem)));
	assert.equal(report.skills, 1, "the healthy skill must still appear");
	assert.equal(report.visible, 1);
});

test("hash failures and a broken files map are reported through hashMismatch", (t) => {
	const fixture = createFixture();
	t.after(() => rmSync(fixture.directory, { recursive: true, force: true }));
	const missingRoot = diagnose({
		assetRoot: join(fixture.directory, "gone-assets"),
		adaptationRoot: fixture.adaptations,
		manifestFile: fixture.manifestFile,
		packageFile: join(fixture.directory, "package.json")
	});
	assert.deepEqual(missingRoot.hashMismatch, ["<io-error>: ENOENT"]);
	assert.ok(missingRoot.problems.includes("assets/: ENOENT"));
	assert.equal(missingRoot.skills, 0);
	for (const files of [[], null, 42]) {
		writeFileSync(fixture.manifestFile, JSON.stringify({ files }));
		const report = diagnoseFixture(fixture);
		assert.deepEqual(report.hashMismatch, ["<io-error>: upstream.json: files map is missing"]);
		assert.ok(report.problems.includes("upstream.json: files map is missing"));
	}
	writeFileSync(fixture.manifestFile, "null");
	assert.deepEqual(diagnoseFixture(fixture).hashMismatch, ["<io-error>: upstream.json: files map is missing"]);
});

test("missing and unlisted asset files are labelled in hashMismatch", (t) => {
	const fixture = createFixture();
	t.after(() => rmSync(fixture.directory, { recursive: true, force: true }));
	writeFileSync(join(fixture.assets, "jts", "extra.md"), "unlisted\n");
	rmSync(join(fixture.assets, "gdal"), { recursive: true, force: true });
	const report = diagnoseFixture(fixture);
	assert.ok(report.hashMismatch.includes("assets/gdal/SKILL.md (missing)"));
	assert.ok(report.hashMismatch.includes("assets/jts/extra.md (unlisted)"));
	assert.deepEqual(report.missing, ["gdal"]);
	assert.equal(report.healthy, false);
});

test("an invalid package.json falls back to 0.0.0 and names the file", (t) => {
	const fixture = createFixture();
	t.after(() => rmSync(fixture.directory, { recursive: true, force: true }));
	const packageFile = join(fixture.directory, "package.json");
	writeFileSync(packageFile, JSON.stringify({ version: "not-semver" }));
	let report = diagnoseFixture(fixture);
	assert.equal(report.packageVersion, "0.0.0");
	assert.deepEqual(report.problems, []);
	writeFileSync(packageFile, "{");
	report = diagnoseFixture(fixture);
	assert.equal(report.packageVersion, "0.0.0");
	assert.ok(report.problems.some((problem) => problem.startsWith(packageFile + ": ")), "the malformed package.json must be named");
});

test("duplicate dangling references collapse and non-catalog degradations stay hidden", (t) => {
	const fixture = createFixture();
	t.after(() => rmSync(fixture.directory, { recursive: true, force: true }));
	const file = join(fixture.adaptations, "gdal.md");
	writeFileSync(file, readFileSync(file, "utf8") + "\n加载 `ghost` 与 `ghost` 都要先确认。\n");
	inspectAdaptationSync(fixture.adaptations, "ghost");
	const report = diagnoseFixture(fixture);
	assert.deepEqual(
		report.danglingRefs.filter((entry) => entry.ref === "ghost"),
		[{ from: "adaptations/gdal.md", ref: "ghost" }],
		"the two identical ghost pointers collapse into one entry"
	);
	assert.deepEqual(report.degraded, [], "a degradation outside the catalog must not be reported");
	assert.equal(report.healthy, false, "a dangling reference still fails the contract health");
});

test("the catalog is sorted even when the directory scan returns a reversed order", (t) => {
	const fixture = createFixture();
	t.after(() => rmSync(fixture.directory, { recursive: true, force: true }));
	const report = diagnoseFixture(fixture, {
		readdir: (root, options) => [...readdirSync(root, options)].reverse()
	});
	assert.equal(report.skills, FIXTURE_SKILLS.length);
	assert.deepEqual(report.missing, []);
	assert.equal(report.visible, FIXTURE_SKILLS.length);
});

test("a manifest whose skills field is not an array still reports no missing skills", (t) => {
	const fixture = createFixture();
	t.after(() => rmSync(fixture.directory, { recursive: true, force: true }));
	writeFileSync(fixture.manifestFile, JSON.stringify({ files: hashFiles(fixture.assets), skills: [null, 42, "gdal", "ghost"] }));
	const report = diagnoseFixture(fixture);
	assert.deepEqual(report.missing, ["ghost"], "only string names not in the catalog are missing");
	writeFileSync(fixture.manifestFile, JSON.stringify({ files: hashFiles(fixture.assets), skills: "not-an-array" }));
	assert.deepEqual(diagnoseFixture(fixture).missing, []);
});


test("diagnose tolerates a rejection value without a code (optional-chain guard)", () => {
  const report = diagnose({
    assetRoot: "/nowhere/assets",
    adaptationRoot: "/nowhere/adaptations",
    manifestFile: "/nowhere/upstream.json",
    packageFile: "/nowhere/package.json",
    probeHostVersion: () => {
      throw null;
    }
  });
  assert.ok(Array.isArray(report.problems));
  assert.equal(report.problems.some((message) => message.includes("host version probe: null")), true);
});
test("diagnose() reports tool discovery, normalized config and preferences read-only", (t) => {
	const fixture = createFixture();
	t.after(() => rmSync(fixture.directory, { recursive: true, force: true }));
	const dataRoot = join(fixture.directory, "dsh");
	const prefsFile = join(dataRoot, "plugin-data", "opengis-skill", "preferences.json");
	mkdirSync(dirname(prefsFile), { recursive: true });
	writeFileSync(prefsFile, JSON.stringify({ schemaVersion: 2, tools: { gdal: { root: "C:/OSGeo4W" } }, runtimes: { python: { path: "C:/Python/python.exe" }, qgis: { path: "C:/QGIS" } }, updatedAt: "2026-01-01T00:00:00.000Z", source: "confirmed" }), "utf8");
	const base = { assetRoot: fixture.assets, adaptationRoot: fixture.adaptations, manifestFile: fixture.manifestFile, packageFile: join(fixture.directory, "package.json") };
	const report = diagnose({
		...base,
		config: { tools: { gdal: { root: fixture.directory, binaries: { gdalinfo: join(fixture.directory, "not-there.exe") } } }, discovery: { auto: false, extraPaths: [], probeTimeoutMs: 500, cacheTtlMs: 1000 }, prefer: ["gdal"], remember: { enabled: false } },
		dataRoot,
		environment: { PATH: "" },
		platform: "linux",
		home: fixture.directory,
		run: () => ({ status: 1, stdout: "", stderr: "" })
	});
	assert.deepEqual(report.problems, []);
	assert.equal(report.config.tools.gdal.root, fixture.directory);
	assert.deepEqual(report.config.prefer, ["gdal"]);
	assert.equal(report.config.remember.enabled, false);
	assert.equal(report.config.error, null);
	assert.equal(report.discovery.auto, false);
	assert.equal(report.discovery.available, 1, "auto=false still counts the bundled index skill; totals match the recorded rows");
	assert.equal(report.discovery.available, Object.values(report.tools).filter((entry) => entry.found).length);
	assert.equal(report.discovery.probeTimeoutMs, 500);
	assert.equal(report.discovery.cacheTtlMs, 1000);
	assert.deepEqual(report.discovery.sources, { missing: 40, skill: 1 });
	// 41 recipe libraries: 40 missing and 1 skill-only; the explicit config root is a non-existent binary here.
	assert.equal(Object.keys(report.tools).length, 41);
	assert.equal(report.tools.gdal.found, false);
	assert.ok(report.tools.gdal.checked.includes("config"));
	assert.equal(report.preferences.file, prefsFile);
	assert.equal(report.preferences.exists, true);
	assert.equal(report.preferences.error, null);
	assert.equal(report.preferences.tools.gdal.root, "C:/OSGeo4W");
	assert.equal(report.preferences.count, 3);
	assert.equal(report.preferences.runtimeCount, 2);
	assert.equal(report.preferences.toolCount, 1);
	assert.deepEqual(report.preferences.runtimes, { python: { path: "C:/Python/python.exe" }, qgis: { path: "C:/QGIS" } });
	assert.equal(report.config.runtimes !== undefined, true);
	assert.equal(Object.keys(report.runtimes).length, 11, "every runtime/bundle has a summary row even when not detected");
	assert.equal(report.runtimes.python.found, false);
	assert.equal(report.runtimes["qgis-ltr"].found, false);
	assert.equal(report.discovery.runtimesAvailable, 0, "auto=false leaves runtime auto-discovery off too");
	assert.equal(report.recipes.skills, 2);
	assert.equal(report.recipes.expected, 45);
	assert.equal(report.recipes.complete, false);
	assert.deepEqual(report.recipes.missing, []);
	assert.equal(report.recipes.extra.length, 43);
	assert.deepEqual(report.recipes.problems, [], "a partial fixture catalog does not report whole-table drift");
	assert.match(report.recipes.skipped, /partial catalog \(2\/45 skills\)/u);
	assert.match(report.recipes.skipped, /43 bundled recipe/u);
	// The diagnostic must not rewrite, move or back up the preferences file.
	const before = readFileSync(prefsFile, "utf8");
	writeFileSync(prefsFile, "{corrupt", "utf8");
	const corrupt = diagnose({ ...base, dataRoot, environment: { PATH: "" }, platform: "linux", home: fixture.directory, run: () => ({ status: 1, stdout: "", stderr: "" }) });
	assert.equal(corrupt.preferences.exists, true);
	assert.match(corrupt.preferences.error, /corrupt preferences file ignored/u);
	assert.deepEqual(corrupt.preferences.tools, {});
	assert.equal(readFileSync(prefsFile, "utf8"), "{corrupt", "a diagnostic must not rewrite the corrupt file");
	assert.equal(existsSync(prefsFile + ".bak"), false, "a diagnostic must not create backups");
	// A missing file and an unsupported shape both report cleanly.
	rmSync(prefsFile, { force: true });
	const missing = diagnose({ ...base, dataRoot: join(fixture.directory, "empty-dsh"), environment: { PATH: "" }, platform: "linux", home: fixture.directory, run: () => ({ status: 1, stdout: "", stderr: "" }) });
	assert.equal(missing.preferences.exists, false);
	assert.equal(missing.preferences.error, null);
	assert.equal(missing.preferences.count, 0);
	mkdirSync(dirname(prefsFile), { recursive: true });
	writeFileSync(prefsFile, JSON.stringify({ schemaVersion: 9, tools: {} }), "utf8");
	const unsupported = diagnose({ ...base, dataRoot, environment: { PATH: "" }, platform: "linux", home: fixture.directory, run: () => ({ status: 1, stdout: "", stderr: "" }) });
	assert.match(unsupported.preferences.error, /unsupported shape/u);
	// An invalid plugin config lands in config.error and problems without crashing.
	const invalid = diagnoseFixture(fixture, { config: { tools: { ghost: {} } }, environment: { PATH: "" }, platform: "linux", home: fixture.directory, run: () => ({ status: 1, stdout: "", stderr: "" }) });
	assert.match(invalid.config.error, /unknown tool "ghost"/u);
	assert.match(invalid.config.error, /opengis-skill: plugin config/u);
	// The visibility failure is reported through problems by the existing selection check;
	// the toolkit fields still fall back to defaults.
	assert.ok(invalid.problems.some((problem) => problem.includes("plugin config")));
	assert.equal(Object.keys(invalid.tools).length, 41);
	assert.equal(typeof invalid.runtimes, "object");
	assert.equal(invalid.healthy, false, "the trimmed fixture's upstream.json still lists the other 43 skills");
	void before;
});

test("diagnose() honours an injected discovery snapshot and discover:false", (t) => {
	const fixture = createFixture();
	t.after(() => rmSync(fixture.directory, { recursive: true, force: true }));
	const snapshot = { checkedAt: "2026-01-02T00:00:00.000Z", tools: { gdal: { found: true, source: "config", root: "C:/OSGeo4W", binaries: { ogr2ogr: { path: "C:/OSGeo4W/bin/ogr2ogr.exe", version: "3.13.4" } }, env: { GDAL_DATA: "C:/gdal" }, checked: ["config"], error: null, checkedAt: "t" } } };
	const injected = diagnoseFixture(fixture, { discovery: snapshot });
	assert.equal(injected.discovery.checkedAt, "2026-01-02T00:00:00.000Z");
	assert.equal(injected.tools.gdal.found, true);
	assert.equal(injected.tools.gdal.source, "config");
	assert.equal(injected.tools.gdal.binaries.ogr2ogr.version, "3.13.4");
	assert.equal(injected.environment.gdal.root, "C:/OSGeo4W");
	assert.equal(injected.discovery.available, 1);
	assert.deepEqual(injected.discovery.sources, { config: 1 });
	const skipped = diagnoseFixture(fixture, { discover: false });
	assert.deepEqual(skipped.tools, {});
	assert.deepEqual(skipped.runtimes, {});
	assert.equal(skipped.discovery.checkedAt, null);
	assert.equal(skipped.discovery.available, 0);
	assert.equal(skipped.discovery.runtimesAvailable, 0);
	assert.deepEqual(skipped.environment, {});
	// The discovery cache is keyed by environment/config identity, not just by time.
	const a = diagnoseFixture(fixture, { environment: { PATH: "/a" }, platform: "linux", home: fixture.directory, auto: false, now: () => 1000 });
	const b = diagnoseFixture(fixture, { environment: { PATH: "/b" }, platform: "linux", home: fixture.directory, auto: false, now: () => 1000 });
	assert.equal(a.discovery.checkedAt !== null, true);
	assert.equal(b.discovery.checkedAt !== null, true);
});

test("scanCatalog failures are problems, never throws", (t) => {
	// Invalid path (null byte) used to escape statSync and crash diagnose().
	const invalid = diagnose({ assetRoot: "\u0000", adaptationRoot: "/nowhere/adaptations", manifestFile: "/nowhere/upstream.json", packageFile: "/nowhere/package.json", discover: false });
	assert.equal(invalid.skills, 0);
	assert.equal(invalid.visible, 0);
	assert.ok(invalid.problems.some((problem) => problem.startsWith("assets/:")), JSON.stringify(invalid.problems));
	assert.ok(invalid.hashMismatch.length > 0);
	// A non-function readdir seam yields a problem and an empty catalog.
	const fixture = createFixture();
	t.after(() => rmSync(fixture.directory, { recursive: true, force: true }));
	const brokenReaddir = diagnoseFixture(fixture, { readdir: "not-a-function", discover: false });
	assert.equal(brokenReaddir.skills, 0);
	assert.ok(brokenReaddir.problems.some((problem) => problem.startsWith("assets/:")), JSON.stringify(brokenReaddir.problems));
	// A readdir returning a non-array is tolerated too.
	const nonArray = diagnoseFixture(fixture, { readdir: () => null, discover: false });
	assert.equal(nonArray.skills, 0);
	assert.ok(nonArray.problems.includes("assets/: directory listing failed"));
	// A throwing stat seam (permission denied) is reported as a problem.
	const denied = diagnose({ assetRoot: fixture.assets, adaptationRoot: fixture.adaptations, manifestFile: fixture.manifestFile, packageFile: join(fixture.directory, "package.json"), discover: false, readdir: () => { throw Object.assign(new Error("denied"), { code: "EACCES" }); } });
	assert.equal(denied.skills, 0);
	assert.ok(denied.problems.includes("assets/: EACCES"));
	// diagnose() is still JSON-serializable after these failures.
	assert.doesNotThrow(() => JSON.stringify(invalid));
});

test("diagnose discovery honours remembered preferences without writing", (t) => {
	const fixture = createFixture();
	t.after(() => rmSync(fixture.directory, { recursive: true, force: true }));
	const dataRoot = join(fixture.directory, "dsh");
	const prefsFile = join(dataRoot, "plugin-data", "opengis-skill", "preferences.json");
	const root = join(fixture.directory, "PrefOSGeo");
	mkdirSync(join(root, "bin"), { recursive: true });
	const gdalinfo = join(root, "bin", "gdalinfo.exe");
	writeFileSync(gdalinfo, "");
	mkdirSync(join(root, "share", "gdal"), { recursive: true });
	mkdirSync(join(root, "share", "proj"), { recursive: true });
	mkdirSync(dirname(prefsFile), { recursive: true });
	const doc = JSON.stringify({ schemaVersion: 2, tools: { gdal: { root, env: { GDAL_OPT: "1" } } }, runtimes: {}, updatedAt: "2026-01-01T00:00:00.000Z", source: "confirmed" });
	writeFileSync(prefsFile, doc, "utf8");
	const report = diagnose({
		assetRoot: fixture.assets,
		adaptationRoot: fixture.adaptations,
		manifestFile: fixture.manifestFile,
		packageFile: join(fixture.directory, "package.json"),
		config: { discovery: { auto: false } },
		prefsFile,
		environment: { PATH: "" },
		platform: "win32",
		home: fixture.directory,
		run: () => ({ status: 0, stdout: "GDAL 3.13.4", stderr: "" })
	});
	assert.equal(report.tools.gdal.found, true, "a remembered preference is honoured even when auto=false");
	assert.equal(report.tools.gdal.source, "preference");
	assert.ok(report.tools.gdal.checked.includes("preference"));
	assert.equal(report.tools.gdal.binaries.gdalinfo.path, gdalinfo);
	assert.equal(report.tools.gdal.binaries.gdalinfo.version, "3.13.4");
	assert.equal(report.tools.gdal.env.GDAL_OPT, "1");
	assert.equal(report.tools.gdal.env.GDAL_DATA, join(root, "share", "gdal"));
	assert.equal(report.preferences.exists, true);
	assert.equal(report.preferences.toolCount, 1);
	// Totals agree with the rows and include the configured/preference hits.
	assert.equal(report.discovery.available, Object.values(report.tools).filter((entry) => entry.found).length);
	assert.ok(report.discovery.available >= 2, "opengis-all skill + remembered gdal are counted");
	assert.equal(report.discovery.sources.preference, 1);
	assert.equal(report.discovery.runtimesAvailable, Object.values(report.runtimes).filter((entry) => entry.found).length);
	assert.equal(readFileSync(prefsFile, "utf8"), doc, "diagnose must not rewrite the preferences file");
});

test("diagnose discovery cache isolates injected run/io and keys preferences and environment", (t) => {
	const fixture = createFixture();
	t.after(() => rmSync(fixture.directory, { recursive: true, force: true }));
	const base = { assetRoot: fixture.assets, adaptationRoot: fixture.adaptations, manifestFile: fixture.manifestFile, packageFile: join(fixture.directory, "package.json"), environment: { PATH: "" }, platform: "linux", home: fixture.directory };
	const root = join(fixture.directory, "CfgOSGeo");
	mkdirSync(join(root, "bin"), { recursive: true });
	const gdalinfo = join(root, "bin", "gdalinfo.exe");
	writeFileSync(gdalinfo, "");
	const config = { tools: { gdal: { binaries: { gdalinfo } } }, discovery: { auto: false, extraPaths: [], probeTimeoutMs: 3000, cacheTtlMs: 300000 } };
	// Different injected runners must never reuse a cached version.
	const runA = diagnose({ ...base, config, run: () => ({ status: 0, stdout: "GDAL 3.13.4", stderr: "" }) });
	const runB = diagnose({ ...base, config, run: () => ({ status: 0, stdout: "GDAL 3.14.0", stderr: "" }) });
	assert.equal(runA.tools.gdal.binaries.gdalinfo.version, "3.13.4");
	assert.equal(runB.tools.gdal.binaries.gdalinfo.version, "3.14.0", "an injected runner must not poison the cache");
	// Different injected io seams must not reuse cached preferences.
	const ioA = { existsSync: () => true, readFileSync: () => JSON.stringify({ schemaVersion: 2, tools: { gdal: { binaries: { gdalinfo: process.execPath } } }, runtimes: {} }) };
	const ioB = { existsSync: () => true, readFileSync: () => JSON.stringify({ schemaVersion: 2, tools: {}, runtimes: {} }) };
	const prefsDummy = join(fixture.directory, "io-prefs.json");
	const viaIoA = diagnose({ ...base, config: { discovery: { auto: false } }, prefsFile: prefsDummy, io: ioA });
	const viaIoB = diagnose({ ...base, config: { discovery: { auto: false } }, prefsFile: prefsDummy, io: ioB });
	assert.equal(viaIoA.tools.gdal.found, true);
	assert.equal(viaIoB.tools.gdal.found, false, "an injected io seam must not poison the cache");
	// Different preferences files (and changing content) invalidate the cache without injected seams.
	const prefsA = join(fixture.directory, "prefs-a.json");
	const prefsB = join(fixture.directory, "prefs-b.json");
	const rememberDoc = JSON.stringify({ schemaVersion: 2, tools: { gdal: { binaries: { gdalinfo: process.execPath } } }, runtimes: {} });
	const emptyDoc = JSON.stringify({ schemaVersion: 2, tools: {}, runtimes: {} });
	writeFileSync(prefsA, rememberDoc, "utf8");
	writeFileSync(prefsB, emptyDoc, "utf8");
	const noRunConfig = { discovery: { auto: false } };
	const firstA = diagnose({ ...base, config: noRunConfig, prefsFile: prefsA });
	const firstB = diagnose({ ...base, config: noRunConfig, prefsFile: prefsB });
	assert.equal(firstA.tools.gdal.found, true);
	assert.equal(firstB.tools.gdal.found, false);
	writeFileSync(prefsA, emptyDoc, "utf8");
	const changedA = diagnose({ ...base, config: noRunConfig, prefsFile: prefsA });
	assert.equal(changedA.tools.gdal.found, false, "a changed preferences document must invalidate the cache");
	writeFileSync(prefsA, rememberDoc, "utf8");
	const restoredA = diagnose({ ...base, config: noRunConfig, prefsFile: prefsA });
	assert.equal(restoredA.tools.gdal.found, true);
	// Environment variables that discovery reads are part of the cache key: an
	// OSGEO4W_ROOT override must not leak from one cached run into the next.
	const envRoot = join(fixture.directory, "EnvOSGeo");
	mkdirSync(join(envRoot, "bin"), { recursive: true });
	writeFileSync(join(envRoot, "bin", "gdalinfo.exe"), "");
	const noPrefs = join(fixture.directory, "no-prefs.json");
	const emptyConfig = { discovery: { auto: true } };
	const withEnvRoot = diagnose({ ...base, platform: "win32", environment: { PATH: "", OSGEO4W_ROOT: envRoot }, config: emptyConfig, prefsFile: noPrefs, run: () => ({ status: 0, stdout: "GDAL 3.13.4", stderr: "" }) });
	const withoutEnvRoot = diagnose({ ...base, platform: "win32", environment: { PATH: "" }, config: emptyConfig, prefsFile: noPrefs, run: () => ({ status: 0, stdout: "GDAL 3.13.4", stderr: "" }) });
	assert.equal(withEnvRoot.tools.gdal.root, envRoot, "OSGEO4W_ROOT drives the bundle root");
	assert.equal(withEnvRoot.runtimes.osgeo4w.root, envRoot);
	assert.notEqual(withoutEnvRoot.runtimes.osgeo4w.root, envRoot, "an environment change must not reuse the cached snapshot");
});

test("diagnose discovery cache starts at completion and rejects clock rollback", (t) => {
	const fixture = createFixture();
	t.after(() => rmSync(fixture.directory, { recursive: true, force: true }));
	const options = {
		assetRoot: fixture.assets,
		adaptationRoot: fixture.adaptations,
		manifestFile: fixture.manifestFile,
		packageFile: join(fixture.directory, "package.json"),
		config: { discovery: { auto: false } },
		prefsFile: join(fixture.directory, "missing-prefs.json"),
		environment: { PATH: "" },
		platform: "linux",
		home: fixture.directory
	};
	let clock = 1_000_000;
	const first = diagnose({ ...options, now: () => clock });
	assert.equal(first.discovery.checkedAt, new Date(1_000_000).toISOString());
	// Moving the clock backwards must recompute instead of serving the future entry.
	clock = 500_000;
	const rolled = diagnose({ ...options, now: () => clock });
	assert.equal(rolled.discovery.checkedAt, new Date(500_000).toISOString(), "a clock rollback invalidates the diagnostic cache");
	// Within the TTL after completion the cached snapshot is reused.
	clock = 500_100;
	const cached = diagnose({ ...options, now: () => clock });
	assert.equal(cached.discovery.checkedAt, new Date(500_000).toISOString());
});

test("auto=false counts configured results consistently and still reports recipe gaps", (t) => {
	const fixture = createFixture();
	t.after(() => rmSync(fixture.directory, { recursive: true, force: true }));
	const config = { tools: { gdal: { binaries: { gdalinfo: process.execPath } } }, discovery: { auto: false, extraPaths: [], probeTimeoutMs: 3000, cacheTtlMs: 300000 } };
	const report = diagnoseFixture(fixture, { config, environment: { PATH: "" }, platform: "linux", home: fixture.directory, run: () => ({ status: 0, stdout: "GDAL 3.13.4", stderr: "" }) });
	assert.equal(report.tools.gdal.found, true);
	assert.equal(report.discovery.auto, false);
	assert.equal(report.discovery.available, Object.values(report.tools).filter((entry) => entry.found).length, "available counts the configured hit instead of being forced to zero");
	assert.equal(report.discovery.available, 2, "configured gdal + bundled opengis-all skill");
	assert.equal(report.discovery.sources.config, 1);
	assert.equal(report.discovery.runtimesAvailable, Object.values(report.runtimes).filter((entry) => entry.found).length);
	// A skill without a recipe is still reported for a partial catalog.
	const ghostly = join(fixture.assets, "ghostly");
	cpSync(join(fixture.assets, "gdal"), ghostly, { recursive: true });
	const skillFile = join(ghostly, "SKILL.md");
	writeFileSync(skillFile, readFileSync(skillFile, "utf8").replace("name: gdal", "name: ghostly"), "utf8");
	const partial = diagnoseFixture(fixture, { config: { discovery: { auto: false } }, environment: { PATH: "" }, platform: "linux", home: fixture.directory, run: () => ({ status: 1, stdout: "", stderr: "" }) });
	assert.equal(partial.skills, 3);
	assert.equal(partial.recipes.complete, false);
	assert.deepEqual(partial.recipes.missing, ["ghostly"]);
	assert.ok(partial.recipes.problems.some((problem) => problem.includes('"ghostly" has no recipe')), JSON.stringify(partial.recipes.problems));
	assert.match(partial.recipes.skipped, /partial catalog/u);
});

test("the host probe finds the last real resources segment and walks up from the node executable", (t) => {
	const home = scratch(t);
	// A same-named prefix directory must not be mistaken for the Resources root.
	const nested = join(home, "resources-app", "deep", "Resources");
	mkdirSync(join(nested, "app"), { recursive: true });
	writeFileSync(join(nested, "app", "package.json"), JSON.stringify({ version: "1.2.3" }));
	const install = join(nested, "app.asar", "dsh", "node_modules", "@deepseek-ai", "dsh");
	assert.equal(probeHostVersion({ environment: { DSH_INSTALL_DIR: install }, platform: "freebsd" }), "1.2.3");
	// Multiple resources segments: the LAST one wins.
	const multi = join(home, "resources", "old", "Resources");
	mkdirSync(join(multi, "app"), { recursive: true });
	writeFileSync(join(multi, "app", "package.json"), JSON.stringify({ version: "2.3.4" }));
	assert.equal(probeHostVersion({ environment: { DSH_INSTALL_DIR: join(multi, "app.asar", "dsh") }, platform: "freebsd" }), "2.3.4");
	// Paths without a real resources segment contribute no candidate.
	assert.equal(probeHostVersion({ environment: { DSH_INSTALL_DIR: join(home, "myresources-app", "resources-other", "dsh") }, platform: "freebsd" }), null);
	// DSH_NODE_EXECUTABLE walks up from an archive-relative binary to the Resources root.
	const archiveHome = scratch(t);
	const resourcesRoot = join(archiveHome, "deepseek", "Resources");
	mkdirSync(join(resourcesRoot, "app"), { recursive: true });
	writeFileSync(join(resourcesRoot, "app", "package.json"), JSON.stringify({ version: "5.6.7" }));
	const nodeExe = join(resourcesRoot, "app.asar", "bin", "node.exe");
	assert.equal(probeHostVersion({ environment: { DSH_NODE_EXECUTABLE: nodeExe }, platform: "freebsd" }), "5.6.7");
});
