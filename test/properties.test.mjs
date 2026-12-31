/**
 * Seeded property and fuzz tests for the OpenGIS skill package.
 *
 * Every generator is driven by the inline mulberry32 PRNG with a fixed seed, so
 * a failure reproduces exactly and no assertion depends on timing, locale or
 * filesystem order. The suite has no third-party dependencies and writes only
 * inside mkdtemp trees. A violated property is described in its assertion
 * message; an extra JSON counterexample file is written only when the
 * OPENGIS_PERSIST_COUNTEREXAMPLE environment variable names an output directory,
 * so a failing run never dirties the working tree by default.
 *
 * Surfaces covered:
 *   1. lib/skill-file.js     - 10000 generated SKILL.md documents
 *   2. lib/taxonomy.js       - selection algebra over generated configs
 *   3. lib/citations.js      - citation scanners over generated guidance
 *   4. lib/catalog.js        - generated README section round-trips
 *   5. lib/markdown-links.js - generated link trees under mkdtemp
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { citationProblems, normalizeCitationText } from "../lib/citations.js";
import {
	canonicalVendoredBytes,
	readGeneratedSections,
	readSkillCatalog,
	renderSkillCount,
	renderSkillTable,
	replaceGeneratedSections
} from "../lib/catalog.js";
import {
	findMarkdownLinkProblems,
	isInsideDirectory,
	relativeMarkdownLinks,
	resolveMarkdownLink
} from "../lib/markdown-links.js";
import { parseSkillFile } from "../lib/skill-file.js";
import {
	GROUP_IDS,
	groupsOf,
	normalizeSelection,
	SCENARIO_IDS,
	SCENARIO_PRESETS,
	selectSkills
} from "../lib/taxonomy.js";

/* -------------------------------------------------------------------- */
/* Constants                                                             */
/* -------------------------------------------------------------------- */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CATALOG = readSkillCatalog(join(ROOT, "assets"));
const CATALOG_NAMES = CATALOG.map((skill) => skill.name);
const TICK = String.fromCharCode(96);
const QUOTE = String.fromCharCode(34);
const LOAD_PREFIX = "\u52a0\u8f7d " + TICK;
const COUNT_START = "<!-- skills:count:start -->";
const COUNT_END = "<!-- skills:count:end -->";
const TABLE_START = "<!-- skills:start -->";
const TABLE_END = "<!-- skills:end -->";
const FRONTMATTER_BLOCK = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u;
const KEBAB_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/**
 * Timing budgets for the fuzz pass.
 *
 * These are sanity bounds against catastrophic backtracking or an accidental
 * quadratic scan, not benchmarks: a shared CI runner can stall for tens of
 * milliseconds on a GC pause, so the per-input bound is far above the observed
 * sub-millisecond parse and the total bound is far above the observed ~0.2s run.
 */
const PARSE_BUDGET_MS = 500;
const TOTAL_FUZZ_BUDGET_MS = 30_000;

/* -------------------------------------------------------------------- */
/* Seeded PRNG and generation helpers                                    */
/* -------------------------------------------------------------------- */

function mulberry32(seed) {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let value = state;
		value = Math.imul(value ^ (value >>> 15), value | 1);
		value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
		return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
	};
}

function makeRng(seed) {
	const next = mulberry32(seed);
	const int = (bound) => Math.floor(next() * bound);
	const intBetween = (low, high) => low + int(high - low + 1);
	const pick = (values) => values[int(values.length)];
	const bool = (probability = 0.5) => next() < probability;
	return { next, int, intBetween, pick, bool };
}

function shuffle(rng, values) {
	const copy = [...values];
	for (let index = copy.length - 1; index > 0; index--) {
		const other = rng.int(index + 1);
		const held = copy[index];
		copy[index] = copy[other];
		copy[other] = held;
	}
	return copy;
}

function sample(rng, values, maxSize, allowEmpty = true) {
	const upper = Math.min(maxSize, values.length);
	const minimum = allowEmpty ? 0 : 1;
	const size = rng.intBetween(minimum, Math.max(minimum, upper));
	return shuffle(rng, values).slice(0, size);
}

function sortedUnique(values) {
	return [...new Set(values)].sort();
}

function makeKebabName(rng) {
	const segments = ["gdal", "postgis", "mapbox", "gl", "js", "proj", "web", "data", "3d", "net", "java", "qgis", "cog", "tile", "7"];
	const count = rng.intBetween(1, 3);
	const parts = [];
	for (let index = 0; index < count; index++) parts.push(rng.pick(segments));
	return parts.join("-");
}

function makeUniqueName(rng, taken, prefix) {
	for (;;) {
		const name = prefix + "-" + rng.int(1000000).toString(36) + "-" + rng.pick(["x", "7", "proj", "gl"]);
		if (!taken.has(name)) {
			taken.add(name);
			return name;
		}
	}
}

/**
 * Persist one fuzz counterexample when explicitly requested.
 *
 * Writing a fixture into the repository from a failing test turns a red run
 * into an unexplained working-tree change. The default is therefore a no-op;
 * setting OPENGIS_PERSIST_COUNTEREXAMPLE to a directory writes
 * "property-corpus.json" there for later triage.
 *
 * @param suite - the property suite name.
 * @param counterexample - the JSON-serializable failure details.
 * @returns the written path, or undefined when persistence is off.
 */
export function persistCounterexample(suite, counterexample) {
	const directory = process.env.OPENGIS_PERSIST_COUNTEREXAMPLE;
	if (typeof directory !== "string" || directory.length === 0) return undefined;
	mkdirSync(directory, { recursive: true });
	const path = join(directory, "property-corpus.json");
	writeFileSync(path, JSON.stringify({ suite, seeded: true, counterexamples: [counterexample] }, null, 2) + "\n", "utf8");
	return path;
}

/* -------------------------------------------------------------------- */
/* 1. parseSkillFile: seeded document generator                          */
/* -------------------------------------------------------------------- */

const LITERAL_CHUNKS = [
	"Use when",
	"processing raster",
	"and vector data",
	"COG",
	"GDAL",
	"3.13.3",
	"documents",
	"not registered",
	",",
	":",
	"(",
	")",
	"-",
	"\u00e9",
	"\u2713"
];

const DOUBLE_QUOTE_ESCAPES = [
	{ raw: "\\" + QUOTE, value: QUOTE },
	{ raw: "\\\\", value: "\\" },
	{ raw: "\\n", value: "\n" },
	{ raw: "\\t", value: "\t" },
	{ raw: "\\r", value: "\r" },
	{ raw: "\\/", value: "/" },
	{ raw: "\\u00e9", value: "\u00e9" },
	{ raw: "\\U0001F600", value: "\u{1F600}" },
	{ raw: "\\x41", value: "A" }
];

const PLAIN_CHUNKS = [
	"Use when",
	"processing raster",
	"and vector data",
	"GDAL",
	"3.13.3",
	"COG",
	"documents",
	",",
	":",
	"(",
	")",
	"-",
	"\u00e9"
];

const LENIENT_CHUNKS = [
	"Use when",
	"processing",
	"also for validate ",
	"not registered",
	" errors",
	" JSON",
	", and ",
	" regexes"
];

const METADATA_CATEGORIES = ["raster", "vector", "web", "server", "desktop", "analysis"];
const TAG_NAMES = ["gis", "raster", "3d", "web", "data", "cloud"];
const BODY_LINES = ["Body text.", "- a bullet", "| column |", "  indented code", "Line with: colon", "Text with an em dash \u2014 here."];

function makeStrictDoubleQuoted(rng) {
	const pieces = [];
	const values = [];
	const count = rng.intBetween(1, 4);
	for (let index = 0; index < count; index++) {
		if (rng.bool(0.45)) {
			const escape = rng.pick(DOUBLE_QUOTE_ESCAPES);
			pieces.push(escape.raw);
			values.push(escape.value);
		} else {
			const chunk = rng.pick(LITERAL_CHUNKS);
			pieces.push(chunk);
			values.push(chunk);
		}
	}
	return { raw: QUOTE + pieces.join("") + QUOTE, value: values.join("") };
}

function makeSingleQuoted(rng) {
	const pieces = [];
	const values = [];
	const count = rng.intBetween(1, 3);
	for (let index = 0; index < count; index++) {
		if (rng.bool(0.5)) {
			pieces.push("''");
			values.push("'");
		} else {
			const chunk = rng.pick(LITERAL_CHUNKS);
			pieces.push(chunk);
			values.push(chunk);
		}
	}
	return { raw: "'" + pieces.join("") + "'", value: values.join("") };
}

function makePlainScalar(rng) {
	const count = rng.intBetween(1, 5);
	const parts = [];
	for (let index = 0; index < count; index++) parts.push(rng.pick(PLAIN_CHUNKS));
	const text = parts.join(" ");
	return { raw: text, value: text.trim() };
}

function makeLenientDoubleQuoted(rng) {
	const pieces = [];
	const values = [];
	const count = rng.intBetween(1, 3);
	for (let index = 0; index < count; index++) {
		const chunk = rng.pick(LENIENT_CHUNKS);
		pieces.push(chunk);
		values.push(chunk);
		if (rng.bool(0.65)) {
			pieces.push(QUOTE);
			values.push(QUOTE);
		}
		if (rng.bool(0.5)) {
			pieces.push("\\d");
			values.push("\\d");
		}
	}
	pieces.push(QUOTE);
	values.push(QUOTE);
	return { raw: QUOTE + pieces.join("") + QUOTE, value: values.join("") };
}

function makeDescription(rng) {
	const mode = rng.int(4);
	if (mode === 0) return { ...makePlainScalar(rng), mode: "plain" };
	if (mode === 1) return { ...makeSingleQuoted(rng), mode: "single" };
	if (mode === 2) return { ...makeStrictDoubleQuoted(rng), mode: "double" };
	return { ...makeLenientDoubleQuoted(rng), mode: "lenient" };
}

function makeValidSkillFile(rng, index) {
	const name = makeKebabName(rng);
	const description = makeDescription(rng);
	const sections = [];
	const addScalarField = (key, scalar) => sections.push({ lines: [key + ": " + scalar.raw], keys: [key] });
	addScalarField("name", { raw: name });
	addScalarField("description", description);
	let license;
	if (rng.bool(0.7)) {
		const scalar = rng.bool(0.5) ? makePlainScalar(rng) : makeStrictDoubleQuoted(rng);
		addScalarField("license", scalar);
		license = scalar.value;
	}
	let metadata = { tags: [] };
	if (rng.bool(0.75)) {
		const block = { tags: [] };
		const lines = ["metadata:"];
		if (rng.bool(0.7)) {
			block.category = rng.pick(METADATA_CATEGORIES);
			lines.push("  category: " + block.category);
		}
		const tagsMode = rng.int(3);
		if (tagsMode === 1) {
			const tags = sortedUnique(sample(rng, TAG_NAMES, 3, false));
			lines.push("  tags:");
			for (const tag of tags) lines.push("    - " + tag);
			block.tags = tags;
		} else if (tagsMode === 2) {
			const tags = sortedUnique(sample(rng, TAG_NAMES, 3, false));
			lines.push("  tags: " + tags.join(", "));
			block.tags = tags;
		}
		sections.push({ lines, keys: ["metadata"] });
		metadata = block;
	}
	if (rng.bool(0.4)) addScalarField("compatibility", makePlainScalar(rng));
	if (rng.bool(0.4)) addScalarField("allowed-tools", rng.bool(0.5) ? makePlainScalar(rng) : makeStrictDoubleQuoted(rng));
	const ordered = shuffle(rng, sections);
	const frontmatter = ordered.map((section) => section.lines.join("\n")).join("\n");
	const bodyLines = ["# " + name, ""];
	const extra = rng.intBetween(1, 4);
	for (let piece = 0; piece < extra; piece++) bodyLines.push(rng.pick(BODY_LINES));
	const body = bodyLines.join("\n");
	let raw = "---\n" + frontmatter + "\n---\n" + body;
	if (rng.bool(0.35)) raw = raw.replaceAll("\n", "\r\n");
	if (rng.bool(0.3)) raw = "\uFEFF" + raw;
	return {
		label: "valid/" + description.mode,
		raw,
		path: "synthetic/valid-" + index + "/SKILL.md",
		expected: {
			name,
			description: description.value,
			license,
			metadata,
			fields: ordered.flatMap((section) => section.keys),
			content: body.trim()
		}
	};
}

const BAD_NAMES = ["Bad", "bad_name", "-bad", "bad-", "bad--name", "bad name", "B\u00e4d", "bad!", "GDAL", ""];
const INVALID_ESCAPE_LETTERS = ["q", "z", "y", "w", "k"];
const BLOCK_SCALAR_HEADS = [">", ">-", ">+", "|", "|-", "|+"];
const OPEN_TAILS = ["open tail without a close", "a value that never closes", "text with a backslash here"];

function makeInvalidSkillFile(rng, index) {
	const kind = rng.pick([
		"missing-frontmatter",
		"bad-name",
		"missing-description",
		"unterminated-double",
		"unterminated-single",
		"block-scalar",
		"indented-field-outside-block",
		"sequence-item-outside-block",
		"unsupported-escape",
		"invalid-unicode-escape"
	]);
	const path = "synthetic/invalid-" + index + "/SKILL.md";
	if (kind === "missing-frontmatter") {
		const raw = rng.pick([
			"",
			"# heading only\n",
			"name: valid-name\ndescription: plain\n",
			"\n---\nname: valid-name\ndescription: plain\n---\nbody\n",
			"--- name: valid-name\ndescription: plain\n---\nbody\n",
			"plain text before any marker\n"
		]);
		return { label: kind, raw, path, errorPattern: /missing YAML frontmatter/u };
	}
	if (kind === "bad-name") {
		const bad = rng.pick(BAD_NAMES);
		const line = bad.length === 0 ? "name:" : rng.bool(0.2) ? "name: " + QUOTE + bad + QUOTE : "name: " + bad;
		const raw = "---\n" + line + "\ndescription: a description\n---\nbody";
		return { label: kind, raw, path, errorPattern: /"name" must be kebab-case/u };
	}
	if (kind === "missing-description") {
		const raw = rng.pick([
			"---\nname: valid-name\n---\nbody",
			"---\nname: valid-name\ndescription: " + QUOTE + QUOTE + "\n---\nbody",
			"---\nname: valid-name\ndescription: ''\n---\nbody",
			"---\nname: valid-name\ndescription:\n---\nbody"
		]);
		return { label: kind, raw, path, errorPattern: /"description" is required/u };
	}
	if (kind === "unterminated-double") {
		const raw = "---\nname: valid-name\ndescription: " + QUOTE + rng.pick(OPEN_TAILS) + "\n---\nbody";
		return { label: kind, raw, path, errorPattern: /malformed or unterminated double-quoted scalar/u };
	}
	if (kind === "unterminated-single") {
		const raw = "---\nname: valid-name\ndescription: 'never closes here\n---\nbody";
		return { label: kind, raw, path, errorPattern: /malformed or unterminated single-quoted scalar/u };
	}
	if (kind === "block-scalar") {
		const raw = "---\nname: valid-name\ndescription: " + rng.pick(BLOCK_SCALAR_HEADS) + "\n---\nbody";
		return { label: kind, raw, path, errorPattern: /multi-line block scalars are not supported/u };
	}
	if (kind === "indented-field-outside-block") {
		const key = rng.pick(["junk", "stray", "orphan"]);
		const raw = "---\nname: valid-name\ndescription: a description\n  " + key + ": value\n---\nbody";
		return { label: kind, raw, path, errorPattern: new RegExp('indented field "' + key + '" outside a nested block', "u") };
	}
	if (kind === "sequence-item-outside-block") {
		const raw = rng.pick([
			"---\nname: valid-name\ndescription: a description\n- item\n---\nbody",
			"---\nname: valid-name\ndescription: a description\n  - item\n---\nbody",
			"---\n- item\nname: valid-name\n---\nbody"
		]);
		return { label: kind, raw, path, errorPattern: /sequence item outside a nested block/u };
	}
	if (kind === "unsupported-escape") {
		const letter = rng.pick(INVALID_ESCAPE_LETTERS);
		const raw = "---\nname: valid-name\ndescription: " + QUOTE + "bad " + "\\" + letter + " escape" + QUOTE + "\n---\nbody";
		return { label: kind, raw, path, errorPattern: /unsupported escape sequence/u };
	}
	const raw = "---\nname: valid-name\ndescription: " + QUOTE + "bad \\U00110000 tail" + QUOTE + "\n---\nbody";
	return { label: "invalid-unicode-escape", raw, path, errorPattern: /invalid unicode escape/u };
}

const NOISE_JUNK_LINES = [
	"name: generated",
	"description: generated description",
	"license: MIT",
	"  indented: value",
	"- item",
	"weird line",
	"metadata:",
	"  category: noise",
	"  tags: gis, web",
	"another: value",
	"",
	"\t tab led"
];
const NOISE_BODY_LINES = ["# Fuzz", "", "Body text.", "- bullet", "| cell |", "  indented"];
const NOISE_ALPHABET = [
	"-",
	"\n",
	"name",
	":",
	" ",
	QUOTE,
	"'",
	"|",
	">",
	"#",
	"\t",
	"\r\n",
	"metadata",
	"  ",
	"- ",
	"a",
	"\u00e9",
	"\\",
	"u00e9",
	"---",
	"x"
];

function makeNoiseSkillFile(rng, index) {
	const path = "synthetic/noise-" + index + "/SKILL.md";
	if (rng.bool(0.5)) {
		let raw = "";
		const length = rng.intBetween(0, 40);
		for (let piece = 0; piece < length; piece++) raw += rng.pick(NOISE_ALPHABET);
		return { label: "noise-garbage", raw: "# " + raw, path, errorPattern: /missing YAML frontmatter/u };
	}
	const lines = [];
	const count = rng.intBetween(0, 6);
	for (let line = 0; line < count; line++) lines.push(rng.pick(NOISE_JUNK_LINES));
	const body = NOISE_BODY_LINES.slice(0, rng.intBetween(2, NOISE_BODY_LINES.length)).join("\n");
	const raw = "---\n" + lines.join("\n") + (lines.length > 0 ? "\n" : "") + "---\n" + body;
	return { label: "noise-frontmatter", raw, path, errorPattern: undefined, expectedContent: body.trim() };
}

function assertWellFormedSkill(parsed, label) {
	assert.equal(typeof parsed.name, "string", label + ": name must be a string");
	assert.match(parsed.name, KEBAB_NAME, label + ": name is not kebab-case");
	assert.equal(typeof parsed.description, "string", label + ": description must be a string");
	assert.ok(parsed.description.length > 0, label + ": description is empty");
	assert.equal(typeof parsed.content, "string", label + ": content must be a string");
	assert.ok(!parsed.content.includes("\r"), label + ": content still carries a CR");
	assert.ok(!FRONTMATTER_BLOCK.test(parsed.content), label + ": content still starts with a frontmatter block");
	assert.ok(!parsed.content.startsWith("---"), label + ": content still starts with the frontmatter delimiter");
	assert.ok(parsed.metadata !== null && typeof parsed.metadata === "object", label + ": metadata must be an object");
	assert.ok(Array.isArray(parsed.metadata.tags), label + ": metadata.tags must be an array");
	assert.ok(Array.isArray(parsed.frontmatterFields), label + ": frontmatterFields must be an array");
	assert.ok(parsed.frontmatterFields.every((field) => typeof field === "string"), label + ": frontmatterFields must be strings");
	if (parsed.license !== undefined) {
		assert.equal(typeof parsed.license, "string", label + ": license must be a string when present");
		assert.ok(parsed.license.length > 0, label + ": license must not be empty when present");
	}
}
/* -------------------------------------------------------------------- */
/* 1. parseSkillFile: fuzz invariants                                    */
/* -------------------------------------------------------------------- */

test("parseSkillFile: 10000 seeded fuzz documents throw a path-naming Error or return a well-formed skill", () => {
	const rng = makeRng(0x5eed0001);
	const total = 10000;
	const kindOrder = [];
	for (let index = 0; index < total; index++) {
		kindOrder.push(index < 4000 ? "valid" : index < 8500 ? "invalid" : "noise");
	}
	const order = shuffle(rng, kindOrder);
	let successes = 0;
	let rejections = 0;
	let slowest = 0;
	const startedAt = performance.now();
	for (let index = 0; index < total; index++) {
		const kind = order[index];
		const generated =
			kind === "valid" ? makeValidSkillFile(rng, index) : kind === "invalid" ? makeInvalidSkillFile(rng, index) : makeNoiseSkillFile(rng, index);
		const label = "fuzz case " + index + " [" + kind + "/" + generated.label + "]";
		const before = performance.now();
		let parsed;
		let thrown;
		try {
			parsed = parseSkillFile(generated.raw, generated.path);
		} catch (error) {
			thrown = error;
		}
		const elapsed = performance.now() - before;
		slowest = Math.max(slowest, elapsed);
		assert.ok(elapsed < PARSE_BUDGET_MS, label + ": took " + elapsed.toFixed(3) + "ms, above the " + PARSE_BUDGET_MS + "ms per-input sanity budget");
		if (thrown === undefined) {
			successes++;
			assertWellFormedSkill(parsed, label);
			if (kind === "valid") {
				assert.deepEqual(
					{
						name: parsed.name,
						description: parsed.description,
						content: parsed.content,
						license: parsed.license ?? null,
						metadata: parsed.metadata,
						fields: parsed.frontmatterFields
					},
					{
						name: generated.expected.name,
						description: generated.expected.description,
						content: generated.expected.content,
						license: generated.expected.license ?? null,
						metadata: generated.expected.metadata,
						fields: generated.expected.fields
					},
					label + ": parsed value does not match the generated document " + JSON.stringify(generated.raw)
				);
			} else if (generated.expectedContent !== undefined) {
				assert.equal(parsed.content, generated.expectedContent, label + ": the body after the frontmatter was not preserved");
			} else if (generated.errorPattern !== undefined) {
				persistCounterexample("parseSkillFile", { name: "unexpected-success", raw: generated.raw, path: generated.path, detail: label });
				assert.fail(label + ": expected a rejection but parseSkillFile returned a value " + JSON.stringify(generated.raw));
			}
		} else {
			rejections++;
			assert.ok(thrown instanceof Error, label + ": threw a non-Error value " + String(thrown) + " for " + JSON.stringify(generated.raw));
			assert.ok(
				thrown.message.includes(generated.path),
				label + ": error message does not name the path\n  message: " + thrown.message + "\n  raw: " + JSON.stringify(generated.raw)
			);
			if (kind === "valid") {
				persistCounterexample("parseSkillFile", { name: "unexpected-rejection", raw: generated.raw, path: generated.path, detail: thrown.message });
				assert.fail(label + ": a generated valid document was rejected: " + thrown.message + " for " + JSON.stringify(generated.raw));
			}
			if (generated.errorPattern !== undefined) {
				assert.match(
					thrown.message,
					generated.errorPattern,
					label + ": rejected with an unexpected message: " + thrown.message + " for " + JSON.stringify(generated.raw)
				);
			}
		}
	}
	assert.ok(successes >= 4000, "all 4000 generated valid documents must parse, parsed " + successes);
	assert.ok(rejections >= 4500, "all 4500 generated invalid documents must be rejected, rejected " + rejections);
	assert.ok(slowest < PARSE_BUDGET_MS, "the slowest parse took " + slowest.toFixed(3) + "ms, above the " + PARSE_BUDGET_MS + "ms sanity budget");
	assert.ok(
		performance.now() - startedAt < TOTAL_FUZZ_BUDGET_MS,
		"the 10000-input pass must stay inside the " + TOTAL_FUZZ_BUDGET_MS + "ms sanity budget"
	);
});

/* Named regression cases kept from the fuzz corpus: each one freezes a
 * behaviour the generators rely on, so a parser change fails loudly here even
 * before the randomised pass runs. */
const REGRESSION_CASES = [
	{
		name: "six-field-bom-and-crlf",
		raw:
			"\uFEFF" +
			[
				"---",
				"name: gdal",
				"description: plain description",
				"license: MIT",
				"metadata:",
				"  category: data",
				"  tags:",
				"    - gis",
				"    - raster",
				"compatibility: dsh >= 0.2",
				"allowed-tools: read",
				"---",
				"",
				"# GDAL",
				"",
				"Body line."
			].join("\r\n") +
			"\r\n",
		expected: {
			name: "gdal",
			description: "plain description",
			content: "# GDAL\n\nBody line.",
			license: "MIT",
			metadata: { category: "data", tags: ["gis", "raster"] },
			fields: ["name", "description", "license", "metadata", "compatibility", "allowed-tools"]
		}
	},
	{
		name: "lenient-inner-quotes-and-raw-backslash",
		raw: [
			"---",
			"name: geopipe-agent",
			"description: " +
				QUOTE +
				"Use when building pipelines, also for validate " +
				QUOTE +
				"not registered" +
				QUOTE +
				" errors, JSON, and \\d regexes." +
				QUOTE,
			"---",
			"",
			"body"
		].join("\n"),
		expected: {
			name: "geopipe-agent",
			description:
				"Use when building pipelines, also for validate " + QUOTE + "not registered" + QUOTE + " errors, JSON, and \\d regexes.",
			content: "body",
			license: null,
			metadata: { tags: [] },
			fields: ["name", "description"]
		}
	},
	{
		name: "single-quoted-doubled-quotes",
		raw: ["---", "name: single-quoted", "description: 'It''s a single-quoted ''description''.'", "---", "", "body"].join("\n"),
		expected: {
			name: "single-quoted",
			description: "It's a single-quoted 'description'.",
			content: "body",
			license: null,
			metadata: { tags: [] },
			fields: ["name", "description"]
		}
	},
	{
		name: "plain-scalar-drops-a-trailing-comment",
		raw: ["---", "name: plain", "description: Plain text with a colon: kept. # dropped", "---", "", "body"].join("\n"),
		expected: {
			name: "plain",
			description: "Plain text with a colon: kept.",
			content: "body",
			license: null,
			metadata: { tags: [] },
			fields: ["name", "description"]
		}
	},
	{
		name: "double-quoted-unicode-escapes",
		raw: ["---", "name: escapes", "description: " + QUOTE + "A \\u00e9 \\U0001F600 \\x41" + QUOTE, "---", "", "body"].join("\n"),
		expected: {
			name: "escapes",
			description: "A \u00e9 \u{1F600} A",
			content: "body",
			license: null,
			metadata: { tags: [] },
			fields: ["name", "description"]
		}
	},
	{
		name: "block-scalar-folded",
		raw: ["---", "name: block", "description: >-", "  folded text", "---", "body"].join("\n"),
		errorPattern: /multi-line block scalars are not supported/u
	},
	{
		name: "unterminated-double-quote",
		raw: "---\nname: valid-name\ndescription: " + QUOTE + "unterminated\n---\nbody",
		errorPattern: /malformed or unterminated double-quoted scalar/u
	},
	{
		name: "unterminated-single-quote",
		raw: "---\nname: valid-name\ndescription: 'unterminated\n---\nbody",
		errorPattern: /malformed or unterminated single-quoted scalar/u
	},
	{
		name: "indented-field-outside-block",
		raw: "---\nname: valid-name\ndescription: a description\n  junk: value\n---\nbody",
		errorPattern: /indented field "junk" outside a nested block/u
	},
	{
		name: "sequence-item-outside-block",
		raw: "---\nname: valid-name\ndescription: a description\n- item\n---\nbody",
		errorPattern: /sequence item outside a nested block/u
	},
	{
		name: "unsupported-escape-sequence",
		raw: "---\nname: valid-name\ndescription: " + QUOTE + "bad \\q escape" + QUOTE + "\n---\nbody",
		errorPattern: /unsupported escape sequence/u
	},
	{
		name: "invalid-unicode-escape",
		raw: "---\nname: valid-name\ndescription: " + QUOTE + "bad \\U00110000 tail" + QUOTE + "\n---\nbody",
		errorPattern: /invalid unicode escape/u
	},
	{
		name: "missing-frontmatter",
		raw: "# no frontmatter\n",
		errorPattern: /missing YAML frontmatter/u
	},
	{
		name: "non-kebab-case-name",
		raw: "---\nname: Bad_Name\ndescription: a description\n---\nbody",
		errorPattern: /"name" must be kebab-case/u
	},
	{
		name: "missing-description",
		raw: "---\nname: valid-name\n---\nbody",
		errorPattern: /"description" is required/u
	}
];

test("parseSkillFile: named regression cases from the fuzz corpus stay stable", () => {
	for (const regression of REGRESSION_CASES) {
		const path = "regression/" + regression.name + "/SKILL.md";
		if (regression.errorPattern !== undefined) {
			assert.throws(
				() => parseSkillFile(regression.raw, path),
				(error) => error instanceof Error && regression.errorPattern.test(error.message) && error.message.includes(path),
				regression.name
			);
			continue;
		}
		const parsed = parseSkillFile(regression.raw, path);
		assert.deepEqual(
			{
				name: parsed.name,
				description: parsed.description,
				content: parsed.content,
				license: parsed.license ?? null,
				metadata: parsed.metadata,
				fields: parsed.frontmatterFields
			},
			regression.expected,
			regression.name
		);
	}
});

/* -------------------------------------------------------------------- */
/* 2. selectSkills / normalizeSelection: selection algebra               */
/* -------------------------------------------------------------------- */

const CATALOG_BY_NAME = new Map(CATALOG.map((skill) => [skill.name, skill]));

function makeRandomConfig(rng) {
	const config = {};
	if (rng.bool(0.35)) config.scenario = rng.pick(SCENARIO_IDS);
	if (rng.bool(0.6)) config.groups = sample(rng, GROUP_IDS, 4);
	if (rng.bool(0.35)) config.skills = sample(rng, CATALOG_NAMES, 5);
	if (rng.bool(0.35)) config.exclude = sample(rng, CATALOG_NAMES, 3);
	return config;
}

function expectedSelectionNames(selection) {
	const only = new Set(selection.only);
	const excluded = new Set(selection.exclude);
	return CATALOG.filter((skill) => {
		if (excluded.has(skill.name)) return false;
		if (only.size > 0) return only.has(skill.name);
		if (selection.groups.length === 0) return true;
		const groups = groupsOf(skill.name);
		return groups.some((group) => selection.groups.includes(group));
	}).map((skill) => skill.name);
}

function namesForGroups(groups) {
	return selectSkills(CATALOG, normalizeSelection({ groups }, CATALOG)).map((skill) => skill.name);
}

function trySelect(selection) {
	try {
		return selectSkills(CATALOG, selection);
	} catch (error) {
		assert.match(error.message, /selects no skill/u);
		return undefined;
	}
}

test("selectSkills: generated configs match the documented predicate and keep catalog order", () => {
	const rng = makeRng(0x5eed0002);
	for (let iteration = 0; iteration < 400; iteration++) {
		const config = makeRandomConfig(rng);
		const selection = normalizeSelection(config, CATALOG);
		const expected = expectedSelectionNames(selection);
		const selected = trySelect(selection);
		const label = "iteration " + iteration + " config " + JSON.stringify(config);
		if (expected.length === 0) {
			assert.equal(selected, undefined, label + ": selectSkills returned a value although every skill is filtered out");
			continue;
		}
		assert.notEqual(selected, undefined, label + ": selectSkills threw although " + expected.length + " skills match");
		assert.deepEqual(selected.map((skill) => skill.name), expected, label + ": selection predicate mismatch");
		assert.deepEqual(selected.map((skill) => skill.name), sortedUnique(selected.map((skill) => skill.name)), label + ": catalog order was not preserved");
		for (const skill of selected) assert.equal(CATALOG_BY_NAME.get(skill.name), skill, label + ": selected an object outside the catalog");
		assert.deepEqual(selectSkills(CATALOG, selection).map((skill) => skill.name), expected, label + ": a second call must be deterministic");
	}
});

test("selectSkills: union of groups is commutative and associative", () => {
	const rng = makeRng(0x5eed0006);
	for (let iteration = 0; iteration < 300; iteration++) {
		const groupsA = sample(rng, GROUP_IDS, 4);
		const groupsB = sample(rng, GROUP_IDS, 4);
		const groupsC = sample(rng, GROUP_IDS, 4);
		const label = "iteration " + iteration;
		assert.deepEqual(namesForGroups([...groupsA, ...groupsB]), namesForGroups([...groupsB, ...groupsA]), label + ": group union is not commutative");
		const all = sortedUnique([...groupsA, ...groupsB, ...groupsC]);
		const leftUnion = sortedUnique([...groupsA, ...groupsB]);
		assert.deepEqual(namesForGroups([...leftUnion, ...groupsC]), namesForGroups(all), label + ": group union is not associative (left)");
		const rightUnion = sortedUnique([...groupsB, ...groupsC]);
		assert.deepEqual(namesForGroups([...groupsA, ...rightUnion]), namesForGroups(all), label + ": group union is not associative (right)");
	}
});

test("selectSkills: an explicit skill list wins over groups and scenario, exclude still applies last", () => {
	const rng = makeRng(0x5eed0003);
	for (let iteration = 0; iteration < 200; iteration++) {
		const config = { groups: sample(rng, GROUP_IDS, 4), skills: sample(rng, CATALOG_NAMES, 5, false) };
		if (rng.bool(0.5)) config.scenario = rng.pick(SCENARIO_IDS);
		if (rng.bool(0.5)) config.exclude = sample(rng, CATALOG_NAMES, 3);
		const selection = normalizeSelection(config, CATALOG);
		const excluded = new Set(config.exclude ?? []);
		const expected = CATALOG_NAMES.filter((name) => config.skills.includes(name) && !excluded.has(name));
		const label = "iteration " + iteration + " config " + JSON.stringify(config);
		if (expected.length === 0) {
			assert.throws(() => selectSkills(CATALOG, selection), /selects no skill/u, label);
			continue;
		}
		const selected = selectSkills(CATALOG, selection).map((skill) => skill.name);
		assert.deepEqual(selected, expected, label + ": the explicit allow list must win and keep catalog order");
		for (const name of selected) assert.ok(config.skills.includes(name), label + ": selected a skill outside the allow list");
		for (const name of excluded) assert.ok(!selected.includes(name), label + ": exclude was not applied last");
	}
});

test("selectSkills: exclude is applied after the group union", () => {
	const rng = makeRng(0x5eed0007);
	for (let iteration = 0; iteration < 200; iteration++) {
		const groups = sample(rng, GROUP_IDS, 4);
		const baseNames = namesForGroups(groups);
		const excludes = sample(rng, baseNames, 3, false);
		const selection = normalizeSelection({ groups, exclude: excludes }, CATALOG);
		const expected = baseNames.filter((name) => !excludes.includes(name));
		const label = "iteration " + iteration + " groups " + JSON.stringify(groups) + " exclude " + JSON.stringify(excludes);
		if (expected.length === 0) {
			assert.throws(() => selectSkills(CATALOG, selection), /selects no skill/u, label);
			continue;
		}
		const selected = selectSkills(CATALOG, selection).map((skill) => skill.name);
		assert.deepEqual(selected, expected, label + ": exclude was not applied to the group union");
		for (const name of excludes) assert.ok(!selected.includes(name), label + ": excluded " + name + " stayed visible");
	}
});

test("selectSkills: group selection is monotone, idempotent and duplicate-insensitive", () => {
	const rng = makeRng(0x5eed0004);
	for (let iteration = 0; iteration < 150; iteration++) {
		const left = sample(rng, GROUP_IDS, 4);
		const right = sample(rng, GROUP_IDS, 4);
		const union = sortedUnique([...left, ...right]);
		const label = "iteration " + iteration + " left " + JSON.stringify(left) + " right " + JSON.stringify(right);
		const leftNames = namesForGroups(left);
		const unionNames = new Set(namesForGroups(union));
		if (left.length > 0) {
			for (const name of leftNames) assert.ok(unionNames.has(name), label + ": adding groups dropped " + name);
		} else {
			assert.deepEqual(leftNames, CATALOG_NAMES, label + ": an empty group list must select the whole catalog");
			assert.ok(unionNames.size <= leftNames.length, label + ": a group union cannot exceed the whole catalog");
		}
		assert.deepEqual(namesForGroups([...left, ...left]), leftNames, label + ": duplicated groups changed the result");
		const selection = normalizeSelection({ groups: left }, CATALOG);
		const selected = selectSkills(CATALOG, selection);
		assert.deepEqual(selectSkills(selected, selection), selected, label + ": selectSkills is not idempotent");
		assert.deepEqual(normalizeSelection({ groups: left }, CATALOG), selection, label + ": normalizeSelection is not deterministic");
	}
});

test("normalizeSelection: unknown names and malformed configs are rejected, never silently ignored", () => {
	const rng = makeRng(0x5eed0005);
	const known = new Set(CATALOG_NAMES);
	for (let iteration = 0; iteration < 100; iteration++) {
		const unknownSkill = "ghost-skill-" + iteration + "-" + rng.int(1000).toString(36);
		assert.equal(known.has(unknownSkill), false);
		assert.throws(() => normalizeSelection({ skills: [unknownSkill] }, CATALOG), /unknown skill/u, "skills allow list");
		assert.throws(() => normalizeSelection({ exclude: [unknownSkill] }, CATALOG), /unknown skill/u, "exclude list");
		assert.throws(() => normalizeSelection({ groups: ["ghost-group-" + iteration] }, CATALOG), /unknown group/u);
	}
	const malformedConfigs = [
		{ groups: "data" },
		{ groups: [""] },
		{ groups: [7] },
		{ skills: "" },
		{ skills: [""] },
		{ skills: [null] },
		{ exclude: [false] },
		{ scenario: "webb" },
		{ scenario: 7 }
	];
	for (const config of malformedConfigs) {
		assert.throws(
			() => normalizeSelection(config, CATALOG),
			(error) =>
				error instanceof Error &&
				(error.message.includes("unknown scenario") || error.message.includes("must be an array of non-empty strings")),
			"malformed config " + JSON.stringify(config)
		);
	}
	assert.deepEqual(normalizeSelection(undefined, CATALOG), { groups: [], only: [], exclude: [], scenario: null });
	assert.deepEqual(normalizeSelection({}, CATALOG), { groups: [], only: [], exclude: [], scenario: null });
});

test("normalizeSelection: scenario presets expand to their documented group sets", () => {
	for (const scenario of SCENARIO_IDS) {
		const selection = normalizeSelection({ scenario }, CATALOG);
		assert.deepEqual(selection.groups, [...SCENARIO_PRESETS[scenario]], scenario + ": preset group set mismatch");
		assert.equal(selection.scenario, scenario);
		assert.deepEqual(selectSkills(CATALOG, selection).map((skill) => skill.name), expectedSelectionNames(selection), scenario + ": wrong skills");
	}
	const all = selectSkills(CATALOG, normalizeSelection({ scenario: "all" }, CATALOG));
	assert.equal(all.length, CATALOG.length);
	assert.deepEqual(all.map((skill) => skill.name), CATALOG_NAMES);
	for (let index = 0; index < all.length; index++) assert.equal(all[index], CATALOG[index], "selecting everything must return catalog objects in order");
});

test("selectSkills: an empty config selects the whole catalog in catalog order", () => {
	const selected = selectSkills(CATALOG, normalizeSelection(undefined, CATALOG));
	assert.equal(selected.length, CATALOG.length);
	assert.ok(selected.length > 0);
	assert.deepEqual(selected.map((skill) => skill.name), CATALOG_NAMES);
	assert.deepEqual(selected.map((skill) => skill.name), sortedUnique(CATALOG_NAMES));
});

/* -------------------------------------------------------------------- */
/* 3. citations: generated guidance corpora                              */
/* -------------------------------------------------------------------- */

function escapeRegExp(value) {
	let output = "";
	for (const character of value) {
		output += ".^$*+?()[]{}|\\".includes(character) ? "\\" + character : character;
	}
	return output;
}

function containsVersionToken(text, version) {
	return new RegExp("(?<![\\d.])" + escapeRegExp(version) + "(?![\\d.])", "u").test(text);
}

function makeAdaptationText(rng, skillNames, ghostNames, versionPool, twoPartPool) {
	const segments = [];
	const refs = [];
	const versions = [];
	const twoParts = [];
	const pointerCount = rng.intBetween(1, 2);
	for (let index = 0; index < pointerCount; index++) {
		const name = rng.pick(rng.bool(0.6) ? skillNames : ghostNames);
		refs.push(name);
		segments.push(LOAD_PREFIX + name + TICK);
	}
	const exampleCount = rng.intBetween(1, 2);
	for (let index = 0; index < exampleCount; index++) {
		const name = rng.pick(rng.bool(0.6) ? skillNames : ghostNames);
		refs.push(name);
		segments.push("skill({ name: " + QUOTE + name + QUOTE + " })");
	}
	const versionCount = rng.intBetween(1, 3);
	for (let index = 0; index < versionCount; index++) {
		const version = rng.pick(versionPool);
		versions.push(version);
		segments.push(version);
	}
	const twoPartCount = rng.intBetween(0, 2);
	for (let index = 0; index < twoPartCount; index++) {
		const token = rng.pick(twoPartPool);
		twoParts.push(token);
		segments.push(token);
	}
	return { text: shuffle(rng, segments).join(" "), refs, versions, twoParts };
}

test("citationProblems: generated guidance reports exactly the dangling tools and drifted versions", () => {
	const rng = makeRng(0x5eed0009);
	const workspace = mkdtempSync(join(tmpdir(), "opengis-property-citations-"));
	try {
		const skillNames = [];
		const corpusByName = new Map();
		for (let index = 0; index < 6; index++) {
			const name = "cited-skill-" + index;
			const directory = join(workspace, name);
			mkdirSync(directory, { recursive: true });
			const corpus = "# " + name + "\n\nDocuments version 1." + index + ".3 in its guidance.";
			writeFileSync(join(directory, "SKILL.md"), corpus, "utf8");
			let corpusText = corpus;
			if (index === 0) {
				const notes = "Reference notes cite version 1.0.0 here.";
				writeFileSync(join(directory, "reference.md"), notes, "utf8");
				corpusText = corpus + "\n" + notes;
			}
			if (index === 1) {
				const notes = "Deep dive into version 2.4.6 behaviour.";
				writeFileSync(join(directory, "reference.md"), notes, "utf8");
				corpusText = corpus + "\n" + notes;
			}
			corpusByName.set(name, corpusText);
			skillNames.push(name);
		}
		const skills = skillNames.map((name) => ({ name, directory: join(workspace, name) }));
		const knownNames = new Set(skillNames);
		const ghostNames = ["ghost-skill-one", "ghost-skill-two", "ghost-skill-three"];
		const documentedVersions = ["1.0.3", "1.1.3", "1.2.3", "1.3.3", "1.4.3", "1.5.3", "1.0.0", "2.4.6"];
		const driftVersions = ["7.5.3", "8.6.4", "9.7.5"];
		const versionPool = [...documentedVersions, ...driftVersions];
		const twoPartPool = ["2.4", "3.5", "6.1", "7.5", "8.6"];
		for (let iteration = 0; iteration < 150; iteration++) {
			const label = "iteration " + iteration;
			const expectedUnknown = [];
			const expectedDrift = [];
			const expectedWarnings = [];
			const adaptations = [];
			const adaptationCount = rng.intBetween(1, 3);
			for (let adaptationIndex = 0; adaptationIndex < adaptationCount; adaptationIndex++) {
				const skillName = rng.pick(skillNames);
				const generated = makeAdaptationText(rng, skillNames, ghostNames, versionPool, twoPartPool);
				const from = "adaptations/" + skillName + ".md";
				const corpus = corpusByName.get(skillName);
				for (const name of generated.refs) {
					if (!knownNames.has(name)) expectedUnknown.push(from + "|" + name);
				}
				const exactVersions = sortedUnique(generated.versions);
				for (const version of exactVersions) {
					if (!containsVersionToken(corpus, version)) expectedDrift.push(from + "|" + version);
				}
				for (const token of generated.twoParts) {
					if (exactVersions.includes(token)) continue;
					if (exactVersions.some((knownVersion) => knownVersion.startsWith(token + "."))) continue;
					if (containsVersionToken(corpus, token)) continue;
					expectedWarnings.push(from + "|" + token);
				}
				adaptations.push({ name: skillName, text: generated.text });
			}
			let common;
			if (rng.bool(0.5)) {
				const segments = [];
				const commonCount = rng.intBetween(1, 2);
				for (let index = 0; index < commonCount; index++) {
					const name = rng.pick(rng.bool(0.5) ? skillNames : ghostNames);
					if (rng.bool(0.5)) segments.push(LOAD_PREFIX + name + TICK);
					else segments.push("skill({ name: " + QUOTE + name + QUOTE + " })");
					if (!knownNames.has(name)) expectedUnknown.push("adaptations/common.md|" + name);
				}
				segments.push(rng.pick(versionPool));
				common = segments.join(" ");
			}
			const { errors, warnings } = citationProblems({ skills, adaptations, common });
			const actualUnknown = errors
				.filter((error) => error.kind === "unknown-skill")
				.map((error) => error.from + "|" + error.ref)
				.sort();
			const actualDrift = errors
				.filter((error) => error.kind === "version-drift")
				.map((error) => error.from + "|" + error.ref)
				.sort();
			const context = "\n  adaptations: " + JSON.stringify(adaptations) + "\n  common: " + JSON.stringify(common);
			assert.deepEqual(actualUnknown, expectedUnknown.sort(), label + ": unknown-skill problems differ" + context);
			assert.deepEqual(actualDrift, expectedDrift.sort(), label + ": version-drift problems differ" + context);
			assert.deepEqual(
				warnings.map((warning) => warning.from + "|" + warning.ref).sort(),
				expectedWarnings.sort(),
				label + ": two-part warnings differ" + context
			);
			assert.equal(errors.length, actualUnknown.length + actualDrift.length, label + ": citationProblems returned an unexpected error kind");
			for (const error of errors) {
				assert.ok(typeof error.message === "string" && error.message.length > 0, label + ": empty error message");
				assert.ok(error.message.includes(error.ref), label + ": message does not name the reference " + error.ref);
			}
		}
	} finally {
		rmSync(workspace, { recursive: true, force: true });
	}
});

test("citationProblems: a cited tool missing from the catalog always produces a problem", () => {
	const workspace = mkdtempSync(join(tmpdir(), "opengis-property-citations-fixed-"));
	try {
		const directory = join(workspace, "gdal");
		mkdirSync(directory, { recursive: true });
		writeFileSync(join(directory, "SKILL.md"), "# gdal\n\nDocuments version 3.13.3 in its guidance.", "utf8");
		const skills = [{ name: "gdal", directory }];
		const pointerCase = citationProblems({ skills, adaptations: [{ name: "gdal", text: LOAD_PREFIX + "ghost-skill" + TICK }], common: undefined });
		assert.equal(pointerCase.errors.length, 1, "a dangling pointer must produce exactly one problem");
		assert.deepEqual(
			{ from: pointerCase.errors[0].from, ref: pointerCase.errors[0].ref, kind: pointerCase.errors[0].kind },
			{ from: "adaptations/gdal.md", ref: "ghost-skill", kind: "unknown-skill" }
		);
		const exampleCase = citationProblems({
			skills,
			adaptations: [{ name: "gdal", text: "skill({ name: " + QUOTE + "ghost-skill" + QUOTE + " })" }],
			common: undefined
		});
		assert.equal(exampleCase.errors.length, 1, "a dangling example must produce exactly one problem");
		assert.equal(exampleCase.errors[0].kind, "unknown-skill");
		const documentedCase = citationProblems({ skills, adaptations: [{ name: "gdal", text: "cites version 3.13.3 in prose" }], common: undefined });
		assert.deepEqual(documentedCase, { errors: [], warnings: [] }, "a documented version must not drift");
		const driftCase = citationProblems({ skills, adaptations: [{ name: "gdal", text: "cites version 9.9.9 in prose" }], common: undefined });
		assert.equal(driftCase.errors.length, 1, "an undocumented exact version must produce exactly one problem");
		assert.equal(driftCase.errors[0].kind, "version-drift");
		assert.equal(driftCase.errors[0].ref, "9.9.9");
		const knownCase = citationProblems({
			skills,
			adaptations: [{ name: "gdal", text: LOAD_PREFIX + "gdal" + TICK + " and skill({ name: " + QUOTE + "gdal" + QUOTE + " })" }],
			common: LOAD_PREFIX + "gdal" + TICK
		});
		assert.deepEqual(knownCase, { errors: [], warnings: [] }, "a cited bundled tool must never be reported");
		const commonCase = citationProblems({ skills, adaptations: [], common: LOAD_PREFIX + "ghost-skill" + TICK });
		assert.equal(commonCase.errors.length, 1);
		assert.equal(commonCase.errors[0].from, "adaptations/common.md");
	} finally {
		rmSync(workspace, { recursive: true, force: true });
	}
});

test("normalizeCitationText: idempotent over generated markdown corpora", () => {
	const rng = makeRng(0x5eed0010);
	const pieces = ["# Heading", "text", "", "  indented", "\tTab", "CRLF line", "\u00e9", "a\r\nb", "\r", "trailing  ", LOAD_PREFIX + "x" + TICK];
	const joiners = ["\n", "\r\n", "\r", " \n"];
	for (let iteration = 0; iteration < 500; iteration++) {
		const count = rng.intBetween(0, 8);
		const parts = [];
		for (let index = 0; index < count; index++) {
			parts.push(rng.pick(pieces));
			if (index < count - 1) parts.push(rng.pick(joiners));
		}
		const raw = parts.join("");
		const normalized = normalizeCitationText(raw);
		assert.equal(normalizeCitationText(normalized), normalized, "iteration " + iteration + ": normalizeCitationText is not idempotent");
		assert.ok(!normalized.includes("\r"), "iteration " + iteration + ": normalization left a CR behind");
		assert.equal(normalized, normalized.trim(), "iteration " + iteration + ": normalization left edge whitespace");
	}
});

/* -------------------------------------------------------------------- */
/* 4. catalog: generated README sections                                */
/* -------------------------------------------------------------------- */

const DESC_START = ["a", "b", "Z", "0", "\u00e9"];
const DESC_MIDDLE = ["a", "b", "Z", "0", "7", " ", "|", "-", ":", "(", ")", "\u00e9", "\u2713", "!", "?", "/"];

function makeTableDescription(rng) {
	let text = rng.pick(DESC_START);
	const length = rng.intBetween(1, 24);
	for (let index = 0; index < length; index++) text += rng.pick(DESC_MIDDLE);
	return text + rng.pick(DESC_START);
}

function makeSkillSet(rng, prefix) {
	const taken = new Set();
	const skills = [];
	const size = rng.intBetween(0, 12);
	for (let index = 0; index < size; index++) skills.push({ name: makeUniqueName(rng, taken, prefix), description: makeTableDescription(rng) });
	return skills;
}

function makeSyntheticReadme(rng, skills) {
	const pre = "<!-- sentinel-pre -->\n# Synthetic README\n\nIntro paragraph.\n\n";
	const middle = "\n\nMiddle paragraph with a [relative link](reference/guide.md) and inline code.\n\n";
	const post = "\n\n<!-- sentinel-post -->\n";
	const table = renderSkillTable(skills);
	const count = renderSkillCount(skills);
	return rng.bool(0.5) ? pre + count + middle + table + post : pre + table + middle + count + post;
}

function parseSkillTable(section, label) {
	const lines = section.split("\n");
	assert.equal(lines[0], TABLE_START, label + ": the table section does not open with its marker");
	assert.equal(lines[lines.length - 1], TABLE_END, label + ": the table section does not close with its marker");
	assert.equal(lines[1], "| Skill | Description (upstream frontmatter) |", label + ": unexpected table header");
	assert.equal(lines[2], "| --- | --- |", label + ": unexpected table separator");
	return lines.slice(3, -1).map((line, row) => {
		assert.ok(line.startsWith("| ") && line.endsWith(" |"), label + ": malformed table row " + JSON.stringify(line));
		const cells = line.slice(2, -2).split("|");
		const nameCell = cells.shift().trim();
		assert.ok(nameCell.startsWith(TICK) && nameCell.endsWith(TICK), label + ": row " + row + " name cell is not a code span");
		const descriptionCell = cells.join("|").trim().replaceAll("\\|", "|");
		return { name: nameCell.slice(1, -1), description: descriptionCell };
	});
}

function parseSkillCountSection(section) {
	const lines = section.split("\n");
	assert.equal(lines[0], COUNT_START, "the count section does not open with its marker");
	assert.equal(lines[lines.length - 1], COUNT_END, "the count section does not close with its marker");
	const match = /(\d+)/u.exec(lines[1]);
	assert.ok(match !== null, "unexpected skill-count line " + JSON.stringify(lines[1]));
	return Number.parseInt(match[1], 10);
}

function countOccurrences(text, needle) {
	let count = 0;
	let index = text.indexOf(needle);
	while (index !== -1) {
		count++;
		index = text.indexOf(needle, index + needle.length);
	}
	return count;
}

test("renderSkillTable/renderSkillCount: generated skill sets round-trip through a synthetic README", () => {
	const rng = makeRng(0x5eed0011);
	for (let iteration = 0; iteration < 120; iteration++) {
		const label = "iteration " + iteration;
		const skills = makeSkillSet(rng, "readme");
		const readme = makeSyntheticReadme(rng, skills);
		const sections = readGeneratedSections(readme);
		assert.equal(sections.count, renderSkillCount(skills), label + ": count section mismatch");
		assert.equal(sections.table, renderSkillTable(skills), label + ": table section mismatch");
		assert.deepEqual(parseSkillTable(sections.table, label), skills, label + ": the rendered table did not round-trip");
		assert.equal(parseSkillCountSection(sections.count), skills.length, label + ": the rendered count did not round-trip");
		assert.equal(replaceGeneratedSections(readme, skills), readme, label + ": replacing an already-correct README must be a no-op");
		const replacement = makeSkillSet(rng, "rebuild");
		const rebuilt = replaceGeneratedSections(readme, replacement);
		const rebuiltSections = readGeneratedSections(rebuilt);
		assert.equal(rebuiltSections.count, renderSkillCount(replacement), label + ": rebuilt count section mismatch");
		assert.equal(rebuiltSections.table, renderSkillTable(replacement), label + ": rebuilt table section mismatch");
		assert.deepEqual(parseSkillTable(rebuiltSections.table, label), replacement, label + ": the rebuilt table did not round-trip");
		assert.equal(parseSkillCountSection(rebuiltSections.count), replacement.length, label + ": the rebuilt count did not round-trip");
		assert.equal(replaceGeneratedSections(rebuilt, replacement), rebuilt, label + ": a second replace must be idempotent");
		assert.ok(rebuilt.startsWith("<!-- sentinel-pre -->"), label + ": the leading text was not preserved");
		assert.ok(rebuilt.endsWith("<!-- sentinel-post -->\n"), label + ": the trailing text was not preserved");
		for (const marker of [COUNT_START, COUNT_END, TABLE_START, TABLE_END]) {
			assert.equal(countOccurrences(rebuilt, marker), 1, label + ": marker " + marker + " was not preserved exactly once");
		}
	}
});

test("readGeneratedSections/replaceGeneratedSections: broken marker pairs are rejected", () => {
	const skills = [
		{ name: "alpha", description: "first description" },
		{ name: "beta", description: "second description" }
	];
	const readme = makeSyntheticReadme(makeRng(0x5eed0012), skills);
	assert.throws(() => readGeneratedSections(readme.replace(COUNT_END, "")), /missing generated README marker/u);
	assert.throws(() => readGeneratedSections(readme.replace(TABLE_END, "")), /missing generated README marker/u);
	assert.throws(() => readGeneratedSections(readme.replace(COUNT_START, COUNT_START + "\n" + COUNT_START)), /duplicate generated README marker/u);
	assert.throws(() => readGeneratedSections(readme.replace(TABLE_START, TABLE_START + "\n" + TABLE_START)), /duplicate generated README marker/u);
	assert.throws(() => replaceGeneratedSections("no markers here", skills), /missing generated README marker/u);
});

/* -------------------------------------------------------------------- */
/* 5. markdown-links: generated trees under mkdtemp                     */
/* -------------------------------------------------------------------- */

function toPosix(value) {
	return value.split(sep).join("/");
}

test("findMarkdownLinkProblems: generated relative links yield one problem per broken target", () => {
	const root = mkdtempSync(join(tmpdir(), "opengis-property-links-"));
	const outside = mkdtempSync(join(tmpdir(), "opengis-property-links-outside-"));
	try {
		const fromFile = join(root, "a", "b", "doc.md");
		const existing = ["a/ok.md", "a/space name.md", "a/b/local.md", "deep/x/y/nested.md", "README.md"];
		for (const relativePath of existing) {
			const absolute = join(root, ...relativePath.split("/"));
			mkdirSync(dirname(absolute), { recursive: true });
			writeFileSync(absolute, "# " + relativePath + "\n", "utf8");
		}
		mkdirSync(dirname(fromFile), { recursive: true });
		writeFileSync(fromFile, "# from\n", "utf8");
		const outsideFile = join(outside, "outside.md");
		writeFileSync(outsideFile, "# outside\n", "utf8");

		const goodTargets = ["../ok.md", "../space%20name.md", "../../deep/x/y/nested.md", "local.md", "../../README.md"];
		const fragmentTargets = goodTargets.map((target) => target + "#section");
		const missingTargets = ["missing-one.md", "../missing-two.md", "deep/missing-three.md"];
		const escapeTarget = toPosix(relative(dirname(fromFile), outsideFile));
		const absoluteTarget = "/opengis-property-absolute-missing.md";
		const malformedTarget = "bad%E0%A4%A.md";
		const markdown = [
			...goodTargets.map((target) => "[good](" + target + ")"),
			...fragmentTargets.map((target) => "[good-fragment](" + target + ")"),
			"[ignored](#fragment-only)",
			"[ignored](https://example.com/page.md)",
			"[ignored](mailto:someone@example.com)",
			...missingTargets.map((target) => "[missing](" + target + ")"),
			"[escape](" + escapeTarget + ")",
			"[absolute](" + absoluteTarget + ")",
			"[malformed](" + malformedTarget + ")"
		].join("\n");
		const expectedLinks = [...goodTargets, ...fragmentTargets, ...missingTargets, escapeTarget, absoluteTarget, malformedTarget];
		assert.deepEqual(relativeMarkdownLinks(markdown), expectedLinks, "the link scanner changed which targets it reports");
		const problems = findMarkdownLinkProblems(fromFile, markdown, root);
		assert.equal(problems.length, missingTargets.length + 3, "unexpected problem count:\n" + problems.join("\n"));
		for (const target of missingTargets) {
			assert.equal(
				problems.filter((problem) => problem.includes("broken link " + target)).length,
				1,
				target + " must produce exactly one broken-link problem"
			);
		}
		assert.equal(problems.filter((problem) => problem.includes("link escapes " + root + ": " + escapeTarget)).length, 1, "escaping link");
		assert.equal(problems.filter((problem) => problem.includes("link escapes " + root + ": " + absoluteTarget)).length, 1, "absolute link");
		assert.equal(problems.filter((problem) => problem.includes("invalid URL encoding")).length, 1, "malformed encoding");
		for (const target of [...goodTargets, ...fragmentTargets]) {
			assert.equal(problems.filter((problem) => problem.includes(target)).length, 0, "existing target " + target + " must not produce a problem");
		}
		for (const target of goodTargets) {
			const resolved = resolveMarkdownLink(fromFile, target);
			assert.equal(resolved.fragment, "", target + ": unexpected fragment");
			assert.ok(existsSync(resolved.path), target + " did not resolve to an existing file");
			assert.ok(isInsideDirectory(root, resolved.path), target + " resolved outside its root");
		}
		for (const target of fragmentTargets) assert.equal(resolveMarkdownLink(fromFile, target).fragment, "section");
		assert.deepEqual(resolveMarkdownLink(fromFile, "#section"), { path: fromFile, fragment: "section" });
		assert.deepEqual(resolveMarkdownLink(fromFile, "../ok.md"), { path: join(root, "a", "ok.md"), fragment: "" });
		assert.equal(isInsideDirectory(root, outsideFile), false);

		const existingAbsolute = existing.map((relativePath) => join(root, ...relativePath.split("/")));
		for (let round = 0; round < 80; round++) {
			const rng = makeRng(0x5eed0100 + round);
			const label = "round " + round;
			const parts = [];
			for (const absolute of sample(rng, existingAbsolute, 3, false)) {
				const target = toPosix(relative(dirname(fromFile), absolute));
				const fragment = rng.bool(0.4) ? "#anchor" : "";
				parts.push("[good](" + target + fragment + ")");
			}
			const missing = [];
			const missingCount = rng.intBetween(1, 3);
			for (let index = 0; index < missingCount; index++) {
				const target = "generated-missing-" + round + "-" + index + ".md";
				const relativeTarget = toPosix(relative(dirname(fromFile), join(root, "a", "b", target)));
				missing.push(relativeTarget);
				parts.push("[missing](" + relativeTarget + ")");
			}
			const roundProblems = findMarkdownLinkProblems(fromFile, parts.join("\n"), root);
			assert.equal(roundProblems.length, missing.length, label + ": unexpected problem count:\n" + roundProblems.join("\n"));
			for (const target of missing) {
				assert.equal(roundProblems.filter((problem) => problem.includes("broken link " + target)).length, 1, label + ": " + target);
			}
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
		rmSync(outside, { recursive: true, force: true });
	}
});

/* -------------------------------------------------------------------- */
/* 6. catalog and fuzz-harness regressions                               */
/* -------------------------------------------------------------------- */

test("canonicalVendoredBytes keeps legacy-encoded bytes intact and normalizes only valid UTF-8 text", () => {
	const gbk = Buffer.from([0xb8, 0xf1, 0xbc, 0xfe, 0x0d, 0x0a]);
	assert.deepEqual(canonicalVendoredBytes(gbk), gbk, "GBK bytes with CRLF must be returned unchanged, not replaced with U+FFFD");
	const binary = Buffer.from([0x61, 0x0d, 0x00, 0x62]);
	assert.deepEqual(canonicalVendoredBytes(binary), binary, "a NUL byte still marks a binary file");
	const invalidUtf8 = Buffer.from([0x61, 0xff, 0x0d, 0x0a]);
	assert.deepEqual(canonicalVendoredBytes(invalidUtf8), invalidUtf8, "any invalid UTF-8 sequence disables text normalization");
	assert.deepEqual(canonicalVendoredBytes(Buffer.from("a\r\nb\r\n")), Buffer.from("a\nb\n"));
	assert.deepEqual(canonicalVendoredBytes(Buffer.from("plain\nlf\n")), Buffer.from("plain\nlf\n"));
	const bomText = Buffer.from("\uFEFFa\r\nb");
	assert.deepEqual(canonicalVendoredBytes(bomText), Buffer.from("\uFEFFa\nb"), "a UTF-8 BOM survives CRLF normalization");
	const bomBytes = Buffer.from([0xef, 0xbb, 0xbf, 0x61]);
	assert.deepEqual(canonicalVendoredBytes(bomBytes), bomBytes, "a BOM-only prefix is not stripped");
	const loneCr = Buffer.from("a\rb");
	assert.deepEqual(canonicalVendoredBytes(loneCr), loneCr, "only CRLF pairs are collapsed");
});

test("persistCounterexample writes only when OPENGIS_PERSIST_COUNTEREXAMPLE names a directory", () => {
	const saved = process.env.OPENGIS_PERSIST_COUNTEREXAMPLE;
	const directory = mkdtempSync(join(tmpdir(), "opengis-property-persist-"));
	try {
		delete process.env.OPENGIS_PERSIST_COUNTEREXAMPLE;
		assert.equal(persistCounterexample("parseSkillFile", { name: "unexpected-success" }), undefined);
		assert.equal(existsSync(join(ROOT, "test", "fixtures", "property-corpus.json")), false, "a failing property must not dirty the repository");
		process.env.OPENGIS_PERSIST_COUNTEREXAMPLE = "";
		assert.equal(persistCounterexample("parseSkillFile", { name: "unexpected-success" }), undefined, "an empty variable disables persistence");
		const target = join(directory, "nested", "out");
		process.env.OPENGIS_PERSIST_COUNTEREXAMPLE = target;
		const path = persistCounterexample("parseSkillFile", { name: "unexpected-rejection", detail: "boom" });
		assert.equal(path, join(target, "property-corpus.json"));
		assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), {
			suite: "parseSkillFile",
			seeded: true,
			counterexamples: [{ name: "unexpected-rejection", detail: "boom" }]
		});
	} finally {
		if (saved === undefined) delete process.env.OPENGIS_PERSIST_COUNTEREXAMPLE;
		else process.env.OPENGIS_PERSIST_COUNTEREXAMPLE = saved;
		rmSync(directory, { recursive: true, force: true });
	}
});
