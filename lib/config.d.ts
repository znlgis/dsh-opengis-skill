import type { OpenGisSkillConfig } from "./index.js";

/** Top-level plugin config fields. */
export declare const CONFIG_FIELDS: readonly string[];
/** Extra tool ids accepted in "tools" beyond the recipe libraries. */
export declare const EXTRA_TOOL_IDS: readonly string[];
export declare const DEFAULT_DISCOVERY: Readonly<{ auto: boolean; extraPaths: readonly string[]; probeTimeoutMs: number; cacheTtlMs: number }>;
export declare const DEFAULT_REMEMBER: Readonly<{ enabled: boolean }>;
/** Upper bounds for discovery timings (probeTimeoutMs 1..60000, cacheTtlMs 0..86400000). */
export declare const MAX_PROBE_TIMEOUT_MS: 60000;
export declare const MAX_CACHE_TTL_MS: 86400000;
/** Trim a configured path and strip one matched pair of surrounding quotes. */
export declare function normalizeConfiguredPath(value: unknown): string;
/** Executable/wrapper names owned by one library (recipes + runtime derived). */
export declare function ownedExecutableNames(library: string): string[];
/** One runtime/bundle entry: path (or its synonym root) and optional probe-only env. */
export interface OpenGisRuntimeConfig {
	path?: string;
	root?: string;
	env?: Record<string, string>;
}
/** One tool's explicit config: root directory, executable paths and env. */
export interface OpenGisToolConfig {
	root?: string;
	binaries?: Record<string, string>;
	env?: Record<string, string>;
}
/** Discovery configuration. */
export interface OpenGisDiscoveryConfig {
	auto: boolean;
	extraPaths: string[];
	probeTimeoutMs: number;
	cacheTtlMs: number;
}
/** Normalized config (1.0.0) plus the optional catalog selection. */
export interface OpenGisNormalizedConfig {
	selection?: { groups: string[]; only: string[]; exclude: string[]; scenario: string | null };
	runtimes: Record<string, OpenGisRuntimeConfig>;
	tools: Record<string, OpenGisToolConfig>;
	discovery: OpenGisDiscoveryConfig;
	prefer: string[];
	remember: { enabled: boolean };
}
export declare function normalizeRuntimes(raw: unknown): Record<string, OpenGisRuntimeConfig>;
export declare function normalizeTools(raw: unknown): Record<string, OpenGisToolConfig>;
export declare function normalizeDiscovery(raw: unknown): OpenGisDiscoveryConfig;
export declare function normalizePrefer(raw: unknown): string[];
export declare function normalizeRemember(raw: unknown): { enabled: boolean };
export declare function normalizeConfig(config: OpenGisSkillConfig | undefined, skills?: readonly { name: string }[]): OpenGisNormalizedConfig;
export declare function isConfiguredTool(config: OpenGisNormalizedConfig | undefined, library: string): boolean;
export declare function hasExplicitPath(config: OpenGisNormalizedConfig | undefined, library: string): boolean;
export declare function configuredLibraries(config: OpenGisNormalizedConfig | undefined): string[];
