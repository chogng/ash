import { isUUID } from '../../../../base/common/uuid.js';
import { entryOpenOptions } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { activeCanvasKey } from '../../artifact/browser/artifactStorage.js';
import { openCanvasDocument, restoreCanvasCommand } from './canvasOpener.js';
import { ICanvasWorkingCopyService } from './canvasWorkingCopyService.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { openArtifactCommands } from '../../artifact/common/artifactWorkspace.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';

CommandsRegistry.register(openArtifactCommands.canvas, async (accessor, id, source) => {
	if (typeof id !== 'string' || !isUUID(id)) return false;
	const canvases = accessor.get(ICanvasWorkingCopyService);
	const instantiation = accessor.get(IInstantiationService);
	const document = await canvases.resolveArtifactDocument(id);
	if (!document) return false;
	await instantiation.invokeFunction(openCanvasDocument, document, entryOpenOptions(source));
	return true;
});

CommandsRegistry.register(restoreCanvasCommand, async accessor => {
	const id = accessor.get(IStorageService).get(activeCanvasKey, StorageScope.WORKSPACE);
	const canvases = accessor.get(ICanvasWorkingCopyService);
	const instantiation = accessor.get(IInstantiationService);
	const commands = accessor.get(ICommandService);
	const document = id && await canvases.resolveArtifactDocument(id);
	if (document) await instantiation.invokeFunction(openCanvasDocument, document, { source: 'restore' });
	else await commands.executeCommand('sessions.show.artifacts', 'restore');
});
