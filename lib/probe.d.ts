export declare const WIN_EXTENSIONS: readonly string[];
export interface OpenGisBinaryInfo { path: string; version: string | null }
export interface OpenGisDiscoveryRecord {
	id: string;
	found: boolean;
	source: "config" | "preference" | "path" | "known-dir" | "python-import" | "node-dep" | "skill" | "missing";
	root: string | null;
	binaries: Record<string, OpenGisBinaryInfo>;
	python: { interpreter: string; module: string; version: string | null } | null;
	node: { module: string; version: string | null } | null;
	images: Record<string, { present: boolean; id: string | null }>;
	env: Record<string, string>;
	checked: string[];
	error: string | null;
	checkedAt: string;
}
export interface OpenGisDiscoverySnapshot { checkedAt: string; tools: Record<string, OpenGisDiscoveryRecord> }
export interface OpenGisDiscoveryOptions {
	config?: import("./config.js").OpenGisNormalizedConfig;
	auto?: boolean;
	prefs?: { read?: () => { tools?: Record<string, unknown> } };
	environment?: Record<string, string | undefined>;
	platform?: string;
	cwd?: string;
	home?: string;
	io?: Record<string, unknown>;
	run?: (executable: string, args: string[], options: Record<string, unknown>) => Record<string, unknown>;
	now?: () => number;
	timeoutMs?: number;
	knownDirs?: readonly string[];
}
export declare function parseVersion(text: unknown): string | null;
export declare function findInDirectory(directory: string, binary: string, platform: string, io?: Record<string, unknown>): string | null;
export declare function knownDirectories(options?: OpenGisDiscoveryOptions): string[];
export declare function pythonInterpreters(options?: OpenGisDiscoveryOptions & { root?: string }): string[];
export declare function probeVersion(executable: string, options?: Record<string, unknown>): { version: string | null; output: string; error: string | null };
export declare function probePythonModule(interpreter: string, module: string, options?: Record<string, unknown>): { ok: boolean; version: string | null; output: string; error: string | null };
export declare function probeDockerImage(dockerPath: string, image: string, options?: Record<string, unknown>): { present: boolean; id: string | null; error: string | null };
export declare function workspaceDependencies(cwd: string | undefined, io?: Record<string, unknown>): Record<string, string>;
export declare function probeLibrary(library: string, options?: OpenGisDiscoveryOptions): OpenGisDiscoveryRecord;
export declare function scanConfiguredEntry(entry: unknown, wanted: readonly string[], platform: string, io?: Record<string, unknown>): { binary: string; path: string }[];
export declare function discoverTools(options?: OpenGisDiscoveryOptions): OpenGisDiscoverySnapshot;
export declare function createDiscovery(options?: OpenGisDiscoveryOptions & Record<string, unknown>): { discover(request?: { refresh?: boolean }): { snapshot: OpenGisDiscoverySnapshot; cached: boolean; cachedAt: string; ttlMs: number }; invalidate(): void; readonly ttlMs: number };
export declare function summarizeEnvironment(snapshot: OpenGisDiscoverySnapshot | undefined): Record<string, { found: boolean; source: string; version: string | null; path: string | null; root: string | null; checked: string[] }>;
export declare function recipeBinaries(): string[];
