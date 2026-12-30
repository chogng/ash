import { subscribeCancellation } from '../../../../base/common/cancellation.js';
import { artifactDigest } from '../../artifact/common/artifactStorage.js';
import type { PptxElement, PptxImageProperties, PptxSlide } from 'pptx-viewer-core';
import { office, readOfficePackage } from '../../../../base/browser/officePackage.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { createZip } from '../../../../base/common/zip.js';
import { localize } from '../../../../nls.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { WebWorkerDescriptor } from '../../../../platform/webWorker/browser/webWorkerDescriptor.js';
import { IWebWorkerService } from '../../../../platform/webWorker/browser/webWorkerService.js';
import { IAssetLibraryService, readAssetImage, type SavedFile } from '../../assets/browser/assetLibraryService.js';
import { openCanvasDocument } from '../../canvasEditor/browser/canvasEditorCommands.js';
import { ICanvasWorkingCopyService } from '../../canvasEditor/browser/canvasWorkingCopyService.js';
import { videoPoster } from '../../canvasEditor/browser/rendering/canvasMedia.js';
import type { CanvasAsset, CanvasMotion, CanvasMotionCue, CanvasShape, CanvasVideoSource } from '../../canvasEditor/common/model/canvasDocument.js';
import { presetMotion } from '../common/slideAnimation.js';
import type { PptxImportWorker } from './pptxImportWorker.js';
import { equationPreview } from './slideEquation.js';
import { drawGeometry, drawText, gradient, slideBounds, slideColor, type SlideBounds } from './slideDrawing.js';

const invalid = (): never => { throw new TypeError('Invalid PowerPoint presentation'); };

/** Pass only inert XML to the parser. Keep binary media in one place, under the
 * same package limits and image validation as other library imports. */
async function parseSlides(files: ReadonlyMap<string, Uint8Array>, workers: IWebWorkerService, signal: AbortSignal) {
	const parts: { path: string; contents: VSBuffer; }[] = [];
	const decoder = new TextDecoder('utf-8', { fatal: true });
	for (const [path, bytes] of files) {
		if (!/\.(xml|rels)$/iu.test(path)) continue;
		const text = decoder.decode(bytes);
		if (/<!DOCTYPE|<!ENTITY/iu.test(text)) return invalid();
		let contents = VSBuffer.wrap(bytes);
		if (/\.rels$/iu.test(path) && text.includes('TargetMode')) {
			const xml = new mainWindow.DOMParser().parseFromString(text, 'application/xml');
			if (xml.documentElement.localName !== 'Relationships') return invalid();
			for (const rel of Array.from(xml.documentElement.children)) {
				if (rel.getAttribute('TargetMode') === 'External') rel.remove();
			}
			contents = VSBuffer.fromString(new mainWindow.XMLSerializer().serializeToString(xml));
		}
		parts.push({ path, contents });
	}
	const archive = createZip(parts);
	signal.throwIfAborted();
	using worker = workers.createWorkerClient<PptxImportWorker>(new WebWorkerDescriptor({
		label: 'ash-pptx-import',
		createWorker: () => new Worker(new URL('./pptxImportWorkerMain.ts', import.meta.url), { type: 'module', name: 'ash-pptx-import' }),
	}));
	using cancel = subscribeCancellation(signal, () => worker.dispose());
	return await worker.proxy.$parse(archive.buffer.buffer as ArrayBuffer);
}

/** One native target can expand to several editable layers, all sharing its timeline. */
function animations(slide: Pick<PptxSlide, 'nativeAnimations'>, unsupported: () => void) {
	type Effect = { cue: CanvasMotionCue; duration: number; out?: CanvasMotion['out']; };
	const effects = new Map<string, Effect>();
	let step = 0, index = 0;
	for (const item of slide.nativeAnimations ?? []) {
		const { targetId, presetClass, durationMs, delayMs, effectFilter } = item;
		const start = item.startMode ?? item.trigger;
		const exit = presetClass === 'exit';
		if (!targetId || !exit && presetClass !== 'entr' || item.triggerShapeId) { unsupported(); continue; }
		if (start === 'onClick' || start === 'afterPrevious' || exit && !step) step++;
		const filter = effectFilter?.raw;
		if (filter && filter !== 'fade') unsupported();
		const effect = filter === 'wipe(down)' ? 'drop' : filter === 'wipe(up)' ? 'rise' : 'fade';
		const duration = Math.max(1, durationMs ?? (item.presetId === 1 ? 1 : 380));
		const delay = Math.max(0, delayMs ?? item.parGroupDelayMs ?? 0);
		const cue = { step, index: index++, after: start === 'afterPrevious', delay };
		const previous = effects.get(targetId);
		if (!previous) effects.set(targetId, { cue: { ...cue, effect, exit }, duration });
		else if (exit && !previous.cue.exit && !previous.out && step > previous.cue.step) previous.out = { ...cue, effect, exit, duration };
		else unsupported();
	}
	return (id: string, shapes: CanvasShape[], first: number) => {
		const animation = effects.get(id);
		if (!animation) return;
		const { cue, duration, out } = animation;
		for (let index = first; index < shapes.length; index++) {
			const shape = shapes[index];
			const motion = presetMotion(shape, cue.effect!, !!cue.exit, cue);
			shapes[index] = { ...shape, motion: { ...motion, duration, ...(out && { out }) } };
		}
	};
}

async function readPresentation(blob: Blob, workers: IWebWorkerService, signal: AbortSignal) {
	if (blob.size > 64 * 1024 * 1024) return invalid();
	const pkg = await readOfficePackage(new Uint8Array(await blob.arrayBuffer()), mainWindow.document, signal, invalid, { discardEmbeddings: true });
	const root = pkg.document.documentElement;
	const ids = root.getElementsByTagNameNS('*', 'sldIdLst')[0]?.children;
	if (root.localName !== 'presentation' || !ids?.length) return invalid();
	const { width, height, slides } = await parseSlides(pkg.files, workers, signal);
	if (slides.length !== ids.length || !(width > 0 && height > 0)) return invalid();
	const frames: CanvasShape[] = [];
	const assets = new Map<string, CanvasAsset>();
	const media = new Map<string, Uint8Array>();
	const seen = new Set<string>();
	let partial = false;

	async function picture(path: string | undefined, videoPath?: string) {
		const key = JSON.stringify([path, videoPath]);
		const cached = assets.get(key);
		if (cached) return cached;
		let bytes = path && pkg.files.get(path);
		let image = bytes ? await readAssetImage(new Blob([new Uint8Array(bytes)])).catch(() => undefined) : undefined;
		let source: CanvasVideoSource | undefined;
		if (videoPath) {
			const clip = pkg.files.get(videoPath);
			const mediaType = videoPath.toLowerCase().endsWith('.webm') ? 'video/webm' : 'video/mp4';
			if (clip && /\.(mp4|webm)$/iu.test(videoPath)) {
				if (!image) {
					const poster = await videoPoster(mainWindow.document, clip, mediaType, signal).catch(() => undefined);
					if (poster) {
						bytes = poster.poster;
						image = await readAssetImage(new Blob([new Uint8Array(bytes)]));
					}
				}
				const sha256 = await artifactDigest(clip);
				source = { mediaType, sha256, path: 'assets/' + sha256 };
				media.set(sha256, clip);
			} else partial = true;
		}
		if (!image || !bytes) return undefined;
		const { mediaType, width, height } = image;
		const sha256 = await artifactDigest(bytes);
		const id = generateUuid();
		const asset = {
			id, name: (videoPath ?? path)!.split('/').pop()!,
			versions: [{ id, mediaType, width, height, sha256, path: 'assets/' + sha256, ...(source && { video: source }) }],
		};
		media.set(sha256, bytes);
		assets.set(key, asset);
		return asset;
	}

	for (const [index, slide] of slides.entries()) {
		signal.throwIfAborted();
		const rel = pkg.rels.get(ids[index].getAttributeNS(office, 'id') ?? '');
		if (rel?.type !== office + '/slide' || rel.external || rel.target !== slide.id || seen.has(slide.id)) return invalid();
		seen.add(slide.id);
		const children: CanvasShape[] = [];
		const animate = animations(slide, () => { partial = true; });
		if (slide.transition) partial = true;

		async function appendPicture(layers: CanvasShape[], bounds: SlideBounds, path?: string, source?: PptxImageProperties, videoPath?: string) {
			if (path?.toLowerCase().endsWith('.wmf')) {
				const bytes = pkg.files.get(path);
				const equation = bytes && equationPreview(bytes, bounds);
				if (equation) { layers.push(equation); return; }
			}
			const asset = await picture(path, videoPath);
			if (!asset) { partial = true; return; }
			const x = source?.cropLeft ?? 0, y = source?.cropTop ?? 0;
			const w = 1 - x - (source?.cropRight ?? 0), h = 1 - y - (source?.cropBottom ?? 0);
			const opacity = Math.min(1, Math.max(0, (source?.imageEffects?.alphaModFix ?? 100) / 100));
			const left = Math.max(0, x), top = Math.max(0, y);
			const right = Math.min(1, x + w), bottom = Math.min(1, y + h);
			if (right <= left || bottom <= top) { partial = true; return; }
			// Negative crop values are padding outside the bitmap in DrawingML.
			layers.push({
				...bounds, id: generateUuid(), kind: 'image', fill: '#ffffff', assetId: asset.id, assetVersionId: asset.id,
				x: bounds.x + bounds.width * (left - x) / w, y: bounds.y + bounds.height * (top - y) / h,
				width: bounds.width * (right - left) / w, height: bounds.height * (bottom - top) / h,
				...(opacity !== 1 && { opacity }), crop: { x: left, y: top, width: right - left, height: bottom - top },
			});
		}

		const background = { x: 0, y: 0, width, height, rotation: 0 };
		const paint = slide.backgroundGradientFill && gradient(slide.backgroundGradientFill, background);
		if (slide.backgroundImagePath) await appendPicture(children, background, slide.backgroundImagePath, slide.backgroundImageProperties);

		async function appendShapes(elements: readonly PptxElement[], layers: CanvasShape[], inGroup = false): Promise<void> {
			for (const element of elements) {
				signal.throwIfAborted();
				const bounds = slideBounds(element, inGroup);
				const start = layers.length;
				switch (element.type) {
					case 'group': {
						const nested: CanvasShape[] = [];
						await appendShapes(element.children, nested, true);
						if (nested.length) layers.push({
							...bounds, id: generateUuid(), kind: 'group', fill: '#00000000', children: nested,
							contentWidth: bounds.width, contentHeight: bounds.height,
						});
						break;
					}
					case 'text': case 'shape': case 'connector': {
						const geometry = drawGeometry(element, bounds);
						if (geometry) layers.push(geometry);
						const text = drawText(element, bounds);
						if (text) layers.push(text);
						if (!geometry && !text && !element.placeholderType) partial = true;
						break;
					}
					case 'image': case 'picture':
						await appendPicture(layers, bounds, element.imagePath, element);
						break;
					case 'media':
						if (element.mediaType !== 'video' || element.isLinked || !element.mediaPath) partial = true;
						await appendPicture(layers, bounds, element.posterFramePath, element, element.isLinked ? undefined : element.mediaPath);
						break;
					case 'ole':
						await appendPicture(layers, bounds, element.previewImagePath);
						partial = true;
						break;
					default:
						partial = true;
				}
				animate(element.id, layers, start);
			}
		}
		await appendShapes(slide.elements, children);
		frames.push({
			...background, id: generateUuid(), kind: 'frame', x: index * (width + 40), clip: true, children,
			fill: slideColor(slide.backgroundColor) ?? '#ffffff', ...(paint && { fills: [paint] }),
			...(slide.notes && { speakerNotes: slide.notes }),
		});
	}
	if (partial && frames.every(frame => frame.kind === 'frame' && !frame.children.length)) return invalid();
	return { frames, assets: [...assets.values()], media, partial };
}

export async function openPresentation(services: IInstantiationService, file: SavedFile, signal: AbortSignal): Promise<void> {
	const copies = services.get(ICanvasWorkingCopyService);
	// The asset UUID survives renames and keeps identically named imports independent.
	using reference = await copies.acquire(file.id, signal);
	let copy = reference?.object;
	signal.throwIfAborted();
	if (!copy) {
		const deck = await readPresentation(file.blob, services.get(IWebWorkerService), signal);
		const original = await services.get(IAssetLibraryService).getAsset(file.id);
		signal.throwIfAborted();
		if (original?.kind !== 'file') return;
		const title = original.title.replace(/\.pptx$/iu, '').replace(/[\r\n\u0000]/gu, ' ').trim();
		copy = copies.createArtifactDocument('slides', deck.frames, title || undefined, { assets: deck.assets, media: deck.media, id: file.id });
		if (!await copy.flushAutoSave()) {
			await copies.deleteArtifactDocument(copy);
			throw new Error(copy.saveStatus);
		}
		if (deck.partial && !signal.aborted) services.get(INotificationService).warn(localize('sessions.artifacts.slides.partialImport', 'Some objects or effects may look different or be missing. The original PowerPoint file is in Assets.'));
	}
	if (copy.artifactKind !== 'slides') return invalid();
	if (!signal.aborted && !copy.isDisposed) await services.invokeFunction(openCanvasDocument, copy);
}
