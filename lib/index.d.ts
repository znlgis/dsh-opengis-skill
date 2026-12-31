/** Stable Loader identity. */
export declare const name: "opengis-skill";

/** Services that must exist before "apply" runs. */
export declare const inject: readonly ["skills"];

/** Invocation controls shared by the model-facing and user-facing surfaces. */
export interface OpenGisInvocation {
	modelInvocable: boolean;
	userInvocable: boolean;
}

/** Directory resource base handed to the model with a loaded skill. */
export interface OpenGisResourceBase {
	kind: "directory";
	path: string;
}

/**
 * Routing metadata carried on a candidate.
 *
 * The DeepSeek Harness skill registry keeps candidate metadata as opaque,
 * provider-specific data: it validates the candidate fields it owns and never
 * reads or forwards "metadata" to the model. The pack exposes the upstream tags
 * and the local groups/keywords here so a host that knows that convention can
 * use them; nothing in the model-facing catalog depends on it.
 */
export interface OpenGisSkillMetadata {
	/** Upstream category directory, always "gis" for this pack. */
	category?: string;
	/** Parsed upstream metadata.tags. */
	tags: string[];
	/** Coarse groups from lib/taxonomy.js, used by the plugin config filter. */
	groups: string[];
	/** Local trigger phrases from lib/taxonomy.js, in request wording. */
	keywords: string[];
}

/** One skill summary returned by the provider catalog. Frozen; treat as readonly. */
export interface OpenGisSkillCandidate {
	name: string;
	description: string;
	invocation: OpenGisInvocation;
	source: string;
	provider: string;
	rank: number;
	locator: string;
	path: string;
	resourceBase: OpenGisResourceBase;
	metadata: OpenGisSkillMetadata;
}

/** One loaded skill body returned by the provider; "content" also carries the DSH guidance. */
export interface OpenGisSkillDefinition {
	name: string;
	description: string;
	invocation: OpenGisInvocation;
	source: string;
	provider: string;
	resourceBase: OpenGisResourceBase;
	path: string;
	content: string;
}

/** Lookup options the registry hands to one load. */
export interface OpenGisSkillLookupOptions {
	/** Workspace selector; unused by this provider, accepted per the registry contract. */
	cwd?: string;
	/** Cancels the load together with the registration lifecycle signal. */
	signal?: AbortSignal;
}

/**
 * The borrowed provider object the skill registry holds.
 *
 * "list" always resolves a complete array (the registry's complete-discovery
 * shorthand). "get" resolves "undefined" when the instruction file or the
 * selected catalog no longer holds that skill, as the registry contract asks.
 */
export interface OpenGisSkillProvider {
	name: string;
	list(options?: OpenGisSkillLookupOptions): Promise<readonly OpenGisSkillCandidate[]>;
	get(candidate: Pick<OpenGisSkillCandidate, "name">, options?: OpenGisSkillLookupOptions): Promise<OpenGisSkillDefinition | undefined>;
}

/** One tool's explicit config: root directory, executable paths and env. */
export interface OpenGisToolConfig {
	root?: string;
	binaries?: Record<string, string>;
	env?: Record<string, string>;
}

/** One runtime/bundle entry: an install path (string) or { path/root, env } (probe subprocess only). */
export type OpenGisRuntimeConfig = string | { path?: string; root?: string; env?: Record<string, string> };

/** Plugin config: trim the bundled catalog and configure runtime-first discovery. */
export interface OpenGisSkillConfig {
	/** Scenario preset ("web", "server", "data" or "all"); unions with "groups". */
	scenario?: string;
	/** Groups to union with the scenario preset; ignored when "skills" is non-empty. */
	groups?: string[];
	/** Explicit skill allow list; wins over "scenario"/"groups". */
	skills?: string[];
	/** Skill deny list, applied last. */
	exclude?: string[];
	/** Primary runtime/bundle configuration (v0.9.0): python, java, dotnet, docker, node, osgeo4w, qgis, qgis-ltr, whitebox, duckdb, opengis-daf. */
	runtimes?: Record<string, OpenGisRuntimeConfig>;
	/** Explicit per-library paths/roots/env; unknown tool ids are rejected at load. */
	tools?: Record<string, OpenGisToolConfig>;
	/** Local discovery policy: auto, extraPaths, probeTimeoutMs (default 3000), cacheTtlMs (default 300000). */
	discovery?: { auto?: boolean; extraPaths?: string[]; probeTimeoutMs?: number; cacheTtlMs?: number };
	/** Preferred library order used as a tie-breaker by opengis_decide. */
	prefer?: string[];
	/** Whether the confirmation card offers to remember the chosen paths (default enabled). */
	remember?: { enabled?: boolean };
}

/** Options accepted by the testable provider factory. */
export interface OpenGisProviderOptions {
	/** Absolute asset root; defaults to the packaged "assets/" directory. */
	assetRoot?: string;
	/** Absolute adaptation root; defaults to the packaged "adaptations/" directory. */
	adaptationRoot?: string;
	/** Plugin config applied to the catalog. */
	config?: OpenGisSkillConfig;
	/** Preloaded catalog from apply(); when given, assetRoot is not scanned again. */
	skills?: readonly import("./catalog.js").SkillEntry[];
	/** Pre-normalized config from apply(); when given, config is not validated again. */
	normalized?: import("./config.js").OpenGisNormalizedConfig;
	/** Registration lifecycle signal; aborts in-flight loads on disposal. */
	signal?: AbortSignal;
}

/**
 * Create the skill provider over one asset root.
 *
 * The plugin entry point calls this with the packaged roots and the
 * registration's lifecycle signal. It is exported so tests and embedders can
 * drive the exact provider the registry sees against a fixture tree.
 */
export declare function createProvider(options?: OpenGisProviderOptions): OpenGisSkillProvider;

/** One degraded skill: it loads with the upstream body and the shared guidance only. */
export interface OpenGisDiagnosisDegradation {
	/** Kebab-case skill name. */
	skill: string;
	/** Stable reason, currently "adaptation-missing". */
	reason: string;
}

/** One cross-reference that points at something the package does not ship. */
export interface OpenGisDiagnosisDanglingRef {
	/** Source label such as "adaptations/gdal.md". */
	from: string;
	/** The missing skill name or version text. */
	ref: string;
}

/**
 * Read-only diagnostic snapshot; plain JSON, never undefined.
 *
 * "healthy" is the mechanical conclusion of missing/degraded/danglingRefs and
 * hashMismatch being empty, exactly as the cross-package contract defines it.
 * "problems" is an extra field summarising internal failures (unreadable
 * manifest, malformed adaptation, bad plugin config); it does not change
 * "healthy".
 */
export interface OpenGisDiagnosis {
	/** Provider identity; equals the "name" export. */
	provider: string;
	/** Package version read from package.json. */
	packageVersion: string;
	/** Skills found under assets/. */
	skills: number;
	/** Skills visible under the configured selection. */
	visible: number;
	/** Names listed by upstream.json but missing from assets/. */
	missing: string[];
	/** Skills loading without their per-skill DSH guidance. */
	degraded: OpenGisDiagnosisDegradation[];
	/** Adaptation cross-references that point at nothing. */
	danglingRefs: OpenGisDiagnosisDanglingRef[];
	/** Vendored files whose SHA-256 disagrees with upstream.json. */
	hashMismatch: string[];
	/** Estimated tokens of the visible catalog (see lib/diagnose.js for the formula). */
	catalogTokens: number;
	/** Installed DeepSeek Harness version, or null when it cannot be detected. */
	hostVersionHint: string | null;
	/** missing/degraded/danglingRefs/hashMismatch are all empty. */
	healthy: boolean;
	/** Internal failures that do not fit the contract fields. */
	problems: string[];
	/** v0.9.0: per-library discovery results (runtime, executable, found, source, root, binaries, python, node, env, checked, error). */
	tools: Record<string, { runtime: string | null; found: boolean; source: string; root: string | null; executable: string | null; binaries: Record<string, { path: string; version: string | null }>; python: unknown; node: unknown; env: Record<string, string>; checked: string[]; error: string | null }>;
	/** v0.9.0: runtime/bundle discovery summary keyed by runtime id. */
	runtimes: Record<string, unknown>;
	/** v0.7.0: discovery summary (checkedAt, auto, extraPaths, probeTimeoutMs, cacheTtlMs, available, sources; v0.9.0 adds runtimesAvailable). */
	discovery: Record<string, unknown>;
	/** v0.7.0: normalized runtimes/tools/discovery/prefer/remember config plus any config error. */
	config: Record<string, unknown>;
	/** v0.9.0: preferences file location, existence, read error and remembered runtimes/tools (read-only, schema v2). */
	preferences: { file: string | null; exists: boolean; error: string | null; runtimes: Record<string, { path?: string; env?: Record<string, string> }>; tools: Record<string, OpenGisToolConfig>; count: number; runtimeCount: number; toolCount: number };
	/** v0.7.0: recipe coverage check against the catalog. */
	recipes: { skills: number; problems: string[] };
	/** v0.7.0: compact environment evidence per library. */
	environment: Record<string, unknown>;
}

/** Options accepted by diagnose(), used by the tests to point at a fixture tree. */
export interface OpenGisDiagnoseOptions {
	/** Absolute asset root; defaults to the packaged "assets/". */
	assetRoot?: string;
	/** Absolute adaptation root; defaults to the packaged "adaptations/". */
	adaptationRoot?: string;
	/** Absolute integrity manifest; defaults to the packaged "upstream.json". */
	manifestFile?: string;
	/** Absolute package.json; defaults to the packaged one. */
	packageFile?: string;
	/** Plugin config that decides "visible" and which tool paths are configured. */
	config?: OpenGisSkillConfig;
	/** Prebaked discovery snapshot; skips the read-only probe. */
	discovery?: import("./probe.js").OpenGisDiscoverySnapshot;
	/** Set false to skip tool discovery in diagnostics. */
	discover?: boolean;
	/** Workspace directory for Node dependency probing. */
	cwd?: string;
	/** Home directory override for discovery. */
	home?: string;
	/** DSH home override for the preferences path and data root. */
	dataRoot?: string;
	/** Explicit preferences file path. */
	prefsFile?: string;
	/** Clock override for discovery timestamps. */
	now?: () => number;
	/** Injectable fs operations for discovery fixtures. */
	io?: Record<string, unknown>;
	/** Injectable subprocess runner for discovery fixtures. */
	run?: (executable: string, args: string[], options: Record<string, unknown>) => Record<string, unknown>;
}

/** Produce the read-only diagnostic snapshot; never throws and never writes. */
export declare function diagnose(options?: OpenGisDiagnoseOptions): OpenGisDiagnosis;

/** Host context accepted by apply(); all v0.7.0 services are optional. */
export interface OpenGisHostContext {
	skills: { registerProvider(create: (control?: { signal?: AbortSignal }) => OpenGisSkillProvider): () => void };
	/** Optional Cordis service injection; used to register the tool and guard once "tools" exists and the settings panel once "webServer" exists. */
	inject?: (deps: readonly string[], callback: (ctx: OpenGisHostContext) => void) => unknown;
	/** Optional tool registry; when present without inject, the toolkit is registered directly. */
	tools?: { register(tool: unknown): () => void };
	/** Optional event bus registration for "tools/pre-execute". */
	on?: (event: string, listener: (...args: unknown[]) => unknown) => () => void;
	/** Optional service lookup for userQuestions. */
	get?: (name: string) => unknown;
	/** Optional host logger; registration warnings use warn() and never fail load. */
	logger?: { warn?(line: string): void };
	/** Optional DSH 0.4+ web server service; when present the settings panel routes are registered under /opengis-skill. */
	webServer?: { register(route: unknown): unknown };
	/** Optional Cordis effect helper used to tie the panel route to the plugin lifetime. */
	effect?: (fn: () => unknown, label?: string) => unknown;
	/** Optional loader fiber; its entry is passed to configEditor.edit() when the panel saves configuration. */
	fiber?: { entry?: unknown };
}

/** Options for a direct registerToolkit() call. */
export interface OpenGisToolkitOptions {
	/** Preloaded catalog shared by apply(); a direct call loads assets/ when omitted. */
	skills?: readonly import("./catalog.js").SkillEntry[];
	/** Logger for registration warnings; defaults to ctx.logger. */
	logger?: { warn?(line: string): void };
}

/**
 * Register the bundled provider on "ctx.skills"; when "tools" is available register opengis_decide + the guard, and when "webServer" is available register the settings panel; called by the Cordis loader.
 *
 * Returns a disposer for the toolkit/panel registrations created outside Cordis inject (or undefined when there is nothing to clean up); Cordis also calls it on fiber disposal.
 */
export declare function apply(ctx: OpenGisHostContext, config?: OpenGisSkillConfig): (() => void) | undefined;

/**
 * Register the opengis_decide tool and the tools/pre-execute guard on one ctx with "tools"; returns a disposer.
 *
 * When a providedRuntime is passed the catalog/config are not scanned or normalized again. A failed tool registration is logged and skips the guard so GIS calls cannot deadlock.
 */
export declare function registerToolkit(ctx: Pick<OpenGisHostContext, "tools" | "on" | "get" | "logger">, normalized: import("./config.js").OpenGisNormalizedConfig, runtime?: unknown, options?: OpenGisToolkitOptions): (() => void) | undefined;
