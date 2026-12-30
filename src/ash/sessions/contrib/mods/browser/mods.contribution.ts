import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import type { InstantiationService } from '../../../../platform/instantiation/common/instantiationService.js';
import { IChatThemePreview } from '../../../../workbench/contrib/chat/browser/widget/chatContentParts/chatMarkdownContentPart.js';
import { ChatQuestionPreviews, IChatQuestionPreviews } from '../../../../workbench/contrib/chat/browser/widget/chatContentParts/chatQuestionPreview.js';
import { IModSurfaceService } from '../../../../workbench/services/extensions/browser/modSurface.js';
import { HomeEffectController } from './effects/homeEffectController.js';
import { ModSurfaceService } from './modSurfaceService.js';
import { ConversationScenes } from './themes/conversationScenes.js';

/** Publish the window's extension surface only after both handlers are ready. */
export function registerMods(services: InstantiationService, lifetime: DisposableStore): void {
	const surfaces: ModSurfaceService = lifetime.add(services.createInstance(ModSurfaceService, {
		registerHomeEffect: effect => effects.registerHomeEffect(effect),
		showScenes: (placement, isCurrent) => scenes.showScenes(placement, isCurrent),
	}));
	const effects = lifetime.add(services.createInstance(HomeEffectController, surfaces));
	const scenes = lifetime.add(services.createInstance(ConversationScenes, surfaces));
	services.registerInstance(IModSurfaceService, surfaces);
	services.registerInstance(IChatThemePreview, scenes);
	services.registerInstance(IChatQuestionPreviews, new ChatQuestionPreviews([['mods.theme', scenes.renderThemeOption.bind(scenes)]]));
}
