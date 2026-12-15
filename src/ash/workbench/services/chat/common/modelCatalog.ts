import { localize } from '../../../../nls.js';
import type { ModelRef, ModelCatalogEntry } from '../../../../platform/models/common/agentModels.js';
export type {
	ModelReasoningEffort,
	ModelReasoningEffortOption,
	ModelAccelerationOption,
	ModelRetirement,
	ModelCatalogEntry,
	ModelCatalogStatus,
} from '../../../../platform/models/common/agentModels.js';

export function glmProviderLabel(provider: string): string | undefined {
	if (provider === 'bigmodel') { return localize('chat.modelPicker.bigmodel', 'BigModel'); }
	if (provider === 'zai') { return 'Z.AI'; }
	return undefined;
}

export function modelRefIdentity(model: ModelRef): string {
	return `${model.provider}\0${model.model}`;
}

/** Manual selections include explicitly configured IDs even without endpoint discovery. */
export function isTaskModel(entry: ModelCatalogEntry): boolean {
	return !entry.retirement && (entry.inputModalities == null || entry.inputModalities.includes('text'));
}
