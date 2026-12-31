import { createCanvasAssetVersion } from './rendering/canvasMedia.js';
import type { ArtifactCaller, ArtifactCanvasEdit } from '../../../../platform/agentHost/common/appServerApi.js';
import { IArtifactAssetContextService } from '../../assets/browser/artifactAssetContextService.js';
import { IDesignSystemContextService } from './designSystemContext.js';
import { withDesignSystems } from '../common/model/canvasDesignTokens.js';
import type { CanvasResources } from '../common/model/canvasResources.js';
import { canvasEdits } from '../common/commands/canvasEdits.js';
import { type CanvasAsset, documentFromShapes, serializeCanvasDocument } from '../common/model/canvasDocument.js';
import { artifactUnavailable, mismatchedEdit, registerArtifactDraftProvider, revisionConflict } from '../../artifact/common/artifactDraftService.js';
import { basename } from '../../../../base/common/resources.js';
import { openArtifactCommands } from '../../artifact/common/artifactWorkspace.js';
import { canvasKinds, canvasModes, type CanvasKind } from '../common/canvasKinds.js';
import { canvasWriteConflict } from './canvasWriteAccess.js';
import type { URI } from '../../../../base/common/uri.js';
import type { CanvasWorkingCopy } from './canvasWorkingCopy.js';
import { ICanvasWorkingCopyService } from './canvasWorkingCopyService.js';
import { canvasExportSource } from './controller/canvasFileActions.js';
import { getCanvasDocumentOptions } from './canvasDocumentOptions.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { exportArtifact } from '../../artifact/browser/artifactExport.js';
import { createCanvasShareSource } from './canvasShare.js';
import { shareCommand } from '../../share/browser/share.js';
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
	async function withCardDocument(services: IInstantiationService, resource: URI, isCurrent: () => boolean, run: (document: CanvasWorkingCopy) => Promise<void>): Promise<void> {
		using reference = await services.get(ICanvasWorkingCopyService).acquire(resource);
		const document = reference?.object;
		if (!document || document.artifactKind !== kind) throw artifactUnavailable();
		await document.ready;
		if (!isCurrent()) throw artifactUnavailable();
		await run(document);
	}

	registerArtifactDraftProvider(kind, {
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
			const empty = documentFromShapes([]);
			const prepared = content.type === 'canvas' ? await resolveImages(assetContext, kind, content.edits, caller) : undefined;
			const initial = content.type === 'canvas' ? canvasEdits(kind, serializeCanvasDocument({ ...empty, mode: canvasModes[kind], resources }), content.edits, prepared?.images, options?.resolveTextChanges) : undefined;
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
			return await run({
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
					await recordSaved(saved);
					return { content: saved };
				},
			});
		},
		open: (commands, resource, _title, source) => commands.executeCommand(openArtifactCommands.canvas, basename(resource), source),
		export(accessor, resource, _title, isCurrent) {
			const services = accessor.get(IInstantiationService);
			return withCardDocument(services, resource, isCurrent, document => exportArtifact(services, canvasExportSource(document, { isCurrent })));
		},
		share(accessor, resource, _title, isCurrent) {
			const services = accessor.get(IInstantiationService);
			return withCardDocument(services, resource, isCurrent, async document => {
				const source = createCanvasShareSource(document, isCurrent);
				if (!source) throw artifactUnavailable();
				await services.get(ICommandService).executeCommand(shareCommand.id, source);
			});
		},
	});
}
