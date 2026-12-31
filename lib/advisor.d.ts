import type { OpenGisDiscoveryOptions, OpenGisDiscoverySnapshot } from "./probe.js";
import type { OpenGisNormalizedConfig } from "./config.js";

export declare const DECISION_STATUS: Readonly<{ CONFIRM: "needs-confirmation"; DIRECT: "direct"; INPUT: "needs-input" }>;
/** Executables that can be named as an explicit usage in a task (single source for G3 direct). */
export declare const USAGE_BINARIES: readonly string[];
export declare function containsTerm(text: string, term: string): boolean;
export interface OpenGisUsagePlan { usage: string; mode: string }
export interface OpenGisSelectedPlan {
	library: string;
	label: string;
	skill: string;
	mode: string;
	/** Covering runtime line (e.g. qgis-ltr) or null for the index skill. */
	runtime: string | null;
	binaries: Record<string, string>;
	env: Record<string, string>;
	usage: string;
	why: string[];
	python?: { interpreter: string; module: string; version: string | null };
	node?: { module: string; version: string | null };
}
export interface OpenGisAlternative { library: string; label: string; skill: string; found: boolean; source: string; tradeoff: string }
export interface OpenGisMissingItem {
	library: string;
	label: string;
	kind: string;
	runtime: string | null;
	runtimeLabel: string | null;
	/** Suggested config key, e.g. runtimes.osgeo4w (null when no runtime covers the library). */
	runtimeEntry: string | null;
	runtimeAlternates: string[];
	binaries: string[];
	pythonModules: string[];
	nodeModules: string[];
	images: { image: string; present: boolean }[];
	checked: string[];
	installHint: string;
	available?: string[];
}
export interface OpenGisDecision {
	status: "needs-confirmation" | "direct" | "needs-input";
	request: { task: string | null; library: string | null; usage: string | null; capabilities: string[]; mentioned: string[]; ambiguous: boolean; unknownLibrary: string | null };
	selected: OpenGisSelectedPlan | null;
	alternatives: OpenGisAlternative[];
	environment: Record<string, { found: boolean; source: string; version: string | null; path: string | null; root: string | null }>;
	missing: OpenGisMissingItem[];
	blockers: string[];
	risks: string[];
	needsConfirmation: boolean;
	canDirect: boolean;
	next: string;
}
export declare function parseUsageFromTask(task: unknown): string | null;
export declare function resolveDesignatedLibrary(task: unknown, library: unknown): { library: string | null; source: "argument" | "task" | "none"; unknown: string | null; ambiguous: boolean; candidates: string[] };
export declare function planUsage(recipe: Record<string, unknown>, capabilities: readonly string[], record: Record<string, unknown> | undefined, explicitUsage: string | null): OpenGisUsagePlan;
export declare function directNext(selected: OpenGisSelectedPlan): string;
export declare function confirmedNext(selected: OpenGisSelectedPlan, remembered: boolean): string;
export declare function decide(input: { task?: string; library?: string | null; usage?: string | null; config?: OpenGisNormalizedConfig; snapshot?: OpenGisDiscoverySnapshot; visibleSkills?: readonly string[] | null }): OpenGisDecision;
