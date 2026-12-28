import type { IResourceEditorInput } from '../../workbench/common/editor.js';
import type { IInstantiationService } from '../../platform/instantiation/common/instantiation.js';
import type { IAgentWindowEntry } from '../../workbench/services/sessions/common/agentWindowService.js';

export const libraryAssetEditorId = 'sessions.editor.libraryAsset';

type RestoreArtifact = (services: IInstantiationService, input: IResourceEditorInput) => Promise<IAgentWindowEntry | undefined>;
const restorers = new Map<string, RestoreArtifact>();

/** Each editor resolves its own persisted identity, label, commands and conversation binding. */
export function registerArtifactEditorRestorer(editorId: string, restore: RestoreArtifact): void {
	if (restorers.has(editorId)) throw new Error(`Duplicate artifact editor: ${editorId}`);
	restorers.set(editorId, restore);
}

export function isArtifactEditorInput(input: IResourceEditorInput): boolean {
	return !!input.editorId && restorers.has(input.editorId);
}

export function restoreArtifactEntry(services: IInstantiationService, input: IResourceEditorInput): Promise<IAgentWindowEntry | undefined> | undefined {
	const restore = input.editorId && restorers.get(input.editorId);
	return restore ? restore(services, input) : undefined;
}
