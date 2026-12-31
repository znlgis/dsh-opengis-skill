import type { OpenGisNormalizedConfig } from "./config.js";
import type { OpenGisIntentStore } from "./intent.js";
import type { OpenGisPrefsDocument, OpenGisPrefsStore } from "./prefs.js";
import type { OpenGisDiscoveryOptions, OpenGisDiscoverySnapshot } from "./probe.js";

export declare const TOOL_NAME: "opengis_decide";
export declare const TOOL_STATUSES: readonly string[];
export declare const GUIDANCE_TEXT: string;
export declare const GUIDANCE_SECTION: "tool:opengis_decide";
export declare const GUIDANCE_ORDER: "TOOLS_SDK";
export declare const PARAMETERS: Readonly<Record<string, unknown>>;
export declare const OUTPUT_SCHEMA: Readonly<Record<string, unknown>>;
export interface OpenGisToolDefinition {
	name: string;
	host: "independent";
	description: string;
	parameters: Readonly<Record<string, unknown>>;
	guidance: { section: string; order: string; text: string };
	output: { schema: Readonly<Record<string, unknown>>; render(args: unknown, value: unknown): { type: "text"; text: string }[] };
	execute(args: unknown, exec: { agent?: unknown; signal?: AbortSignal; callId?: string }): Promise<Record<string, unknown>>;
}
export interface OpenGisPluginRuntime {
	config: OpenGisNormalizedConfig;
	configError: string | null;
	intent: OpenGisIntentStore;
	prefs: OpenGisPrefsStore;
	/** Merged view (file + plugin-instance memory overlay) used by discovery and inspect. */
	prefsView: OpenGisPrefsStore & { readOnly(): OpenGisPrefsDocument; file: string | undefined };
	/** Plugin-instance in-memory overrides (not persisted). */
	sessionPrefs: Map<string, Record<string, unknown>>;
	sessionRuntimes: Map<string, Record<string, unknown>>;
	/** Clear plugin-instance in-memory overrides and invalidate discovery. */
	clearSessionOverrides(): { prefs: number; runtimes: number; total: number };
	discovery: { discover(request?: { refresh?: boolean }): { snapshot: OpenGisDiscoverySnapshot; cached: boolean; cachedAt: string; ttlMs: number }; invalidate(): void; readonly ttlMs: number };
	visibleSkills: readonly string[] | undefined;
	getContext(): { userQuestions?: { ask?: (request: Record<string, unknown>) => Promise<unknown> } };
}
export declare function buildInspect(options: { config: OpenGisNormalizedConfig; snapshot: OpenGisDiscoverySnapshot | undefined; preferences?: unknown; preferencesFile?: string | null; configError?: string | null }): Record<string, unknown>;
export declare function resolveUserPath(raw: unknown, library: string, io?: Record<string, unknown>): { ok: true; kind: "root" | "binary"; path: string } | { ok: false; error: string };
export declare function createDecideTool(plugin: OpenGisPluginRuntime): OpenGisToolDefinition;
export declare function createPluginRuntime(options?: Record<string, unknown> & OpenGisDiscoveryOptions & { visibleSkills?: readonly string[]; getContext?: () => { userQuestions?: unknown }; intent?: OpenGisIntentStore; prefs?: OpenGisPrefsStore; sessionPrefs?: Map<string, Record<string, unknown>>; sessionRuntimes?: Map<string, Record<string, unknown>>; dataRoot?: string; prefsFile?: string; prefsMemory?: boolean; config?: unknown }): OpenGisPluginRuntime;
