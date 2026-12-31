/** One-line descriptions of the controlled capability vocabulary. */
export declare const CAPABILITY_LABELS: Readonly<Record<string, string>>;
/** Ordered capability ids. */
export declare const CAPABILITY_IDS: readonly string[];
/** Capability phrase table. */
export declare const CAPABILITIES: Readonly<Record<string, readonly string[]>>;
/** Library identity: canonical id, label, aliases and member skills. */
export interface OpenGisLibrary {
	readonly id: string;
	readonly label: string;
	readonly aliases: readonly string[];
	readonly skills: readonly string[];
}
/** Frozen library table keyed by canonical library id. */
export declare const LIBRARIES: Readonly<Record<string, OpenGisLibrary>>;
/** Static recipe of one bundled skill. */
export interface OpenGisRecipe {
	readonly skill: string;
	readonly library: string;
	readonly kind: "cli" | "python" | "node" | "service" | "library" | "meta";
	readonly binaries: readonly string[];
	readonly pythonModules: readonly string[];
	readonly nodeModules: readonly string[];
	readonly images: readonly string[];
	readonly capabilities: readonly string[];
	readonly usage: Readonly<Record<string, string>>;
	readonly defaultUsage: string;
	readonly pythonUsage?: string;
	readonly taskKeywords: readonly string[];
	readonly minVersion?: string;
	readonly versionHint: string | null;
	readonly installHint: string;
}
/** Frozen recipe table keyed by skill name. */
export declare const RECIPES: Readonly<Record<string, OpenGisRecipe>>;
export declare function recipeOf(skill: string): OpenGisRecipe | undefined;
export declare function allRecipes(): OpenGisRecipe[];
export declare function libraryIds(): string[];
export declare function recipesOfLibrary(library: string): OpenGisRecipe[];
export declare function librariesOfBinary(binary: string): string[];
export declare function recipeBinaries(): string[];
export declare function resolveLibraryName(name: unknown): string | undefined;
export declare function containsTerm(text: unknown, term: string): boolean;
export declare function extractCapabilities(task: unknown): string[];
export declare function matchLibraries(task: unknown): { library: string; alias: string; start: number; end: number; imperative: boolean }[];
export declare function isRecipeBinary(token: string): boolean;
export declare function belowMinVersion(version: unknown, minVersion: unknown): boolean;
export declare function recipeProblems(skillNames: readonly string[], tables?: { recipes?: Record<string, OpenGisRecipe>; libraries?: Record<string, OpenGisLibrary>; capabilities?: Record<string, readonly string[]> }): string[];
