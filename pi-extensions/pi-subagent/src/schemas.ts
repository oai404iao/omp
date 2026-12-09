import { Type } from "typebox";
import type { AgentDefinition } from "./types.ts";
import { formatAgentToolCatalog } from "./agents.ts";

export const TOOL_NAMES = [
	"spawn_agent", "send_message", "followup_task", "wait_agent", "interrupt_agent", "close_agent", "list_agents",
] as const;
export const DEFAULT_WAIT_AGENT_TIMEOUT_MS = 120_000;
export const MIN_WAIT_AGENT_TIMEOUT_MS = 10_000;
export const MAX_WAIT_AGENT_TIMEOUT_MS = 3_600_000;
export const MAX_MESSAGE_CHARS = 131_072;

export const TOOL_DESCRIPTIONS = {
	spawn_agent: `Start an asynchronous agent for a well-scoped task and return its canonical task path without waiting for completion. The task name identifies a new direct child of the caller and must be unique.

Parent conversation history is inherited by default through the latest completed turn. Set fork_turns to "none" for a fresh conversation and provide all necessary context in message.

Optionally select a configured agent_type, model (prefer provider/model-id), and thinking level. Each explicit execution field overrides the role's field, which otherwise inherits the caller's current selection. Responses report the effective selected pair, not a virtual model's future physical route. Child tools remain subject to the effective tool policy and delegation depth limit.

Starting a child fails immediately if the tree is at capacity. The child's final success or error is queued to its structural parent and wakes it if idle, including /root. Interrupted runs send no completion.`,
	send_message: `Durably queue a plaintext message for an existing agent in the current root tree, including /root, your parent, or a sibling. Running agents receive mail at safe conversation boundaries without interrupting their work. New mail wakes an idle recipient: /root starts a custom-message turn; a child resumes with its saved model and thinking level when a tree slot is available.

Pending mail can be delivered together in one turn. This tool returns after enqueueing, not after delivery or a reply. Use followup_task to assign an explicit task to a non-root agent or override its saved execution settings.`,
	followup_task: `Give an existing non-root agent a plaintext follow-up task. If the agent is idle, start a new turn using its existing conversation and pending messages. If it is running, deliver the task at a safe conversation boundary without interrupting its work.

A task arriving after the current run stops accepting input is retained for a subsequent run. Optional model and thinking override the target's saved selection persistently; omitted fields keep that selection, not the caller's or role's current defaults. A different configuration requires an idle target (PROFILE_CHANGE_REQUIRES_IDLE); identical configuration can be delivered while running. This changes execution configuration only, not role, prompt or permissions.

This tool returns after acceptance, not after task completion. Starting an idle child this way fails immediately if the tree is at capacity. It cannot target /root or reactivate a closing/closed agent.`,
	wait_agent: `Wait for pending mail in your own mailbox, including messages, follow-up tasks and completion notifications. Without targets, any pending mail ends the wait. With targets, wait for mail from any named sender (the default) or from every named sender (mode "all"). Matching pending mail returns immediately. New user input steered into the active turn also ends the wait.

Sender matching uses exact paths. A sender can satisfy the wait before its run finishes. Waiting leaves all mail queued and does not start agents. Message contents are delivered separately into your conversation at a safe boundary.

Wait only when no independent work remains and further progress depends on incoming work. Implementation, review, and test runs may take several minutes. The default timeout is ${DEFAULT_WAIT_AGENT_TIMEOUT_MS} ms; use 300000 ms for longer tasks. Avoid repeated 10-30 second polling. Matching mail or new user input ends the wait early.

Values below ${MIN_WAIT_AGENT_TIMEOUT_MS} ms are raised to ${MIN_WAIT_AGENT_TIMEOUT_MS} ms; the maximum is ${MAX_WAIT_AGENT_TIMEOUT_MS} ms. A wait timeout does not cancel agents or indicate task failure. Do not restart or interrupt agents solely because a wait timed out.`,
	interrupt_agent: `Request interruption of an agent's current run and return its previously observed status. The agent keeps its identity, conversation, and undelivered messages and remains available for follow-up tasks.

An idle agent is not started. This tool does not delete the agent, recursively interrupt descendants, or guarantee that cancellation has finished when it returns. You cannot interrupt yourself or /root.`,
	close_agent: `Permanently close a target and its entire structural subtree, canceling unfinished work while retaining identity, history, mail and audit records. Only the target's structural parent or ancestors may close it; you cannot close yourself, /root, or a sibling.

Returns acceptance, not confirmation that cancellation has finished. Closing blocks new messages, tasks and children immediately; closed identities cannot be reactivated or their names reused. Repeated closure is idempotent. Closure is not disk cleanup and cannot roll back tool side effects.`,
	list_agents: `List agents registered in the current root tree, including agents whose idle runtimes have been unloaded. Optionally filter by a canonical or caller-relative task-path prefix.

Returns agent paths, execution status, lifecycle and selected model/thinking; optional last_response is the most recent successful physical response, not a prediction of the next route. Closed agents are hidden by default; include_closed includes them. Results use stable bounded pagination (limit defaults to 50, range 1..200); pass next_cursor as cursor with the same filters for the next page. Cursors are bound to this tree and filters. This tool does not start or resume agents and does not return their conversation contents.`,
} as const;

const objectOptions = { additionalProperties: false } as const;
const target = () => Type.String({
	minLength: 1, description: "Canonical agent path, or a path relative to the caller.",
});
const message = (description: string) => Type.String({
	minLength: 1, maxLength: MAX_MESSAGE_CHARS, pattern: "\\S", description,
});
export const ThinkingSchema = Type.Union(
	["off", "minimal", "low", "medium", "high", "xhigh", "max"].map(value => Type.Literal(value)),
);
const executionParameters = {
	model: Type.Optional(Type.String({ minLength: 1, description: "Selected model; prefer full provider/model-id. Unknown or ambiguous models are rejected." })),
	thinking: Type.Optional(ThinkingSchema),
};

export function spawnAgentParameters(agents: readonly AgentDefinition[]) {
	const properties = {
		...executionParameters,
		task_name: Type.String({
			minLength: 1, maxLength: 64, pattern: "^[a-z0-9_]+$",
			description: "Unique direct-child name. 'root' is reserved.",
		}),
		message: message("Plaintext task instructions for the new agent."),
		fork_turns: Type.Optional(Type.Union([Type.Literal("all"), Type.Literal("none")], {
			default: "all", description: "Inherit completed parent conversation history, or start fresh.",
		})),
	};
	if (agents.length === 0) return Type.Object(properties, objectOptions);
	return Type.Object({
		...properties,
		agent_type: Type.Optional(Type.Union(agents.map(agent => Type.Literal(agent.name)), {
			description: "Optional configured agent definition.",
		})),
	}, objectOptions);
}

export function spawnAgentDescription(agents: readonly AgentDefinition[]): string {
	return TOOL_DESCRIPTIONS.spawn_agent + formatAgentToolCatalog([...agents]);
}

export const SendMessageParameters = Type.Object({
	target: target(), message: message("Plaintext message to deliver."),
}, objectOptions);
export const FollowupTaskParameters = Type.Object({
	...executionParameters,
	target: target(), message: message("Plaintext instructions for the follow-up task."),
}, objectOptions);
export const WaitAgentParameters = Type.Object({
	targets: Type.Optional(Type.Array(target(), { minItems: 1, description: "Exact agent paths to match as senders of pending mail." })),
	mode: Type.Optional(Type.Union([Type.Literal("any"), Type.Literal("all")], {
		default: "any", description: "Match any listed sender or all listed senders. The all mode requires targets.",
	})),
	timeout_ms: Type.Optional(Type.Integer({
		minimum: 0, maximum: MAX_WAIT_AGENT_TIMEOUT_MS, default: DEFAULT_WAIT_AGENT_TIMEOUT_MS,
		description: `Maximum wait in milliseconds, not a task deadline. Defaults to ${DEFAULT_WAIT_AGENT_TIMEOUT_MS}; use 300000 for longer tasks. Matching mail or new user input ends the wait early. Values below ${MIN_WAIT_AGENT_TIMEOUT_MS} are raised to ${MIN_WAIT_AGENT_TIMEOUT_MS}.`,
	})),
}, objectOptions);
export const InterruptParameters = Type.Object({ target: target() }, objectOptions);
export const CloseParameters = Type.Object({ target: target() }, objectOptions);
export const ListAgentsParameters = Type.Object({
	path_prefix: Type.Optional(Type.String({
		minLength: 1, description: "Optional task-path prefix without a trailing slash.",
	})),
	include_closed: Type.Optional(Type.Boolean({ default: false })),
	limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, default: 50 })),
	cursor: Type.Optional(Type.String({ minLength: 1, description: "Opaque next_cursor from the preceding page with the same filters." })),
}, objectOptions);

export const AgentStatusSchema = Type.Union(
	["pending_init", "running", "completed", "interrupted", "errored"].map(value => Type.Literal(value)),
);
export const LifecycleSchema = Type.Union(["open", "closing", "closed"].map(value => Type.Literal(value)));
const selectedPair = { model: Type.String(), thinking: ThinkingSchema };
const lastResponse = Type.Optional(Type.Object({
	model: Type.String(), thinking: Type.Optional(ThinkingSchema),
}, objectOptions));
export const SpawnOutput = Type.Object({ task_name: Type.String(), ...selectedPair }, objectOptions);
export const AcceptedOutput = Type.Object({ accepted: Type.Literal(true) }, objectOptions);
export const FollowupOutput = Type.Object({ accepted: Type.Literal(true), ...selectedPair }, objectOptions);
export const CloseOutput = Type.Object({
	accepted: Type.Literal(true), target: Type.String(), lifecycle: LifecycleSchema, affected_count: Type.Integer({ minimum: 1 }),
}, objectOptions);
export const WaitOutput = Type.Object({ message: Type.String(), timed_out: Type.Boolean() }, objectOptions);
export const InterruptOutput = Type.Object({ previous_status: AgentStatusSchema }, objectOptions);
export const ListOutput = Type.Object({
	agents: Type.Array(Type.Object({
		agent_name: Type.String(), agent_status: AgentStatusSchema, lifecycle: LifecycleSchema,
		...selectedPair, last_response: lastResponse,
	}, objectOptions)),
	next_cursor: Type.Optional(Type.String()),
}, objectOptions);
