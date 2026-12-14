import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { addPackageTool, ensureCodexCommand, ensureCodexServices } from "@oai404iao/pi-codex-runtime";
import { currentCodexTurn } from "@oai404iao/pi-codex-runtime/internal/codex-wire-identity";
import { loadModelSettings } from "@oai404iao/pi-codex-runtime/internal/model-catalog/runtime";
import { loadSettings } from "@oai404iao/pi-codex-runtime/internal/settings";
import { registerBackgroundImageGenerationCommand } from "./background-image-generation.js";
import { createImageGenerationToolDefinition } from "./tools/image-generation.js";
import { createImageCapture } from "./tools/image-generation/capture.js";
import { createImageDisplay } from "./tools/image-generation/display.js";

export default function codexImagegen(pi: ExtensionAPI): void {
	const broker = ensureCodexServices(pi);
	ensureCodexCommand(pi);
	if (!broker.claim("package:imagegen")) return;
	const install = () => {
		const settings = loadSettings();
		if (!settings.enabled || !settings.imageGeneration || broker.tools.has("image_generation")) return;
		const display = createImageDisplay(pi);
		broker.addPresentation("image_generation", {
			clear: display.clear,
			flush: display.flush,
			scheduleFlush: display.scheduleFlush,
			registerRenderers: display.registerRenderer,
			streamEffects() {
				if (!loadSettings().imageGeneration) return {};
				const sink = display.captureSink();
				return { createEventObserver: context => createImageCapture(context, sink) };
			},
		});
		const definition = createImageGenerationToolDefinition({
			loadSettings: (cwd, model) => loadModelSettings(model, cwd),
			getCurrentTurnId: sessionId => currentCodexTurn(sessionId)?.turnId,
		});
		const parameters = { ...definition.parameters };
		broker.ownedTools.set("image_generation", { parameters, description: definition.description });
		addPackageTool(broker, "image_generation", exposure => {
			pi.registerTool({ ...definition, parameters, exposure } as never);
		});
		registerBackgroundImageGenerationCommand(pi);
	};
	broker.onConfigChange("imagegen", () => {
		if (!broker.tools.has("image_generation") && pi.getAllTools?.().some(tool => tool.name === "image_generation")) return;
		install();
	});
	install();
}
