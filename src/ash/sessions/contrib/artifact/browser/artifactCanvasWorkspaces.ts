import { isUuid } from '../../../../base/common/uuid.js';
import { entryOpenOptions } from '../../../services/agentWindow/common/agentWindowService.js';
import { activeCanvasKey, openArtifactCanvas, restoreCanvasCommand } from './artifactWorkspaceOpener.js';
import { IArtifactCanvasEditorService } from './artifactCanvasEditorService.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { openArtifactCommands } from '../common/artifactWorkspace.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';

CommandsRegistry.register(openArtifactCommands.canvas, async (accessor, id, source) => {
	if (!isUuid(id)) return false;
	const canvases = accessor.get(IArtifactCanvasEditorService);
	const instantiation = accessor.get(IInstantiationService);
	await canvases.loadArtifactDocuments();
	const document = canvases.artifactDocuments.get().get(id);
	if (!document) return false;
	await instantiation.invokeFunction(openArtifactCanvas, document, entryOpenOptions(source));
	return true;
});

CommandsRegistry.register(restoreCanvasCommand, async accessor => {
	const id = accessor.get(IStorageService).get(activeCanvasKey, StorageScope.WORKSPACE);
	const canvases = accessor.get(IArtifactCanvasEditorService);
	const instantiation = accessor.get(IInstantiationService);
	const commands = accessor.get(ICommandService);
	await canvases.loadArtifactDocuments();
	const document = id && canvases.artifactDocuments.get().get(id);
	if (document) await instantiation.invokeFunction(openArtifactCanvas, document, { source: 'restore' });
	else await commands.executeCommand('sessions.show.artifacts', 'restore');
});
