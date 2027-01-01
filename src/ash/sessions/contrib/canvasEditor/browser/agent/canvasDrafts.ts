import { loadCanvasRuntime } from '../../../canvas/common/engine/canvasRuntime.js';
import { measureCanvasText } from '../../../canvas/browser/rendering/text/canvasTextRendering.js';
import { createCanvasAssetVersion } from '../../../canvas/browser/rendering/canvasMedia.js';
import type { ArtifactCaller, ArtifactCanvasEdit } from '../../../../../platform/agentHost/common/appServerApi.js';
import { IArtifactAssetContextService } from '../../../assets/browser/artifactAssetContextService.js';
import { IDesignSystemContextService } from '../../../designSystem/common/designSystem.js';
import { withDesignSystems, type CanvasResources } from '../../../canvas/common/model/canvasResources.js';
import { canvasEdits } from '../../../canvas/common/commands/canvasEdits.js';
import { type CanvasAsset, documentFromShapes, serializeCanvasDocument } from '../../../canvas/common/model/canvasDocument.js';
import { artifactUnavailable, mismatchedEdit, registerArtifactDraftProvider, revisionConflict } from '../../../artifact/common/artifactDraftService.js';
import { basename } from '../../../../../base/common/resources.js';
import { openArtifactCommands } from '../../../artifact/common/artifactWorkspace.js';
import { canvasKinds, canvasModes, type CanvasKind } from '../../../canvas/common/canvasKinds.js';
import { canvasWriteConflict } from '../workingCopy/canvasWriteAccess.js';
import { ICanvasWorkingCopyService } from '../workingCopy/canvasWorkingCopyService.js';
import { canvasCardOutput } from '../controller/canvasFileActions.js';
import { getCanvasDocumentOptions } from '../canvasDocumentOptions.js';
import { draftCardActions } from '../../../artifact/browser/artifactCatalog.js';

async function resolveImages(assetContext: IArtifactAssetContextService | undefined, kind: CanvasKind, edits: readonly ArtifactCanvasEdit[], caller?: ArtifactCaller) {
	const images = new Map<string, CanvasAsset>();
	const media = new Map<string, Uint8Array>();
	const ids = new Set(edits.flatMap(edit => edit.type === 'add' && edit.shape.kind === 'libraryImage' ? [edit.shape.asset] : []));
	if (ids.size) {
		if (!caller || !assetContext || kind !== caller.artifact.kind) throw mismatchedEdit();
		const originals = await assetContext.resolveImages(caller, ids);
		for (const image of originals) {
			const bytes = new Uint8Array(await image.blob.arrayBuffer());
			const version = await createCanvasAssetVersion(image, bytes);
			media.set(version.sha256, bytes);
			images.set(image.id, { id: image.id, name: image.title, versions: [version] });
		}
	}
	return { images, media };
}

function designView(content: string, resources?: CanvasResources) {
	if (!resources?.libraries.length) return;
	return (objectId?: string) => {
		if (objectId !== undefined) throw mismatchedEdit();
		// Keep native object IDs for edits. The separately paged systems tool omits private paths and disabled libraries.
		const view = JSON.parse(content);
		view.resources.libraries = resources.libraries.filter(item => item.enabled).map(({ id, name, version }) => ({ id, name, version }));
		return JSON.stringify(view);
	};
}

for (const kind of canvasKinds) {
	registerArtifactDraftProvider(kind, {
		chatTarget(accessor, id) {
			if (kind !== 'design' && kind !== 'slides') return undefined;
			const copies = accessor.getOptional(ICanvasWorkingCopyService);
			if (!copies) return undefined;
			const current = copies.artifacts.get().get(id);
			if (current?.kind === kind) return { resource: current.resource };
			return {
				ready: copies.resolveArtifact(id).then(restored => {
					if (restored?.kind !== kind) throw artifactUnavailable();
				})
			};
		},
		async create(accessor, content, title, caller) {
			const canvases = accessor.get(ICanvasWorkingCopyService);
			if (content.type !== 'blank' && content.type !== 'canvas') throw new Error('Expected canvas edits.');
			const assetContext = caller?.artifact.assetGrant ? accessor.get(IArtifactAssetContextService) : undefined;
			if (caller && (caller.artifact.type !== 'create' || caller.artifact.kind !== kind)) throw mismatchedEdit();
			const options = getCanvasDocumentOptions(kind);
			const context = caller && options?.designSystems ? accessor.getOptional(IDesignSystemContextService) : undefined;
			if (!context && caller?.artifact.type === 'create' && caller.artifact.designSystemGrant) throw artifactUnavailable();
			const libraries = caller && context?.resolve(caller);
			const resources = libraries?.length ? withDesignSystems(undefined, libraries) : undefined;
			await loadCanvasRuntime();
			const empty = documentFromShapes([]);
			const prepared = content.type === 'canvas' ? await resolveImages(assetContext, kind, content.edits, caller) : undefined;
			const initial = content.type === 'canvas' ? canvasEdits(kind, serializeCanvasDocument({ ...empty, mode: canvasModes[kind], resources }), content.edits, prepared?.images, measureCanvasText) : undefined;
			const shapes = initial?.shapes ?? [];
			if (!shapes.length && content.type !== 'blank') throw new Error('Expected a nonempty canvas.');
			const document = canvases.createArtifactDocument(kind, shapes, title, { assets: initial?.assets, media: prepared?.media, resources });
			const discard = () => canvases.deleteArtifactDocument(document);
			try {
				if (!await document.flushAutoSave()) throw new Error(document.saveStatus);
			} catch (error) {
				await discard();
				throw error;
			}
			return { resource: document.resource, discard };
		},
		async withContent(accessor, { resource, caller, signal, recordBefore, recordSaved, recordFileRevision }, run) {
			const assetContext = caller?.artifact.assetGrant ? accessor.get(IArtifactAssetContextService) : undefined;
			const options = getCanvasDocumentOptions(kind);
			const designContext = caller && options?.designSystems ? accessor.getOptional(IDesignSystemContextService) : undefined;
			using reference = await accessor.get(ICanvasWorkingCopyService).acquire(resource, signal);
			const document = reference?.object;
			if (!document || document.artifactKind !== kind) throw artifactUnavailable();
			await document.ready;
			if (document.isReadOnly) await document.retryWriteAccess();
			if (document.isReadOnly) throw canvasWriteConflict();
			const canWrite = document.captureWriteCheck(true);
			await document.loadAllPages();
			signal.throwIfAborted();
			const current = document.model.value;
			const { content, version } = document.model.snapshot();
			// Undo can restore the identical object while the caller is awaiting media or archival.
			const checkVersion = () => {
				if (!canWrite(version)) throw revisionConflict();
			};
			let fileRevision = document.savedRevision;
			const result = await run({
				content, format: 'ash-canvas-json', inspect: options?.designSystems ? designView(content, current.resources) : undefined,
				...options?.toolView?.(current),
				commit: async edit => {
					if (edit.type !== 'editBoundCanvas') throw mismatchedEdit();
					checkVersion();
					const requested = new Set(edit.edits.flatMap(item => item.type === 'bindDesign' ? [item.system] : []));
					const additions = caller && requested.size ? designContext?.approvedFor(caller).filter(system =>
						requested.has(system.id) && !current.resources?.libraries.some(item => item.id === system.id)) : undefined;
					const resources = additions?.length ? withDesignSystems(current.resources, additions) : current.resources;
					const { images, media } = await resolveImages(assetContext, kind, edit.edits, caller);
					signal.throwIfAborted();
					checkVersion();
					using write = document.model.prepareToolEdit(version, kind, edit.edits, images, resources);
					if (!await document.flushAutoSave()) throw new Error(document.saveStatus);
					signal.throwIfAborted();
					checkVersion();
					await recordBefore(content);
					signal.throwIfAborted();
					checkVersion();
					const saved = await document.commitToolEdit(write, media);
					fileRevision = document.savedRevision;
					await recordSaved(saved);
					return { content: saved };
				},
			});
			if (fileRevision) recordFileRevision?.(fileRevision);
			return result;
		},
		open: (commands, resource, _title, source) => commands.executeCommand(openArtifactCommands.canvas, basename(resource), source),
		...draftCardActions(async (services, resource, _title, isCurrent, run) => {
			using reference = await services.get(ICanvasWorkingCopyService).acquire(resource);
			const document = reference?.object;
			if (!document || document.artifactKind !== kind) throw artifactUnavailable();
			await document.ready;
			if (!isCurrent()) throw artifactUnavailable();
			await run(canvasCardOutput(services, document, isCurrent));
		}),
	});
}
