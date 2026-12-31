/**
 * Markdown link helpers shared by the validation script and the tests.
 *
 * Only relative file links are inspected: scheme links, fragment-only links,
 * and absolute URLs are ignored. Resolution is lexical, so a link must stay
 * inside the directory the caller allows.
 *
 * Inline image syntax "![alt](path)" is deliberately treated like a link: an
 * image in a bundled document is a local file the package must ship, so a
 * missing image is a broken asset just like a missing reference page. Links
 * written inside fenced code blocks or inline code spans are examples, not
 * actual references, and are skipped.
 *
 * @module @dsh-gis/dsh-opengis-skill/markdown-links
 */

import { existsSync } from "node:fs";
import { dirname, posix, resolve, win32 } from "node:path";

/** A link with a URI scheme or a fragment-only target is not a file link. */
const NON_FILE_LINK = /^(?:[a-z][a-z0-9+.-]*:|#)/iu;

/** Opening line of a fenced code block, borrowing the CommonMark shape. */
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/u;

/** Closing line of a fenced code block; it must use the opening fence character. */
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u;

/**
 * Extract every relative file link target from one markdown document.
 *
 * Link destinations may use the angle-bracket form ("<a b.md>"), carry an
 * optional title ("a.md \"title\""), and contain one level of balanced
 * parentheses ("reference/foo_(bar).md"); they may not span a line break.
 * Fenced code blocks and inline code spans are dropped before scanning, so a
 * documentation example never turns into a broken-link report.
 *
 * @param markdown - the complete markdown text.
 * @returns the targets still carrying their optional fragment or query text.
 */
export function relativeMarkdownLinks(markdown) {
	const links = [];
	for (const target of markdownLinkTargets(markdown)) {
		if (target.length === 0 || NON_FILE_LINK.test(target)) continue;
		links.push(target);
	}
	return links;
}

/**
 * Resolve one relative markdown link against its containing file.
 *
 * The destination is everything before the first "?" query or "#" fragment.
 * A query ("?plain=1") selects a representation, not another file, so it is
 * dropped; a fragment after a query ("?x#y") is still returned.
 *
 * @param fromFile - the markdown file that contains the link.
 * @param link - a relative link target, optionally with a query or "#fragment".
 * @returns the absolute target path and the fragment without its "#".
 * @throws when the target contains invalid percent-encoding.
 */
export function resolveMarkdownLink(fromFile, link) {
	let split = -1;
	for (let index = 0; index < link.length; index += 1) {
		const character = link[index];
		if (character === "?" || character === "#") {
			split = index;
			break;
		}
	}
	const pathPart = split === -1 ? link : link.slice(0, split);
	let fragment = "";
	if (split !== -1) {
		if (link[split] === "#") {
			fragment = link.slice(split + 1);
		} else {
			const hash = link.indexOf("#", split + 1);
			if (hash !== -1) fragment = link.slice(hash + 1);
		}
	}
	if (pathPart.length === 0) return { path: fromFile, fragment };
	let decoded;
	try {
		decoded = decodeURIComponent(pathPart);
	} catch (cause) {
		throw new Error('invalid URL encoding in link "' + link + '"', { cause });
	}
	if (decoded.length === 0) return { path: fromFile, fragment };
	return { path: resolve(dirname(fromFile), decoded), fragment };
}

/**
 * Report whether one resolved path stays inside a directory.
 *
 * The comparison goes through the platform's own path arithmetic so a
 * filesystem root ("/" or "C:\\") is never turned into a doubled separator,
 * and a different drive on Windows is reported as outside. Case folding follows
 * the given platform, which tests may inject; it defaults to the host.
 *
 * @param root - the allowed directory.
 * @param candidate - the resolved path to test.
 * @param platform - the platform whose path rules and case folding apply.
 * @returns whether the candidate equals or is below the root.
 */
export function isInsideDirectory(root, candidate, platform = process.platform) {
	const path = platform === "win32" ? win32 : posix;
	const relativePath = path.relative(path.resolve(root), path.resolve(candidate));
	if (relativePath === "") return true;
	if (path.isAbsolute(relativePath)) return false;
	return relativePath !== ".." && !relativePath.startsWith(".." + path.sep);
}

/**
 * Collect every problem with the relative links in one markdown document.
 *
 * @param fromFile - the markdown file that contains the links; also used in messages.
 * @param markdown - the complete markdown text.
 * @param root - the directory every link must stay inside.
 * @returns human-readable problems, empty when every link is valid.
 */
export function findMarkdownLinkProblems(fromFile, markdown, root) {
	const problems = [];
	for (const link of relativeMarkdownLinks(markdown)) {
		let resolved;
		try {
			resolved = resolveMarkdownLink(fromFile, link);
		} catch (cause) {
			problems.push(fromFile + ": " + cause.message);
			continue;
		}
		if (!isInsideDirectory(root, resolved.path)) {
			problems.push(fromFile + ": link escapes " + root + ": " + link);
			continue;
		}
		if (!existsSync(resolved.path)) problems.push(fromFile + ": broken link " + link);
	}
	return problems;
}

/** Extract the raw destinations of every inline link or image in document order. */
function markdownLinkTargets(markdown) {
	const visible = stripInlineCode(stripFencedCode(markdown));
	const targets = [];
	let index = 0;
	while (index < visible.length) {
		const open = visible.indexOf("](", index);
		if (open === -1) break;
		const parsed = parseDestination(visible, open + 2);
		if (parsed === undefined) {
			index = open + 2;
			continue;
		}
		targets.push(parsed.target);
		index = parsed.end;
	}
	return targets;
}

/** Drop every fenced code block, keeping the remaining lines in order. */
function stripFencedCode(markdown) {
	const lines = markdown.split(/\r?\n/u);
	const kept = [];
	let fence;
	for (const line of lines) {
		if (fence === undefined) {
			const open = FENCE_OPEN.exec(line);
			if (open !== null && !(open[1][0] === "`" && open[2].includes("`"))) {
				fence = { character: open[1][0], length: open[1].length };
				continue;
			}
			kept.push(line);
			continue;
		}
		const close = FENCE_CLOSE.exec(line);
		if (close !== null && close[1][0] === fence.character && close[1].length >= fence.length) fence = undefined;
	}
	return kept.join("\n");
}

/** Blank out inline code spans while preserving the surrounding text and lines. */
function stripInlineCode(markdown) {
	let output = "";
	let index = 0;
	while (index < markdown.length) {
		if (markdown[index] !== "`") {
			output += markdown[index];
			index += 1;
			continue;
		}
		let run = 1;
		while (markdown[index + run] === "`") run += 1;
		const fence = "`".repeat(run);
		let closing = -1;
		let search = index + run;
		while (search < markdown.length) {
			if (markdown[search] !== "`") {
				search += 1;
				continue;
			}
			let closeRun = 1;
			while (markdown[search + closeRun] === "`") closeRun += 1;
			if (closeRun === run) {
				closing = search;
				break;
			}
			search += closeRun;
		}
		if (closing === -1) {
			output += fence;
			index += run;
			continue;
		}
		output += markdown.slice(index, closing + run).replace(/[^\n]/gu, " ");
		index = closing + run;
	}
	return output;
}

/**
 * Parse one link destination starting right after "](".
 *
 * @param text - the markdown text with code spans already blanked.
 * @param start - index of the first destination character.
 * @returns the trimmed target and the index after the closing ")", or undefined
 *   when the parenthesis group is not a valid inline link.
 */
function parseDestination(text, start) {
	let index = start;
	while (index < text.length && (text[index] === " " || text[index] === "\t")) index += 1;
	if (index >= text.length) return undefined;
	let target;
	if (text[index] === "<") {
		const end = text.indexOf(">", index + 1);
		if (end === -1 || text.slice(index + 1, end).includes("\n")) return undefined;
		target = text.slice(index + 1, end);
		index = end + 1;
	} else {
		let depth = 0;
		let end = index;
		while (end < text.length) {
			const character = text[end];
			if (character === "\n" || character === "\r" || character === " " || character === "\t") break;
			if (character === "(") depth += 1;
			else if (character === ")") {
				if (depth === 0) break;
				depth -= 1;
			}
			end += 1;
		}
		target = text.slice(index, end);
		index = end;
	}
	while (index < text.length && /\s/u.test(text[index])) index += 1;
	if (index >= text.length) return undefined;
	if (text[index] === ")") return { target: target.trim(), end: index + 1 };
	const opener = text[index];
	if (opener !== '"' && opener !== "'" && opener !== "(") return undefined;
	const closer = opener === "(" ? ")" : opener;
	let title = index + 1;
	while (title < text.length && text[title] !== closer) title += text[title] === "\\" ? 2 : 1;
	if (title >= text.length) return undefined;
	index = title + 1;
	while (index < text.length && /\s/u.test(text[index])) index += 1;
	if (text[index] !== ")") return undefined;
	return { target: target.trim(), end: index + 1 };
}
