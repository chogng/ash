import { slideCurves } from './slideCurves.js';
import type { PptxElement, PptxImageProperties } from 'pptx-viewer-core';
import { imageDataUrl } from '../../../../base/browser/image.js';
import { office, openOfficePackage } from '../../../../base/browser/officePackage.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { subscribeCancellation } from '../../../../base/common/cancellation.js';
import { createImagePdf } from '../../../../base/common/pdf.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { IdleWebWorkerClient, type IWebWorkerClient } from '../../../../base/common/worker/webWorker.js';
import { localize } from '../../../../nls.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { WebWorkerDescriptor } from '../../../../platform/webWorker/browser/webWorkerDescriptor.js';
import { IWebWorkerService } from '../../../../platform/webWorker/browser/webWorkerService.js';
import { resourceFileName } from '../../../../workbench/browser/download.js';
import { isArtifactWebLink } from '../../artifact/common/artifactWebLink.js';
import { IAssetLibraryService, readAssetImage, type SavedFile } from '../../assets/browser/assetLibraryService.js';
import { openCanvasDocument } from '../../canvasEditor/browser/canvasEditorCommands.js';
import { visibleShape } from '../../canvasEditor/browser/canvasShare.js';
import type { CanvasWorkingCopy } from '../../canvasEditor/browser/canvasWorkingCopy.js';
import { ICanvasWorkingCopyService } from '../../canvasEditor/browser/canvasWorkingCopyService.js';
import { createCanvasAssetVersion, CanvasMediaPreview, renderCanvasPng, renderCanvasSnapshot, renderCanvasThumbnail, videoPoster } from '../../canvasEditor/browser/rendering/canvasMedia.js';
import { canvasExportBounds, exportCanvasSvg } from '../../canvasEditor/browser/rendering/canvasSvgRenderer.js';
import { loadCanvasVectorGeometry } from '../../canvasEditor/browser/rendering/canvasVectorGeometry.js';
import { documentFromShapes, type CanvasAsset, type CanvasDocument, type CanvasShape, type CanvasVideoSource } from '../../canvasEditor/common/model/canvasDocument.js';
import { canvasObjectLink, canvasLinkFrames, resolveCanvasPage } from '../../canvasEditor/common/model/canvasInteractions.js';
import { toCanvasLocal } from '../../canvasEditor/common/canvasGeometry.js';
import { flattenCanvasShapes, getCanvasShapePath } from '../../canvasEditor/common/model/canvasShapes.js';
import { canvasTextSegments, type CanvasTextShape, type CanvasTextStyle } from '../../canvasEditor/common/model/canvasText.js';
import { canvasPathData, canvasPathStrokeContours } from '../../canvasEditor/common/model/canvasVector.js';
import { canvasEndpointContours } from '../../canvasEditor/common/model/canvasVectorStroke.js';
import { scrollDistance } from '../common/slideAnimation.js';
import type { PptxHost, PptxPage, PptxWorker } from './pptxWorker.js';
import { equationPreview } from './slideEquation.js';
import { drawAnimations, drawGeometry, drawText, emuPerPixel, gradient, powerPointAnimations, powerPointScrollGroups, slideBounds, slideColor, type SlideAnimationTarget, type SlideBounds } from './slideDrawing.js';

// Bound the entries actually read from PPTX. The legacy converter still needs the entire PPT.
const maxPresentationBytes = 128 * 1024 * 1024;
const invalid = (): never => { throw new TypeError('Invalid PowerPoint presentation'); };

function pptxWorker(workers: IWebWorkerService) {
	return workers.createWorkerClient<PptxWorker>(new WebWorkerDescriptor({
		label: 'ash-pptx',
		createWorker: () => new Worker(new URL('./pptxWorkerMain.ts', import.meta.url), { type: 'module', name: 'ash-pptx' }),
	}));
}

async function presentationPackage(blob: Blob, signal: AbortSignal, previewWorkers?: IWebWorkerService) {
	signal.throwIfAborted();
	let source: Blob | Uint8Array = blob;
	// Convert legacy compound files only for display. Apply the same package checks to the result.
	if (previewWorkers && new Uint8Array(await blob.slice(0, 1).arrayBuffer())[0] === 0xd0) {
		if (blob.size > maxPresentationBytes) return invalid();
		const original = await blob.arrayBuffer();
		using worker = pptxWorker(previewWorkers);
		using cancel = subscribeCancellation(signal, () => worker.dispose());
		source = new Uint8Array(await worker.proxy.$convertLegacy(original));
		if (source.length > maxPresentationBytes) return invalid();
	}
	return openOfficePackage(source, signal, invalid, { discardEmbeddings: true, maxBytes: maxPresentationBytes });
}

async function readPresentation(source: Awaited<ReturnType<typeof presentationPackage>>, worker: IWebWorkerClient<PptxWorker>, signal: AbortSignal, indices: readonly number[], preview = false) {
	const { parts } = source;
	const pkg = await source.readMain(mainWindow.document);
	const root = pkg.document.documentElement;
	const ids = root.getElementsByTagNameNS('*', 'sldIdLst')[0]?.children;
	if (root.localName !== 'presentation' || !ids?.length) return invalid();
	// Resolve the order from the directory without opening the other slides.
	const seen = new Set<string>();
	const paths = Array.from(ids, id => {
		const rel = pkg.rels.get(id.getAttributeNS(office, 'id') ?? '');
		if (rel?.type !== office + '/slide' || rel.external || !parts.has(rel.target) || seen.has(rel.target)) return invalid();
		seen.add(rel.target);
		return rel.target;
	});
	signal.throwIfAborted();
	worker.setChannel<PptxHost>('host', { $readXml: path => source.readXml(path, mainWindow.document) });
	const { width, height, slides } = await worker.proxy.$parse(source.xmlPaths, indices);
	if (slides.length !== indices.length || !(width > 0 && height > 0)) return invalid();
	const frames: CanvasShape[] = [];
	const assets = new Map<string, CanvasAsset>();
	const media = new Map<string, Uint8Array>();
	let partial = false;

	async function picture(path: string | undefined, videoPath?: string) {
		const key = JSON.stringify([path, videoPath]);
		const cached = assets.get(key);
		if (cached) return cached;
		let bytes = path && await parts.get(path)?.buffer();
		let image = bytes ? await readAssetImage(bytes).catch(() => undefined) : undefined;
		let video: { mediaType: CanvasVideoSource['mediaType']; bytes: Uint8Array; } | undefined;
		if (videoPath && !preview) {
			const clip = await parts.get(videoPath)?.buffer();
			const mediaType = videoPath.toLowerCase().endsWith('.webm') ? 'video/webm' : 'video/mp4';
			if (clip && /\.(mp4|webm)$/iu.test(videoPath)) {
				if (!image) {
					const poster = await videoPoster(mainWindow.document, clip, mediaType, signal).catch(() => undefined);
					if (poster) {
						bytes = poster.poster;
						image = await readAssetImage(bytes);
					}
				}
				video = { mediaType, bytes: clip };
			} else partial = true;
		}
		if (!image || !bytes) return undefined;
		const id = generateUuid();
		const version = await createCanvasAssetVersion({ id, ...image }, bytes, video);
		const asset = { id, name: (videoPath ?? path)!.split('/').pop()!, versions: [version] };
		media.set(version.sha256, bytes);
		if (version.video && video) media.set(version.video.sha256, video.bytes);
		assets.set(key, asset);
		return asset;
	}

	for (const [slot, slide] of slides.entries()) {
		signal.throwIfAborted();
		const index = indices[slot];
		if (paths[index] !== slide.id) return invalid();
		const children: CanvasShape[] = [];
		const animate = drawAnimations(slide, { width, height }, () => { partial = true; });
		if (slide.transition) partial = true;

		async function appendPicture(layers: CanvasShape[], bounds: SlideBounds, path?: string, source?: PptxImageProperties, videoPath?: string) {
			if (path?.toLowerCase().endsWith('.wmf')) {
				const bytes = await parts.get(path)?.buffer();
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
	if (partial && frames.length === paths.length && frames.every(frame => frame.kind === 'frame' && !frame.children.length)) return invalid();
	return { frames, assets: [...assets.values()], media, partial, pageCount: paths.length };
}

export async function presentationThumbnail(services: IInstantiationService, file: SavedFile, owner: Document, signal: AbortSignal): Promise<string | undefined> {
	const workers = services.get(IWebWorkerService);
	const source = await presentationPackage(file.blob, signal, workers);
	const { parts } = source;
	const cover = parts.get('docProps/thumbnail.jpeg') ?? parts.get('docProps/thumbnail.png') ?? parts.get('docProps/thumbnail.jpg');
	if (cover && Math.max(cover.size, cover.compressedSize) <= 1024 * 1024) {
		const thumbnail = await cover.buffer().catch(() => undefined);
		if (thumbnail) {
			const image = await readAssetImage(thumbnail).catch(() => undefined);
			if (image && image.width <= 1024 && image.height <= 1024) return imageDataUrl(thumbnail, image.mediaType);
		}
	}
	// A package without a usable thumbnail still has a first slide in presentation order.
	signal.throwIfAborted();
	using worker = pptxWorker(workers);
	using cancel = subscribeCancellation(signal, () => worker.dispose());
	const { frames, assets, media } = await readPresentation(source, worker, signal, [0], true);
	signal.throwIfAborted();
	const scene = documentFromShapes(frames, undefined, assets);
	const images = CanvasMediaPreview.getSources(scene, version => media.get(version.sha256)!);
	return renderCanvasThumbnail(owner, exportCanvasSvg(scene, images), signal);
}

/** A working copy serializes reads. Keep the parser warm between page turns, with a fresh ZIP budget per read. */
class PresentationPageReader extends Disposable {
	private readonly worker = this._register(new IdleWebWorkerClient(() => pptxWorker(this.services.get(IWebWorkerService)), 30_000));
	private warned = false;

	constructor(private readonly services: IInstantiationService, private readonly blob: Blob) {
		super();
	}

	async read(indices: readonly number[], signal: AbortSignal) {
		signal.throwIfAborted();
		using cancel = subscribeCancellation(signal, () => this.worker.reset());
		const deck = await this.worker.run(async client => readPresentation(await presentationPackage(this.blob, signal), client, signal, indices));
		if (deck.partial && !this.warned && !signal.aborted) {
			this.warned = true;
			this.services.get(INotificationService).warn(localize('sessions.artifacts.slides.partialImport', 'Some objects or effects may look different or be missing. The original PowerPoint file is in Assets.'));
		}
		return deck;
	}
}

export async function createPresentationReader(services: IInstantiationService, id: string) {
	const file = await services.get(IAssetLibraryService).getAsset(id);
	if (file?.kind !== 'file') throw new Error(localize('sessions.artifacts.slides.sourceMissing', 'The original PowerPoint file is missing from Assets.'));
	return new PresentationPageReader(services, file.blob);
}

/** Removing the original must leave the saved deck and its undo history independent of the PPTX. */
export async function finishPresentationImport(services: IInstantiationService, id: string): Promise<void> {
	const copies = services.get(ICanvasWorkingCopyService);
	const artifact = await copies.resolveArtifact(id);
	if (artifact?.kind !== 'slides') return;
	using reference = await copies.acquire(artifact.resource);
	const copy = reference?.object;
	if (!copy) throw new Error(localize('sessions.artifacts.slides.unavailable', 'Could not open the presentation to save its remaining slides.'));
	await copy.loadAllPages(true);
	if (!await copy.flushAutoSave()) throw new Error(copy.saveStatus);
}

export async function openPresentation(services: IInstantiationService, file: SavedFile, signal: AbortSignal): Promise<void> {
	const copies = services.get(ICanvasWorkingCopyService);
	// The asset UUID survives renames and keeps identically named imports independent.
	using reference = await copies.acquire(file.id, signal);
	let copy = reference?.object;
	signal.throwIfAborted();
	if (!copy) {
		using reader = new MutableDisposable<PresentationPageReader>();
		reader.value = new PresentationPageReader(services, file.blob);
		const deck = await reader.value.read([0], signal);
		const { width, height } = deck.frames[0];
		for (let index = 1; index < deck.pageCount; index++) {
			deck.frames.push({
				id: generateUuid(), kind: 'frame', x: index * (width + 40), y: 0, width, height, rotation: 0,
				clip: true, children: [], fill: '#ffffff', sourcePage: index,
			});
		}
		const original = await services.get(IAssetLibraryService).getAsset(file.id);
		signal.throwIfAborted();
		if (original?.kind !== 'file') return;
		const title = original.title.replace(/\.pptx$/iu, '').replace(/[\r\n\u0000]/gu, ' ').trim();
		copy = copies.createArtifactDocument('slides', deck.frames, title || undefined, { assets: deck.assets, media: deck.media, id: file.id });
		if (!await copy.flushAutoSave()) {
			await copies.deleteArtifactDocument(copy);
			throw new Error(copy.saveStatus);
		}
		if (deck.pageCount > 1) copy.setPageReader(reader.clearAndLeak()!);
	}
	if (copy.artifactKind !== 'slides') return invalid();
	if (!signal.aborted && !copy.isDisposed) await services.invokeFunction(openCanvasDocument, copy);
}

type SlideFrame = Extract<CanvasShape, { kind: 'frame'; }>;
type SlideFormat = 'pptx' | 'pdf' | 'png';

/** The library has no active slide. Its PNG uses the cover, following the same order as the preview. */
export async function exportPresentation(copy: CanvasWorkingCopy, extension: SlideFormat, title: string, currentPage?: string): Promise<void> {
	const { documentId, shapes, coverFrameId } = copy.model.value;
	const frames = canvasLinkFrames(shapes);
	if (!frames.length || copy.isDisposed) return;
	const pageId = extension === 'png' ? currentPage ?? frames.find(frame => frame.id === coverFrameId)?.id ?? frames[0].id : undefined;
	if (pageId && !frames.some(frame => frame.id === pageId)) return;
	const name = resourceFileName(copy.name, '').replace(/\.(?:ash-design|pptx|pdf|png)$/iu, '');
	await copy.exportDocument({
		title, extension, filename: `${name}.${extension}`, pageId,
		isCurrent: () => copy.model.value.documentId === documentId,
		async generate(signal, report, services) {
			const snapshot = copy.model.value;
			const slides = canvasLinkFrames(snapshot.shapes).filter(frame => !pageId || frame.id === pageId)
				.map(frame => visibleShape({ ...frame, x: 0, y: 0, rotation: 0, clip: true }));
			if (!slides.length) throw new Error(localize('sessions.artifacts.slides.noSlides', 'No visible slides to export.'));
			if (flattenCanvasShapes(slides).some(shape => shape.kind === 'group' && shape.booleanOperation)) await loadCanvasVectorGeometry();
			await mainWindow.document.fonts?.ready;
			signal.throwIfAborted();
			if (extension === 'pptx') {
				const pages: PptxPage[] = [];
				for (const slide of slides) {
					pages.push(await powerPointPage(copy, snapshot, slides, slide, signal));
					report(pages.length / (slides.length + 1));
					signal.throwIfAborted();
				}
				using worker = pptxWorker(services.get(IWebWorkerService));
				using cancel = subscribeCancellation(signal, () => worker.dispose());
				const { width, height } = slides[0];
				const bytes = await worker.proxy.$export([...slideCurves.value], copy.name, Math.round(width * emuPerPixel), Math.round(height * emuPerPixel), pages);
				report(1);
				return new Uint8Array(bytes);
			}
			const pages = [];
			for (const slide of slides) {
				const scene = { ...snapshot, shapes: [slide] };
				const svg = exportCanvasSvg(scene, copy.getEmbeddedImageSources(scene));
				if (extension === 'png') return renderCanvasPng(mainWindow.document, svg, snapshot.background);
				const image = await renderCanvasSnapshot(mainWindow.document, svg, snapshot.background, 'image/jpeg');
				// PDF page dimensions are points. The raster resolution is independent of page size.
				pages.push({ width: slide.width * 72 / 96, height: slide.height * 72 / 96, bytes: image.bytes, pixelWidth: image.width, pixelHeight: image.height });
				report(pages.length / slides.length);
				signal.throwIfAborted();
			}
			return createImagePdf(pages);
		},
	});
}

function powerPointColor(value: string, opacity = 1) {
	return { color: value.slice(0, 7), opacity: opacity * (value.length === 9 ? parseInt(value.slice(7), 16) / 255 : 1) };
}

let defaultSlideFont: string | undefined;
function slideFontFamily(family?: string): string {
	const face = family?.split(',')[0].trim().replace(/^['"]|['"]$/gu, '');
	if (face && face !== 'sans-serif') return face;
	if (defaultSlideFont) return defaultSlideFont;
	// PowerPoint substitutes its theme font when the browser's generic family is omitted.
	const context = mainWindow.document.createElement('canvas').getContext('2d');
	if (!context) return 'Arial';
	const width = (font: string) => {
		context.font = `48px ${font}`;
		return context.measureText('Hamburgefontsiv 0123456789').width;
	};
	const target = width('sans-serif');
	defaultSlideFont = ['Arial', 'Microsoft YaHei', 'Segoe UI', 'Helvetica', 'Roboto', 'Noto Sans']
		.find(font => width(`"${font}", monospace`) === target) ?? 'Arial';
	return defaultSlideFont;
}

function powerPointText(style: CanvasTextStyle, scale: number) {
	const size = style.fontSize ?? 24;
	return {
		fontFamily: slideFontFamily(style.fontFamily), fontSize: size * scale,
		color: style.fill?.slice(0, 7), bold: (style.fontWeight ?? 400) >= 600, italic: style.fontStyle === 'italic',
		underline: style.textDecoration?.includes('underline'), strikethrough: style.textDecoration?.includes('line-through'),
		alignment: style.textAlign, lineSpacing: style.lineHeight && style.lineHeight / (style.lineHeightUnit === 'percent' ? 100 : size) / 1.2,
		spaceBefore: (style.paragraphSpacing ?? 0) * scale,
		characterSpacing: (style.letterSpacing ?? 0) * (style.letterSpacingUnit === 'percent' ? size / 100 : 1) * scale * 75,
	};
}

/** PowerPoint has one page size per file. Fit each page inside the first without stretching its layers. */
async function powerPointPage(copy: CanvasWorkingCopy, snapshot: CanvasDocument, slides: readonly SlideFrame[], frame: SlideFrame, signal: AbortSignal): Promise<PptxPage> {
	frame = { ...frame, children: powerPointScrollGroups(frame.children) };
	const images = copy.getEmbeddedImageSources({ ...snapshot, shapes: [frame] });
	const ratio = Math.min(slides[0].width / frame.width, slides[0].height / frame.height);
	const left = (slides[0].width - frame.width * ratio) / 2, top = (slides[0].height - frame.height * ratio) / 2;
	const layers: PptxPage['layers'] = [];
	const targets = new Map<string, SlideAnimationTarget>();
	const linkFor = (href?: string) => {
		if (!href) return undefined;
		if (isArtifactWebLink(href)) return { url: href };
		const target = resolveCanvasPage(slides, frame.id, href);
		return target && { slideIndex: slides.indexOf(target) };
	};

	async function append(shape: CanvasShape, x: number, y: number, scale: number): Promise<void> {
		signal.throwIfAborted();
		const start = layers.length;
		const cue = shape.motion?.cue;
		if (shape.kind === 'frame' && cue?.effect === 'scroll') {
			const distance = scrollDistance(shape) * (cue.scroll ?? 100) / 100;
			if (distance > 0) {
				await paint({ ...shape, kind: 'rectangle' }, x, y, scale);
				const scroll = { layer: layers.length, distance };
				const content = { ...shape, fill: '#00000000', fills: undefined, effects: undefined };
				// Extend along the local Y axis while keeping the rotated top edge in place.
				const angle = shape.rotation * Math.PI / 180;
				const dx = -Math.sin(angle) * distance / 2, dy = (Math.cos(angle) - 1) * distance / 2;
				await paint({ ...content, x: shape.x + dx, y: shape.y + dy, height: shape.height + distance, children: shape.children.filter(child => child.scrollPosition !== 'fixed') }, x, y, scale);
				const fixed = shape.children.filter(child => child.scrollPosition === 'fixed');
				if (fixed.length) await paint({ ...content, children: fixed }, x, y, scale);
				const end = layers.length;
				await coverScrollEdges(shape, (x - left) / ratio, (y - top) / ratio, scale / ratio, distance);
				targets.set(shape.id, { start, end, scale, scroll: { ...scroll, coverEnd: layers.length } });
				return;
			}
		}
		await paint(shape, x, y, scale);
		if (shape.motion && layers.length > start) targets.set(shape.id, {
			start, end: layers.length, scale,
			center: { x: x + (shape.x + shape.width / 2) * scale, y: y + (shape.y + shape.height / 2) * scale },
		});
	}

	// PowerPoint moves the entire picture. Cover only its overhang with the artwork behind the viewport.
	async function coverScrollEdges(shape: SlideFrame, x: number, y: number, scale: number, distance: number) {
		const path = [frame, ...getCanvasShapePath(frame.children, shape.id)];
		let behind: CanvasShape | undefined;
		for (let i = path.length - 2; i >= 0; i--) {
			const parent = path[i];
			if (parent.kind !== 'frame' && parent.kind !== 'group') continue;
			const children = parent.children.slice(0, parent.children.indexOf(path[i + 1]));
			if (behind) children.push(behind);
			behind = { ...parent, children };
		}
		// Independently transformed pictures round to different screen pixels in PowerPoint.
		// Extend the three outer edges of each mask without moving the viewport boundary.
		const animated = path.some(parent => parent.kind === 'group' && parent.motion);
		const bleed = animated ? 2 / ratio : 0;
		const width = shape.width * scale + 2 * bleed, height = distance * scale + bleed;
		const cx = x + (shape.x + shape.width / 2) * scale, cy = y + (shape.y + shape.height / 2) * scale;
		const angle = shape.rotation * Math.PI / 180;
		for (const side of [-1, 1]) {
			signal.throwIfAborted();
			const offset = side * (shape.height * scale + height) / 2;
			const strip = {
				x: cx - Math.sin(angle) * offset - width / 2, y: cy + Math.cos(angle) * offset - height / 2,
				width, height, rotation: shape.rotation,
			};
			const bounds = canvasExportBounds([{ ...shape, ...strip }]);
			if (!animated && (bounds.x >= frame.width || bounds.y >= frame.height || bounds.x + bounds.width <= 0 || bounds.y + bounds.height <= 0)) continue;
			// Counter-rotate the underlying artwork inside the clip so its page position stays unchanged.
			const center = toCanvasLocal(strip, { x: frame.width / 2, y: frame.height / 2 });
			const cover: SlideFrame = {
				kind: 'frame', id: generateUuid(), ...strip, clip: true, fill: snapshot.background ?? '#ffffff',
				children: [{ ...behind!, rotation: -shape.rotation, x: center.x - frame.width / 2, y: center.y - frame.height / 2 }],
			};
			await paint(cover, left, top, ratio);
		}
	}

	async function paint(shape: CanvasShape, x: number, y: number, scale: number): Promise<void> {
		const link = linkFor(canvasObjectLink(shape)?.href);
		const position = (bounds: Omit<SlideBounds, 'rotation'>) => ({
			x: x + bounds.x * scale, y: y + bounds.y * scale, width: bounds.width * scale, height: bounds.height * scale, link,
		});
		const box = { ...position(shape), rotation: shape.rotation };
		const fill = { type: 'solid' as const, ...powerPointColor(shape.fill, shape.opacity) };
		if (!shape.effects && !shape.fills?.length && (!shape.blendMode || shape.blendMode === 'normal' || shape.blendMode === 'pass-through')) {
			switch (shape.kind) {
				case 'group':
					if (shape.booleanOperation || shape.rotation || (shape.opacity ?? 1) !== 1 || link) break;
					for (const child of shape.children) await append(child, box.x, box.y, scale * shape.width / shape.contentWidth);
					return;
				case 'text': {
					if (!shape.text) return;
					const runs = powerPointRuns(shape, scale, linkFor);
					layers.push({
						kind: 'addText', args: [runs, {
							...box, ...powerPointText(shape, scale), opacity: fill.opacity,
							verticalAlignment: shape.textVerticalAlign === 'center' ? 'middle' : shape.textVerticalAlign,
							insets: { left: 0, top: 0, right: 0, bottom: 0 }, autoFit: 'none', wrap: shape.textAutoResize !== 'width',
						}]
					});
					return;
				}
				case 'rectangle': case 'ellipse':
					layers.push({ kind: 'addShape', args: [shape.kind === 'rectangle' ? 'rect' : 'ellipse', { ...box, fill, stroke: { width: 0 } }] });
					return;
				case 'path': {
					if (shape.network || shape.widthPoints?.length || canvasEndpointContours(shape).length || shape.strokeAlignment && shape.strokeAlignment !== 'center') break;
					const data = canvasPathData(canvasPathStrokeContours(shape), { x: 0, y: 0, width: shape.width, height: shape.height });
					const stroke = { ...powerPointColor(shape.stroke ?? shape.fill, shape.opacity), width: shape.strokeWidth * scale, join: shape.strokeJoin, dash: shape.dashArray?.map(n => n * scale) };
					layers.push({ kind: 'addFreeform', args: [data, { ...box, stroke, fill: shape.closed ? fill : { type: 'none' } }] });
					return;
				}
				case 'image': {
					const image = images.get(shape.assetVersionId);
					if (!image || !/^data:image\/(?:png|jpeg|gif);/iu.test(image.url)) break;
					const crop = shape.crop;
					layers.push({
						kind: 'addImage', args: [image.url, {
							...box, altText: shape.name, opacity: shape.opacity, cropLeft: crop.x, cropTop: crop.y,
							cropRight: 1 - crop.x - crop.width, cropBottom: 1 - crop.y - crop.height,
						}]
					});
					return;
				}
			}
		}
		// Flatten only this layer, including its stroke and effect extents, at its original stacking position.
		const scene = { ...snapshot, shapes: [shape] };
		const bytes = await renderCanvasPng(mainWindow.document, exportCanvasSvg(scene, images), '');
		layers.push({ kind: 'addImage', args: [imageDataUrl(bytes, 'image/png'), { ...position(canvasExportBounds(scene.shapes)), altText: shape.name }] });
	}

	const background = !frame.fills?.length && frame.fill.length === 7 && !left && !top;
	if (!background) await append({ ...frame, kind: 'rectangle' }, left, top, ratio);
	for (const child of frame.children) await append(child, left, top, ratio);
	const animations = powerPointAnimations(frame.children, targets, slides[0], layers);
	return { name: frame.name, notes: frame.speakerNotes, background: background ? frame.fill : snapshot.background ?? '#ffffff', layers, animations };
}

function powerPointRuns(shape: CanvasTextShape, scale: number, linkFor: (href?: string) => { url: string; } | { slideIndex: number; } | undefined) {
	let number = 0;
	return canvasTextSegments(shape).map(run => {
		const style = { ...shape, ...run.style };
		let text = shape.text.slice(run.start, run.end);
		if (style.listType === 'bullet' || style.listType === 'number') {
			const prefix = () => style.listType === 'bullet' ? '• ' : `${++number}. `;
			if (!run.start || shape.text[run.start - 1] === '\n') text = prefix() + text;
			text = text.replace(/\n(?=.)/gu, () => '\n' + prefix());
		} else number = 0;
		return { text, style: { ...powerPointText(style, scale), link: linkFor(style.textLink) } };
	});
}
