import type { ServiceTier } from "../service-tier.js";

export type ResponsesEndpoint = "auto" | "openai" | "codex";
export type ResponsesMode = "standard" | "lite";
export type ReasoningSummary = "auto" | "concise" | "detailed" | "none";
export type ResponsesTransport = "sse" | "websocket" | "websocket-cached" | "auto";
export type SystemPromptPlacement = "instructions" | "developer";
export type PatchTransport = "function" | "custom";
export type WebSearchContentType = "text" | "image";
export type NativeCompactionMode = "pi" | "responses";

export interface ModelIdentityLike {
	baseUrl?: string;
	provider?: string;
	id?: string;
	name?: string;
	api?: string;
}

export interface ResponsesProfilePatch {
	providerShim?: boolean;
	endpoint?: ResponsesEndpoint;
	mode?: ResponsesMode;
	reasoningSummary?: ReasoningSummary;
	systemPromptPlacement?: SystemPromptPlacement;
	transport?: ResponsesTransport;
	websocketPrewarm?: boolean;
	supportsVerbosity?: boolean;
	defaultVerbosity?: "low" | "medium" | "high";
	defaultReasoningEffort?: string;
	supportsReasoningSummary?: boolean;
}

export interface WebSearchProfile {
	implementation: "hosted" | "standalone";
	contentTypes?: WebSearchContentType[];
	mode?: "cached" | "indexed" | "live";
	searchContextSize?: "low" | "medium" | "high";
	userLocation?: { type: "approximate"; country?: string; region?: string; city?: string; timezone?: string };
	filters?: { allowedDomains?: string[] };
	maxOutputTokens?: number;
}

export interface ModelToolsProfilePatch {
	parallelCalls?: boolean;
	applyPatch?: false | PatchTransport;
	webSearch?: false | WebSearchProfile;
	imageGeneration?: false | "standalone";
}

export type ServiceTierCostMultipliers = Partial<Record<ServiceTier, number>>;

export interface ModelProfilePatch {
	id: string;
	extends?: string;
	enabled?: boolean;
	responses?: ResponsesProfilePatch;
	tools?: ModelToolsProfilePatch;
	compaction?: NativeCompactionMode;
	serviceTierCostMultipliers?: ServiceTierCostMultipliers;
}

export interface ModelCatalogFile {
	$schema?: string;
	version: 1;
	models: ModelProfilePatch[];
}

export interface EffectiveResponsesProfile {
	providerShim: boolean;
	endpoint: ResponsesEndpoint;
	mode: ResponsesMode;
	reasoningSummary: ReasoningSummary;
	systemPromptPlacement: SystemPromptPlacement;
	transport: ResponsesTransport;
	websocketPrewarm: boolean;
	supportsVerbosity: boolean;
	defaultVerbosity?: "low" | "medium" | "high";
	defaultReasoningEffort?: string;
	supportsReasoningSummary: boolean;
}

export interface EffectiveModelToolsProfile {
	parallelCalls: boolean;
	applyPatch: false | PatchTransport;
	webSearch: false | WebSearchProfile;
	imageGeneration: false | "standalone";
}

export interface EffectiveModelProfile {
	enabled: boolean;
	responses: EffectiveResponsesProfile;
	tools: EffectiveModelToolsProfile;
	compaction: NativeCompactionMode;
	serviceTierCostMultipliers: ServiceTierCostMultipliers;
}

export type ModelProfileSource = "bundled" | "user" | "legacy";

export interface ResolvedModelProfile {
	id: string;
	sources: ModelProfileSource[];
	profileHash: string;
	effective: EffectiveModelProfile;
	diagnostics: string[];
	/** Invalid removed image configuration, including inherited settings. Not part of the profile hash. */
	removedHostedImageGeneration?: boolean;
}
