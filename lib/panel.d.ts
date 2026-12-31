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
		discover(request?: { refresh?: boolean }): { snapshot?: { checkedAt?: string; tools?: Record<string, unknown> } };
		invalidate?(): void;
	};
	prefs?: {
		file?: string;
		read(): { tools?: Record<string, unknown> };
		clear?(): { persisted?: boolean; error?: string | null };
		saveTools?(tools: Record<string, unknown>): { persisted?: boolean; error?: string | null };
	};
}

/** The configEditor service exposed by DSH 0.4+. */
export interface OpenGisConfigEditor {
	edit(entry: unknown, change: (current: unknown, inherited: unknown) => unknown): Promise<void> | void;
}

/** One tool entry in the panel state, with found tools sorted first. */
export interface OpenGisPanelTool {
	id: string;
	label: string;
	found: boolean;
	source: string;
	root: string | null;
	binaries: Record<string, { path: string; version: string | null }>;
	python: unknown;
	node: unknown;
	images: Record<string, unknown>;
	env: Record<string, string>;
	checked: string[];
	error: string | null;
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
		libraries: { id: string; label: string }[];
		skills: string[];
	};
	config: { tools: Record<string, unknown>; discovery: Record<string, unknown>; prefer: string[]; remember: Record<string, unknown>; error: string | null };
	discovery: { checkedAt: string | null; auto: boolean; extraPaths: string[]; probeTimeoutMs: number | null; cacheTtlMs: number | null; available: number; sources: Record<string, number> };
	tools: OpenGisPanelTool[];
	preferences: { file: string | null; exists: boolean; error: string | null; tools: Record<string, unknown>; count: number };
	editable: { config: boolean; preferences: boolean; reason: string | null };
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
