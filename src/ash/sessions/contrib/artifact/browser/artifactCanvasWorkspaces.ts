import { isUuid } from '../../../../base/common/uuid.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { openArtifacts } from './artifactWorkspaceOpener.js';
import { getArtifactWorkspace } from './artifactWorkspaceRegistry.js';
import { mountArtifactWorkspace } from './artifactWorkspace.js';
import type { ArtifactCanvasDocumentController } from './artifactCanvasDocumentController.js';
import { IArtifactCanvasEditorService } from './artifactCanvasEditorService.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { openArtifactCommands } from '../common/artifactWorkspace.js';
import { boundArtifactSessionEntry } from './artifactSessionEntry.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';

const activeCanvasKey = 'sessions.artifacts.activeCanvas';
const restoreCanvasCommand = 'sessions.restore.artifactsCanvas';

CommandsRegistry.register(openArtifactCommands.canvas, async (accessor, id) => {
	if (!isUuid(id)) return false;
	const canvases = accessor.get(IArtifactCanvasEditorService);
	const instantiation = accessor.get(IInstantiationService);
	await canvases.loadArtifactDocuments();
	const document = canvases.artifactDocuments.get().get(id);
	if (!document) return false;
	await instantiation.invokeFunction(accessor => openManagedCanvasArtifact(accessor, document));
	return true;
});

export function openManagedCanvasArtifact(accessor: ServicesAccessor, document: ArtifactCanvasDocumentController): Promise<void> {
	return showManagedCanvasArtifact(accessor, document);
}

function showManagedCanvasArtifact(accessor: ServicesAccessor, document: ArtifactCanvasDocumentController, source?: 'restore'): Promise<void> {
	const sessionEntry = boundArtifactSessionEntry(accessor, document.resource);
	const storage = accessor.get(IStorageService);
	const id = document.model.value.documentId;
	return openArtifacts(accessor, page => {
		storage.store(activeCanvasKey, id, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		page.openWorkspace({
			key: `canvas:${id}`, entryId: id, title: document.name,
			help: getArtifactWorkspace(document.mode)?.help,
			mount: (instantiation, container) => mountArtifactWorkspace(instantiation, container, document.mode, document),
		});
	}, { source, restoreCommand: restoreCanvasCommand, reveal: true, sessionEntry });
}

CommandsRegistry.register(restoreCanvasCommand, async accessor => {
	const id = accessor.get(IStorageService).get(activeCanvasKey, StorageScope.WORKSPACE);
	const canvases = accessor.get(IArtifactCanvasEditorService);
	const instantiation = accessor.get(IInstantiationService);
	const commands = accessor.get(ICommandService);
	await canvases.loadArtifactDocuments();
	const document = id && canvases.artifactDocuments.get().get(id);
	if (document) await instantiation.invokeFunction(showManagedCanvasArtifact, document, 'restore');
	else await commands.executeCommand('sessions.show.artifacts', 'restore');
});
