import type { IResourceEditorInput } from '../../workbench/common/editor.js';
import type { IInstantiationService } from '../../platform/instantiation/common/instantiation.js';
import type { IAgentWindowEntry } from '../../workbench/services/sessions/common/agentWindowService.js';

export const libraryAssetEditorId = 'sessions.editor.libraryAsset';
export const libraryAssetScheme = 'ash-library-asset';

type RestoreArtifact = (services: IInstantiationService, input: IResourceEditorInput) => Promise<IAgentWindowEntry | undefined>;
const restorers = new Map<string, RestoreArtifact>();

/** Each editor resolves its own persisted identity, label, commands and conversation binding. */
export function registerArtifactEditorRestorer(editorId: string, restore: RestoreArtifact): void {
	if (restorers.has(editorId)) throw new Error(`Duplicate artifact editor: ${editorId}`);
	restorers.set(editorId, restore);
}

// A library tab belongs to the catalog even when a resource editor renders its file.
function restorerFor(input: IResourceEditorInput): RestoreArtifact | undefined {
	const id = input.resource.scheme === libraryAssetScheme ? libraryAssetEditorId : input.editorId;
	return id ? restorers.get(id) : undefined;
}

export function isArtifactEditorInput(input: IResourceEditorInput): boolean {
	return !!restorerFor(input);
}

export function restoreArtifactEntry(services: IInstantiationService, input: IResourceEditorInput): Promise<IAgentWindowEntry | undefined> | undefined {
	return restorerFor(input)?.(services, input);
}
