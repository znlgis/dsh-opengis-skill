export declare const WIN_EXTENSIONS: readonly string[];
export interface OpenGisBinaryInfo { path: string; version: string | null }
export interface OpenGisDiscoveryRecord {
	id: string;
	/** Covering runtime of the library (null for the bundled index skill / unknown). */
	runtime: string | null;
	found: boolean;
	source: "config" | "preference" | "path" | "known-dir" | "python-import" | "node-dep" | "skill" | "missing";
	root: string | null;
	executable: string | null;
	binaries: Record<string, OpenGisBinaryInfo>;
	python: { interpreter: string; module: string; version: string | null; index?: number } | null;
	/** Only installed packages count as found; a declared-only dependency reports installed:false. */
	node: { module: string; version: string | null; declared?: string | null; installed?: boolean; workdir?: string | null } | null;
	images: Record<string, { present: boolean; id: string | null }>;
	env: Record<string, string>;
	checked: string[];
	error: string | null;
	checkedAt: string;
}
export interface OpenGisRuntimeRecord {
	id: string;
	kind: "language" | "container" | "node" | "bundle" | "standalone";
	label: string;
	found: boolean;
	source: "config" | "preference" | "path" | "known-dir" | "workspace" | "missing";
	path: string | null;
	executable: string | null;
	root: string | null;
	prefix: string | null;
	workdir: string | null;
	version: string | null;
	binaries: Record<string, unknown>;
	/** Bundled Python interpreters found under the install root (QGIS/OSGeo4W). */
	pythons?: string[];
	/** PyQGIS probe result for QGIS runtimes (interpreter + index of the first working candidate). */
	pyqgis?: { interpreter: string; module: string; version: string | null; index?: number } | null;
	/** Python binding probe result (e.g. osgeo under OSGeo4W). */
	python?: { interpreter: string; module: string; version: string | null; index?: number } | null;
	env: Record<string, string>;
	libraries: string[];
	covers: string[];
	checked: string[];
	error: string | null;
	checkedAt: string;
}
export interface OpenGisDiscoverySnapshot {
	checkedAt: string;
	runtimes: Record<string, OpenGisRuntimeRecord>;
	tools: Record<string, OpenGisDiscoveryRecord>;
}
export interface OpenGisDiscoveryOptions {
	config?: import("./config.js").OpenGisNormalizedConfig;
	auto?: boolean;
	prefs?: { read?: () => { tools?: Record<string, unknown>; runtimes?: Record<string, unknown> } };
	environment?: Record<string, string | undefined>;
	platform?: string;
	cwd?: string;
	home?: string;
	io?: Record<string, unknown>;
	run?: (executable: string, args: string[], options: Record<string, unknown>) => Record<string, unknown>;
	now?: () => number;
	timeoutMs?: number;
	knownDirs?: readonly string[];
	bundleRoots?: readonly string[];
}
export declare function parseVersion(text: unknown): string | null;
export declare function findInDirectory(directory: string, binary: string, platform: string, io?: Record<string, unknown>): string | null;
export declare function knownDirectories(options?: OpenGisDiscoveryOptions): string[];
export declare function knownBundleRoots(bundle: "osgeo4w" | "qgis" | "qgis-ltr", options?: OpenGisDiscoveryOptions): string[];
export declare function pythonInterpreters(options?: OpenGisDiscoveryOptions & { root?: string; roots?: readonly string[] }): string[];
export declare function probeVersion(executable: string, options?: Record<string, unknown>): { version: string | null; output: string; error: string | null };
export declare function probePythonModule(interpreter: string, module: string, options?: Record<string, unknown>): { ok: boolean; version: string | null; output: string; error: string | null };
export declare function probeDockerImage(dockerPath: string, image: string, options?: Record<string, unknown>): { present: boolean; id: string | null; error: string | null };
export declare function workspaceDependencies(cwd: string | undefined, io?: Record<string, unknown>): Record<string, string>;
export declare function probeRuntime(runtime: string, options?: OpenGisDiscoveryOptions): OpenGisRuntimeRecord;
export declare function probeRuntimes(options?: OpenGisDiscoveryOptions): Record<string, OpenGisRuntimeRecord>;
export declare function probeLibrary(library: string, options?: OpenGisDiscoveryOptions & { runtimeRecords?: Record<string, OpenGisRuntimeRecord>; versionCache?: Map<string, string | null> }): OpenGisDiscoveryRecord;
export declare function scanConfiguredEntry(entry: unknown, wanted: readonly string[], platform: string, io?: Record<string, unknown>): { binary: string; path: string }[];
export declare function discoverTools(options?: OpenGisDiscoveryOptions): OpenGisDiscoverySnapshot;
export declare function createDiscovery(options?: OpenGisDiscoveryOptions & Record<string, unknown>): { discover(request?: { refresh?: boolean }): { snapshot: OpenGisDiscoverySnapshot; cached: boolean; cachedAt: string; ttlMs: number }; invalidate(): void; readonly ttlMs: number };
export declare function summarizeEnvironment(snapshot: OpenGisDiscoverySnapshot | undefined): Record<string, { found: boolean; source: string; version: string | null; path: string | null; root: string | null; checked: string[]; runtime: string | null }>;
export declare function summarizeRuntimes(snapshot: OpenGisDiscoverySnapshot | undefined): Record<string, { found: boolean; source: string; kind: string; label: string; path: string | null; executable: string | null; root: string | null; prefix: string | null; version: string | null; workdir: string | null; libraries: string[]; pythons: string[]; checked: string[]; error: string | null }>;
export declare function recipeBinaries(): string[];
