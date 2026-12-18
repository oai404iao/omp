import { hasAudio as contextHasAudio, validateAudioContext } from "../../audio.js";
import { bindAudioManifest, checkAudioRequest, safeAudioError, terminalAudioError } from "@oai404iao/pi-codex-runtime/internal/providers/responses/audio";
import { appendAssistantMessageDiagnostic, createAssistantMessageDiagnostic, createAssistantMessageEventStream, type Api, type AssistantMessageEventStream, type Context, type Model, type ProviderHeaders, type SimpleStreamOptions } from "@earendil-works/pi-ai";
import { hasCodexRequestAuth, resolveCodexRequestAccountId } from "@oai404iao/pi-codex-runtime/internal/codex-http";
import { resolveCodexRequestProfile } from "@oai404iao/pi-codex-runtime/internal/codex-request-profile";
import { captureCodexTurnState, resolveCodexRequestIdentity } from "@oai404iao/pi-codex-runtime/internal/codex-wire-identity";
import { loadModelSettings } from "@oai404iao/pi-codex-runtime/internal/model-catalog/runtime";
import { rewriteNativeOpenAiTools, type NativeToolRewriteOptions } from "../../provider-native-tools.js";
import { collectHistoricalCitationSources, collectWebSearchCitationSources } from "@oai404iao/pi-codex-runtime/internal/providers/responses/citations";
import type { ToolProtocolSnapshot } from "@oai404iao/pi-codex-runtime/internal/broker";
import { webSocketFallbackKey } from "./cache-key.js";
import { processCapturedResponsesStream } from "./captured-stream.js";
import type { ProviderStreamEffects } from "@oai404iao/pi-codex-runtime/internal/providers/openai-codex/stream-effects";
import { NonRetryableProviderError, ProviderStreamEventCallbackError, isRetryableError, isTerminalQuotaError, parseErrorResponse, withHttpStatusPrefix } from "./errors.js";
import { applyConfiguredResponsesFeatureHeaders, buildSSEHeaders, buildWebSocketHeaders, headersToRecord, providerHeadersToHeaders } from "./headers.js";
import { withResponsesLiteWebSocketMetadata } from "./lite.js";
import { assertSuccessfulOutput, createErrorMessage, createInitialAssistantMessage } from "./message.js";
import { proxyDispatcherForUrl } from "./proxy.js";
import { buildRequestBody, requestBodyToolOptions, requestGrammarProperties } from "./request-body.js";
import { getLatestUserText } from "./request-context.js";
import { configurationUpdateEffort, requestThinkingLevel } from "./reasoning.js";
import { createCodexRequestId, createPiTurnId, withSseRequestMetadata } from "./request-metadata.js";
import { isProviderNonTransportError, isRetryableWebSocketError, isWebSocketConnectionLimitReachedError, sleep, sseMaxRetries, sseRetryDelayMs, waitForWebSocketRetryAfter, webSocketRetryAfterMs, webSocketRetryDelayMs, webSocketSseFallbackPhase, webSocketStreamMaxRetries, type WebSocketRetryHandoff } from "./retry.js";
import { fetchWithResponseHeaderTimeout, parseSSE, responseHeaderTimeoutMsFromOptions } from "./sse.js";
import { type ResponsesBody, type WebSocketRequestMetadata } from "@oai404iao/pi-codex-runtime/internal/providers/openai-codex/types";
import { resolveResponsesUrl, resolveResponsesWebSocketUrl } from "./urls.js";
import { finalizeUsage } from "./usage.js";
import { websocketHttpFallbackSessions } from "./websocket-session.js";
import { processWebSocketStream } from "./websocket-stream.js";
import { prepareSseBody } from "./request-compression.js";
import { allowsTransport, assertOpaqueReplayAllowed, reportHostedFailure, requestTransport } from "./endpoint-policy.js";
import { rememberResolvedEndpoint } from "@oai404iao/pi-codex-runtime/internal/endpoint-state";
import type { EndpointCapability } from "@oai404iao/pi-codex-runtime/internal/endpoint-config";

export function createCodexStream<TApi extends Api>(
	model: Model<TApi>,
	context: Context,
	options: SimpleStreamOptions | undefined,
	deps: ProviderStreamEffects & Pick<NativeToolRewriteOptions, "ownsNativeTool"> & {
		getCurrentCwd: () => string;
		getToolProtocols?: ToolProtocolSnapshot;
		configuredModel?: Model<Api>;
		getCurrentTurnId?: (sessionId: string | undefined) => string | undefined;
		getStartupPrewarm?: (sessionId: string, model: Model<Api>) => Promise<void> | undefined;
	},
): AssistantMessageEventStream {
	const stream = createAssistantMessageEventStream();
	const requestCwd = deps.getCurrentCwd();

	(async () => {
		const output = createInitialAssistantMessage(model);
		const requestPrompt = getLatestUserText(context);
		const webSearchCitationSources = collectWebSearchCitationSources(model, context);
		const historicalCitationSources = collectHistoricalCitationSources(model, context);
		const hasAudio = contextHasAudio(context.messages);
		let sentBody: ResponsesBody | undefined;
		let webSocketRetryHandoff: WebSocketRetryHandoff | undefined;
		const requestCapabilities: EndpointCapability[] = [];

		try {
			const apiKey = options?.apiKey ?? "";
			const requestHeaders = options?.headers;
			const auth = { apiKey: apiKey || undefined, headers: requestHeaders };
			if (!hasCodexRequestAuth({ modelHeaders: model.headers, auth })) {
				throw new Error(`No request authentication for provider: ${model.provider}`);
			}

			rememberResolvedEndpoint(deps.configuredModel ?? model, model, options?.sessionId);
			const settings = loadModelSettings(model, requestCwd, undefined, options?.sessionId);
			if (settings.requestBlockedReason) throw new Error(settings.requestBlockedReason);
			const requestProfile = resolveCodexRequestProfile(settings.requestProfile);
			requestCapabilities.push(`responsesMode.${requestProfile.responsesMode}`);
			const toolProtocols = deps.getToolProtocols?.(context.tools);
			if (
				!settings.enabled
				|| !settings.modelProfile?.effective.enabled
				|| !settings.providerShimActive
			) {
				throw new Error(`No enabled Codex model profile for ${model.provider}/${model.id}`);
			}
			const endpoint = settings.responsesEndpoint;
			const accountId = resolveCodexRequestAccountId({
				modelHeaders: model.headers,
				auth,
				endpoint,
			});
			let requestIdentity = !settings.codexRequestExtensions ? undefined : resolveCodexRequestIdentity(
				options?.sessionId,
				options?.metadata as Record<string, unknown> | undefined,
				"turn",
			);
			const validated = await validateAudioContext(context, { model, settings }, options?.signal);
			let body = buildRequestBody(model, context, requestProfile, {
				...options, reasoning: requestThinkingLevel(model, options?.reasoning),
				...requestBodyToolOptions(settings),
				requestIdentity,
				ownsNativeTool: deps.ownsNativeTool,
				toolProtocols,
			});
			body = rewriteNativeOpenAiTools(body, {
				...requestBodyToolOptions(settings),
				ownsNativeTool: deps.ownsNativeTool,
			}).payload;
			const manifest = bindAudioManifest(body, validated);
			const nextBody = await options?.onPayload?.(body, { ...model });
			if (nextBody !== undefined) {
				body = nextBody as ResponsesBody;
			}
			if (options?.onPayload) body = JSON.parse(JSON.stringify(body));
			checkAudioRequest(body, manifest);
			output.providerThinkingLevel = configurationUpdateEffort(body);
			if (requestIdentity) requestIdentity = {
				...requestIdentity, model: typeof body.model === "string" && body.model.trim() ? body.model : model.id,
				reasoningEffort: configurationUpdateEffort(body) ?? body.reasoning?.effort,
			};
			assertOpaqueReplayAllowed(body, settings);
			sentBody = body;
			const grammarToolInputProperties = requestGrammarProperties(body, context.tools, toolProtocols);

			const websocketSessionId = requestIdentity?.sessionId ?? options?.sessionId;
			const websocketThreadId = requestIdentity?.threadId ?? options?.sessionId;
			const websocketTurnId = requestIdentity?.turnId || deps.getCurrentTurnId?.(options?.sessionId) || createPiTurnId();
			const websocketRequestId = websocketThreadId || websocketSessionId || createCodexRequestId();
			const websocketRequestMetadata: WebSocketRequestMetadata = {
				codexRequestExtensions: settings.codexRequestExtensions,
				...(options?.sessionId ? { sessionId: options.sessionId } : {}),
				...(websocketThreadId ? { threadId: websocketThreadId } : {}),
				turnId: websocketTurnId,
				...(requestIdentity ? { identity: requestIdentity } : {}),
			};
			let sseHeaders = applyConfiguredResponsesFeatureHeaders(
				buildSSEHeaders(
					model.headers,
					requestHeaders,
					accountId,
					apiKey,
					options?.sessionId,
					requestProfile,
					websocketThreadId,
					requestIdentity,
					settings.codexRequestExtensions,
					endpoint,
				),
				settings,
				model as Model<Api>,
			);
			let websocketHeaders = applyConfiguredResponsesFeatureHeaders(buildWebSocketHeaders(
				model.headers,
				requestHeaders,
				accountId,
				apiKey,
				options?.sessionId ?? websocketRequestId,
				websocketThreadId ?? websocketRequestId,
				requestIdentity,
				settings.codexRequestExtensions,
				endpoint,
			), settings, model as Model<Api>);
			const transformHeaders = (
				options as
					| (SimpleStreamOptions & {
							transformHeaders?: (
								headers: ProviderHeaders,
							) => ProviderHeaders | Promise<ProviderHeaders>;
						})
					| undefined
			)?.transformHeaders;
			const bodyJson = JSON.stringify(withSseRequestMetadata(body, websocketRequestMetadata));
			const responseHeaderTimeoutMs = responseHeaderTimeoutMsFromOptions(options);
			const configuredTransport = settings.openaiTransport;
			const transport = requestTransport(settings, model, options?.sessionId, options?.transport);

			const websocketUrl = resolveResponsesWebSocketUrl(model.baseUrl, endpoint);
			const fallbackKey = webSocketFallbackKey(
				options?.cacheRetention === "none" ? undefined : options?.sessionId,
				model as Model<Api>,
				websocketUrl,
				settings.modelProfileHash,
				options?.env,
			);
			const sessionFellBackToHttp = transport === "auto"
				&& fallbackKey !== undefined
				&& websocketHttpFallbackSessions.has(fallbackKey);

			if (transport !== "sse" && !sessionFellBackToHttp) {
				requestCapabilities.push("transport.websocket");
				if (transformHeaders) {
					websocketHeaders = providerHeadersToHeaders(
						await transformHeaders(
							headersToRecord(websocketHeaders),
						),
					);
				}
				const startupPrewarmTask = options?.sessionId && options.cacheRetention !== "none"
					? deps.getStartupPrewarm?.(options.sessionId, model as Model<Api>)
					: undefined;
				const websocketBody = withResponsesLiteWebSocketMetadata(body, requestProfile.responsesMode);
				let websocketStarted = false;
				let websocketRetries = 0;
				while (true) {
					websocketStarted = false;
					try {
						await processWebSocketStream(
							websocketUrl,
							websocketBody,
							websocketHeaders,
							output,
							stream,
							model,
							() => {
								websocketStarted = true;
							},
							options,
							deps,
							requestCwd,
							requestPrompt,
							webSearchCitationSources,
							historicalCitationSources,
							websocketRequestMetadata,
							settings.modelProfileHash,
							startupPrewarmTask,
							grammarToolInputProperties,
						);
						if (options?.signal?.aborted) {
							throw new Error("Request was aborted");
						}
						finalizeUsage(model, output);
						assertSuccessfulOutput(output);
						stream.push({ type: "done", reason: output.stopReason, message: output });
						stream.end();
						return;
					} catch (error) {
						if (error instanceof ProviderStreamEventCallbackError) throw error;
						if (hasAudio && terminalAudioError(error)) throw error;
						const aborted = options?.signal?.aborted;
						const fallbackPhase = webSocketSseFallbackPhase(error);
						if (
							transport === "auto" && !websocketStarted && !aborted
							&& fallbackPhase
							&& allowsTransport(settings, model, options?.sessionId, "sse")
						) {
							if (fallbackPhase === "websocket_upgrade_rejected" && fallbackKey) websocketHttpFallbackSessions.add(fallbackKey);
							appendAssistantMessageDiagnostic(
								output,
								createAssistantMessageDiagnostic("provider_transport_failure", hasAudio ? safeAudioError(error) : error, {
									configuredTransport,
									fallbackTransport: "sse",
									eventsEmitted: false,
									phase: fallbackPhase,
									retries: websocketRetries,
									requestBytes: new TextEncoder().encode(bodyJson).byteLength,
								}),
							);
							break;
						}
						const retryAfterMs = webSocketRetryAfterMs(error);
						if (!aborted && retryAfterMs !== undefined) {
							// Honor the server deadline before handing the failed attempt to Pi's retry policy.
							webSocketRetryHandoff = await waitForWebSocketRetryAfter(error, output, retryAfterMs, options?.signal);
						} else if (!aborted && !websocketStarted && websocketRetries < webSocketStreamMaxRetries(options)
							&& (isWebSocketConnectionLimitReachedError(error) || isRetryableWebSocketError(error))) {
							websocketRetries++;
							await sleep(webSocketRetryDelayMs(error, websocketRetries, options), options?.signal);
							continue;
						}
						if (aborted || (isProviderNonTransportError(error) && !isWebSocketConnectionLimitReachedError(error))) {
							throw error;
						}
						appendAssistantMessageDiagnostic(
							output,
							createAssistantMessageDiagnostic("provider_transport_failure", hasAudio ? safeAudioError(error) : error, {
								configuredTransport,
								eventsEmitted: websocketStarted,
								phase: websocketStarted ? "after_message_stream_start" : "before_message_stream_start",
								retries: websocketRetries,
								requestBytes: new TextEncoder().encode(bodyJson).byteLength,
							}),
						);
						throw error;
					}
				}
			}

			let response: Response | undefined;
			if (!allowsTransport(settings, model, options?.sessionId, "sse")) throw new Error("Responses SSE is disabled for this endpoint.");
			requestCapabilities.splice(1, requestCapabilities.length, "transport.sse");
			let lastError: Error | undefined;
			const sseUrl = resolveResponsesUrl(model.baseUrl, endpoint);
			const sseDispatcher = options?.fetch ? undefined : await proxyDispatcherForUrl(sseUrl, options?.env);
			if (transformHeaders) {
				sseHeaders = providerHeadersToHeaders(
					await transformHeaders(headersToRecord(sseHeaders)),
				);
			}

			const sseBody = prepareSseBody(sseUrl, bodyJson, sseHeaders, model.provider);
			const maxRetries = sseMaxRetries(options);
			for (let attempt = 0; attempt <= maxRetries; attempt++) {
				if (options?.signal?.aborted) {
					throw new Error("Request was aborted");
				}

				try {
					response = await fetchWithResponseHeaderTimeout(sseUrl, {
						method: "POST",
						...(hasAudio ? { redirect: "error" } : {}),
						headers: sseHeaders,
						body: sseBody,
						...(sseDispatcher ? { dispatcher: sseDispatcher } : {}),
					} as RequestInit, options?.signal, responseHeaderTimeoutMs, options?.fetch);

					await options?.onResponse?.({ status: response.status, headers: headersToRecord(response.headers) }, model);

					if (response.ok) {
						if (options?.sessionId && settings.codexRequestExtensions) {
							captureCodexTurnState(
								options.sessionId,
								response.headers.get("x-codex-turn-state") ?? undefined,
							);
						}
						break;
					}

					const errorText = await response.text();
					const rejected = !options?.signal?.aborted && reportHostedFailure(model, options?.sessionId, body, { status: response.status, responseBody: errorText }, deps.ownsNativeTool, requestCapabilities);
					if (!rejected && !(hasAudio && ([400, 404, 413, 415, 422].includes(response.status) || terminalAudioError({ responseBody: errorText }))) && attempt < maxRetries && isRetryableError(response.status, errorText)) {
						await sleep(sseRetryDelayMs(attempt, options, headersToRecord(response.headers)), options?.signal);
						continue;
					}

					if (hasAudio) throw Object.assign(new NonRetryableProviderError("Audio request failed"), { status: response.status, responseBody: errorText });
					const fakeResponse = new Response(errorText, {
						status: response.status,
						statusText: response.statusText,
					});
					const info = await parseErrorResponse(fakeResponse);
					throw Object.assign(new NonRetryableProviderError(withHttpStatusPrefix(response.status, info.friendlyMessage || info.message)), {
						status: response.status, responseBody: errorText,
					});
				} catch (error) {
					if (error instanceof NonRetryableProviderError) {
						throw error;
					}
					if (error instanceof Error && (error.name === "AbortError" || error.message === "Request was aborted")) {
						throw new Error("Request was aborted");
					}

					lastError = error instanceof Error ? error : new Error(String(error));
					if (attempt < maxRetries && !lastError.message.includes("usage limit") && !isTerminalQuotaError(lastError.message)) {
						await sleep(sseRetryDelayMs(attempt, options), options?.signal);
						continue;
					}
					throw lastError;
				}
			}

			if (!response?.ok) {
				throw lastError ?? new Error("Failed after retries");
			}

			if (!response.body) {
				throw new Error("No response body");
			}

			stream.push({ type: "start", partial: output });
			await processCapturedResponsesStream(
				parseSSE(response, options?.signal),
				output,
				stream,
				model,
				options,
				body.service_tier,
				settings.codexRequestExtensions ? options?.sessionId : undefined,
				deps,
				requestCwd,
				requestPrompt,
				webSearchCitationSources,
				historicalCitationSources,
				grammarToolInputProperties,
			);
			finalizeUsage(model, output);

			if (options?.signal?.aborted) {
				throw new Error("Request was aborted");
			}

			assertSuccessfulOutput(output);
			stream.push({ type: "done", reason: output.stopReason, message: output });
			stream.end();
		} catch (error) {
			if (!options?.signal?.aborted && !(error instanceof ProviderStreamEventCallbackError)) reportHostedFailure(model, options?.sessionId, sentBody, error, deps.ownsNativeTool, requestCapabilities);
			stream.push({
				type: "error",
				reason: (options?.signal?.aborted ? "aborted" : "error") as "aborted" | "error",
				error: createErrorMessage(output, hasAudio ? safeAudioError(error) : error, !!options?.signal?.aborted, webSocketRetryHandoff),
			});
			stream.end();
		}
	})();

	return stream;
}
