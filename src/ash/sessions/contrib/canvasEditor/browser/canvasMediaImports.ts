import type { CanvasWorkingCopy } from './canvasWorkingCopy.js';
import { ensureCanvasVectorGeometry } from './rendering/canvasVectorGeometry.js';
import { localize } from '../../../../nls.js';
import { basename } from '../../../../base/common/resources.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { minSceneDuration, maxSceneDuration, type CanvasAssetVersion, type CanvasShape } from '../common/model/canvasDocument.js';
import { canvasPreviewScene } from './canvasDocumentOptions.js';
import type { CanvasPoint } from '../common/canvasGeometry.js';
import { createCanvasAssetVersion, renderCanvasSnapshot, videoPoster } from './rendering/canvasMedia.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IAssetService, type AssetVersion } from '../../../../platform/assets/common/assetService.js';
import { DocumentCommands } from '../common/commands/documentCommands.js';
import { exportCanvasSvg } from './rendering/canvasSvgRenderer.js';

export type CanvasImageCopy = { id: string; title: string; blob: Blob; width: number; height: number; mediaType: CanvasAssetVersion['mediaType']; };

interface MediaDestination {
	/** A dialog or decode can outlive the originating view without changing the model version. */
	readonly isCurrent?: () => boolean;
}
type MediaPosition = CanvasPoint & MediaDestination & { readonly frameId?: string; readonly fitEmptyScene?: boolean; };
type MediaTarget = MediaPosition | (MediaDestination & ({ readonly placeholderId: string; } | { readonly imageId: string; }));

const imageImportFailed = localize('sessions.design.importFailed', 'Could not import the image.');

export class CanvasMediaImports {
	constructor(
		private readonly copy: CanvasWorkingCopy,
		private readonly signal: AbortSignal,
		@IFileService private readonly files: IFileService,
		@IFileDialogService private readonly fileDialogs: IFileDialogService,
		@IAssetService private readonly assets: IAssetService,
	) { }

	public fromFile(target: MediaTarget, kind: 'image' | 'video'): Promise<string | undefined> {
		const failure = kind === 'video' ? localize('sessions.design.importVideoFailed', 'Could not import the video.') : imageImportFailed;
		return this.copy.runFileEdit(failure, async versionToken => {
			const resources = await this.fileDialogs.showOpenDialog({
				title: kind === 'video' ? localize('sessions.design.importVideo', 'Import video') : localize('sessions.design.importImage', 'Import image'),
				canSelectFiles: true, canSelectFolders: false,
				filters: [kind === 'video' ? { name: localize('sessions.design.videos', 'Videos'), extensions: ['mp4', 'webm'] }
					: { name: localize('sessions.design.images', 'Images'), extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
			});
			if (!resources?.length || this.copy.isDisposed || target.isCurrent?.() === false) { return undefined; }
			const read = await this.files.readFileBytes(resources[0]);
			if (kind === 'video') {
				const name = basename(read.resource);
				const mediaType = name.toLowerCase().endsWith('.webm') ? 'video/webm' : 'video/mp4';
				const { width, height, poster, duration } = await videoPoster(mainWindow.document, read.bytes, mediaType, this.signal);
				const version = await createCanvasAssetVersion({ id: generateUuid(), width, height, mediaType: 'image/png' }, poster, { mediaType, bytes: read.bytes });
				return this.insertMedia(generateUuid(), name, version, poster, target, versionToken, read.bytes, duration);
			}
			const metadata = await this.assets.importImage({ assetId: generateUuid(), versionId: generateUuid(), name: basename(read.resource), source: read.resource, bytes: read.bytes });
			return this.placeImage(metadata, target, versionToken);
		});
	}

	public adoptAssetVersion(metadata: AssetVersion, center: CanvasPoint): Promise<string | undefined> {
		return this.copy.runFileEdit(imageImportFailed, token => this.placeImage(metadata, center, token));
	}

	public insertImageCopy(image: CanvasImageCopy, target: MediaTarget): Promise<string | undefined> {
		return this.copy.runFileEdit(imageImportFailed, async token => {
			const bytes = new Uint8Array(await image.blob.arrayBuffer());
			const version = await createCanvasAssetVersion(image, bytes);
			return this.insertMedia(image.id, image.title, version, bytes, target, token);
		});
	}

	public async insertSnapshot(source: CanvasWorkingCopy, center: MediaPosition): Promise<string | undefined> {
		await source.ready;
		await source.loadBoard();
		return this.copy.runFileEdit(imageImportFailed, async token => {
			if (source.isDisposed) { return undefined; }
			const model = source.model.value;
			const scene = canvasPreviewScene(model);
			await ensureCanvasVectorGeometry(scene.shapes);
			const svg = exportCanvasSvg(scene, source.getEmbeddedImageSources(scene));
			const { bytes, width, height } = await renderCanvasSnapshot(mainWindow.document, svg, model.background);
			const version = await createCanvasAssetVersion({ id: generateUuid(), width, height, mediaType: 'image/png' }, bytes);
			return this.insertMedia(generateUuid(), source.name, version, bytes, center, token);
		});
	}

	private async placeImage(metadata: AssetVersion, target: MediaTarget, versionToken: string): Promise<string | undefined> {
		const bytes = await this.assets.readVersion(metadata);
		const sha256 = metadata.sha256;
		const version: CanvasAssetVersion = { mediaType: metadata.mediaType, width: metadata.width, height: metadata.height, id: metadata.versionId, sha256, path: `assets/${sha256}` };
		return this.insertMedia(metadata.assetId, metadata.name, version, bytes, target, versionToken);
	}

	private insertMedia(assetId: string, name: string, version: CanvasAssetVersion, bytes: Uint8Array, target: MediaTarget, versionToken: string, video?: Uint8Array, seconds?: number): string | undefined {
		if (this.copy.isDisposed || target.isCurrent?.() === false) { return undefined; }
		if (this.copy.model.version !== versionToken) { throw new Error(localize('sessions.design.importChanged', 'The design changed while importing. Import again at the current location.')); }
		const existing = this.copy.model.value.assets.find(asset => asset.id === assetId);
		const versions = existing ? [...existing.versions] : [];
		if (!versions.some(saved => saved.id === version.id)) { versions.push(version); }
		const asset = { id: assetId, name, versions };
		const assets = [...this.copy.model.value.assets.filter(saved => saved.id !== asset.id), asset];
		const image = { kind: 'image' as const, assetId: asset.id, assetVersionId: version.id, crop: { x: 0, y: 0, width: 1, height: 1 }, fill: '#ffffff' };
		const commands = new DocumentCommands(this.copy.model, () => 'frameId' in target ? target.frameId : undefined);
		const frame = 'fitEmptyScene' in target && target.fitEmptyScene ? this.copy.model.value.shapes.find(item => item.id === target.frameId) : undefined;
		const scene = frame?.kind === 'frame' && !frame.locked && !frame.instance && !frame.children.length ? frame.scene : undefined;
		let shape: CanvasShape;
		if ('imageId' in target) {
			const previous = this.copy.model.getShapeEntry(target.imageId)?.shape;
			if (previous?.kind !== 'image') return undefined;
			shape = { ...previous, assetId: asset.id, assetVersionId: version.id };
		} else if ('placeholderId' in target) {
			const placeholder = this.copy.model.getShapeEntry(target.placeholderId)?.shape;
			if (placeholder?.kind !== 'rectangle' || !placeholder.imagePlaceholder) { return undefined; }
			const { imagePlaceholder: _, ...geometry } = placeholder;
			shape = { ...geometry, ...image };
		} else {
			const scale = scene && frame ? Math.min(frame.width / version.width, frame.height / version.height) : Math.min(1, 480 / Math.max(version.width, version.height));
			const width = version.width * scale;
			const height = version.height * scale;
			shape = { ...image, id: generateUuid(), x: target.x - width / 2, y: target.y - height / 2, width, height, rotation: 0 };
		}
		const media = new Map([[version.sha256, bytes]]);
		if (version.video && video) media.set(version.video.sha256, video);
		this.copy.applyWithMedia(media, () => {
			if (scene && frame?.kind === 'frame') {
				const duration = seconds && Number.isFinite(seconds) ? Math.max(minSceneDuration, Math.min(maxSceneDuration, Math.round(seconds * 1000))) : undefined;
				const timing = duration ? { ...scene, duration, sourceStart: undefined, sourceDuration: undefined } : scene;
				const child = { ...shape, x: (frame.width - shape.width) / 2, y: (frame.height - shape.height) / 2 };
				commands.updateShapes([{ ...frame, scene: timing, children: [child] }], assets);
			}
			else if ('placeholderId' in target || 'imageId' in target) { commands.updateShapes([shape], assets); }
			else { commands.insertShape(shape, assets); }
		});
		this.copy.report(localize('sessions.design.imageImported', 'Imported {0}', asset.name));
		return shape.id;
	}
}
