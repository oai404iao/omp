import type { ExtensionAPI, SessionEntry } from "@earendil-works/pi-coding-agent";
import { isServiceTier, type ServiceTier } from "./service-tier.js";
import { loadSettings } from "./settings.js";

export const SERVICE_TIER_CUSTOM_TYPE = "pi-codex/service-tier";

export interface ServiceTierSessionView {
	getSessionId(): string;
	getBranch?(): SessionEntry[];
	getEntries?(): SessionEntry[];
}

interface ServiceTierState {
	version: 1;
	sessionId: string;
	tier: ServiceTier | null;
	rootSessionId?: string;
	followsDefault?: true;
}

interface SessionState {
	value: ServiceTierState;
	owner?: object;
}

const STATE = Symbol.for("@oai404iao/pi-codex/service-tier/v1");
const LIFECYCLE = Symbol.for("@oai404iao/pi-codex/service-tier-lifecycle/v1");
const CHANNEL = "@oai404iao/pi-codex:service-tier-lifecycle:v1";

interface Lifecycle {
	parent?: ServiceTierSessionView;
	closed: boolean;
}

function sessions(): Map<string, SessionState> {
	const global = globalThis as typeof globalThis & { [STATE]?: Map<string, SessionState> };
	return global[STATE] ??= new Map();
}

function readState(session: ServiceTierSessionView): ServiceTierState | undefined {
	const entries = session.getBranch?.() ?? session.getEntries?.() ?? [];
	for (let index = entries.length - 1; index >= 0; index--) {
		const entry = entries[index];
		if (entry?.type !== "custom" || entry.customType !== SERVICE_TIER_CUSTOM_TYPE) continue;
		const data = entry.data as Partial<ServiceTierState> | null;
		if (data?.version !== 1 || typeof data.sessionId !== "string") continue;
		if (data.tier !== null && !isServiceTier(data.tier)) continue;
		if (data.rootSessionId !== undefined && typeof data.rootSessionId !== "string") continue;
		return data as ServiceTierState;
	}
	return undefined;
}

export function sessionServiceTier(sessionId: string | undefined, defaultTier: ServiceTier | null): ServiceTier | null {
	const state = sessionId ? sessions().get(sessionId)?.value : undefined;
	if (!state) return defaultTier;
	const root = state.rootSessionId ? sessions().get(state.rootSessionId)?.value : undefined;
	return root ? root.tier : state.tier;
}

export function hasSessionServiceTierOverride(sessionId?: string): boolean {
	const state = sessionId && sessions().get(sessionId)?.value;
	return !!state && !state.followsDefault;
}

export function syncDefaultServiceTier(pi: ExtensionAPI, sessionId?: string): void {
	const state = sessionId && sessions().get(sessionId);
	if (!state || !state.value.followsDefault) return;
	const tier = loadSettings().service_tier;
	if (tier === state.value.tier) return;
	const value = { ...state.value, tier };
	pi.appendEntry?.(SERVICE_TIER_CUSTOM_TYPE, value);
	state.value = value;
}

export function setSessionServiceTier(
	pi: ExtensionAPI,
	session: ServiceTierSessionView,
	tier: ServiceTier | null,
): void {
	const sessionId = session.getSessionId();
	const previous = sessions().get(sessionId);
	if (previous?.value.rootSessionId) {
		throw new Error("Subagent service tier follows the main agent. Change it in the main session.");
	}
	const state: ServiceTierState = { version: 1, sessionId, tier };
	pi.appendEntry(SERVICE_TIER_CUSTOM_TYPE, state);
	sessions().set(sessionId, { value: state, owner: previous?.owner });
}

export function installServiceTierLifecycle(pi: ExtensionAPI, parentSession?: ServiceTierSessionView): void {
	const api = pi as ExtensionAPI & { [LIFECYCLE]?: Lifecycle };
	let lifecycle = api[LIFECYCLE];
	if (!lifecycle || lifecycle.closed) {
		pi.events?.emit(CHANNEL, { accept(candidate: Lifecycle) {
			if (!candidate.closed) lifecycle = candidate;
		} });
	}
	if (lifecycle && !lifecycle.closed) {
		if (parentSession) lifecycle.parent = parentSession;
		api[LIFECYCLE] = lifecycle;
		return;
	}
	const binding: Lifecycle = { parent: parentSession, closed: false };
	api[LIFECYCLE] = binding;
	const unsubscribe = pi.events?.on(CHANNEL, value => {
		const request = value as { accept?: (candidate: Lifecycle) => void } | undefined;
		if (!binding.closed) request?.accept?.(binding);
	});
	const owner = {};
	let ownedSessionId: string | undefined;
	const release = () => {
		if (ownedSessionId && sessions().get(ownedSessionId)?.owner === owner) sessions().delete(ownedSessionId);
		ownedSessionId = undefined;
	};
	const restore = (session: ServiceTierSessionView | undefined) => {
		if (!session?.getSessionId) return;
		const sessionId = session.getSessionId();
		const saved = readState(session);
		let rootSessionId: string | undefined;
		let tier = saved
			? sessionServiceTier(saved.rootSessionId, saved.tier)
			: loadSettings().service_tier;
		if (binding.parent) {
			const parentId = binding.parent.getSessionId();
			const parent = sessions().get(parentId)?.value ?? readState(binding.parent);
			rootSessionId = parent?.sessionId === parentId ? parent.rootSessionId ?? parentId : parentId;
			tier = sessionServiceTier(rootSessionId, parent ? parent.tier : tier);
		}
		const state: ServiceTierState = {
			version: 1, sessionId, tier,
			...(!binding.parent && (!saved || saved.followsDefault) ? { followsDefault: true as const } : {}),
			...(rootSessionId && rootSessionId !== sessionId ? { rootSessionId } : {}),
		};
		release();
		sessions().set(sessionId, { value: state, owner });
		ownedSessionId = sessionId;
		if (!saved || saved.sessionId !== sessionId || saved.rootSessionId !== state.rootSessionId || saved.tier !== tier) {
			pi.appendEntry?.(SERVICE_TIER_CUSTOM_TYPE, state);
		}
	};
	pi.on("session_start", (_event, ctx) => restore(ctx.sessionManager));
	pi.on("session_tree", (_event, ctx) => restore(ctx.sessionManager));
	pi.on("before_agent_start", (_event, ctx) => {
		if (binding.parent) restore(ctx.sessionManager);
	});
	pi.on("session_shutdown", () => {
		release();
		binding.closed = true;
		unsubscribe?.();
	});
}
