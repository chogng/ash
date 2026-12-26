import type { ModelRef } from '../../../../../services/chat/common/chatService.js';
import type { ModelCatalogEntry } from '../../../../../services/chat/common/modelCatalog.js';

export function sameModel(left: ModelRef | null | undefined, right: ModelRef | null | undefined): boolean {
	return left?.provider === right?.provider && left?.model === right?.model;
}

export function findModelForChatInput(models: readonly ModelCatalogEntry[], model: ModelRef | undefined): ModelCatalogEntry | undefined {
	return model && models.find(entry => sameModel(entry.model, model));
}

/** The host supplies the visible model pool. Auto and hidden selections start at its first entry. */
export function getNextModelInCycle(models: readonly ModelCatalogEntry[], current: ModelRef | undefined): ModelCatalogEntry | undefined {
	if (!models.length) return undefined;
	const index = models.findIndex(entry => sameModel(entry.model, current));
	return models[(index + 1) % models.length];
}
