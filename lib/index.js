/**
 * Bundled OpenGIS skill provider for DeepSeek Harness.
 *
 * The package ships the "gis/" skills of the opengis-skills repository under
 * "assets/<skill>/SKILL.md" and registers one skill provider on "ctx.skills".
 * Discovery reads only the frontmatter; the instruction body and the
 * "reference/*.md" files are read on demand, and each candidate carries the
 * skill directory as its resource base so relative references resolve.
 *
 * The vendored bodies are an exact upstream snapshot, so the DeepSeek Harness
 * guidance lives outside them: "adaptations/<skill>.md" plus the shared
 * "adaptations/common.md" are appended when a skill is loaded.
 *
 * Three catalog layers stay outside the vendored snapshot on purpose:
 *
 * - "lib/taxonomy.js" maps each skill to coarse groups and to the Chinese
 *   trigger phrases a request actually uses, and the provider exposes both on
 *   the candidate metadata.
 * - The plugin config ("scenario", "groups", "skills", "exclude") trims the
 *   catalog per bundle configuration, so a browser-map session never pays for
 *   the server and database skills; "scenario" is shorthand for one of the
 *   preset group sets in lib/taxonomy.js.
 * - Loading appends the DSH guidance, so the upstream body stays byte-identical.
 *   A missing "adaptations/<skill>.md" degrades that one skill to "upstream body
 *   + common guidance" instead of failing the load; the reason is recorded in
 *   lib/adaptations.js so diagnose() can report it.
 *
 * "diagnose()" is re-exported from "./diagnose.js": it is the read-only,
 * synchronous diagnostic entry point ( `npm run diagnose` and the `node -e`
 * one-liner ) that answers "why is my skill catalog not what I expected".
 *
 * The provider follows the "dsh-skill" contract at the version declared by
 * "engines.dsh": "list()" resolves a complete array of candidates, "get()"
 * resolves the full definition or "undefined" when the instruction file is no
 * longer loadable, and both settle promptly when their abort signal fires.
 *
 * @module @dsh-gis/dsh-opengis-skill
 */

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { composeSkillContent, isMissingFile, readAdaptation, readCommon } from "./adaptations.js";
import { readSkillCatalog, resourceBaseOf } from "./catalog.js";
import { normalizeConfig } from "./config.js";
import { wireSettingsPanel } from "./panel.js";
import { createPreExecuteListener } from "./policy.js";
import { parseSkillFile } from "./skill-file.js";
import { groupsOf, keywordsOf, selectSkills } from "./taxonomy.js";
import { messageTextOf } from "./intent.js";
import { createDecideTool, createPluginRuntime } from "./tool.js";

/** Provider name registered on "ctx.skills" (the runtime name "runtime" is reserved). */
const PROVIDER_NAME = "opengis";

/** Source label carried by every candidate and definition. */
const SOURCE = "opengis";

/** Standard rank for packaged skill providers and bundled roots (BUNDLED_SKILL_RANK). */
const RANK = 600;

/** Absolute asset root, resolved from this module inside the installed package. */
const ASSET_ROOT = fileURLToPath(new URL("../assets/", import.meta.url));

/** Absolute adaptation root holding the DSH guidance appended on load. */
const ADAPTATION_ROOT = fileURLToPath(new URL("../adaptations/", import.meta.url));

/** Stable Loader identity. */
const name = "opengis-skill";

/** The skill registry must exist before "apply" runs. */
const inject = ["skills"];

/** The invocation policy every bundled skill uses: model and user may load it. */
const INVOCATION = Object.freeze({ modelInvocable: true, userInvocable: true });

/**
 * Combine the registration lifecycle signal with one caller signal.
 *
 * The registry aborts "control.signal" when the exact provider registration is
 * disposed, while "options.signal" cancels one lookup. Either one must settle
 * the read, so the provider races both.
 *
 * @param signals - the optional signals to race; omitted entries are ignored.
 * @returns the combined signal, or undefined when no signal applies.
 */
function combineSignals(...signals) {
	const active = signals.filter((signal) => signal !== undefined);
	if (active.length === 0) return undefined;
	if (active.length === 1) return active[0];
	return AbortSignal.any(active);
}

/**
 * Build the candidate metadata from the upstream frontmatter plus the local
 * taxonomy.
 *
 * "category" is omitted when upstream does not declare one, so consumers never
 * see an explicit undefined; "tags", "groups" and "keywords" are always arrays
 * so a consumer can map over them without a guard. "groups" and "keywords" are
 * local additions: upstream carries neither, and a host that does not know them
 * simply ignores the keys.
 *
 * @param skill - the parsed catalog entry.
 * @returns the frozen metadata object carried on the candidate.
 */
function candidateMetadata(skill) {
	const tags = Array.isArray(skill.metadata?.tags) ? skill.metadata.tags : [];
	const metadata = { tags: Object.freeze([...tags]), groups: Object.freeze(groupsOf(skill.name)), keywords: Object.freeze(keywordsOf(skill.name)) };
	if (skill.metadata?.category !== undefined) metadata.category = skill.metadata.category;
	return Object.freeze(metadata);
}

/**
 * Read and validate the packaged skill catalog, annotating asset failures with
 * the plugin name so a broken installation is diagnosable from the host log.
 *
 * @param assetRoot - absolute directory holding one subdirectory per skill.
 * @returns the validated catalog sorted by name.
 * @throws when the packaged assets are missing or malformed.
 */
function loadSkills(assetRoot) {
	try {
		return readSkillCatalog(assetRoot);
	} catch (cause) {
		throw new Error("opengis-skill: cannot load skill assets from " + assetRoot + ": " + cause.message, { cause });
	}
}

/**
 * Create the skill provider over one asset root.
 *
 * This is the testable core of {@link apply}: the packaged entry point only
 * supplies the module-relative roots and the registration-lived abort signal,
 * while a test can point it at a fixture tree.
 *
 * @param options - optional overrides: "assetRoot", "adaptationRoot", "config"
 *   (the plugin config), "skills" / "normalized" (the catalog and config
 *   already loaded by apply(), so assets/ is scanned once), and "signal" (the
 *   registration lifecycle signal).
 * @returns the provider object the skill registry holds.
 * @throws when the assets are missing or the configuration names an unknown
 *   group or skill.
 */
export function createProvider(options = {}) {
	const assetRoot = options.assetRoot ?? ASSET_ROOT;
	const adaptationRoot = options.adaptationRoot ?? ADAPTATION_ROOT;
	const lifecycleSignal = options.signal;
	const skills = options.skills ?? loadSkills(assetRoot);
	// The four catalog fields keep their v0.6.2 semantics; the normalized config
	// also validates the v0.7.0 tools/discovery/prefer/remember fields.
	const normalized = options.normalized ?? normalizeConfig(options.config, skills);
	const visible = selectSkills(skills, normalized.selection);
	const byName = new Map(visible.map((skill) => [skill.name, skill]));
	const candidates = Object.freeze(
		visible.map((skill) =>
			Object.freeze({
				name: skill.name,
				description: skill.description,
				invocation: INVOCATION,
				source: SOURCE,
				provider: PROVIDER_NAME,
				rank: RANK,
				locator: skill.path,
				path: skill.path,
				resourceBase: Object.freeze(resourceBaseOf(skill.directory)),
				// Routing metadata rides on the candidate only. The registry and the
				// "skill" tool never read it (the model-facing catalog renders name and
				// description), so a definition would only carry dead payload. Absent
				// values are omitted rather than emitted as undefined keys.
				metadata: candidateMetadata(skill)
			})
		)
	);

	/**
	 * Cached shared-guidance read.
	 *
	 * "common.md" is appended to every loaded skill and never changes while the
	 * provider runs, so it is read once and reused. Only a successful read is
	 * cached: a transient failure must not poison the provider for the rest of
	 * the session, and a caller-supplied abort signal must not cancel a shared
	 * read that other callers are waiting on.
	 */
	let commonContent;

	/**
	 * Read the shared DSH guidance, memoizing the successful result.
	 *
	 * @returns the normalized guidance text.
	 */
	function sharedGuidance() {
		if (commonContent === undefined) {
			commonContent = readCommon(adaptationRoot).catch((cause) => {
				commonContent = undefined;
				throw cause;
			});
		}
		return commonContent;
	}

	return Object.freeze({
		name: PROVIDER_NAME,
		// A fresh array per call: the elements stay frozen, but a consumer that
		// sorts or splices the result cannot corrupt the provider's catalog.
		list: () => Promise.resolve([...candidates]),
		async get(candidate, lookup) {
			// A candidate this provider did not list, or one the configuration no
			// longer selects, is "no longer loadable": the registry contract resolves
			// undefined so the caller can report it as unknown instead of failing the
			// whole lookup with a provider-specific error.
			const skill = byName.get(candidate.name);
			if (skill === undefined) return undefined;
			const signal = combineSignals(lifecycleSignal, lookup?.signal);
			const [raw, adaptation, common] = await Promise.all([
				readFile(skill.path, { encoding: "utf8", signal }).catch((cause) => {
					// A listed skill whose directory disappeared is "no longer loadable";
					// the registry contract reports that as undefined, not as a failure.
					if (isMissingFile(cause)) return undefined;
					throw cause;
				}),
				readAdaptation(adaptationRoot, skill.name, signal),
				sharedGuidance()
			]);
			if (raw === undefined) return undefined;
			let parsed;
			try {
				parsed = parseSkillFile(raw, skill.path);
			} catch (cause) {
				throw new Error("opengis-skill: " + cause.message, { cause });
			}
			if (parsed.name !== candidate.name) {
				throw new Error("opengis-skill: " + skill.path + ' now declares "' + parsed.name + '" but was listed as "' + candidate.name + '"');
			}
			return Object.freeze({
				name: parsed.name,
				description: parsed.description,
				invocation: INVOCATION,
				source: SOURCE,
				provider: PROVIDER_NAME,
				resourceBase: Object.freeze(resourceBaseOf(skill.directory)),
				path: skill.path,
				content: composeSkillContent(parsed.content, adaptation, common)
			});
		}
	});
}

/**
 * Register the bundled OpenGIS skill provider on "ctx.skills".
 *
 * The returned disposer of "registerProvider" is owned by the calling fiber,
 * so plugin unload removes the provider without an extra "ctx.effect" wrapper.
 * The registration-scoped abort signal reaches every load, so an unload cannot
 * leave a half-read skill behind.
 *
 * @param ctx - Cordis context carrying the skill registry.
 * @param config - optional plugin config: "scenario" (preset group set),
 *   "groups" (string[]), "skills" (string[] allow list) and "exclude"
 *   (string[] deny list). "skills" wins over "scenario"/"groups", and
 *   "exclude" applies last. Unknown names are rejected so a typo cannot
 *   silently return the wrong catalog.
 * @returns a disposer for the toolkit/panel registrations created outside
 *   Cordis inject, or undefined when there is nothing to clean up.
 */
function apply(ctx, config) {
	// Load the catalog and normalize the config once: the provider, the tool
	// runtime and the settings panel share this snapshot instead of scanning
	// assets/ three times. Validation still happens early so an unknown tool id
	// or a malformed field fails at plugin load.
	const skills = loadSkills(ASSET_ROOT);
	const normalized = normalizeConfig(config, skills);
	const visibleSkills = selectSkills(skills, normalized.selection).map((skill) => skill.name);
	const logger = resolveLogger(ctx);
	const cleanups = [];
	ctx.skills.registerProvider((control) => createProvider({ config, skills, normalized, signal: control?.signal }));
	// One runtime is shared by the toolkit and the optional settings panel so a
	// "re-detect" or preference change from the panel is immediately visible to
	// opengis_decide and the pre-execute guard.
	const runtime = createPluginRuntime({ config: normalized, visibleSkills, getContext: resolveUserQuestions.bind(null, ctx) });
	// v0.7.0 optional wiring: the tool and the pre-execute guard are registered
	// only when the host exposes the "tools" service. A host with just "skills"
	// (or the minimal host used by the provider tests) keeps v0.6.2 behavior.
	const wire = (inner) => registerToolkit(inner, normalized, runtime, { skills, logger });
	if (typeof ctx.inject === "function") {
		try {
			const dispose = ctx.inject(["tools"], wire);
			if (typeof dispose === "function") cleanups.push(dispose);
		} catch (cause) {
			// An inject failure must never break the skill provider registration.
			warn(logger, "opengis-skill: tools injection failed (" + describeCause(cause) + ")");
		}
	} else if (resolveTools(ctx) !== undefined) {
		cleanups.push(registerToolkit(ctx, normalized, runtime, { skills, logger }));
	}
	// v0.8.0 optional settings panel: registered only when the host exposes the
	// "webServer" service. Headless hosts and older DSH versions keep working
	// without it; nothing here touches the provider or the toolkit.
	const disposePanel = wireSettingsPanel(ctx, () => ({ runtime, rawConfig: config, skills, getConfigEditor: () => resolveConfigEditor(ctx), logger }));
	if (typeof disposePanel === "function") cleanups.push(disposePanel);
	// Hosts without inject call us directly, so the toolkit and panel disposers
	// are saved and returned for the loader (Cordis calls an apply() disposer on
	// fiber disposal; a plain host can call it directly).
	if (cleanups.length === 0) return undefined;
	return () => {
		for (const dispose of cleanups.splice(0)) {
			try {
				dispose();
			} catch {
				// Disposing an already-removed registration is a no-op.
			}
		}
	};
}

/**
 * Resolve the optional configEditor service and this plugin's loader entry.
 *
 * Both are read at request time: a plugin reload replaces the fiber entry, and
 * a host without the service must simply report the panel as read-only.
 *
 * @param ctx - the plugin context.
 * @returns { editor, entry } with undefined members when unavailable.
 */
function resolveConfigEditor(ctx) {
	let editor;
	try {
		editor = ctx.get("configEditor");
	} catch {
		editor = undefined;
	}
	let entry;
	try {
		entry = ctx.fiber?.entry;
	} catch {
		entry = undefined;
	}
	return { editor, entry };
}

/**
 * Resolve the optional userQuestions service from a host context.
 *
 * @param ctx - the plugin or injected context.
 * @returns { userQuestions } where the service may be undefined.
 */
function resolveUserQuestions(ctx) {
	let userQuestions;
	try {
		userQuestions = ctx.get("userQuestions");
	} catch {
		userQuestions = undefined;
	}
	return { userQuestions };
}

/**
 * Resolve the optional host logger without letting a broken getter fail load.
 *
 * Cordis exposes "ctx.logger" as a callable service with a "warn" method;
 * test hosts often pass a plain { warn() } object. A missing or malformed
 * logger simply drops the warning.
 *
 * @param ctx - the plugin context.
 * @returns the logger object, or undefined.
 */
function resolveLogger(ctx) {
	try {
		const logger = ctx?.logger;
		return logger === undefined || logger === null ? undefined : logger;
	} catch {
		return undefined;
	}
}

/**
 * Call one logger warning, swallowing logger failures.
 *
 * @param logger - the resolved logger, possibly undefined.
 * @param message - the warning line to emit.
 */
function warn(logger, message) {
	try {
		logger?.warn?.(message);
	} catch {
		// Logging must never turn an optional registration into a plugin failure.
	}
}

/** Render one thrown value for a warning line. */
function describeCause(cause) {
	return cause instanceof Error ? cause.message : String(cause);
}

/**
 * Resolve the optional "tools" service, tolerating a throwing getter.
 *
 * @param ctx - the plugin context.
 * @returns the tools service when it exposes register(), or undefined.
 */
function resolveTools(ctx) {
	try {
		const tools = ctx?.tools;
		if (tools === undefined || tools === null || typeof tools.register !== "function") return undefined;
		return tools;
	} catch {
		return undefined;
	}
}

/**
 * Register opengis_decide and the tools/pre-execute guard on one ctx that
 * carries the "tools" service. Returns a disposer that removes both; Cordis
 * also disposes them with the owning fiber.
 *
 * @param ctx - the context (or inject callback context) exposing tools.
 * @param normalized - the normalized plugin config.
 * @param providedRuntime - the shared runtime built by apply(); when present
 *   the catalog and config are not scanned/normalized again.
 * @param options - optional { skills, logger } supplied by apply().
 * @returns the disposer, or undefined when the host lacks the needed surface.
 */
function registerToolkit(ctx, normalized, providedRuntime, options = {}) {
	const tools = resolveTools(ctx);
	if (tools === undefined) return undefined;
	const logger = options.logger ?? resolveLogger(ctx);
	let runtime = providedRuntime;
	if (runtime === undefined) {
		// A direct call (embedders and the toolkit tests) has no runtime yet, so it
		// loads the catalog once and builds the same runtime apply() would.
		const skills = options.skills ?? loadSkills(ASSET_ROOT);
		const selection = normalized?.selection ?? normalizeConfig(undefined, skills).selection;
		const visibleSkills = selectSkills(skills, selection).map((skill) => skill.name);
		const getContext = resolveUserQuestions.bind(null, ctx);
		runtime = createPluginRuntime({ config: normalized, visibleSkills, getContext });
	}
	const tool = createDecideTool(runtime);
	const disposers = [];
	let toolRegistered = false;
	try {
		const dispose = tools.register(tool);
		toolRegistered = true;
		if (typeof dispose === "function") disposers.push(dispose);
	} catch (cause) {
		// A duplicate registration must not take the skill provider down, but the
		// guard would deny every GIS call with no tool to confirm a plan: skip it.
		warn(logger, "opengis-skill: opengis_decide registration failed (" + describeCause(cause) + "); the pre-execute guard is not registered");
	}
	if (toolRegistered) {
		try {
			const on = ctx.on("tools/pre-execute", createPreExecuteListener({ intent: runtime.intent }));
			if (typeof on === "function") disposers.push(on);
		} catch (cause) {
			// A guard registration failure leaves the tool usable.
			warn(logger, "opengis-skill: pre-execute guard registration failed (" + describeCause(cause) + ")");
		}
	}
	// Invalidate the session plan when a new user message starts a new task or
	// changes the designated library/usage. Inbox messages are claimed once per
	// user turn; a host that lacks the event simply keeps the previous plan until
	// the next opengis_decide call.
	try {
		const onMessage = ctx.on("agent/inbox/claimed", (payload) => {
			const text = messageTextOf(payload?.message);
			if (text.length > 0) runtime.intent.noteUserMessage(payload?.agent, text);
		});
		if (typeof onMessage === "function") disposers.push(onMessage);
	} catch (cause) {
		// Optional event: absence must not affect the provider or the guard.
		warn(logger, "opengis-skill: inbox listener registration failed (" + describeCause(cause) + ")");
	}
	return () => {
		for (const dispose of disposers.splice(0)) {
			try {
				dispose();
			} catch {
				// Disposing an already-removed registration is a no-op.
			}
		}
	};
}

export { apply, inject, name, registerToolkit };
export { diagnose } from "./diagnose.js";
