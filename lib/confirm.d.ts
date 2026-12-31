export declare const QUESTION_ID: "opengis-plan";
export declare const REMEMBER_ID: "opengis-remember";
export declare const OPTION: Readonly<Record<string, string>>;
export declare const DETAIL_MAX_CHARS: number;
export declare const MAX_OPTIONS: number;
export interface OpenGisAskQuestionOption { label: string; description?: string }
export interface OpenGisAskQuestionItem { id: string; header?: string; question: string; detail?: string; options?: OpenGisAskQuestionOption[] }
export interface OpenGisAskRequest { questions: OpenGisAskQuestionItem[] }
export declare function stripRecommended(label: unknown): string;
export declare function primaryLabel(selected: { label: string; skill: string }): string;
export declare function alternativeLabel(alternative: { label: string; skill: string }): string;
export declare function switchLabel(alternative: { label: string; skill: string }): string;
export declare function buildDetail(decision: import("./advisor.js").OpenGisDecision, maxLength?: number): string;
export declare function buildConfirmationRequest(decision: import("./advisor.js").OpenGisDecision, config: OpenGisNormalizedConfig): OpenGisAskRequest;
export declare function classifyLabel(label: unknown, decision: import("./advisor.js").OpenGisDecision): { outcome: string; library?: string; skill?: string; alternative?: unknown; label?: string };
export declare function parseConfirmationAnswer(answer: unknown, decision: import("./advisor.js").OpenGisDecision): { outcome: string; library?: string; skill?: string; custom?: string; path?: string; remember: boolean; alternative?: unknown; label?: string; raw?: unknown };
export declare function isDelegatedAgent(agent: unknown): boolean;
export declare function askConfirmation(options: { userQuestions?: { ask?: (request: Record<string, unknown>) => Promise<unknown> } | null; request: OpenGisAskRequest; agent?: unknown; signal?: AbortSignal; callId?: string }): Promise<{ ok: true; answers: unknown } | { ok: false; degraded: string; code?: string; message: string }>;
