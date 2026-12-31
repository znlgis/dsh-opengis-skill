import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
	findMarkdownLinkProblems,
	isInsideDirectory,
	relativeMarkdownLinks,
	resolveMarkdownLink
} from "../lib/markdown-links.js";

test("relativeMarkdownLinks keeps relative file targets only", () => {
	const markdown = [
		"[a](./a.md)",
		"[b](https://example.com/b.md)",
		"[c](#section)",
		"[d](reference/data.md#top)",
		"[e](mailto:someone@example.com)",
		"[f](  spaces.md  )"
	].join("\n");
	assert.deepEqual(relativeMarkdownLinks(markdown), ["./a.md", "reference/data.md#top", "spaces.md"]);
});

test("resolveMarkdownLink resolves relative and fragment links lexically", () => {
	const fromFile = join("/tmp", "docs", "README.md");
	const expected = resolve("/tmp/docs", "sub", "a.md");
	assert.deepEqual(resolveMarkdownLink(fromFile, "sub/a.md"), { path: expected, fragment: "" });
	assert.deepEqual(resolveMarkdownLink(fromFile, "sub/a.md#part"), { path: expected, fragment: "part" });
	assert.deepEqual(resolveMarkdownLink(fromFile, "#part"), { path: fromFile, fragment: "part" });
	assert.deepEqual(resolveMarkdownLink(fromFile, "a%20b.md"), { path: resolve("/tmp/docs", "a b.md"), fragment: "" });
	assert.throws(() => resolveMarkdownLink(fromFile, "bad%E0%A4%A.md"), /invalid URL encoding/u);
});

test("isInsideDirectory rejects escape and sibling-prefix paths", () => {
	const root = join("/tmp", "assets");
	assert.equal(isInsideDirectory(root, join(root, "a", "b.md")), true);
	assert.equal(isInsideDirectory(root, root), true);
	assert.equal(isInsideDirectory(root, join("/tmp", "assets2", "b.md")), false);
	assert.equal(isInsideDirectory(root, join("/tmp", "assets", "..", "b.md")), false);
});

test("findMarkdownLinkProblems reports missing, escaping, and malformed links", () => {
	const root = mkdtempSync(join(tmpdir(), "opengis-links-"));
	try {
		mkdirSync(join(root, "reference"));
		writeFileSync(join(root, "reference", "ok.md"), "# ok");
		const fromFile = join(root, "SKILL.md");
		const markdown = [
			"[ok](reference/ok.md)",
			"[missing](reference/missing.md)",
			"[escape](../../outside.md)",
			"[malformed](bad%E0%A4%A.md)",
			"[anchor](#top)"
		].join("\n");
		const problems = findMarkdownLinkProblems(fromFile, markdown, root);
		assert.equal(problems.length, 3);
		assert.match(problems[0], /broken link reference\/missing\.md/u);
		assert.match(problems[1], /link escapes/u);
		assert.match(problems[2], /invalid URL encoding/u);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("relativeMarkdownLinks skips empty targets and keeps one level of parentheses", () => {
	assert.deepEqual(relativeMarkdownLinks(""), []);
	assert.deepEqual(relativeMarkdownLinks("[](   )"), []);
	assert.deepEqual(relativeMarkdownLinks("[x]()"), []);
	assert.deepEqual(relativeMarkdownLinks("[p](reference/foo_(bar).md)"), ["reference/foo_(bar).md"]);
	assert.deepEqual(relativeMarkdownLinks("[a](b\nc)"), []);
});

test("resolveMarkdownLink handles empty, fragment-only, and encoded targets", () => {
	const fromFile = join("/tmp", "docs", "README.md");
	assert.deepEqual(resolveMarkdownLink(fromFile, ""), { path: fromFile, fragment: "" });
	assert.deepEqual(resolveMarkdownLink(fromFile, "#"), { path: fromFile, fragment: "" });
	assert.deepEqual(resolveMarkdownLink(fromFile, "%20"), { path: resolve("/tmp/docs", " "), fragment: "" });
	assert.deepEqual(resolveMarkdownLink(fromFile, "a.md?x=1#frag"), { path: resolve("/tmp/docs", "a.md"), fragment: "frag" }, "a query is not part of the file name");
});

test("resolveMarkdownLink strips queries and fragments at the first delimiter", () => {
	const fromFile = join("/tmp", "docs", "README.md");
	const target = resolve("/tmp/docs", "a.md");
	assert.deepEqual(resolveMarkdownLink(fromFile, "a.md?plain=1"), { path: target, fragment: "" });
	assert.deepEqual(resolveMarkdownLink(fromFile, "a.md?plain=1#part"), { path: target, fragment: "part" });
	assert.deepEqual(resolveMarkdownLink(fromFile, "a.md#part?x=1"), { path: target, fragment: "part?x=1" }, "a question mark after # belongs to the fragment");
	assert.deepEqual(resolveMarkdownLink(fromFile, "?plain=1"), { path: fromFile, fragment: "" });
	assert.deepEqual(resolveMarkdownLink(fromFile, "?plain=1#part"), { path: fromFile, fragment: "part" });
	assert.deepEqual(resolveMarkdownLink(fromFile, "?plain=1#"), { path: fromFile, fragment: "" });
	assert.deepEqual(resolveMarkdownLink(fromFile, "reference/foo.md?plain=1"), { path: resolve("/tmp/docs", "reference/foo.md"), fragment: "" });
});

test("isInsideDirectory folds case only on the host platform", (context) => {
	const original = process.platform;
	const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
	if (descriptor?.configurable !== true) {
		context.skip("process.platform is not redefinable on this runtime");
		return;
	}
	const root = "/tmp/Assets";
	try {
		Object.defineProperty(process, "platform", { value: "linux", configurable: true });
		assert.equal(isInsideDirectory(root, "/tmp/assets/a.md"), false);
		assert.equal(isInsideDirectory(root, "/tmp/Assets/a.md"), true);
	} finally {
		Object.defineProperty(process, "platform", descriptor);
	}
	assert.equal(process.platform, original);
});

test("isInsideDirectory handles filesystem roots, drive roots, and injected platforms", () => {
	// Filesystem root and Windows drive root used to produce "//" or "C:\\" + "\\".
	assert.equal(isInsideDirectory("/", "/tmp/x", "linux"), true);
	assert.equal(isInsideDirectory("/", "/", "linux"), true);
	assert.equal(isInsideDirectory("C:\\", "C:\\a.md", "win32"), true);
	assert.equal(isInsideDirectory("C:\\", "C:\\", "win32"), true);
	assert.equal(isInsideDirectory("C:\\", "D:\\a.md", "win32"), false, "a different drive is outside the root");
	assert.equal(isInsideDirectory("C:\\Assets", "c:\\assets\\a.md", "win32"), true, "Windows folds case");
	assert.equal(isInsideDirectory("C:\\Assets", "C:\\Assets2\\a.md", "win32"), false, "a sibling prefix is outside");
	assert.equal(isInsideDirectory("C:\\Assets", "C:\\Assets\\..\\b.md", "win32"), false, "an escape is outside");
	assert.equal(isInsideDirectory("C:/Assets", "C:/Assets/a.md", "win32"), true, "forward slashes are accepted on Windows");
	assert.equal(isInsideDirectory("/tmp/Assets", "/tmp/assets/a.md", "linux"), false, "POSIX keeps case");
	assert.equal(isInsideDirectory("/tmp/Assets", "/tmp/Assets/a.md", "linux"), true);
	assert.equal(isInsideDirectory("/tmp/assets", "/tmp/assets/../b.md", "linux"), false);
	assert.equal(isInsideDirectory("/tmp/assets", "/tmp/assets2/b.md", "linux"), false);
	assert.equal(isInsideDirectory("/tmp/assets", "/tmp/assets", "linux"), true);
});

test("relativeMarkdownLinks supports titles, angle brackets, images, and skips code", () => {
	const markdown = [
		"[plain](a.md)",
		'[titled](b.md "title")',
		"[single](c.md 'single quoted')",
		"[paren-title](d.md (parenthesized title))",
		"[angle](<e f.md>)",
		'[angle-title](<g h.md> "title")',
		"![image](image.png)",
		'![image-title](<i m.png> "title")',
		"`[inline](ignored-inline.md)`",
		"``[inline-double](ignored-double.md)``",
		"```md",
		"[fenced](ignored-fence.md)",
		"```",
		"~~~",
		"[fenced-tilde](ignored-tilde.md)",
		"~~~",
		"[after](z.md)"
	].join("\n");
	assert.deepEqual(relativeMarkdownLinks(markdown), [
		"a.md",
		"b.md",
		"c.md",
		"d.md",
		"e f.md",
		"g h.md",
		"image.png",
		"i m.png",
		"z.md"
	]);
	assert.deepEqual(relativeMarkdownLinks('[bad](a.md "unterminated)'), [], "an unterminated title is not a link");
	assert.deepEqual(relativeMarkdownLinks("[angle-newline](<a\nb.md>)"), [], "an angle target may not span a line break");
	assert.deepEqual(relativeMarkdownLinks("```\n[x](a.md)\n"), [], "an unclosed fence hides the rest of the document");
	assert.deepEqual(relativeMarkdownLinks("`unclosed [x](a.md)"), ["a.md"], "an unclosed backtick is literal text, so the link after it still counts");
	assert.deepEqual(relativeMarkdownLinks("``code ` tick [x](ignored.md)`` [y](b.md)"), ["b.md"], "a double-backtick span may contain single backticks");
	assert.deepEqual(relativeMarkdownLinks("`a``b` [z](c.md)"), ["c.md"], "mismatched backtick runs close at the matching length");
	assert.deepEqual(relativeMarkdownLinks('[x](  )'), [], "a whitespace-only target is empty");
	assert.deepEqual(relativeMarkdownLinks('[x](a.md \"escaped \\\" quote\")'), ["a.md"], "an escaped quote stays inside the title");
	assert.deepEqual(relativeMarkdownLinks("[x](<a.md> \"title\")"), ["a.md"]);
	assert.deepEqual(relativeMarkdownLinks("[x](a.md (\"nested\")) "), ["a.md"]);
});

test("findMarkdownLinkProblems resolves queries, titles, images and ignores code examples", () => {
	const root = mkdtempSync(join(tmpdir(), "opengis-links-fixture-"));
	try {
		mkdirSync(join(root, "reference"));
		writeFileSync(join(root, "reference", "foo.md"), "# foo");
		writeFileSync(join(root, "image.png"), "png");
		const fromFile = join(root, "SKILL.md");
		const markdown = [
			"[query](reference/foo.md?plain=1)",
			"[query-fragment](reference/foo.md?plain=1#section)",
			'[title](reference/foo.md "a title")',
			"[angle](<reference/foo.md>)",
			"![image](image.png)",
			"![image-title](<image.png> \"title\")",
			"`[inline](reference/missing.md)`",
			"```md",
			"[fenced](reference/missing.md)",
			"```"
		].join("\n");
		assert.deepEqual(findMarkdownLinkProblems(fromFile, markdown, root), [], "queries, titles, angle targets, and images all resolve");
		const broken = findMarkdownLinkProblems(fromFile, markdown + "\n![missing](missing.png)", root);
		assert.equal(broken.length, 1, "a missing image is a broken asset");
		assert.match(broken[0], /broken link missing\.png/u);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("findMarkdownLinkProblems returns nothing for an empty document", () => {
	assert.deepEqual(findMarkdownLinkProblems(join("/tmp", "SKILL.md"), "", "/tmp"), []);
});
