/**
 * Type declarations for the runtime/bundle catalogue (lib/runtimes.js).
 *
 * @module @dsh-gis/dsh-opengis-skill/runtimes
 */

/** Ordered runtime ids: language runtimes, docker, node, bundles (incl. QGIS LTS) and standalone tools. */
export declare const RUNTIME_IDS: readonly string[];
/** Runtime kinds keyed by runtime id. */
export declare const RUNTIME_KINDS: Readonly<Record<string, "language" | "container" | "node" | "bundle" | "standalone">>;
/** Short human labels keyed by runtime id. */
export declare const RUNTIME_LABELS: Readonly<Record<string, string>>;
/** Probe descriptors keyed by runtime id. */
export declare const RUNTIME_DEFS: Readonly<Record<string, {
	kind: string;
	exec: string | null;
	binaries: readonly string[];
	rootDirs: readonly string[];
	env: readonly string[];
	libraries: readonly string[];
	wrappers?: readonly string[];
}>>;
/** Primary runtime that covers each library (qgis is covered by both qgis and qgis-ltr). */
export declare const RUNTIME_LIBRARIES: Readonly<Record<string, string>>;
/** Alternate runtime lines that also satisfy a primary runtime's libraries. */
export declare const RUNTIME_ALTERNATES: Readonly<Record<string, readonly string[]>>;
/** Lines that reuse another runtime's library coverage. */
export declare const RUNTIME_SHARED_LIBRARIES: Readonly<Record<string, string>>;
/** Skill categories for the grouped status view. */
export declare const CATEGORIES: readonly { id: string; label: string; description: string }[];

/** Resolve a runtime id from an id or common alias (py, jdk, osgeo, qgis-lts, wbt, daf, ...). */
export declare function resolveRuntimeName(name: unknown): string | undefined;
/** All runtime ids in panel order. */
export declare function runtimeIds(): string[];
/** Primary runtime covering a library, or undefined (opengis-all / unknown). */
export declare function runtimeOfLibrary(library: string): string | undefined;
/** Every runtime line that can satisfy a library (QGIS returns [qgis, qgis-ltr]). */
export declare function runtimesOfLibrary(library: string): string[];
/** Libraries covered by one runtime (qgis-ltr shares the qgis library). */
export declare function librariesOfRuntime(runtime: string): string[];
/** Status category of one library. */
export declare function categoryOfLibrary(library: string): string;
/** Status category of one runtime. */
export declare function categoryOfRuntime(runtime: string): string;
/** Libraries in one category, optionally over an explicit catalog list. */
export declare function librariesInCategory(category: string, libraries?: readonly string[]): string[];
/** Human label of one runtime (falls back to the id). */
export declare function runtimeLabel(runtime: string): string;
/** Whether a runtime is a language runtime (python/java/dotnet). */
export declare function isLanguageRuntime(runtime: string): boolean;
