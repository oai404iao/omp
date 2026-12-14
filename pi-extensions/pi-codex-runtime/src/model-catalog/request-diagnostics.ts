import type { ModelIdentityLike } from "./types.js";

export function requestConfigurationDiagnostics(model: ModelIdentityLike | undefined): string[] {
	const diagnostics: string[] = [];
	if (model?.provider === "openai-codex") {
		diagnostics.push("openai-codex is deprecated compatibility only. Use /login openai and select an openai model; credentials and sessions are not migrated automatically.");
	}
	return diagnostics;
}
