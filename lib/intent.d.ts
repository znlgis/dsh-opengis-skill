export interface OpenGisIntentRecord {
	session: string;
	task: string;
	taskFingerprint: string | null;
	library: string | null;
	skill: string | null;
	mode: string | null;
	binaries: Record<string, string>;
	env: Record<string, string>;
	usage: string | null;
	status: "confirmed" | "direct";
	explicit: { library: string | null; usage: string | null };
	confirmedAt: string;
}
export interface OpenGisIntentStore {
	record(session: unknown, plan: Partial<OpenGisIntentRecord> & Record<string, unknown>): OpenGisIntentRecord | undefined;
	get(session: unknown): OpenGisIntentRecord | undefined;
	clear(session: unknown): boolean;
	noteUserMessage(session: unknown, text: unknown): { kept: boolean; reason: string; record?: OpenGisIntentRecord };
	matches(session: unknown, call: { libraries?: string[]; binaries?: string[]; command?: string }): { ok: boolean; reason: string; record?: OpenGisIntentRecord };
	readonly size: number;
	sessions(): string[];
}
export declare function normalizeTaskText(text: unknown): string;
export declare function taskFingerprint(text: unknown): string | null;
export declare function isShortContinue(text: unknown): boolean;
export declare function isFollowUpQuestion(text: unknown): boolean;
export declare function sessionKeyOf(session: unknown): string | undefined;
/** Extract the plain text of a DSH UserMessage payload (string, content blocks or array). */
export declare function messageTextOf(message: unknown): string;
export declare function createIntentStore(options?: { now?: () => number; maxSessions?: number }): OpenGisIntentStore;
export declare function resolveLibraryName(name: unknown): string | undefined;