/**
 * Source-aware mutation operators for the zero-dependency mutation engine.
 *
 * A mutation engine that rewrites bytes blindly is useless in this repository:
 * every module is dense prose (JSDoc, Chinese strings, markdown snippets) and a
 * mutated comment or string literal is not a mutant, it is a compile error. This
 * module therefore tokenizes the source first and derives mutants only from
 * significant tokens, so string, comment, template-literal and regular-
 * expression contents are never treated as code.
 *
 * The tokenizer is deliberately small: this package may not add dependencies and
 * the mutation engine must stay usable on a bare Node runtime, so it is a
 * hand-written state machine rather than a parser. It knows enough JavaScript
 * to distinguish code from literals and to match brackets, which is all the
 * operators below need.
 *
 * Exactly one mutant is applied per engine run, so operator ranges may overlap:
 * the engine applies one range, runs the mapped tests, then restores the file.
 *
 * @module dsh-opengis-skill/mutate-operators
 */

/** Every operator this module can generate, in report order. */
export const MUTATION_OPERATOR_IDS = Object.freeze([
	"relational",
	"equality-flip",
	"logical-swap",
	"conditional-negate",
	"boolean-literal",
	"return-swap",
	"string-empty",
	"string-marker",
	"numeric-literal",
	"guard-removal",
	"typeof-guard-removal",
	"optional-chain-removal",
	"ternary-swap",
	"nullish-swap"
]);

/**
 * Multi-character operators, longest first.
 *
 * The order matters: "<=" must win over "<", otherwise the relational operator
 * would see a comparison whose replacement text is a dangling "=". Token values
 * are compared against this list before any single-character fallback.
 */
const OPERATORS = Object.freeze([
	">>>=", "<<=", ">>=", "**=", "===", "!==", ">>>", "&&=", "||=", "??=", "...",
	"=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.",
	"++", "--", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "**", "<<", ">>",
	"<", ">", "!", "~", "?", ":", ";", ",", ".", "(", ")", "[", "]", "{", "}", "=",
	"+", "-", "*", "/", "%", "&", "|", "^", "@", "#"
]);

/** Keywords after which a slash starts a regular expression, not a division. */
const KEYWORDS_BEFORE_EXPRESSION = new Set([
	"return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "case",
	"do", "else", "yield", "await", "throw"
]);

/** Punctuation that ends an expression, so a following slash is a division. */
const EXPRESSION_END_PUNCTUATION = new Set([")", "]", "}", "++", "--"]);

/**
 * Read one single- or double-quoted string literal.
 *
 * An unterminated literal stops at the newline instead of swallowing the rest of
 * the file, which keeps a broken fixture from producing nonsense mutants.
 *
 * @param source - the complete source text.
 * @param start - index of the opening quote.
 * @returns index just past the closing quote (or the newline / end of file).
 */
function scanQuoted(source, start) {
	const quote = source[start];
	let index = start + 1;
	while (index < source.length) {
		const character = source[index];
		if (character === "\\") {
			index += 2;
			continue;
		}
		if (character === quote) return index + 1;
		if (character === "\n") return index;
		index++;
	}
	return source.length;
}

/**
 * Read one template literal, including nested substitutions.
 *
 * @param source - the complete source text.
 * @param start - index of the opening backtick.
 * @returns index just past the closing backtick.
 */
function scanTemplate(source, start) {
	let index = start + 1;
	while (index < source.length) {
		const character = source[index];
		if (character === "\\") {
			index += 2;
			continue;
		}
		if (character === "\u0060") return index + 1;
		if (character === "$" && source[index + 1] === "{") {
			index = scanTemplateExpression(source, index + 2);
			continue;
		}
		index++;
	}
	return source.length;
}

/**
 * Report whether a slash inside a template substitution starts a regular
 * expression instead of a division. Without this, a regex such as /}/ terminates
 * the substitution early and the rest of the template is mis-tokenized as code.
 *
 * @param source - the complete source text.
 * @param index - index of the slash.
 * @returns whether the slash starts a regex literal.
 */
function templateRegexAllowed(source, index) {
	let cursor = index - 1;
	// The slash is inside a ${...} body, so there is always a preceding character.
	while (cursor > 0 && /\s/u.test(source[cursor])) cursor--;
	const previous = source[cursor];
	if ("([{,;:?=!&|+-*%^~<>/".includes(previous)) return true;
	if (previous === ")" || previous === "]" || previous === "}" || previous === "\"" || previous === "'" || previous === "\u0060") return false;
	// A word ends an expression, so a slash after it is a division, unless the
	// word is a keyword that expects an expression (for example return /x/).
	let wordStart = cursor;
	while (wordStart >= 0 && /[A-Za-z0-9_$]/u.test(source[wordStart])) wordStart--;
	const word = source.slice(wordStart + 1, cursor + 1);
	return /[A-Za-z_$]/u.test(previous) && KEYWORDS_BEFORE_EXPRESSION.has(word);
}

/**
 * Read one dollar-brace substitution body until its matching closing brace.
 *
 * @param source - the complete source text.
 * @param start - index just past the opening dollar-brace.
 * @returns index just past the matching closing brace.
 */
function scanTemplateExpression(source, start) {
	let depth = 1;
	let index = start;
	while (index < source.length) {
		const character = source[index];
		if (character === "\\") {
			index += 2;
			continue;
		}
		if (character === "\"" || character === "'") {
			index = scanQuoted(source, index);
			continue;
		}
		if (character === "\u0060") {
			index = scanTemplate(source, index);
			continue;
		}
		if (character === "/" && source[index + 1] === "/") {
			const newline = source.indexOf("\n", index + 2);
			index = newline === -1 ? source.length : newline;
			continue;
		}
		if (character === "/" && source[index + 1] === "*") {
			const close = source.indexOf("*/", index + 2);
			index = close === -1 ? source.length : close + 2;
			continue;
		}
		if (character === "/" && templateRegexAllowed(source, index)) {
			index = scanRegex(source, index);
			continue;
		}
		if (character === "{") {
			depth++;
			index++;
			continue;
		}
		if (character === "}") {
			depth--;
			index++;
			if (depth === 0) return index;
			continue;
		}
		index++;
	}
	return index;
}

/**
 * Read one regular-expression literal.
 *
 * @param source - the complete source text.
 * @param start - index of the opening slash.
 * @returns index just past the trailing flags.
 */
function scanRegex(source, start) {
	let index = start + 1;
	let inClass = false;
	while (index < source.length) {
		const character = source[index];
		if (character === "\\") {
			index += 2;
			continue;
		}
		if (character === "[") {
			inClass = true;
			index++;
			continue;
		}
		if (character === "]") {
			inClass = false;
			index++;
			continue;
		}
		if (character === "/" && !inClass) {
			index++;
			while (index < source.length && /[a-z]/iu.test(source[index])) index++;
			return index;
		}
		if (character === "\n") return index;
		index++;
	}
	return source.length;
}

/** @returns whether a slash after this token starts a regular expression. */
function regexAllowed(previous) {
	if (previous === undefined) return true;
	if (previous.type === "identifier" && KEYWORDS_BEFORE_EXPRESSION.has(previous.value)) return true;
	if (previous.type === "identifier" || previous.type === "number") return false;
	if (previous.type === "string" || previous.type === "template" || previous.type === "regex") return false;
	if (previous.type === "punct" && EXPRESSION_END_PUNCTUATION.has(previous.value)) return false;
	if (previous.type === "operator" && EXPRESSION_END_PUNCTUATION.has(previous.value)) return false;
	return true;
}

/** @returns whether a character can start an identifier. */
function isIdentifierStart(code) {
	return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 36 || code > 127;
}

/** @returns whether a character can continue an identifier. */
function isIdentifierPart(code) {
	return isIdentifierStart(code) || (code >= 48 && code <= 57);
}

/** @returns whether a character is a decimal digit. */
function isDigit(code) {
	return code >= 48 && code <= 57;
}

/**
 * Tokenize JavaScript source into significant tokens.
 *
 * Whitespace and comments are dropped; literals keep their complete text so no
 * operator can rewrite their contents by accident. Each token records its
 * UTF-16 code-unit range (a normal JavaScript string slice, not UTF-8 bytes)
 * and starting line, which is what a mutation report needs.
 *
 * @param source - the complete source text.
 * @returns the significant tokens in source order.
 */
export function tokenize(source) {
	const tokens = [];
	const length = source.length;
	let index = 0;
	let line = 1;
	let previous;
	const push = (type, start, end, value) => {
		const token = { type, start, end, value: value === undefined ? source.slice(start, end) : value, line };
		tokens.push(token);
		previous = token;
	};
	const countLines = (from, to) => {
		for (let cursor = from; cursor < to; cursor++) if (source.charCodeAt(cursor) === 10) line++;
	};
	while (index < length) {
		const character = source[index];
		const code = source.charCodeAt(index);
		if (character === "\n") {
			line++;
			index++;
			continue;
		}
		if (character === " " || character === "\t" || character === "\r" || character === "\f" || character === "\v") {
			index++;
			continue;
		}
		if (character === "/" && source[index + 1] === "/") {
			const newline = source.indexOf("\n", index + 2);
			index = newline === -1 ? length : newline;
			continue;
		}
		if (character === "/" && source[index + 1] === "*") {
			const close = source.indexOf("*/", index + 2);
			const end = close === -1 ? length : close + 2;
			countLines(index, end);
			index = end;
			continue;
		}
		if (character === "\"" || character === "'") {
			const end = scanQuoted(source, index);
			push("string", index, end);
			countLines(index, end);
			index = end;
			continue;
		}
		if (character === "\u0060") {
			const end = scanTemplate(source, index);
			push("template", index, end);
			countLines(index, end);
			index = end;
			continue;
		}
		if (character === "/" && regexAllowed(previous)) {
			const end = scanRegex(source, index);
			push("regex", index, end);
			index = end;
			continue;
		}
		if (isIdentifierStart(code)) {
			let end = index + 1;
			while (end < length && isIdentifierPart(source.charCodeAt(end))) end++;
			push("identifier", index, end);
			index = end;
			continue;
		}
		if (isDigit(code)) {
			let end = index + 1;
			const radix = source[index + 1];
			if (character === "0" && (radix === "x" || radix === "X" || radix === "b" || radix === "B" || radix === "o" || radix === "O")) {
				end = index + 2;
				while (end < length && /[0-9a-fA-F_]/u.test(source[end])) end++;
			} else {
				while (end < length && /[0-9_]/u.test(source[end])) end++;
				if (source[end] === "." && isDigit(source.charCodeAt(end + 1))) {
					end++;
					while (end < length && /[0-9_]/u.test(source[end])) end++;
				}
				if (source[end] === "e" || source[end] === "E") {
					let exponent = end + 1;
					if (source[exponent] === "+" || source[exponent] === "-") exponent++;
					if (isDigit(source.charCodeAt(exponent))) {
						end = exponent;
						while (end < length && isDigit(source.charCodeAt(end))) end++;
					}
				}
			}
			push("number", index, end);
			index = end;
			continue;
		}
		let matched;
		for (const operator of OPERATORS) {
			if (source.startsWith(operator, index)) {
				matched = operator;
				break;
			}
		}
		if (matched === undefined) {
			// Unknown character: keep it as punctuation so ranges stay aligned.
			push("unknown", index, index + 1);
			index++;
			continue;
		}
		const type = matched === "(" || matched === ")" || matched === "[" || matched === "]"
			|| matched === "{" || matched === "}" || matched === ";" || matched === ","
			|| matched === ":" || matched === "?" || matched === "."
			? "punct" : "operator";
		push(type, index, index + matched.length);
		index += matched.length;
	}
	return tokens;
}

/**
 * Find the matching closing bracket token.
 *
 * @param tokens - the token list.
 * @param index - index of an opening bracket token.
 * @returns the index of the matching closing token, or -1 when unbalanced.
 */
export function matchClose(tokens, index) {
	const open = tokens[index] === undefined ? undefined : tokens[index].value;
	let close;
	if (open === "(") close = ")";
	else if (open === "[") close = "]";
	else if (open === "{") close = "}";
	else return -1;
	let depth = 0;
	for (let cursor = index; cursor < tokens.length; cursor++) {
		const value = tokens[cursor].value;
		if (value === open) depth++;
		else if (value === close) {
			depth--;
			if (depth === 0) return cursor;
		}
	}
	return -1;
}

/**
 * Apply one mutant to the original source.
 *
 * @param source - the original source text.
 * @param mutant - one record returned by generateMutants().
 * @returns the mutated source text.
 */
export function applyMutant(source, mutant) {
	return source.slice(0, mutant.start) + mutant.new + source.slice(mutant.end);
}

const RELATIONAL_REPLACEMENTS = Object.freeze({ "<": "<=", "<=": "<", ">": ">=", ">=": ">" });
const EQUALITY_REPLACEMENTS = Object.freeze({ "===": "!==", "!==": "===", "==": "!=", "!=": "==" });
const LOGICAL_REPLACEMENTS = Object.freeze({ "&&": "||", "||": "&&" });
const RETURN_REPLACEMENTS = Object.freeze({ true: "false", false: "true", null: "undefined", undefined: "null" });
const GUARD_KEYWORDS = new Set(["return", "throw", "continue", "break"]);
const MODULE_KEYWORDS = new Set(["from", "import", "require"]);

/** Emit one mutant when the replacement actually changes the source text. */
function emitMutant(mutants, source, operator, start, end, replacement, line) {
	if (start >= end) return;
	const old = source.slice(start, end);
	if (old === replacement) return;
	mutants.push({ operator, start, end, line, old, new: replacement });
}

/** relational: swap a comparison boundary ( < -> <=, > -> >= and back ). */
function relational(tokens, source, emit) {
	for (const token of tokens) {
		if (token.type !== "operator" || !Object.hasOwn(RELATIONAL_REPLACEMENTS, token.value)) continue;
		emit("relational", token.start, token.end, RELATIONAL_REPLACEMENTS[token.value], token.line);
	}
}

/** equality-flip: swap strict or loose equality with its negation. */
function equalityFlip(tokens, source, emit) {
	for (const token of tokens) {
		if (token.type !== "operator" || !Object.hasOwn(EQUALITY_REPLACEMENTS, token.value)) continue;
		emit("equality-flip", token.start, token.end, EQUALITY_REPLACEMENTS[token.value], token.line);
	}
}

/** logical-swap: swap and-and with or-or. */
function logicalSwap(tokens, source, emit) {
	for (const token of tokens) {
		if (token.type !== "operator" || !Object.hasOwn(LOGICAL_REPLACEMENTS, token.value)) continue;
		emit("logical-swap", token.start, token.end, LOGICAL_REPLACEMENTS[token.value], token.line);
	}
}

/** conditional-negate: wrap an if/while condition in an extra negation. */
function conditionalNegate(tokens, source, emit) {
	for (let index = 0; index < tokens.length; index++) {
		const token = tokens[index];
		if (token.type !== "identifier" || (token.value !== "if" && token.value !== "while")) continue;
		const open = tokens[index + 1];
		if (open === undefined || open.value !== "(") continue;
		const closeIndex = matchClose(tokens, index + 1);
		if (closeIndex === -1) continue;
		const condition = source.slice(open.end, tokens[closeIndex].start).trim();
		if (condition.length === 0) continue;
		emit("conditional-negate", token.start, tokens[closeIndex].end, token.value + " (!(" + condition + "))", token.line);
	}
}

/** boolean-literal: swap true and false. */
function booleanLiteral(tokens, source, emit) {
	for (const token of tokens) {
		if (token.type !== "identifier") continue;
		if (token.value === "true") emit("boolean-literal", token.start, token.end, "false", token.line);
		else if (token.value === "false") emit("boolean-literal", token.start, token.end, "true", token.line);
	}
}

/** return-swap: replace a literal returned value with another literal value. */
function returnSwap(tokens, source, emit) {
	for (let index = 0; index < tokens.length; index++) {
		const token = tokens[index];
		if (token.type !== "identifier" || token.value !== "return") continue;
		const value = tokens[index + 1];
		if (value === undefined || value.type !== "identifier" || !Object.hasOwn(RETURN_REPLACEMENTS, value.value)) continue;
		const after = tokens[index + 2];
		if (after !== undefined && after.value !== ";" && after.value !== "}") continue;
		emit("return-swap", value.start, value.end, RETURN_REPLACEMENTS[value.value], value.line);
	}
}

/** @returns whether this string token is an import/require module specifier. */
function isModuleSpecifier(tokens, index) {
	const previous = tokens[index - 1];
	if (previous === undefined) return false;
	if (previous.type === "identifier" && MODULE_KEYWORDS.has(previous.value)) return true;
	const beforePrevious = tokens[index - 2];
	return previous.value === "(" && beforePrevious !== undefined
		&& beforePrevious.type === "identifier" && beforePrevious.value === "import";
}

/** string-empty / string-marker: replace a non-empty string literal's content. */
function stringLiterals(tokens, source, emit) {
	for (let index = 0; index < tokens.length; index++) {
		const token = tokens[index];
		if (token.type !== "string") continue;
		const quote = source[token.start];
		const content = source.slice(token.start + 1, token.end - 1);
		if (content.length === 0 || content === "use strict") continue;
		if (isModuleSpecifier(tokens, index)) continue;
		emit("string-empty", token.start, token.end, quote + quote, token.line);
		emit("string-marker", token.start, token.end, quote + "__mutated__" + quote, token.line);
	}
}

/** numeric-literal: increment a numeric literal by one, keeping its radix. */
function numericLiterals(tokens, source, emit) {
	for (const token of tokens) {
		if (token.type !== "number") continue;
		const raw = token.value;
		// Numeric separators are legal in every radix (0x1_0, 0b1_0, 0o1_0, 1_000);
		// parseInt stops at the underscore, so strip it before parsing.
		const digits = raw.slice(2).replaceAll("_", "");
		let replacement;
		if (raw.startsWith("0x") || raw.startsWith("0X")) replacement = "0x" + (parseInt(digits, 16) + 1).toString(16);
		else if (raw.startsWith("0b") || raw.startsWith("0B")) replacement = "0b" + (parseInt(digits, 2) + 1).toString(2);
		else if (raw.startsWith("0o") || raw.startsWith("0O")) replacement = "0o" + (parseInt(digits, 8) + 1).toString(8);
		else {
			const value = Number(raw.replaceAll("_", ""));
			if (!Number.isFinite(value)) continue;
			replacement = String(value + 1);
		}
		emit("numeric-literal", token.start, token.end, replacement, token.line);
	}
}

/** guard-removal: drop an early-return style guard, or make a guarded block unconditional. */
function guardRemoval(tokens, source, emit) {
	for (let index = 0; index < tokens.length; index++) {
		const token = tokens[index];
		if (token.type !== "identifier" || token.value !== "if") continue;
		const open = tokens[index + 1];
		if (open === undefined || open.value !== "(") continue;
		const closeIndex = matchClose(tokens, index + 1);
		if (closeIndex === -1) continue;
		const consequent = tokens[closeIndex + 1];
		if (consequent === undefined) continue;
		if (consequent.value === "{") {
			const blockEnd = matchClose(tokens, closeIndex + 1);
			if (blockEnd === -1) continue;
			const afterBlock = tokens[blockEnd + 1];
			if (afterBlock !== undefined && afterBlock.value === "else") continue;
			emit("guard-removal", token.start, consequent.end, "{", token.line);
			continue;
		}
		if (consequent.type !== "identifier" || !GUARD_KEYWORDS.has(consequent.value)) continue;
		let endIndex = -1;
		for (let cursor = closeIndex + 2; cursor < tokens.length; cursor++) {
			const value = tokens[cursor].value;
			if (value === ";") {
				endIndex = cursor;
				break;
			}
			if (value === "}" || value === ")" || value === "else") break;
		}
		if (endIndex === -1) continue;
		const afterGuard = tokens[endIndex + 1];
		if (afterGuard !== undefined && afterGuard.value === "else") continue;
		// An empty statement keeps else-if chains and dangling-if bodies valid.
		emit("guard-removal", token.start, tokens[endIndex].end, ";", token.line);
	}
}

/** @returns the last token index of the operand of one typeof expression, or -1. */
function typeofOperandEnd(tokens, index) {
	const token = tokens[index];
	if (token === undefined) return -1;
	let cursor;
	if (token.value === "(") {
		cursor = matchClose(tokens, index);
		if (cursor === -1) return -1;
	} else if (token.type === "identifier") {
		cursor = index;
	} else if (token.type === "string" || token.type === "number") {
		cursor = index;
	} else return -1;
	while (cursor + 1 < tokens.length) {
		const next = tokens[cursor + 1];
		if (next.value === "." && tokens[cursor + 2] !== undefined && tokens[cursor + 2].type === "identifier") {
			cursor += 2;
			continue;
		}
		if (next.value === "[" || next.value === "(") {
			const closeIndex = matchClose(tokens, cursor + 1);
			if (closeIndex === -1) return cursor;
			cursor = closeIndex;
			continue;
		}
		break;
	}
	return cursor;
}

/** typeof-guard-removal: replace a typeof comparison with a constant. */
function typeofGuardRemoval(tokens, source, emit) {
	for (let index = 0; index < tokens.length; index++) {
		const token = tokens[index];
		if (token.type !== "identifier" || token.value !== "typeof") continue;
		const operandEnd = typeofOperandEnd(tokens, index + 1);
		if (operandEnd === -1) continue;
		const operator = tokens[operandEnd + 1];
		if (operator === undefined || !Object.hasOwn(EQUALITY_REPLACEMENTS, operator.value)) continue;
		const right = tokens[operandEnd + 2];
		if (right === undefined || right.type !== "string") continue;
		emit("typeof-guard-removal", token.start, right.end, "false", token.line);
	}
}

/** optional-chain-removal: turn an optional member into a direct access. */
function optionalChainRemoval(tokens, source, emit) {
	for (let index = 0; index < tokens.length; index++) {
		const token = tokens[index];
		if (token.type !== "operator" || token.value !== "?.") continue;
		const next = tokens[index + 1];
		const replacement = next !== undefined && (next.value === "(" || next.value === "[") ? "" : ".";
		emit("optional-chain-removal", token.start, token.end, replacement, token.line);
	}
}

/** ternary-swap: exchange the two branches of a conditional expression. */
function ternarySwap(tokens, source, emit) {
	for (let index = 0; index < tokens.length; index++) {
		const token = tokens[index];
		if (token.type !== "punct" || token.value !== "?") continue;
		let depth = 0;
		let nested = 0;
		let colonIndex = -1;
		for (let cursor = index + 1; cursor < tokens.length; cursor++) {
			const value = tokens[cursor].value;
			if (value === "(" || value === "[" || value === "{") depth++;
			else if (value === ")" || value === "]" || value === "}") {
				if (depth === 0) break;
				depth--;
			} else if (depth === 0) {
				if (value === "?") nested++;
				else if (value === ":") {
					if (nested === 0) {
						colonIndex = cursor;
						break;
					}
					nested--;
				}
			}
		}
		if (colonIndex === -1) continue;
		let alternateEnd = source.length;
		depth = 0;
		for (let cursor = colonIndex + 1; cursor < tokens.length; cursor++) {
			const value = tokens[cursor].value;
			if (value === "(" || value === "[" || value === "{") depth++;
			else if (value === ")" || value === "]" || value === "}") {
				if (depth === 0) {
					alternateEnd = tokens[cursor].start;
					break;
				}
				depth--;
			} else if (depth === 0 && (value === ";" || value === "," || value === ":")) {
				alternateEnd = tokens[cursor].start;
				break;
			}
		}
		const consequent = source.slice(token.end, tokens[colonIndex].start).trim();
		const alternate = source.slice(tokens[colonIndex].end, alternateEnd).trim();
		if (consequent.length === 0 || alternate.length === 0) continue;
		emit("ternary-swap", token.start, alternateEnd, "? " + alternate + " : " + consequent, token.line);
	}
}

/** nullish-swap: turn ?? into ||. */
function nullishSwap(tokens, source, emit) {
	for (const token of tokens) {
		if (token.type !== "operator" || token.value !== "??") continue;
		emit("nullish-swap", token.start, token.end, "||", token.line);
	}
}

const GENERATORS = [
	relational,
	equalityFlip,
	logicalSwap,
	conditionalNegate,
	booleanLiteral,
	returnSwap,
	stringLiterals,
	numericLiterals,
	guardRemoval,
	typeofGuardRemoval,
	optionalChainRemoval,
	ternarySwap,
	nullishSwap
];

/**
 * Generate every mutant of one source file.
 *
 * The result is deterministic: mutants are deduplicated and sorted by source
 * position, operator id and replacement text, so the same input always yields
 * the same list. The old and new texts are the exact texts the engine writes;
 * start and end are character offsets (UTF-16 code units, i.e. JavaScript
 * string indices, not UTF-8 bytes) into the original source, so the engine can
 * replace one range and restore the file from the bytes it read.
 *
 * @param source - the complete source text of one JavaScript module.
 * @returns the mutants in deterministic order.
 */
export function generateMutants(source) {
	if (typeof source !== "string") throw new TypeError("mutant generation expects a source string");
	const tokens = tokenize(source);
	const mutants = [];
	const emit = (operator, start, end, replacement, line) => emitMutant(mutants, source, operator, start, end, replacement, line);
	for (const generator of GENERATORS) generator(tokens, source, emit);
	const seen = new Set();
	const unique = [];
	for (const mutant of mutants) {
		const key = mutant.start + ":" + mutant.end + ":" + mutant.operator + ":" + mutant.new;
		if (seen.has(key)) continue;
		seen.add(key);
		unique.push(mutant);
	}
	unique.sort((left, right) => left.start - right.start
		|| left.end - right.end
		|| (left.operator < right.operator ? -1 : left.operator > right.operator ? 1 : 0)
		|| (left.new < right.new ? -1 : left.new > right.new ? 1 : 0));
	return unique;
}
