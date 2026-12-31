/** Current preferences schema version (v2: tools + runtimes). */
export declare const PREFS_SCHEMA_VERSION: 2;
export declare const PREFS_PLUGIN_DIR: string;
export declare const PREFS_FILE: string;
export declare const PREFS_BACKUP_SUFFIX: string;
export interface OpenGisPrefsEntry {
	root?: string;
	binaries?: Record<string, string>;
	env?: Record<string, string>;
}
export interface OpenGisPrefsRuntimeEntry {
	path?: string;
	env?: Record<string, string>;
}
export interface OpenGisPrefsDocument {
	schemaVersion: 2;
	tools: Record<string, OpenGisPrefsEntry>;
	runtimes: Record<string, OpenGisPrefsRuntimeEntry>;
	updatedAt: string;
	source: "confirmed";
}
export interface OpenGisPrefsStore {
	readonly file: string | undefined;
	readonly lastError: string | null;
	read(): OpenGisPrefsDocument;
	/** Read without creating, moving or modifying files (corrupt files are reported, not backed up). */
	readOnly(): OpenGisPrefsDocument;
	saveTools(tools: Record<string, OpenGisPrefsEntry>): { persisted: boolean; error: string | null; doc: OpenGisPrefsDocument };
	saveRuntimes(runtimes: Record<string, OpenGisPrefsRuntimeEntry>): { persisted: boolean; error: string | null; doc: OpenGisPrefsDocument };
	rememberRuntime(runtime: string, entry?: OpenGisPrefsRuntimeEntry): { persisted: boolean; error: string | null; rejected: string[]; doc?: OpenGisPrefsDocument };
	remember(library: string, entry?: OpenGisPrefsEntry): { persisted: boolean; error: string | null; rejected: string[]; doc?: OpenGisPrefsDocument };
	clear(): { persisted: boolean; error: string | null; doc?: OpenGisPrefsDocument };
}
export declare function resolveDshHome(environment?: Record<string, string | undefined>, home?: string): string;
export declare function preferencesPath(options?: { environment?: Record<string, string | undefined>; home?: string; dataRoot?: string }): string;
export declare function isSensitiveEnv(name: unknown, value: unknown): boolean;
export declare function sanitizeEnv(env: unknown): { env: Record<string, string>; rejected: string[] };
export declare function normalizePrefsDocument(raw: unknown): OpenGisPrefsDocument | undefined;
export declare function atomicWriteFile(path: string, text: string, io?: Record<string, unknown>): void;
export declare function createPrefsStore(options?: Record<string, unknown>): OpenGisPrefsStore;
export declare function rememberedTool(store: OpenGisPrefsStore | undefined, library: string): OpenGisPrefsEntry | undefined;
export declare function rememberedRuntime(store: OpenGisPrefsStore | undefined, runtime: string): OpenGisPrefsRuntimeEntry | undefined;
/** Read a preferences file without creating, moving or modifying anything (used by diagnose()). */
export declare function readPreferencesReadOnly(file: string, io?: Record<string, unknown>): { doc: OpenGisPrefsDocument; exists: boolean; error: string | null };
export declare function memoryStore(options?: { memory?: boolean }): { read(): OpenGisPrefsDocument; write(next: OpenGisPrefsDocument): { persisted: boolean; error: string }; file: undefined };
