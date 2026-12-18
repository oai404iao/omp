import { terminalAudioError } from "@oai404iao/pi-codex-runtime/internal/providers/responses/audio";
import { type Api, type Model, type SimpleStreamOptions } from "@earendil-works/pi-ai";
import { resolveCodexRequestProfile } from "@oai404iao/pi-codex-runtime/internal/codex-request-profile";
import { type CodexRequestIdentity } from "@oai404iao/pi-codex-runtime/internal/codex-wire-identity";
import { type ResolvedCodexModelSettings } from "@oai404iao/pi-codex-runtime/internal/model-catalog/runtime";
import { webSocketFallbackKey } from "../../providers/openai-codex/cache-key.js";
import { CODEX_REMOTE_COMPACTION_STREAM_RETRIES } from "../../providers/openai-codex/constants.js";
import { withResponsesLiteWebSocketMetadata } from "../../providers/openai-codex/lite.js";
import { createPiTurnId, withSseRequestMetadata } from "../../providers/openai-codex/request-metadata.js";
import { isRetryableWebSocketError, isWebSocketConnectionLimitReachedError, sleep, webSocketCompactionRetryDelayMs, webSocketSseFallbackPhase, webSocketStreamMaxRetries } from "../../providers/openai-codex/retry.js";
import { type ResponsesBody, type WebSocketRequestMetadata } from "@oai404iao/pi-codex-runtime/internal/providers/openai-codex/types";
import { resolveResponsesUrl, resolveResponsesWebSocketUrl } from "../../providers/openai-codex/urls.js";
import { websocketHttpFallbackSessions } from "../../providers/openai-codex/websocket-session.js";
import { requestCodexCompactionTrigger } from "./http.js";
import { requestCodexCompactionTriggerWebSocket } from "./websocket.js";
import { allowsTransport, requestTransport } from "../../providers/openai-codex/endpoint-policy.js";
import { reportEndpointFailure } from "@oai404iao/pi-codex-runtime/internal/endpoint-state";

export async function requestCodexCompactionTriggerWithTransport(
	model: Model<Api>,
	headers: {
		sse: Headers;
		websocket: Headers;
	},
	body: ResponsesBody,
	options: {
		sessionId?: string;
		audio?: boolean;
		turnId?: string;
		requestIdentity?: CodexRequestIdentity;
		signal?: AbortSignal;
		settings: ResolvedCodexModelSettings;
		maxRetries?: number;
		maxRetryDelayMs?: number;
	},
): Promise<unknown> {
	const transport = requestTransport(options.settings, model, options.sessionId);
	const responsesMode = resolveCodexRequestProfile(options.settings.requestProfile).responsesMode;
	const sseUrl = resolveResponsesUrl(model.baseUrl, options.settings.responsesEndpoint);
	const requestMetadata: WebSocketRequestMetadata = {
		codexRequestExtensions: options.settings.codexRequestExtensions,
		...(options.sessionId ? { sessionId: options.sessionId } : {}),
		...(options.requestIdentity?.threadId
			? { threadId: options.requestIdentity.threadId }
			: {}),
		turnId: options.requestIdentity?.turnId
			|| options.turnId
			|| createPiTurnId(),
		requestKind: "compaction",
		...(options.requestIdentity
			? { identity: options.requestIdentity }
			: {}),
	};
	const sseRequest = async () => {
		if (!allowsTransport(options.settings, model, options.sessionId, "sse")) throw new Error("Responses SSE is disabled for this endpoint.");
		try {
			return await requestCodexCompactionTrigger(
				sseUrl, headers.sse, withSseRequestMetadata(body, requestMetadata), options.signal,
				{
					audio: options.audio,
					sessionKey: options.settings.codexRequestExtensions ? options.sessionId : undefined,
					provider: model.provider,
					maxRetryDelayMs: options.maxRetryDelayMs,
				},
			);
		} catch (error) {
			if (!options.signal?.aborted) reportEndpointFailure(model, options.sessionId, [`responsesMode.${responsesMode}`, "transport.sse"], error);
			throw error;
		}
	};
	if (transport === "sse") return sseRequest();

	const websocketUrl = resolveResponsesWebSocketUrl(model.baseUrl, options.settings.responsesEndpoint);
	const fallbackKey = webSocketFallbackKey(
		options.sessionId,
		model,
		websocketUrl,
		options.settings.modelProfileHash,
	);
	if (
		transport === "auto"
		&& fallbackKey
		&& websocketHttpFallbackSessions.has(fallbackKey)
	) {
		return sseRequest();
	}

	const maxRetries = Math.min(
		CODEX_REMOTE_COMPACTION_STREAM_RETRIES,
		webSocketStreamMaxRetries({
			maxRetries: options.maxRetries,
		} as SimpleStreamOptions),
	);
	const retryOptions = {
		...(options.maxRetryDelayMs !== undefined ? { maxRetryDelayMs: options.maxRetryDelayMs } : {}),
	} as SimpleStreamOptions;
	let retries = 0;
	while (true) {
		try {
			return await requestCodexCompactionTriggerWebSocket(
				websocketUrl,
				headers.websocket,
				withResponsesLiteWebSocketMetadata(body, responsesMode),
				model,
				requestMetadata,
				options.signal,
				options.settings.modelProfileHash,
			);
		} catch (error) {
			if (options.signal?.aborted) throw new Error("Request was aborted");
			reportEndpointFailure(model, options.sessionId, [`responsesMode.${responsesMode}`, "transport.websocket"], error);
			if (options.audio && terminalAudioError(error)) throw error;
			const fallbackPhase = webSocketSseFallbackPhase(error);
			if (transport === "auto" && fallbackPhase && allowsTransport(options.settings, model, options.sessionId, "sse")) {
				if (fallbackPhase === "websocket_upgrade_rejected" && fallbackKey) websocketHttpFallbackSessions.add(fallbackKey);
				break;
			}
			const retryable = isWebSocketConnectionLimitReachedError(error) || isRetryableWebSocketError(error);
			if (retryable && retries < maxRetries) {
				retries++;
				await sleep(webSocketCompactionRetryDelayMs(error, retries, retryOptions), options.signal);
				continue;
			}
			throw error;
		}
	}

	return sseRequest();
}
