import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { listAdaptations, COMMON_HEADING, SKILL_HEADING } from "../lib/adaptations.js";
import { hashFiles, listFiles, readSkillCatalog } from "../lib/catalog.js";
import { normalizeConfig } from "../lib/config.js";
import { apply, createProvider, inject, name } from "../lib/index.js";
import { findMarkdownLinkProblems } from "../lib/markdown-links.js";
import { isSkillName, parseSkillFile } from "../lib/skill-file.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const assetsRoot = join(root, "assets");

/** Register the provider against a minimal host context and return it. */
function loadProvider(config) {
	let created;
	const host = {
		skills: {
			registerProvider(create) {
				created = create;
				return () => {};
			}
		}
	};
	apply(host, config);
	assert.ok(created !== undefined, "apply must register a skill provider");
	return created({ signal: new AbortController().signal, invalidate() {} });
}

/** Read and parse one asset SKILL.md through the shared parser. */
function readParsed(candidate) {
	return parseSkillFile(readFileSync(candidate.locator, "utf8"), candidate.locator);
}

test("exposes the stable plugin identity", () => {
	assert.equal(name, "opengis-skill");
	assert.deepEqual([...inject], ["skills"]);
});

test("catalog lists every bundled GIS skill with unique kebab-case names", async () => {
	const provider = loadProvider();
	const candidates = await provider.list({ signal: new AbortController().signal });
	const directories = readdirSync(assetsRoot, { withFileTypes: true })
		.filter((entry) => entry.isDirectory())
		.map((entry) => entry.name)
		.sort();
	assert.deepEqual(candidates.map((candidate) => candidate.name), directories);
	const names = candidates.map((candidate) => candidate.name);
	assert.equal(new Set(names).size, names.length, "catalog names must be unique");
	for (const candidate of candidates) {
		assert.ok(isSkillName(candidate.name), candidate.name + " must be kebab-case");
		assert.equal(candidate.description, readParsed(candidate).description);
		assert.deepEqual(candidate.invocation, { modelInvocable: true, userInvocable: true });
		assert.equal(candidate.provider, "opengis");
		assert.equal(candidate.source, "opengis");
		assert.equal(candidate.rank, 600);
		assert.equal(candidate.path, candidate.locator);
		assert.ok(existsSync(candidate.locator), candidate.locator + " must exist");
		assert.equal(candidate.resourceBase.kind, "directory");
		assert.ok(candidate.resourceBase.path.endsWith("/" + candidate.name), candidate.resourceBase.path + " must end with the skill name");
		assert.equal(candidate.resourceBase.path.includes("\\"), false, candidate.resourceBase.path + " must use forward slashes");
		assert.equal(Object.hasOwn(candidate, "content"), false, "the catalog must not carry instruction bodies");
		// Upstream routing metadata rides on the candidate only: the host's
		// SkillCandidate type allows it, SkillSummary (the definition) does not.
		assert.equal(candidate.metadata.category, "gis", candidate.name + " must carry the upstream category");
		assert.ok(Array.isArray(candidate.metadata.tags), candidate.name + " must carry a tag array");
		assert.ok(candidate.metadata.tags.length >= 5, candidate.name + " must carry at least 5 upstream tags");
		assert.equal(candidate.metadata.tags.every((tag) => /^[a-z0-9][a-z0-9.-]*$/u.test(tag)), true, candidate.name + " tags must stay lowercase identifiers");
		// The local taxonomy rides on the candidate too, so a host can route a
		// Chinese request without translating the English description first.
		assert.ok(Array.isArray(candidate.metadata.groups) && candidate.metadata.groups.length > 0, candidate.name + " must carry at least one group");
		assert.ok(Array.isArray(candidate.metadata.keywords) && candidate.metadata.keywords.length >= 3, candidate.name + " must carry at least three keywords");
		assert.equal(candidate.metadata.keywords.every((keyword) => typeof keyword === "string" && keyword.length > 0), true, candidate.name + " keywords must be non-empty strings");
	}
});

test("the plugin config trims the catalog without editing the package", () => {
	const dataOnly = loadProvider({ groups: ["desktop"] });
	return dataOnly.list({ signal: new AbortController().signal }).then((candidates) => {
		assert.ok(candidates.length > 0 && candidates.length < 45, "a group filter must shrink the catalog");
		for (const candidate of candidates) {
			assert.ok(candidate.metadata.groups.includes("desktop"), candidate.name + " must belong to the selected group");
		}
	});
});

test("an unknown group in the plugin config fails loudly", () => {
	assert.throws(() => loadProvider({ groups: ["nope"] }), /unknown group "nope"/u);
});

test("loading returns the current body without frontmatter", async () => {
	const provider = loadProvider();
	const candidates = await provider.list({ signal: new AbortController().signal });
	for (const candidate of candidates) {
		const definition = await provider.get(candidate, { signal: new AbortController().signal });
		const parsed = readParsed(candidate);
		assert.equal(definition.name, candidate.name);
		assert.equal(definition.description, parsed.description);
		assert.ok(definition.content.startsWith(parsed.content), "the vendored body must be kept verbatim at the start");
		const guidance = definition.content.indexOf(SKILL_HEADING);
		const common = definition.content.indexOf(COMMON_HEADING);
		assert.ok(guidance > parsed.content.length - 1, "the per-skill DSH guidance must follow the body");
		assert.ok(common > guidance, "the shared DSH guidance must come last");
		assert.ok(definition.content.endsWith("\n"), "loaded content must end with a newline");
		assert.ok(!definition.content.startsWith("---"), "frontmatter must be stripped");
		assert.equal(definition.provider, "opengis");
		assert.equal(definition.source, "opengis");
		assert.equal(definition.path, candidate.locator);
		assert.deepEqual(definition.resourceBase, candidate.resourceBase);
		assert.equal(Object.hasOwn(definition, "rank"), false, "a definition must not carry the catalog rank");
		assert.equal(Object.hasOwn(definition, "metadata"), false, "a definition must not carry candidate metadata");
	}
});

test("every bundled skill ships DSH guidance and every adaptation belongs to a skill", async () => {
	const provider = loadProvider();
	const candidates = await provider.list({ signal: new AbortController().signal });
	const files = listAdaptations(join(root, "adaptations"));
	assert.ok(files.includes("common"), "adaptations/common.md is required");
	assert.deepEqual(
		files.filter((name) => name !== "common"),
		candidates.map((candidate) => candidate.name).sort(),
		"adaptations/ must hold exactly one file per bundled skill"
	);
	for (const candidate of candidates) {
		const definition = await provider.get(candidate, { signal: new AbortController().signal });
		assert.ok(definition.content.includes(SKILL_HEADING), candidate.name + " must carry the per-skill DSH guidance");
		assert.ok(definition.content.includes(COMMON_HEADING), candidate.name + " must carry the shared DSH guidance");
	}
});

test("an unknown candidate resolves undefined, as the registry contract asks", async () => {
	const provider = loadProvider();
	// The registry promises "SkillDefinition | undefined" for a candidate that is
	// no longer loadable, so a stale name must not surface as a provider error.
	assert.equal(await provider.get({ name: "does-not-exist" }, { signal: new AbortController().signal }), undefined);
});

test("a listed skill whose file disappears resolves undefined instead of failing", async () => {
	const { createProvider } = await import("../lib/index.js");
	const { copyFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const fixture = mkdtempSync(join(tmpdir(), "opengis-contract-"));
	try {
		const assets = join(fixture, "assets");
		const adaptations = join(fixture, "adaptations");
		mkdirSync(join(assets, "alpha"), { recursive: true });
		mkdirSync(adaptations, { recursive: true });
		writeFileSync(
			join(assets, "alpha", "SKILL.md"),
			"---\nname: alpha\ndescription: \"Use when proving the fixture.\"\n---\n\n# Alpha\n"
		);
		copyFileSync(join(root, "adaptations", "common.md"), join(adaptations, "common.md"));
		copyFileSync(join(root, "adaptations", "gdal.md"), join(adaptations, "alpha.md"));
		const provider = createProvider({ assetRoot: assets, adaptationRoot: adaptations });
		const [candidate] = await provider.list({ signal: new AbortController().signal });
		assert.ok((await provider.get(candidate, { signal: new AbortController().signal })) !== undefined);
		rmSync(join(assets, "alpha"), { recursive: true, force: true });
		assert.equal(
			await provider.get(candidate, { signal: new AbortController().signal }),
			undefined,
			"a vanished skill is no longer loadable, not a load failure"
		);
	} finally {
		rmSync(fixture, { recursive: true, force: true });
	}
});

test("loading honors an aborted lookup signal", async () => {
	const provider = loadProvider();
	const candidates = await provider.list({ signal: new AbortController().signal });
	const controller = new AbortController();
	controller.abort();
	await assert.rejects(() => provider.get(candidates[0], { signal: controller.signal }));
});

test("every relative link in every asset markdown file resolves inside assets/", () => {
	const problems = [];
	for (const relativePath of listFiles(assetsRoot)) {
		if (!relativePath.endsWith(".md")) continue;
		const file = join(assetsRoot, relativePath);
		problems.push(...findMarkdownLinkProblems(file, readFileSync(file, "utf8"), assetsRoot));
	}
	assert.deepEqual(problems, []);
});

test("assets match the recorded upstream manifest and its SHA-256 digests", () => {
	const manifest = JSON.parse(readFileSync(join(root, "upstream.json"), "utf8"));
	const directories = readdirSync(assetsRoot, { withFileTypes: true })
		.filter((entry) => entry.isDirectory())
		.map((entry) => entry.name)
		.sort();
	assert.equal(manifest.schemaVersion, 1);
	assert.equal(manifest.hashAlgorithm, "sha256");
	assert.match(manifest.commit, /^[0-9a-f]{40}$/u);
	assert.equal(manifest.skillCount, manifest.skills.length);
	assert.deepEqual(manifest.skills, directories);
	const actual = hashFiles(assetsRoot);
	const expected = manifest.files;
	assert.ok(expected !== undefined && typeof expected === "object", "upstream.json must record a SHA-256 file map; run npm run sync");
	assert.deepEqual(Object.keys(expected).sort(), Object.keys(actual));
	for (const relativePath of Object.keys(expected)) {
		assert.equal(expected[relativePath], actual[relativePath], relativePath + " digest must match upstream.json");
	}
});


/** Build a scratch package tree with one minimal skill and the shared guidance. */
function createScratchProvider(t) {
	const directory = mkdtempSync(join(tmpdir(), "opengis-provider-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	const assets = join(directory, "assets");
	const adaptations = join(directory, "adaptations");
	mkdirSync(join(assets, "alpha"), { recursive: true });
	mkdirSync(adaptations, { recursive: true });
	writeFileSync(
		join(assets, "alpha", "SKILL.md"),
		'---\nname: alpha\ndescription: "Use when testing the alpha fixture."\n---\n\n# Alpha\n'
	);
	copyFileSync(join(root, "adaptations", "common.md"), join(adaptations, "common.md"));
	return { directory, assets, adaptations };
}

test("createProvider names the broken asset root in the failure", (t) => {
	const directory = mkdtempSync(join(tmpdir(), "opengis-broken-provider-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	const missing = join(directory, "missing-assets");
	assert.throws(
		() => createProvider({ assetRoot: missing }),
		{ message: /opengis-skill: cannot load skill assets from .*missing-assets: skill asset directory not found/u }
	);
});

test("createProvider rejects an unknown scenario before listing anything", (t) => {
	const fixture = createScratchProvider(t);
	assert.throws(() => createProvider({ assetRoot: fixture.assets, adaptationRoot: fixture.adaptations, config: { scenario: "webb" } }), /unknown scenario "webb"/u);
});

test("a candidate without upstream metadata still carries frozen routing arrays", async (t) => {
	const fixture = createScratchProvider(t);
	const provider = createProvider({ assetRoot: fixture.assets, adaptationRoot: fixture.adaptations });
	const [candidate] = await provider.list({});
	assert.deepEqual(candidate.metadata.tags, []);
	assert.deepEqual(candidate.metadata.groups, []);
	assert.deepEqual(candidate.metadata.keywords, []);
	assert.equal(Object.hasOwn(candidate.metadata, "category"), false, "an absent category must stay absent, not undefined");
	assert.equal(Object.isFrozen(candidate.metadata.tags), true);
	assert.equal(Object.isFrozen(candidate.metadata), true);
});

test("a failed shared-guidance read is retried instead of poisoning the provider", async (t) => {
	const fixture = createScratchProvider(t);
	rmSync(join(fixture.adaptations, "common.md"));
	const provider = createProvider({ assetRoot: fixture.assets, adaptationRoot: fixture.adaptations });
	const [candidate] = await provider.list({});
	await assert.rejects(() => provider.get(candidate, {}), /cannot read the shared DSH adaptation/u);
	copyFileSync(join(root, "adaptations", "common.md"), join(fixture.adaptations, "common.md"));
	const definition = await provider.get(candidate, {});
	assert.ok(definition.content.includes(COMMON_HEADING), "the retry must read the guidance after the first failure");
});

test("a SKILL.md that turns malformed after listing fails with plugin context", async (t) => {
	const fixture = createScratchProvider(t);
	const provider = createProvider({ assetRoot: fixture.assets, adaptationRoot: fixture.adaptations });
	const [candidate] = await provider.list({});
	writeFileSync(candidate.locator, "# no frontmatter\n");
	await assert.rejects(() => provider.get(candidate, {}), /opengis-skill: .*missing YAML frontmatter/u);
});

test("a SKILL.md that renames itself after listing is rejected", async (t) => {
	const fixture = createScratchProvider(t);
	const provider = createProvider({ assetRoot: fixture.assets, adaptationRoot: fixture.adaptations });
	const [candidate] = await provider.list({});
	writeFileSync(candidate.locator, '---\nname: beta\ndescription: "Use when testing the rename."\n---\n\n# Beta\n');
	await assert.rejects(() => provider.get(candidate, {}), /now declares "beta" but was listed as "alpha"/u);
});


test("apply tolerates a registry that provides no control object", async () => {
	let provider;
	const host = {
		skills: {
			registerProvider(create) {
				provider = create();
				return () => {};
			}
		}
	};
	apply(host, {});
	assert.equal(provider.name, "opengis");
	const listed = await provider.list({});
	assert.equal(listed.length, 45);
});

test("get() accepts a lookup without context", async () => {
	const provider = createProvider();
	const [candidate] = await provider.list({});
	const definition = await provider.get(candidate);
	assert.equal(definition.name, candidate.name);
});

test("createProvider reuses a preloaded catalog and normalized config without rescanning assets", async (t) => {
	const fixture = createScratchProvider(t);
	const skills = readSkillCatalog(fixture.assets);
	// The asset root intentionally does not exist: a provider that rescanned it
	// would fail, so listing proves the catalog came from apply().
	const missingAssets = join(fixture.directory, "missing-assets");
	const normalized = normalizeConfig({}, skills);
	const preloaded = createProvider({ assetRoot: missingAssets, adaptationRoot: fixture.adaptations, skills, normalized });
	const listed = await preloaded.list({});
	assert.deepEqual(listed.map((candidate) => candidate.name), ["alpha"]);
	const skillsOnly = createProvider({ assetRoot: missingAssets, adaptationRoot: fixture.adaptations, config: { groups: [] }, skills });
	assert.deepEqual((await skillsOnly.list({})).map((candidate) => candidate.name), ["alpha"], "a preloaded catalog still normalizes the supplied config once");
});

test("apply keeps the provider alive when tool registration fails and warns through the host logger", async () => {
	const warnings = [];
	const listeners = [];
	let provider;
	const host = {
		skills: {
			registerProvider(create) {
				provider = create({ signal: new AbortController().signal });
				return () => {};
			}
		},
		tools: { register: () => { throw new Error("duplicate opengis_decide"); } },
		on: (event, handler) => { listeners.push([event, handler]); return () => {}; },
		logger: { warn: (line) => warnings.push(String(line)) }
	};
	apply(host, {});
	assert.equal(provider.name, "opengis");
	assert.deepEqual((await provider.list({})).length, 45, "the provider keeps listing all 45 skills");
	assert.deepEqual(listeners.map(([event]) => event), ["agent/inbox/claimed"], "the guard is not registered without the tool");
	assert.equal(warnings.some((line) => line.includes("opengis_decide registration failed")), true, "the duplicate registration is reported");
});
