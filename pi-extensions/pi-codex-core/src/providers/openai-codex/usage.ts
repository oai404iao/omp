import { type Api, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import { loadModelSettings } from "@oai404iao/pi-codex-runtime/internal/model-catalog/runtime";
import { isServiceTier } from "@oai404iao/pi-codex-runtime/internal/service-tier";

export function applyServiceTierPricing(
	usage: AssistantMessage["usage"],
	serviceTier: string | null | undefined,
	model: Model<Api>,
	cwd: string,
): void {
	if (!isServiceTier(serviceTier)) return;
	const { serviceTierCostMultipliers } = loadModelSettings(model, cwd);
	const multiplier = serviceTierCostMultipliers[serviceTier] ?? (serviceTier === "flex" ? 0.5 : 1);
	if (multiplier === 1) return;
	usage.cost.input *= multiplier;
	usage.cost.output *= multiplier;
	usage.cost.cacheRead *= multiplier;
	usage.cost.cacheWrite *= multiplier;
	usage.cost.total = usage.cost.input + usage.cost.output + usage.cost.cacheRead + usage.cost.cacheWrite;
}

export function resolveCodexServiceTier(
	responseServiceTier: string | null | undefined,
	requestServiceTier: string | undefined,
): string | undefined {
	if (
		responseServiceTier === "default"
		&& (requestServiceTier === "flex" || requestServiceTier === "priority")
	) {
		return requestServiceTier;
	}
	return responseServiceTier === "fast" ? "priority" : responseServiceTier ?? requestServiceTier;
}

export function finalizeUsage<TApi extends Api>(model: Model<TApi>, output: AssistantMessage): void {
	output.usage.cost.total = output.usage.cost.input + output.usage.cost.output + output.usage.cost.cacheRead + output.usage.cost.cacheWrite;
}
