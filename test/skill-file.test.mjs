import assert from "node:assert/strict";
import test from "node:test";
import { isSkillName, parseSkillFile } from "../lib/skill-file.js";

const QUOTED = String.raw`---
name: gdal
description: "Use when processing raster — with an escaped \"quote\" and unicode \u00e9."
tags:
  - gis
  - raster
---

# GDAL

Body line.
`;

test("parses a single-line quoted description and strips the frontmatter", () => {
	const parsed = parseSkillFile(QUOTED, "gdal/SKILL.md");
	assert.equal(parsed.name, "gdal");
	assert.equal(parsed.description, 'Use when processing raster — with an escaped "quote" and unicode é.');
	assert.equal(parsed.content, "# GDAL\n\nBody line.");
});

test("strips a UTF-8 BOM before reading the frontmatter", () => {
	const parsed = parseSkillFile("\uFEFF" + QUOTED, "bom/SKILL.md");
	assert.equal(parsed.name, "gdal");
	assert.equal(parsed.content, "# GDAL\n\nBody line.");
});

test("accepts CRLF line endings and normalizes the body to LF", () => {
	const parsed = parseSkillFile(QUOTED.replaceAll("\n", "\r\n"), "crlf/SKILL.md");
	assert.equal(parsed.name, "gdal");
	assert.equal(parsed.description, 'Use when processing raster — with an escaped "quote" and unicode é.');
	assert.equal(parsed.content, "# GDAL\n\nBody line.");
});

test("parses single-quoted scalars with doubled quotes", () => {
	const raw = String.raw`---
name: single-quoted
description: 'It''s a single-quoted ''description''.'
---

body
`;
	const parsed = parseSkillFile(raw, "single-quoted/SKILL.md");
	assert.equal(parsed.description, "It's a single-quoted 'description'.");
});

test("parses plain scalars and drops a trailing comment", () => {
	const raw = String.raw`---
name: plain
description: Plain description with a colon: and dashes. # ignored comment
---

body
`;
	const parsed = parseSkillFile(raw, "plain/SKILL.md");
	assert.equal(parsed.description, "Plain description with a colon: and dashes.");
});

test("rejects missing frontmatter", () => {
	assert.throws(() => parseSkillFile("# no frontmatter\n", "bad/SKILL.md"), /missing YAML frontmatter/u);
});

test("rejects a non-kebab-case name", () => {
	const raw = "---\nname: Bad_Name\ndescription: d\n---\nbody";
	assert.throws(() => parseSkillFile(raw, "bad/SKILL.md"), /"name" must be kebab-case/u);
});

test("rejects a missing or empty description", () => {
	assert.throws(() => parseSkillFile("---\nname: valid\n---\nbody", "missing/SKILL.md"), /"description" is required/u);
	assert.throws(() => parseSkillFile('---\nname: valid\ndescription: ""\n---\nbody', "empty/SKILL.md"), /"description" is required/u);
});

test("rejects unterminated quoted scalars", () => {
	const raw = '---\nname: valid\ndescription: "unterminated\n---\nbody';
	assert.throws(() => parseSkillFile(raw, "unterminated/SKILL.md"), /malformed or unterminated double-quoted scalar/u);
});

test("rejects block scalars instead of silently truncating them", () => {
	const raw = "---\nname: block\ndescription: >-\n  folded text\n---\nbody";
	assert.throws(() => parseSkillFile(raw, "block/SKILL.md"), /multi-line block scalars are not supported/u);
});

test("tolerates unescaped inner quotes the way upstream writes long descriptions", () => {
	const raw = '---\nname: geopipe-agent\ndescription: "Use when building pipelines — also for validate "not registered" errors, {"workspace":{...}} JSON, and \\d regexes; no \\q escape is decoded."\n---\n\nbody\n';
	const parsed = parseSkillFile(raw, "geopipe-agent/SKILL.md");
	assert.equal(
		parsed.description,
		'Use when building pipelines — also for validate "not registered" errors, {"workspace":{...}} JSON, and \\d regexes; no \\q escape is decoded.'
	);
});

test("rejects a quoted scalar that does not close with a quote", () => {
	const raw = '---\nname: valid\ndescription: "open tail without a closing quote\n---\nbody';
	assert.throws(() => parseSkillFile(raw, "no-close/SKILL.md"), /malformed or unterminated double-quoted scalar/u);
});

test("rejects unsupported escape sequences", () => {
	const raw = String.raw`---
name: bad-escape
description: "bad \q escape"
---

body
`;
	assert.throws(() => parseSkillFile(raw, "bad-escape/SKILL.md"), /unsupported escape sequence/u);
});

test("isSkillName accepts only the public kebab-case grammar", () => {
	assert.equal(isSkillName("gdal"), true);
	assert.equal(isSkillName("mapbox-gl-js"), true);
	assert.equal(isSkillName("Gdal"), false);
	assert.equal(isSkillName("gdal_"), false);
	assert.equal(isSkillName("-gdal"), false);
	assert.equal(isSkillName(42), false);
});
const SIX_FIELD = String.raw`---
name: gdal
description: "Use when processing raster data."
license: MIT
metadata:
  category: gis
  tags: "gdal, ogr, cli, raster, vector"
---

# GDAL
`;

test("parses the six-field schema with a nested metadata block", () => {
	const parsed = parseSkillFile(SIX_FIELD, "gdal/SKILL.md");
	assert.equal(parsed.name, "gdal");
	assert.equal(parsed.license, "MIT");
	assert.equal(parsed.metadata.category, "gis");
	assert.deepEqual(parsed.metadata.tags, ["gdal", "ogr", "cli", "raster", "vector"]);
	assert.deepEqual(parsed.frontmatterFields, ["name", "description", "license", "metadata"]);
	assert.equal(parsed.content, "# GDAL");
});

test("accepts a nested tags sequence as well as a comma-separated string", () => {
	const raw = String.raw`---
name: sequenced
description: "Use when proving the sequence form."
metadata:
  category: gis
  tags:
    - alpha
    - beta
---

body
`;
	const parsed = parseSkillFile(raw, "sequenced/SKILL.md");
	assert.deepEqual(parsed.metadata.tags, ["alpha", "beta"]);
});

test("reports absent optional fields without inventing them", () => {
	const raw = "---\nname: minimal\ndescription: \"Use when minimal.\"\n---\n\nbody\n";
	const parsed = parseSkillFile(raw, "minimal/SKILL.md");
	assert.equal(parsed.license, undefined);
	assert.deepEqual(parsed.metadata, { tags: [] });
	assert.deepEqual(parsed.frontmatterFields, ["name", "description"]);
});

test("rejects an indented field that is not inside a nested block", () => {
	const raw = "---\nname: broken\ndescription: \"Use when broken.\"\n  stray: value\n---\nbody";
	assert.throws(() => parseSkillFile(raw, "broken/SKILL.md"), /indented field "stray" outside a nested block/u);
});

test("rejects a sequence item outside a nested block", () => {
	const raw = "---\nname: broken\ndescription: \"Use when broken.\"\n- stray\n---\nbody";
	assert.throws(() => parseSkillFile(raw, "broken/SKILL.md"), /sequence item outside a nested block/u);
});

test("rejects non-string SKILL.md content with a TypeError", () => {
	assert.throws(() => parseSkillFile(42, "typed/SKILL.md"), { name: "TypeError", message: "typed/SKILL.md: SKILL.md content must be a string" });
	assert.throws(() => parseSkillFile(undefined, "undefined/SKILL.md"), { name: "TypeError" });
	assert.throws(() => parseSkillFile(null, "null/SKILL.md"), { name: "TypeError" });
});

test("rejects a BOM-prefixed file that has no frontmatter", () => {
	assert.throws(() => parseSkillFile("\uFEFF# no frontmatter\n", "bom-bad/SKILL.md"), { message: "bom-bad/SKILL.md: missing YAML frontmatter" });
});

test("parses a file whose frontmatter block ends at end of file", () => {
	const parsed = parseSkillFile("---\nname: eof\ndescription: \"Use when the file ends.\"\n---", "eof/SKILL.md");
	assert.equal(parsed.name, "eof");
	assert.equal(parsed.description, "Use when the file ends.");
	assert.equal(parsed.content, "");
	assert.deepEqual(parsed.metadata, { tags: [] });
});

test("treats an empty quoted license as absent", () => {
	const raw = '---\nname: empty-license\ndescription: "Use when the license is empty."\nlicense: ""\n---\nbody';
	const parsed = parseSkillFile(raw, "empty-license/SKILL.md");
	assert.equal(parsed.license, undefined);
	assert.deepEqual(parsed.frontmatterFields, ["name", "description", "license"]);
});

test("defaults metadata.tags when a metadata block omits tags", () => {
	const raw = '---\nname: category-only\ndescription: "Use when only a category is given."\nmetadata:\n  category: gis\n---\nbody';
	const parsed = parseSkillFile(raw, "category-only/SKILL.md");
	assert.deepEqual(parsed.metadata, { category: "gis", tags: [] });
	assert.deepEqual(parsed.frontmatterFields, ["name", "description", "metadata"]);
});

test("skips blank lines inside the frontmatter block", () => {
	const raw = '---\nname: blank-lines\ndescription: "Use when blank lines appear."\n\nmetadata:\n  category: gis\n\n---\nbody';
	const parsed = parseSkillFile(raw, "blank-lines/SKILL.md");
	assert.equal(parsed.name, "blank-lines");
	assert.deepEqual(parsed.metadata, { category: "gis", tags: [] });
});

test("rejects an indented sequence item outside a nested block", () => {
	const raw = '---\nname: broken\ndescription: "Use when broken."\n  - stray\n---\nbody';
	assert.throws(() => parseSkillFile(raw, "broken/SKILL.md"), { message: "broken/SKILL.md: sequence item outside a nested block" });
});

test("rejects malformed single-quoted scalars", () => {
	const raw = "---\nname: broken\ndescription: 'unterminated\n---\nbody";
	assert.throws(() => parseSkillFile(raw, "broken/SKILL.md"), { message: 'broken/SKILL.md: "description": malformed or unterminated single-quoted scalar' });
});

test("rejects an out-of-range unicode escape", () => {
	const raw = String.raw`---
name: bad-codepoint
description: "bad \U00110000 escape"
---

body
`;
	assert.throws(() => parseSkillFile(raw, "bad-codepoint/SKILL.md"), { message: 'bad-codepoint/SKILL.md: "description": invalid unicode escape "\\U00110000"' });
});

test("decodes unicode, hex, and simple escapes", () => {
	const raw = String.raw`---
name: escapes
description: "\u0041\x42\U00000043 \n \t \" \\"
---

body
`;
	const parsed = parseSkillFile(raw, "escapes/SKILL.md");
	assert.equal(parsed.description, "ABC \n \t \" \\");
});

test("splits a comma-separated tags string and drops empty entries", () => {
	const raw = String.raw`---
name: tags-string
description: "Use when a tags string appears."
metadata:
  tags: " a, b ,, c "
---

body
`;
	const parsed = parseSkillFile(raw, "tags-string/SKILL.md");
	assert.deepEqual(parsed.metadata.tags, [" a", "b", "c "]);
});

test("lets a nested sequence override a scalar tags value", () => {
	const raw = String.raw`---
name: both-tags
description: "Use when both tag forms appear."
metadata:
  tags: "a, b"
  tags:
    - c
---

body
`;
	const parsed = parseSkillFile(raw, "both-tags/SKILL.md");
	assert.deepEqual(parsed.metadata.tags, ["c"]);
});

test("keeps empty nested scalars and empty sequence items", () => {
	const raw = "---\nname: empty-nested\ndescription: \"Use when nested values are empty.\"\nmetadata:\n  category:\n  tags:\n    - \n---\nbody";
	const parsed = parseSkillFile(raw, "empty-nested/SKILL.md");
	assert.deepEqual(parsed.metadata, { category: "", tags: [""] });
});
