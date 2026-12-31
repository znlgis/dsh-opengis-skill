/**
 * Session-scoped confirmed-plan table ("intent").
 *
 * A confirmed or direct plan is valid for the current user task only:
 * - the same task text keeps the plan;
 * - a short confirmation ("继续", "好的", "ok" …) continues with the previous plan;
 * - a pure follow-up question ("为什么选它？") does not invalidate the plan;
 * - a new task message or an explicit change of library/usage invalidates it;
 * - a restart loses the in-memory table, so the first GIS action asks again.
 *
 * Records live in memory keyed by session id; nothing is persisted here (only
 * the user's explicit "remember" choice goes to lib/prefs.js).
 *
 * @module @dsh-gis/dsh-opengis-skill/intent
 */

import { createHash } from "node:crypto";
import { parseUsageFromTask, resolveDesignatedLibrary } from "./advisor.js";
import { librariesOfBinary, resolveLibraryName } from "./recipes.js";

/** Short confirmation phrases that continue the previous plan. */
const SHORT_CONTINUE = /^(?:继续|好的?|好吧|可以|行|确认|执行吧?|开始吧?|嗯|没问题|就这样|按这个来|就这个|就用这个|ok|okay|yes|y|go|go-ahead|go ahead|proceed|continue|confirm|run it)[。.!！~～\s]*$/iu;

/** Follow-up question cues in Chinese and English. */
const FOLLOW_UP = /(?:[?？]\s*$)|(?:为什么|为何|怎么|如何|哪个|哪些|哪里|什么时候|多少|是否|能不能|可不可以|介绍一下|解释一下|说明一下|有什么区别|what|why|how|which|when|where|explain)/iu;

/** Imperative change cues that mark a new task even when phrased as a question. */
const IMPERATIVE = /(?:帮我|请|把|将|用|使用|采用|改成|换成|重新|执行|运行|转换|生成|处理|提取|导出|发布|渲染|计算|做一个|画一个|写一个)/u;

/**
 * Negated imperative phrases ("不用/别用/不要用 …"). They must neither read as
 * a designation nor as a command; "能不能/可不可以" A-not-A questions are not
 * negations.
 */
const NEGATED_IMPERATIVE = /(?:(?<![能可])(?:不能|不可|不宜|不适合|无法|没法)|不要|不需要|不必|不用|无需|无须|避免|不是|而非|并非|不|别|勿|莫)\s*(?:再|继续)?\s*(?:用|使用|采用|通过|借助|基于|运行|执行|调用|走)?/gu;

/** Remove negated imperatives so they cannot pose as a command. */
function stripNegatedImperative(text) {
	return String(text ?? "").replace(NEGATED_IMPERATIVE, " ");
}

/** Normalize a task text for fingerprinting: lowercase, collapse spaces, drop trailing punctuation. */
export function normalizeTaskText(text) {
	return String(text ?? "")
		.toLowerCase()
		.replace(/\s+/gu, " ")
		.replace(/[\s。.!！?？,，;；:：、]+$/u, "")
		.trim();
}

/**
 * Fingerprint one task text: a stable short SHA-256 prefix over the normalized text.
 *
 * @param text - the user task text.
 * @returns the fingerprint, or null when the text is empty.
 */
export function taskFingerprint(text) {
	const normalized = normalizeTaskText(text);
	if (normalized.length === 0) return null;
	return createHash("sha256").update(normalized).digest("hex").slice(0, 16);
}

/**
 * Report whether a user message is a short confirmation that continues the previous plan.
 *
 * @param text - the user message.
 * @returns whether it is a short continue phrase.
 */
export function isShortContinue(text) {
	return SHORT_CONTINUE.test(String(text ?? "").trim());
}

/**
 * Report whether a user message looks like a follow-up question rather than a new task.
 *
 * @param text - the user message.
 * @returns whether the message is a pure follow-up.
 */
export function isFollowUpQuestion(text) {
	const raw = String(text ?? "").trim();
	if (raw.length === 0) return false;
	if (!FOLLOW_UP.test(raw)) return false;
	return !IMPERATIVE.test(stripNegatedImperative(raw));
}

/**
 * Extract the plain text of a DSH user message payload.
 *
 * Supports the runtime shape ({ role: "user", content: [{ type: "text", text }] })
 * as well as a bare string, so the session invalidation listener can read
 * "agent/inbox/claimed" payloads without importing host types.
 *
 * @param message - UserMessage payload, content block array or plain string.
 * @returns the concatenated text, or an empty string when nothing readable exists.
 */
export function messageTextOf(message) {
	if (typeof message === "string") return message;
	const content = Array.isArray(message?.content) ? message.content : Array.isArray(message) ? message : [];
	let text = "";
	for (const block of content) {
		if (block === null || typeof block !== "object") continue;
		if (block.type === "text" && typeof block.text === "string") text += block.text;
	}
	return text;
}

/**
 * Extract the session key from an agent, session or plain key.
 *
 * @param session - agent ({ id, session }), session ({ id }) or string key.
 * @returns the session key, or undefined.
 */
export function sessionKeyOf(session) {
	if (typeof session === "string") return session.length > 0 ? session : undefined;
	if (session === null || typeof session !== "object") return undefined;
	if (typeof session.session?.id === "string") return session.session.id;
	if (typeof session.id === "string") return session.id;
	if (typeof session.sessionId === "string") return session.sessionId;
	return undefined;
}

/**
 * Create the in-memory confirmed-plan store.
 *
 * @param options - optional "now" clock and "maxSessions" bound.
 * @returns the store API.
 */
export function createIntentStore(options = {}) {
	const now = options.now ?? Date.now;
	const maxSessions = options.maxSessions ?? 256;
	const records = new Map();

	/** Drop the oldest session entry when the table exceeds its bound. */
	function trim() {
		while (records.size > maxSessions) {
			const oldest = records.keys().next().value;
			if (oldest === undefined) break;
			records.delete(oldest);
		}
	}

	/**
	 * Record a confirmed or direct plan for the current task.
	 *
	 * @param session - agent, session or key.
	 * @param plan - { task, library, skill, mode, binaries, env, usage, status, explicit?, reason? }.
	 * @returns the stored record, or undefined when no session key can be derived.
	 */
	function record(session, plan) {
		const key = sessionKeyOf(session);
		if (key === undefined) return undefined;
		const task = typeof plan?.task === "string" ? plan.task : "";
		const fingerprint = taskFingerprint(task);
		const entry = {
			session: key,
			task,
			taskFingerprint: fingerprint,
			library: plan.library ?? null,
			skill: plan.skill ?? null,
			mode: plan.mode ?? null,
			binaries: { ...(plan.binaries ?? {}) },
			env: { ...(plan.env ?? {}) },
			usage: typeof plan.usage === "string" ? plan.usage : null,
			status: plan.status === "direct" ? "direct" : "confirmed",
			explicit: {
				library: plan.explicit?.library ?? null,
				usage: plan.explicit?.usage ?? null
			},
			confirmedAt: new Date(now()).toISOString()
		};
		records.delete(key);
		records.set(key, entry);
		trim();
		return entry;
	}

	/**
	 * Read the current confirmed plan of one session.
	 *
	 * @param session - agent, session or key.
	 * @returns the record, or undefined.
	 */
	function get(session) {
		const key = sessionKeyOf(session);
		return key === undefined ? undefined : records.get(key);
	}

	/**
	 * Forget the current plan of one session.
	 *
	 * @param session - agent, session or key.
	 * @returns whether a record existed.
	 */
	function clear(session) {
		const key = sessionKeyOf(session);
		if (key === undefined) return false;
		return records.delete(key);
	}

	/**
	 * Observe a new user message for one session and invalidate the plan when
	 * it starts a new task or explicitly changes library/usage.
	 *
	 * @param session - agent, session or key.
	 * @param text - the user message text.
	 * @returns { kept, reason, record? } describing what happened.
	 */
	function noteUserMessage(session, text) {
		const key = sessionKeyOf(session);
		const raw = String(text ?? "").trim();
		if (key === undefined) return { kept: false, reason: "no-session" };
		const existing = records.get(key);
		if (existing === undefined) return { kept: false, reason: "no-plan" };
		if (raw.length === 0) return { kept: true, reason: "empty-message", record: existing };
		if (isShortContinue(raw)) return { kept: true, reason: "short-continue", record: existing };
		// Pure follow-up questions keep the plan even when they mention another
		// library ("为什么不用 QGIS？"); only an explicit imperative switch or a
		// new task invalidates it.
		if (isFollowUpQuestion(raw)) return { kept: true, reason: "follow-up", record: existing };
		const designated = resolveDesignatedLibrary(raw, null);
		const usage = parseUsageFromTask(raw);
		const changedLibrary = designated.library !== null && existing.library !== null && designated.library !== existing.library;
		const changedUsage = usage !== null && existing.usage !== null && normalizeTaskText(usage) !== normalizeTaskText(existing.usage);
		if (changedLibrary || changedUsage) {
			records.delete(key);
			return { kept: false, reason: changedLibrary ? "library-changed" : "usage-changed" };
		}
		const fingerprint = taskFingerprint(raw);
		if (existing.taskFingerprint !== null && fingerprint === existing.taskFingerprint) return { kept: true, reason: "same-task", record: existing };
		if (fingerprint === null) return { kept: true, reason: "empty-message", record: existing };
		records.delete(key);
		return { kept: false, reason: "new-task" };
	}

	/**
	 * Match a direct GIS invocation against the session's confirmed plan.
	 *
	 * @param session - agent, session or key.
	 * @param call - { libraries: string[], binaries: string[], command?: string }.
	 * @returns { ok, reason, record? }.
	 */
	function matches(session, call) {
		const key = sessionKeyOf(session);
		const entry = key === undefined ? undefined : records.get(key);
		if (entry === undefined) return { ok: false, reason: "no-confirmed-plan" };
		const libraries = Array.isArray(call?.libraries) ? call.libraries : [];
		const binaries = Array.isArray(call?.binaries) ? call.binaries : [];
		const recordBinaries = new Set(Object.keys(entry.binaries ?? {}));
		const usageBinary = typeof entry.usage === "string" ? entry.usage.trim().split(/\s+/u)[0]?.toLowerCase() : undefined;
		const usageBase = usageBinary === undefined ? undefined : usageBinary.split(/[\\/]/u).pop();
		const binaryMatch = binaries.some((binary) => recordBinaries.has(binary) || binary === usageBase);
		const libraryMatch = entry.library !== null && libraries.includes(entry.library);
		// A call that touches any GIS library other than the confirmed one never
		// matches, even when it also carries a binary of the confirmed library
		// (for example gdalwarp + psql ST_* under a GDAL plan).
		const otherLibraries = entry.library === null ? [] : libraries.filter((library) => library !== entry.library);
		if (otherLibraries.length > 0) return { ok: false, reason: "different-library", record: entry };
		const foreignBinaries =
			entry.library === null
				? []
				: binaries.filter((binary) => {
						if (recordBinaries.has(binary) || binary === usageBase) return false;
						const owners = librariesOfBinary(binary);
						return owners.length > 0 && !owners.includes(entry.library);
					});
		if (foreignBinaries.length > 0) return { ok: false, reason: "different-library", record: entry };
		if (binaryMatch || libraryMatch) return { ok: true, reason: entry.status, record: entry };
		if (entry.library !== null && libraries.length > 0) return { ok: false, reason: "different-library", record: entry };
		return { ok: false, reason: "unrelated-call", record: entry };
	}

	return {
		record,
		get,
		clear,
		noteUserMessage,
		matches,
		get size() {
			return records.size;
		},
		sessions() {
			return [...records.keys()].sort();
		}
	};
}

export { resolveLibraryName };
