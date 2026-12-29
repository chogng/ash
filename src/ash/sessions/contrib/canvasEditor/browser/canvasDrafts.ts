import type { ArtifactCaller, ArtifactCanvasEdit } from '../../../../platform/agentHost/common/appServerApi.js';
import { IArtifactAssetContextService } from '../../assets/browser/artifactAssetContextService.js';
import { hashCanvasMedia } from './rendering/canvasMedia.js';
import { canvasEdits } from './tools/canvasEdits.js';
import { type CanvasAsset, documentFromShapes, serializeCanvasDocument } from '../common/model/canvasDocument.js';
import { artifactUnavailable, mismatchedEdit, registerArtifactDraftProvider, revisionConflict } from '../../artifact/common/artifactDraftService.js';
import { basename } from '../../../../base/common/resources.js';
import { openArtifactCommands } from '../../artifact/common/artifactWorkspace.js';
import { canvasModes, type CanvasKind } from '../common/canvasKinds.js';
import { ICanvasWorkingCopyService } from './canvasWorkingCopyService.js';
import { getCanvasDocumentOptions } from './canvasDocumentOptions.js';
import { createCanvasShareSource } from './canvasShare.js';
import { shareCommand } from '../../share/browser/shareActions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';

async function prepareEdits(assetContext: IArtifactAssetContextService | undefined, kind: CanvasKind, content: string, edits: readonly ArtifactCanvasEdit[], caller?: ArtifactCaller) {
	const images = new Map<string, CanvasAsset>();
	const media = new Map<string, Uint8Array>();
	const ids = new Set(edits.flatMap(edit => edit.type === 'add' && edit.shape.kind === 'libraryImage' ? [edit.shape.asset] : []));
	if (ids.size) {
		if (!caller || !assetContext || kind !== caller.artifact.kind) throw mismatchedEdit();
		const originals = await assetContext.resolveImages(caller, ids);
		for (const image of originals) {
			const bytes = new Uint8Array(await image.blob.arrayBuffer());
			const sha256 = await hashCanvasMedia(bytes);
			media.set(sha256, bytes);
			images.set(image.id, {
				id: image.id, name: image.title, versions: [{
					id: image.id, width: image.width, height: image.height, mediaType: image.mediaType, sha256, path: 'assets/' + sha256,
				}]
			});
		}
	}
	return { next: canvasEdits(kind, content, edits, images), media };
}

for (const kind of Object.keys(canvasModes) as CanvasKind[]) {
	registerArtifactDraftProvider(kind, {
		async create(accessor, content, title, caller) {
			const canvases = accessor.get(ICanvasWorkingCopyService);
			if (content.type !== 'blank' && content.type !== 'canvas') throw new Error('Expected canvas edits.');
			const assetContext = caller?.artifact.assetGrant ? accessor.get(IArtifactAssetContextService) : undefined;
			const prepared = content.type === 'canvas' ? await prepareEdits(assetContext, kind, serializeCanvasDocument(documentFromShapes([])), content.edits, caller) : undefined;
			const shapes = prepared?.next.shapes ?? [];
			if (!shapes.length && content.type !== 'blank') throw new Error('Expected a nonempty canvas.');
			const document = canvases.createArtifactDocument(kind, shapes, title, prepared?.next.assets, prepared?.media);
			const discard = () => canvases.deleteArtifactDocument(document);
			try {
				if (!await document.flushAutoSave()) throw new Error(document.saveStatus);
			} catch (error) {
				await discard();
				throw error;
			}
			return { resource: document.resource, discard };
		},
		async withContent(accessor, { resource, caller, signal, recordBefore, recordSaved }, run) {
			const assetContext = caller?.artifact.assetGrant ? accessor.get(IArtifactAssetContextService) : undefined;
			const document = await accessor.get(ICanvasWorkingCopyService).resolve(resource);
			if (!document || document.artifactKind !== kind) throw artifactUnavailable();
			await document.ready;
			const current = document.model.value;
			const content = serializeCanvasDocument(current);
			return run({
				content, format: 'ash-canvas-json', ...getCanvasDocumentOptions(kind)?.toolView?.(current),
				commit: async edit => {
					if (edit.type !== 'editBoundCanvas') throw mismatchedEdit();
					if (document.isDisposed || document.isBusy || document.hasExternalChange || document.model.value !== current) throw revisionConflict();
					const { next, media } = await prepareEdits(assetContext, kind, content, edit.edits, caller);
					if (!await document.flushAutoSave()) throw new Error(document.saveStatus);
					await recordBefore(content);
					signal.throwIfAborted();
					if (document.isDisposed || document.isBusy || document.hasExternalChange || document.model.value !== current) throw revisionConflict();
					if (media.size) document.installMedia(media);
					document.model.applyEdit(next.shapes, next.assets, current.resources);
					const saved = serializeCanvasDocument(document.model.value);
					if (!await document.flushAutoSave()) throw new Error(document.saveStatus);
					await recordSaved(saved);
					return { content: saved };
				},
			});
		},
		open: (commands, resource) => commands.executeCommand(openArtifactCommands.canvas, basename(resource)),
		async share(accessor, resource, _title, isCurrent) {
			const commands = accessor.get(ICommandService);
			const document = await accessor.get(ICanvasWorkingCopyService).resolve(resource);
			if (!document || document.artifactKind !== kind) throw artifactUnavailable();
			await document.ready;
			const source = createCanvasShareSource(document, isCurrent);
			if (!source || !isCurrent()) throw artifactUnavailable();
			await commands.executeCommand(shareCommand.id, source);
		},
	});
}
