/** Provider identity; equals the "name" export of the plugin entry point. */
export declare const PROVIDER_ID: "opengis-skill";

/** Options accepted by probeHostVersion(), used by the tests. */
export interface OpenGisHostVersionOptions {
	/** Environment map to read; defaults to process.env. */
	environment?: Record<string, string | undefined>;
	/** Platform id; defaults to process.platform. */
	platform?: string;
	/** Override for "%LOCALAPPDATA%", used by the tests. */
	localAppData?: string;
}

/** Probe the installed DeepSeek Harness version; null when it cannot be detected. */
export declare function probeHostVersion(options?: OpenGisHostVersionOptions): string | null;

/** One degraded skill. */
export interface OpenGisDiagnosisDegradation {
	skill: string;
	reason: string;
}

/** One dangling cross-reference. */
export interface OpenGisDiagnosisDanglingRef {
	from: string;
	ref: string;
}

/** The contract diagnostic object, plain JSON and never undefined. */
export interface OpenGisDiagnosis {
	provider: string;
	packageVersion: string;
	skills: number;
	visible: number;
	missing: string[];
	degraded: OpenGisDiagnosisDegradation[];
	danglingRefs: OpenGisDiagnosisDanglingRef[];
	hashMismatch: string[];
	catalogTokens: number;
	hostVersionHint: string | null;
	healthy: boolean;
	problems: string[];
	tools: Record<string, unknown>;
	/** Compact runtime/bundle summary keyed by runtime id (11 entries when discovery ran). */
	runtimes: Record<string, unknown>;
	discovery: Record<string, unknown>;
	config: Record<string, unknown>;
	preferences: { file: string | null; exists: boolean; error: string | null; tools: Record<string, unknown>; runtimes: Record<string, unknown>; count: number; runtimeCount: number; toolCount: number };
	/** Recipe coverage: complete=false when the catalog is partial; problems lists drift. */
	recipes: { skills: number; expected?: number; complete?: boolean; missing?: string[]; extra?: string[]; problems: string[]; skipped?: string | null };
	environment: Record<string, unknown>;
}

/** Options accepted by diagnose(), used by the tests to point at a fixture tree. */
export interface OpenGisDiagnoseOptions {
	assetRoot?: string;
	adaptationRoot?: string;
	manifestFile?: string;
	packageFile?: string;
	config?: import("./index.js").OpenGisSkillConfig;
	discovery?: import("./probe.js").OpenGisDiscoverySnapshot;
	discover?: boolean;
	cwd?: string;
	home?: string;
	dataRoot?: string;
	prefsFile?: string;
	now?: () => number;
	io?: Record<string, unknown>;
	run?: (executable: string, args: string[], options: Record<string, unknown>) => Record<string, unknown>;
}

/** Produce the read-only diagnostic snapshot; never throws and never writes. */
export declare function diagnose(options?: OpenGisDiagnoseOptions): OpenGisDiagnosis;
