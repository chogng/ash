import { createCanvasAssetVersion } from './rendering/canvasMedia.js';
import type { ArtifactCaller, ArtifactCanvasEdit } from '../../../../platform/agentHost/common/appServerApi.js';
import { IArtifactAssetContextService } from '../../assets/browser/artifactAssetContextService.js';
import { IDesignSystemContextService } from './designSystemContext.js';
import { withDesignSystems } from '../common/model/canvasDesignTokens.js';
import type { CanvasResources } from '../common/model/canvasResources.js';
import { canvasEdits } from '../common/commands/canvasEdits.js';
import { freezeCanvasDocument } from '../common/engine/canvasDocumentEngine.js';
import { type CanvasAsset, documentFromShapes, serializeCanvasDocument } from '../common/model/canvasDocument.js';
import { artifactUnavailable, mismatchedEdit, registerArtifactDraftProvider, revisionConflict } from '../../artifact/common/artifactDraftService.js';
import { basename } from '../../../../base/common/resources.js';
import { openArtifactCommands } from '../../artifact/common/artifactWorkspace.js';
import { canvasKinds, canvasModes, type CanvasKind } from '../common/canvasKinds.js';
import { canvasWriteConflict } from './canvasWriteAccess.js';
import { ICanvasWorkingCopyService } from './canvasWorkingCopyService.js';
import { getCanvasDocumentOptions } from './canvasDocumentOptions.js';
import { createCanvasShareSource } from './canvasShare.js';
import { shareCommand } from '../../share/browser/shareActions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';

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
		async create(accessor, content, title, caller) {
			const canvases = accessor.get(ICanvasWorkingCopyService);
			if (content.type !== 'blank' && content.type !== 'canvas') throw new Error('Expected canvas edits.');
			const assetContext = caller?.artifact.assetGrant ? accessor.get(IArtifactAssetContextService) : undefined;
			if (caller && (caller.artifact.type !== 'create' || caller.artifact.kind !== kind)) throw mismatchedEdit();
			const context = caller && (kind === 'design' || kind === 'slides') ? accessor.getOptional(IDesignSystemContextService) : undefined;
			if (!context && caller?.artifact.type === 'create' && caller.artifact.designSystemGrant) throw artifactUnavailable();
			const libraries = caller && context?.resolve(caller);
			const resources = libraries?.length ? withDesignSystems(undefined, libraries) : undefined;
			const empty = documentFromShapes([]);
			const prepared = content.type === 'canvas' ? await resolveImages(assetContext, kind, content.edits, caller) : undefined;
			const initial = content.type === 'canvas' ? canvasEdits(kind, serializeCanvasDocument({ ...empty, mode: canvasModes[kind], resources }), content.edits, prepared?.images) : undefined;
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
		async withContent(accessor, { resource, caller, signal, recordBefore, recordSaved }, run) {
			const assetContext = caller?.artifact.assetGrant ? accessor.get(IArtifactAssetContextService) : undefined;
			const designContext = caller && (kind === 'design' || kind === 'slides') ? accessor.getOptional(IDesignSystemContextService) : undefined;
			using reference = await accessor.get(ICanvasWorkingCopyService).acquire(resource, signal);
			const document = reference?.object;
			if (!document || document.artifactKind !== kind) throw artifactUnavailable();
			await document.ready;
			if (document.isReadOnly) await document.retryWriteAccess();
			if (document.isReadOnly) throw canvasWriteConflict();
			let generation = document.writeGeneration;
			if (kind === 'slides') await document.loadAllPages();
			signal.throwIfAborted();
			const current = document.model.value;
			const { content, version } = freezeCanvasDocument(document.model);
			// Undo can restore the identical object while the caller is awaiting media or archival.
			const checkVersion = () => {
				generation ??= document.writeGeneration;
				if (document.isDisposed || document.isBusy || generation !== document.writeGeneration || document.hasExternalChange || document.model.version !== version) throw revisionConflict();
			};
			return await run({
				content, format: 'ash-canvas-json', inspect: kind === 'design' || kind === 'slides' ? designView(content, current.resources) : undefined,
				...getCanvasDocumentOptions(kind)?.toolView?.(current),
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
					await recordSaved(saved);
					return { content: saved };
				},
			});
		},
		open: (commands, resource, _title, source) => commands.executeCommand(openArtifactCommands.canvas, basename(resource), source),
		async share(accessor, resource, _title, isCurrent) {
			const commands = accessor.get(ICommandService);
			using reference = await accessor.get(ICanvasWorkingCopyService).acquire(resource);
			const document = reference?.object;
			if (!document || document.artifactKind !== kind) throw artifactUnavailable();
			await document.ready;
			const source = createCanvasShareSource(document, isCurrent);
			if (!source || !isCurrent()) throw artifactUnavailable();
			await commands.executeCommand(shareCommand.id, source);
		},
	});
}
