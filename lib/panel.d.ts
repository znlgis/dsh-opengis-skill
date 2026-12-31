/**
 * Type declarations for the native settings panel backend (lib/panel.js).
 *
 * @module @dsh-gis/dsh-opengis-skill/panel
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import type { OpenGisSkillConfig } from "./index.js";
import type { OpenGisNormalizedConfig } from "./config.js";

/** Route prefix served by the Host panel API. */
export declare const ROUTE_PREFIX: "/opengis-skill";

/** Bundle package name the browser module registers its slot under. */
export declare const PANEL_PACKAGE_NAME: "@dsh-gis/dsh-opengis-skill";

/** Minimal discovery shape the panel state reads from the runtime. */
export interface OpenGisPanelRuntime {
	config: OpenGisNormalizedConfig;
	configError?: string | null;
	visibleSkills?: string[];
	discovery?: {
		discover(request?: { refresh?: boolean }): { snapshot?: { checkedAt?: string; tools?: Record<string, unknown>; runtimes?: Record<string, unknown> } };
		invalidate?(): void;
	};
	prefs?: {
		file?: string;
		read(): { tools?: Record<string, unknown>; runtimes?: Record<string, unknown> };
		clear?(): { persisted?: boolean; error?: string | null; doc?: unknown };
		saveTools?(tools: Record<string, unknown>): { persisted?: boolean; error?: string | null; doc?: unknown };
		saveRuntimes?(runtimes: Record<string, unknown>): { persisted?: boolean; error?: string | null; doc?: unknown };
	};
	/** Plugin-instance in-memory overlay (not persisted; shared by sessions in this instance). */
	sessionPrefs?: Map<string, Record<string, unknown>>;
	sessionRuntimes?: Map<string, Record<string, unknown>>;
	/** Clear the plugin-instance in-memory preference overlay and invalidate discovery. */
	clearSessionOverrides?(): unknown;
}

/** The configEditor service exposed by DSH 0.4+. */
export interface OpenGisConfigEditor {
	edit(entry: unknown, change: (current: unknown, inherited: unknown) => unknown): Promise<void> | void;
}

/** One runtime/bundle entry in the panel state (always one row per RUNTIME_IDS entry). */
export interface OpenGisPanelRuntimeEntry {
	id: string;
	label: string;
	kind: string;
	category: string;
	found: boolean;
	source: string;
	path: string | null;
	executable: string | null;
	root: string | null;
	prefix: string | null;
	workdir: string | null;
	version: string | null;
	libraries: string[];
	covers: string[];
	skills: number;
	checked: string[];
	error: string | null;
	configured: { path?: string; env?: Record<string, string> } | null;
	redactedEnv?: boolean;
}

/** One tool entry in the panel state, with found tools sorted first. */
export interface OpenGisPanelTool {
	id: string;
	label: string;
	runtime: string | null;
	found: boolean;
	source: string;
	root: string | null;
	executable: string | null;
	binaries: Record<string, { path: string; version: string | null }>;
	python: unknown;
	node: unknown;
	images: Record<string, unknown>;
	env: Record<string, string>;
	checked: string[];
	error: string | null;
	skills: number;
	redactedEnv?: boolean;
}

/** One category group in the grouped status view. */
export interface OpenGisPanelCategory {
	id: string;
	label: string;
	description: string;
	runtimes: OpenGisPanelRuntimeEntry[];
	libraries: OpenGisPanelTool[];
	skills: number;
	found: boolean;
}

/** One service row in the services & images view (status only; never pulled). */
export interface OpenGisPanelService {
	skill: string;
	library: string;
	label: string;
	images: { image: string; present: boolean; id: string | null }[];
	shared: string[];
	found: boolean;
	source: string;
}

/** JSON-serializable state returned by GET /opengis-skill/state. */
export interface OpenGisPanelState {
	ok: true;
	plugin: { name: string; version: string; routePrefix: string };
	catalog: { scenario: string | null; groups: string[]; skills: string[]; exclude: string[]; total: number; visible: number | null };
	options: {
		scenarios: string[];
		groups: string[];
		groupDescriptions: Record<string, string>;
		libraries: { id: string; label: string; runtime: string | null }[];
		runtimes: { id: string; label: string; kind: string; category: string; skills: number; libraries: string[] }[];
		categories: { id: string; label: string }[];
		skills: string[];
	};
	config: { runtimes: Record<string, unknown>; tools: Record<string, unknown>; discovery: Record<string, unknown>; prefer: string[]; remember: Record<string, unknown>; error: string | null; redactedEnv: boolean };
	discovery: { checkedAt: string | null; auto: boolean; extraPaths: string[]; probeTimeoutMs: number | null; cacheTtlMs: number | null; available: number; runtimesAvailable: number; sources: Record<string, number>; runtimeSources: Record<string, number> };
	runtimes: OpenGisPanelRuntimeEntry[];
	categories: OpenGisPanelCategory[];
	services: { docker: OpenGisPanelRuntimeEntry | null; services: OpenGisPanelService[] };
	tools: OpenGisPanelTool[];
	preferences: { file: string | null; exists: boolean; error: string | null; runtimes: Record<string, unknown>; tools: Record<string, unknown>; count: number; runtimeCount: number; toolCount: number; redactedEnv?: boolean };
	/** Present only while the plugin-instance in-memory overlay holds entries. */
	sessionPreferences?: { runtimes: Record<string, unknown>; tools: Record<string, unknown>; count: number; runtimeCount: number; toolCount: number; redactedEnv?: boolean };
	editable: { config: boolean; preferences: boolean; reason: string | null; reasonCode?: "NO_EDITOR" | null };
}

/** Options shared by buildPanelState() and createPanelHandler(). */
export interface OpenGisPanelOptions {
	runtime?: OpenGisPanelRuntime;
	getRuntime?: () => OpenGisPanelRuntime | undefined;
	rawConfig?: OpenGisSkillConfig;
	skills?: readonly { name: string }[];
	editor?: OpenGisConfigEditor;
	entry?: unknown;
	getConfigEditor?: () => { editor?: OpenGisConfigEditor; entry?: unknown };
	version?: string;
	/** Reuse an already-refreshed discovery snapshot instead of probing again. */
	snapshot?: { checkedAt?: string; tools?: Record<string, unknown>; runtimes?: Record<string, unknown> };
	/** Effective preference document to report (used by POST /preferences after a write or memory fallback). */
	preferencesDoc?: { tools?: Record<string, unknown>; runtimes?: Record<string, unknown> };
	preferencesExists?: boolean;
	io?: Record<string, unknown>;
	logger?: { warn?(line: string): void };
}

/** Build the read-only state snapshot the panel renders; throws a coded error when the runtime is missing. */
export declare function buildPanelState(options: OpenGisPanelOptions): OpenGisPanelState;

/** Create the Node HTTP handler for the prefix route. */
export declare function createPanelHandler(options?: OpenGisPanelOptions): (req: IncomingMessage, res: ServerResponse) => Promise<void>;

/** Register the prefix route on a webServer service; returns a safe disposer. */
export declare function registerPanelRoutes(server: { register(route: unknown): unknown }, options?: OpenGisPanelOptions): () => void;

/** Wire the panel into a Cordis context when a webServer service is available; never throws. */
export declare function wireSettingsPanel(ctx: Record<string, unknown>, resolveOptions: OpenGisPanelOptions | (() => OpenGisPanelOptions)): unknown;
