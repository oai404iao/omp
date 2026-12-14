import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { SessionManager, type ExtensionAPI, type SessionEntry } from "@earendil-works/pi-coding-agent";
import {
	SERVICE_TIER_CUSTOM_TYPE,
	installServiceTierLifecycle,
	sessionServiceTier,
	setSessionServiceTier,
	type ServiceTierSessionView,
} from "@oai404iao/pi-codex-runtime/internal/service-tier-state";
import type { ServiceTier } from "@oai404iao/pi-codex-runtime/internal/service-tier";
import { configPath, loadSettings } from "@oai404iao/pi-codex-runtime/internal/settings";

function fixture(t: TestContext, tier: ServiceTier | null = null) {
	const agentDir = mkdtempSync(join(tmpdir(), "pi-codex-service-tier-state-"));
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	t.after(() => {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		rmSync(agentDir, { recursive: true, force: true });
	});
	const path = configPath();
	mkdirSync(dirname(path), { recursive: true });
	const writeDefault = (tier: ServiceTier | null) => {
		writeFileSync(path, `${JSON.stringify({ service_tier: tier }, null, 2)}\n`);
	};
	writeDefault(tier);
	return { path, writeDefault };
}

function lifecycle(t: TestContext, session: SessionManager, parent?: ServiceTierSessionView) {
	type Handler = (event: unknown, ctx: { sessionManager: SessionManager }) => unknown;
	const handlers = new Map<string, Handler[]>();
	const bus = new EventEmitter();
	let current = session;
	const createApi = () => ({
		on: (name: string, handler: Handler) => {
			handlers.set(name, [...handlers.get(name) ?? [], handler]);
		},
		appendEntry: (customType: string, data: unknown) => current.appendCustomEntry(customType, data),
		events: {
			emit: (name: string, data: unknown) => { bus.emit(name, data); },
			on: (name: string, handler: (data: unknown) => void) => {
				bus.on(name, handler);
				return () => { bus.off(name, handler); };
			},
		},
	} as unknown as ExtensionAPI);
	const pi = createApi();
	installServiceTierLifecycle(pi, parent);
	const emit = (name: string, next = current) => {
		current = next;
		for (const handler of handlers.get(name) ?? []) handler({ type: name }, { sessionManager: current });
	};
	t.after(() => emit("session_shutdown"));
	return {
		pi,
		start: (next = current) => emit("session_start", next),
		tree: () => emit("session_tree"),
		beforeStart: () => emit("before_agent_start"),
		shutdown: () => emit("session_shutdown"),
		set: (tier: ServiceTier | null) => setSessionServiceTier(pi, current, tier),
		bindings: (name: string) => handlers.get(name)?.length ?? 0,
		install: (nextParent?: ServiceTierSessionView) => {
			const wrapper = createApi();
			installServiceTierLifecycle(wrapper, nextParent);
			return wrapper;
		},
	};
}

function savedStates(session: SessionManager) {
	return session.getBranch().filter(
		(entry): entry is Extract<SessionEntry, { type: "custom" }> =>
			entry.type === "custom" && entry.customType === SERVICE_TIER_CUSTOM_TYPE,
	);
}

function value(session: SessionManager, fallback: ServiceTier | null = null): ServiceTier | null {
	return sessionServiceTier(session.getSessionId(), fallback);
}

test("new sessions snapshot the configured default without rewriting config", t => {
	const config = fixture(t, "priority");
	const before = readFileSync(config.path, "utf8");
	const session = SessionManager.inMemory();
	const runtime = lifecycle(t, session);
	runtime.start();
	assert.equal(value(session), "priority");
	assert.deepEqual(savedStates(session).map(entry => entry.data), [
		{ version: 1, sessionId: session.getSessionId(), tier: "priority", followsDefault: true },
	]);
	assert.equal(readFileSync(config.path, "utf8"), before);

	config.writeDefault(null);
	assert.equal(value(session), "priority");
	runtime.start();
	assert.equal(value(session), "priority");
	assert.equal(savedStates(session).length, 1);
	const next = SessionManager.inMemory();
	lifecycle(t, next).start();
	assert.equal(value(next, "priority"), null);
	assert.equal(sessionServiceTier(undefined, "priority"), "priority");
	assert.equal(sessionServiceTier("unknown-session", null), null);
});

test("setting the session service tier persists entries but leaves defaults and other sessions untouched", t => {
	const config = fixture(t, "default");
	const before = readFileSync(config.path, "utf8");
	const session = SessionManager.inMemory();
	const other = SessionManager.inMemory();
	const runtime = lifecycle(t, session);
	runtime.start();
	lifecycle(t, other).start();
	runtime.set("flex");
	assert.equal(value(session), "flex");
	assert.equal(value(other, "flex"), "default");
	assert.equal(loadSettings().service_tier, "default");
	assert.equal(readFileSync(config.path, "utf8"), before);
	assert.deepEqual(savedStates(session).at(-1)?.data, {
		version: 1, sessionId: session.getSessionId(), tier: "flex",
	});
	runtime.set(null);
	assert.equal(value(session, "default"), null);
	assert.equal(savedStates(session).length, 3);
	assert.equal(readFileSync(config.path, "utf8"), before);
});

test("reload restores a saved null tier and ignores malformed entries", t => {
	const config = fixture(t, "flex");
	const session = SessionManager.inMemory();
	const old = lifecycle(t, session);
	old.start();
	old.set(null);
	old.shutdown();
	assert.equal(value(session), null);
	config.writeDefault("ultrafast");
	for (const data of [
		null,
		{ version: 2, sessionId: session.getSessionId(), tier: "auto" },
		{ version: 1, sessionId: session.getSessionId() },
		{ version: 1, sessionId: session.getSessionId(), tier: "invalid" },
		{ version: 1, sessionId: session.getSessionId(), tier: "flex", rootSessionId: 1 },
	]) session.appendCustomEntry(SERVICE_TIER_CUSTOM_TYPE, data);
	const count = session.getEntries().length;
	lifecycle(t, session).start();
	assert.equal(value(session, "ultrafast"), null);
	assert.equal(session.getEntries().length, count);
});

test("tree navigation restores only the active branch and forks detach inherited root links", t => {
	fixture(t);
	const session = SessionManager.inMemory();
	const runtime = lifecycle(t, session);
	runtime.start();
	const initial = session.getLeafId()!;
	runtime.set("priority");
	const priorityBranch = session.getLeafId()!;
	session.branch(initial);
	runtime.tree();
	assert.equal(value(session, "priority"), null);
	runtime.set("flex");
	const flexBranch = session.getLeafId()!;
	session.branch(priorityBranch);
	runtime.tree();
	assert.equal(value(session), "priority");
	session.branch(flexBranch);
	runtime.tree();
	assert.equal(value(session), "flex");

	runtime.set(null);
	const child = SessionManager.inMemory();
	lifecycle(t, child, session).start();
	runtime.set("priority");
	assert.deepEqual(savedStates(child).at(-1)?.data, {
		version: 1, sessionId: child.getSessionId(), tier: null, rootSessionId: session.getSessionId(),
	});
	const fork = SessionManager.inMemory(undefined, undefined, structuredClone(child.getBranch()));
	assert.notEqual(fork.getSessionId(), child.getSessionId());
	const forkRuntime = lifecycle(t, fork);
	forkRuntime.start();
	assert.deepEqual(savedStates(fork).at(-1)?.data, {
		version: 1, sessionId: fork.getSessionId(), tier: "priority",
	});
	runtime.set(null);
	assert.equal(value(fork), "priority");
	forkRuntime.set(null);
	assert.equal(value(fork, "priority"), null);
});

test("child and grandchild follow live root changes after intermediate unload and rehydration", t => {
	fixture(t, "flex");
	const root = SessionManager.inMemory();
	const rootRuntime = lifecycle(t, root);
	rootRuntime.start();
	const child = SessionManager.inMemory();
	const childRuntime = lifecycle(t, child, root);
	childRuntime.start();
	const grandchild = SessionManager.inMemory();
	const grandchildRuntime = lifecycle(t, grandchild, child);
	grandchildRuntime.start();
	for (const session of [child, grandchild]) {
		assert.deepEqual(savedStates(session).at(-1)?.data, {
			version: 1, sessionId: session.getSessionId(), tier: "flex", rootSessionId: root.getSessionId(),
		});
	}
	rootRuntime.set("priority");
	assert.equal(value(child), "priority");
	assert.equal(value(grandchild), "priority");
	assert.throws(() => childRuntime.set(null), /follows the main agent/);
	assert.throws(() => grandchildRuntime.set(null), /follows the main agent/);
	assert.equal(value(root), "priority");

	childRuntime.shutdown();
	rootRuntime.set(null);
	assert.equal(value(grandchild, "priority"), null);
	const lateGrandchild = SessionManager.inMemory();
	lifecycle(t, lateGrandchild, child).start();
	rootRuntime.set("ultrafast");
	assert.equal(value(grandchild), "ultrafast");
	assert.equal(value(lateGrandchild), "ultrafast");
	const rehydratedChild = lifecycle(t, child, root);
	rehydratedChild.start();
	assert.equal(value(child), "ultrafast");
	childRuntime.shutdown();
	assert.equal(value(child), "ultrafast");
	grandchildRuntime.shutdown();
	lifecycle(t, grandchild, child).start();
	rootRuntime.set(null);
	for (const session of [child, grandchild, lateGrandchild]) assert.equal(value(session, "priority"), null);
});

test("saved inline state with an explicit parent restores inheritance and falls back after root shutdown", t => {
	fixture(t);
	const root = SessionManager.inMemory();
	const rootRuntime = lifecycle(t, root);
	rootRuntime.start();
	rootRuntime.set("priority");
	const child = SessionManager.inMemory();
	const childRuntime = lifecycle(t, child, root);
	childRuntime.start();
	childRuntime.shutdown();
	const restored = lifecycle(t, child, root);
	restored.start();
	rootRuntime.set(null);
	assert.equal(value(child, "priority"), null);
	rootRuntime.shutdown();
	assert.equal(value(child), "priority");
	assert.throws(() => restored.set(null), /follows the main agent/);
	lifecycle(t, root).start();
	assert.equal(value(child, "priority"), null);
});

test("standalone child resume snapshots live inherited state, detaches, and permits changing the tier", t => {
	fixture(t);
	const root = SessionManager.inMemory();
	const rootRuntime = lifecycle(t, root);
	rootRuntime.start();
	const child = SessionManager.inMemory();
	const inline = lifecycle(t, child, root);
	inline.start();
	rootRuntime.set("priority");
	inline.shutdown();
	const standalone = lifecycle(t, child);
	standalone.start();
	assert.equal(value(child), "priority");
	assert.deepEqual(savedStates(child).at(-1)?.data, {
		version: 1, sessionId: child.getSessionId(), tier: "priority",
	});
	rootRuntime.set(null);
	assert.equal(value(child), "priority");
	standalone.set(null);
	assert.equal(value(child, "priority"), null);
	rootRuntime.set("priority");
	assert.equal(value(child, "priority"), null);
});

test("child turn boundaries refresh the persisted fallback snapshot for standalone resume", t => {
	fixture(t, "priority");
	const root = SessionManager.inMemory();
	const rootRuntime = lifecycle(t, root);
	rootRuntime.start();
	const child = SessionManager.inMemory();
	const inline = lifecycle(t, child, root);
	inline.start();
	rootRuntime.set(null);
	inline.beforeStart();
	assert.deepEqual(savedStates(child).at(-1)?.data, {
		version: 1, sessionId: child.getSessionId(), tier: null, rootSessionId: root.getSessionId(),
	});
	const count = savedStates(child).length;
	inline.beforeStart();
	assert.equal(savedStates(child).length, count);
	inline.shutdown();
	rootRuntime.shutdown();
	const standalone = lifecycle(t, child);
	standalone.start();
	assert.equal(value(child, "priority"), null);
	standalone.set("flex");
	assert.equal(value(child), "flex");
});

test("an unloaded parent's saved null tier overrides a configured default", t => {
	fixture(t, "flex");
	const root = SessionManager.inMemory();
	const rootRuntime = lifecycle(t, root);
	rootRuntime.start();
	rootRuntime.set(null);
	rootRuntime.shutdown();
	const child = SessionManager.inMemory();
	lifecycle(t, child, root).start();
	assert.equal(value(child, "flex"), null);
});

for (const order of ["core-first", "inline-first"] as const) {
	test(`shared event bus deduplicates distinct API wrappers with ${order} installation`, t => {
		fixture(t);
		const root = SessionManager.inMemory();
		const rootRuntime = lifecycle(t, root);
		rootRuntime.start();
		const child = SessionManager.inMemory();
		const runtime = lifecycle(t, child, order === "inline-first" ? root : undefined);
		const wrapper = runtime.install(order === "core-first" ? root : undefined);
		assert.notEqual(wrapper, runtime.pi);
		assert.notEqual(wrapper.events, runtime.pi.events);
		assert.equal(runtime.bindings("session_start"), 1);
		assert.equal(runtime.bindings("before_agent_start"), 1);
		assert.equal(runtime.bindings("session_shutdown"), 1);
		runtime.start();
		assert.equal(savedStates(child).length, 1);
		rootRuntime.set("priority");
		assert.equal(value(child), "priority");
		assert.throws(() => runtime.set(null), /follows the main agent/);
		rootRuntime.set(null);
		assert.equal(value(child, "priority"), null);
	});
}

test("session replacement and shutdown release only the lifecycle's current owner", t => {
	fixture(t);
	const first = SessionManager.inMemory();
	const old = lifecycle(t, first);
	old.start();
	old.set("priority");
	const second = SessionManager.inMemory();
	old.start(second);
	assert.equal(value(first), null);
	old.set("priority");
	const replacement = lifecycle(t, second);
	replacement.start();
	old.shutdown();
	assert.equal(value(second), "priority");
	old.shutdown();
	assert.equal(value(second), "priority");
	replacement.shutdown();
	assert.equal(value(second), null);
	assert.equal(value(second, "priority"), "priority");
});

test("failed persistence does not change the effective session state", t => {
	fixture(t);
	const session = SessionManager.inMemory();
	lifecycle(t, session).start();
	const failing = { appendEntry: () => { throw new Error("append failed"); } } as unknown as ExtensionAPI;
	assert.throws(() => setSessionServiceTier(failing, session, "priority"), /append failed/);
	assert.equal(value(session, "priority"), null);
	assert.equal(savedStates(session).length, 1);
});
