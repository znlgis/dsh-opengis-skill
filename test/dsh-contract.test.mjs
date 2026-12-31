import assert from "node:assert/strict";
import { dirname, isAbsolute, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { apply, createProvider, inject, name } from "../lib/index.js";

/**
 * Contract regression tests for the DeepSeek Harness skill registry.
 *
 * The registry validates every candidate and definition at runtime and throws
 * on a malformed field, which turns one bad entry into a broken skill catalog
 * for the whole session. These tests mirror the rules enforced by
 * "@deepseek-ai/dsh-skill" 0.4.0-rc.2 ("validateCandidate" and
 * "validateDefinition") against the real packaged catalog, so a change here
 * fails in "npm test" instead of in an installed host.
 *
 * The file keeps two layers apart on purpose:
 *
 * - "assertHostValidCandidate" / "assertHostValidDefinition" mirror the real
 *   host validator. The mirrored candidate rules are: kebab-case name,
 *   non-empty string description, optional invocation policy with boolean
 *   modelInvocable/userInvocable, optional string whenToUse, string source and
 *   provider, finite rank, provider equal to the registered provider name, and
 *   optional string path. The mirrored definition rules are: kebab-case name,
 *   non-empty string description, the same optional invocation policy, optional
 *   string whenToUse, string source/provider/content, and optional string path.
 *   The host does not validate locator, resourceBase or metadata, and it does
 *   not compare a loaded definition's name with its candidate.
 * - "assertPackCandidate" / "assertPackDefinition" cover this package's own
 *   conventions on top of the host rules: the absolute locator, the directory
 *   resourceBase with forward slashes, the routing metadata on candidates only,
 *   frozen values, and the definition dropping rank/metadata. A host change
 *   that stops accepting the catalog breaks the first layer; a package change
 *   that drops or reshapes its extras breaks the second.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/** Mirror @deepseek-ai/dsh-skill 0.4.0-rc.2 validateCandidate for one provider. */
function assertHostValidCandidate(candidate, providerName) {
	assert.equal(typeof candidate.name, "string", "candidate name must be a string");
	assert.ok(SKILL_NAME.test(candidate.name), candidate.name + " must be kebab-case");
	assert.equal(typeof candidate.description, "string", candidate.name + " description must be a string");
	assert.ok(candidate.description.length > 0, candidate.name + " needs a non-empty description");
	if (candidate.invocation !== undefined) {
		assert.equal(typeof candidate.invocation, "object", candidate.name + " invocation must be an object");
		assert.notEqual(candidate.invocation, null, candidate.name + " invocation must be an object");
		assert.equal(Array.isArray(candidate.invocation), false, candidate.name + " invocation must be an object");
		assert.equal(typeof candidate.invocation.modelInvocable, "boolean", candidate.name + " invocation.modelInvocable must be boolean");
		assert.equal(typeof candidate.invocation.userInvocable, "boolean", candidate.name + " invocation.userInvocable must be boolean");
	}
	if (candidate.whenToUse !== undefined) assert.equal(typeof candidate.whenToUse, "string", candidate.name + " whenToUse must be a string");
	assert.equal(typeof candidate.source, "string", candidate.name + " source must be a string");
	assert.equal(typeof candidate.rank, "number", candidate.name + " rank must be a number");
	assert.ok(Number.isFinite(candidate.rank), candidate.name + " rank must be finite");
	assert.equal(typeof candidate.provider, "string", candidate.name + " provider must be a string");
	assert.equal(candidate.provider, providerName, candidate.name + " must report its owning provider");
	if (candidate.path !== undefined) assert.equal(typeof candidate.path, "string", candidate.name + " path must be a string");
}

/** Mirror @deepseek-ai/dsh-skill 0.4.0-rc.2 validateDefinition for one loaded skill. */
function assertHostValidDefinition(definition) {
	assert.equal(typeof definition.name, "string", "definition name must be a string");
	assert.ok(SKILL_NAME.test(definition.name), definition.name + " must be kebab-case");
	assert.equal(typeof definition.description, "string", definition.name + " description must be a string");
	assert.ok(definition.description.length > 0, definition.name + " needs a non-empty description");
	if (definition.invocation !== undefined) {
		assert.equal(typeof definition.invocation, "object", definition.name + " invocation must be an object");
		assert.notEqual(definition.invocation, null, definition.name + " invocation must be an object");
		assert.equal(Array.isArray(definition.invocation), false, definition.name + " invocation must be an object");
		assert.equal(typeof definition.invocation.modelInvocable, "boolean", definition.name + " invocation.modelInvocable must be boolean");
		assert.equal(typeof definition.invocation.userInvocable, "boolean", definition.name + " invocation.userInvocable must be boolean");
	}
	if (definition.whenToUse !== undefined) assert.equal(typeof definition.whenToUse, "string", definition.name + " whenToUse must be a string");
	assert.equal(typeof definition.source, "string", definition.name + " source must be a string");
	assert.equal(typeof definition.provider, "string", definition.name + " provider must be a string");
	assert.equal(typeof definition.content, "string", definition.name + " content must be a string");
	if (definition.path !== undefined) assert.equal(typeof definition.path, "string", definition.name + " path must be a string");
}

/** This package's own candidate conventions (not enforced by the host validator). */
function assertPackCandidate(candidate, providerName) {
	assert.equal(candidate.provider, providerName, "the candidate must report the registered provider");
	assert.equal(candidate.source, "opengis");
	assert.equal(candidate.rank, 600, "packaged skill providers use BUNDLED_SKILL_RANK");
	assert.equal(typeof candidate.locator, "string", "the pack uses the absolute SKILL.md path as locator");
	assert.ok(isAbsolute(candidate.locator), "the locator must be an absolute path");
	assert.equal(candidate.path, candidate.locator, "path and locator must agree");
	assert.notEqual(candidate.resourceBase, undefined, "the pack always carries a resourceBase");
	assert.equal(candidate.resourceBase.kind, "directory");
	assert.equal(typeof candidate.resourceBase.path, "string");
	assert.equal(candidate.resourceBase.path.includes("\\"), false, "resourceBase must use forward slashes");
	assert.equal(candidate.metadata.category, "gis");
	assert.ok(Array.isArray(candidate.metadata.tags) && candidate.metadata.tags.length > 0);
	assert.ok(Array.isArray(candidate.metadata.groups) && candidate.metadata.groups.length > 0);
	assert.ok(Array.isArray(candidate.metadata.keywords) && candidate.metadata.keywords.length >= 3);
	assert.equal(Object.isFrozen(candidate), true);
	assert.equal(Object.isFrozen(candidate.resourceBase), true);
	assert.equal(Object.isFrozen(candidate.metadata), true);
}

/** This package's own definition conventions (not enforced by the host validator). */
function assertPackDefinition(definition, candidate) {
	assert.equal(definition.name, candidate.name, "the definition must keep the candidate name");
	assert.deepEqual(definition.resourceBase, candidate.resourceBase, "the definition carries the same resourceBase as the candidate");
	assert.equal(definition.path, candidate.locator);
	assert.equal(definition.invocation.modelInvocable, true);
	assert.equal(definition.invocation.userInvocable, true);
	assert.equal(Object.hasOwn(definition, "rank"), false, "a definition must not carry the catalog rank");
	assert.equal(Object.hasOwn(definition, "metadata"), false, "a definition must not carry candidate metadata");
}

test("the provider identity follows the Cordis loader contract and avoids the reserved runtime name", () => {
	assert.equal(name, "opengis-skill");
	assert.deepEqual([...inject], ["skills"], "the plugin must depend on the skill registry");
	assert.equal(typeof apply, "function", "the loader calls apply(ctx, config)");
	assert.equal(typeof createProvider, "function");
	// DSH reserves the provider name "runtime" for runtime skill registrations.
	assert.notEqual(createProvider().name, "runtime");
});

test("registration is synchronous and borrows the registry control signal", () => {
	let created;
	const control = { signal: new AbortController().signal, invalidate() {} };
	const host = {
		skills: {
			registerProvider(create) {
				created = create(control);
				return () => {};
			}
		}
	};
	apply(host, { groups: ["web"] });
	assert.ok(created !== undefined, "apply must register exactly one provider synchronously");
	assert.equal(created.name, "opengis");
	assert.equal(typeof created.list, "function");
	assert.equal(typeof created.get, "function");
});

test("list() resolves the complete-array shorthand the registry accepts", async () => {
	const provider = createProvider();
	const listed = await provider.list({ signal: new AbortController().signal });
	assert.ok(Array.isArray(listed), "an array is the registry's complete-discovery shorthand");
	assert.ok(listed.length === 45, "the packaged catalog ships 45 skills");
	assert.equal(listed.filter((candidate) => candidate.provider !== "opengis").length, 0);
});

test("every candidate satisfies the host validator mirrored from dsh-skill 0.4.0-rc.2", async () => {
	const provider = createProvider();
	const listed = await provider.list({});
	for (const candidate of listed) {
		assertHostValidCandidate(candidate, provider.name);
		assertPackCandidate(candidate, provider.name);
	}
});

test("every definition satisfies the host validator and the pack conventions", async () => {
	const provider = createProvider();
	for (const candidate of await provider.list({})) {
		const definition = await provider.get(candidate, {});
		assert.ok(definition !== undefined, candidate.name + " must load");
		assertHostValidDefinition(definition);
		assertPackDefinition(definition, candidate);
	}
});

test("the host validator mirror rejects malformed fields and the pack layer checks what the host ignores", async () => {
	const provider = createProvider();
	const [candidate] = await provider.list({});
	assertHostValidCandidate(candidate, provider.name);
	assert.throws(() => assertHostValidCandidate({ ...candidate, name: "Bad_Name" }, provider.name), /kebab-case/u);
	assert.throws(() => assertHostValidCandidate({ ...candidate, description: "" }, provider.name), /non-empty description/u);
	assert.throws(() => assertHostValidCandidate({ ...candidate, invocation: { modelInvocable: "yes", userInvocable: true } }, provider.name), /modelInvocable/u);
	assert.throws(() => assertHostValidCandidate({ ...candidate, rank: Number.NaN }, provider.name), /finite/u);
	assert.throws(() => assertHostValidCandidate({ ...candidate, provider: "other" }, provider.name), /owning provider/u);
	const definition = await provider.get(candidate, {});
	assert.throws(() => assertHostValidDefinition({ ...definition, content: 42 }), /content must be a string/u);
	assert.throws(() => assertHostValidDefinition({ ...definition, name: "Bad_Name" }), /kebab-case/u);
	// The host validator ignores locator, resourceBase and metadata; the pack layer does not.
	const { resourceBase, metadata, locator, ...hostOnly } = candidate;
	assert.equal(resourceBase !== undefined && metadata !== undefined && locator !== undefined, true);
	assert.doesNotThrow(() => assertHostValidCandidate(hostOnly, provider.name), "the host validator ignores the pack extras");
	assert.throws(() => assertPackCandidate(hostOnly, provider.name), /locator|absolute path/u);
	const withoutResource = { ...candidate, resourceBase: undefined };
	delete withoutResource.resourceBase;
	assert.doesNotThrow(() => assertHostValidCandidate(withoutResource, provider.name));
	assert.throws(() => assertPackCandidate(withoutResource, provider.name), /resourceBase/u);
});

test("list() hands out a fresh array so a consumer cannot corrupt the catalog", async () => {
	const provider = createProvider();
	const first = await provider.list({});
	const second = await provider.list({});
	assert.notEqual(first, second, "each call must return its own array");
	first.length = 0;
	const third = await provider.list({});
	assert.equal(third.length, 45, "mutating a returned array must not shrink the catalog");
	assert.equal(Object.isFrozen(third[0]), true, "the candidates themselves stay frozen");
});

test("get() resolves undefined for a candidate this provider never listed", async () => {
	const provider = createProvider();
	assert.equal(await provider.get({ name: "not-a-bundled-skill" }, {}), undefined);
});

test("get() resolves undefined for a skill the selection removed", async () => {
	const provider = createProvider({ config: { groups: ["web"] } });
	assert.equal(await provider.get({ name: "gdal" }, {}), undefined);
});
