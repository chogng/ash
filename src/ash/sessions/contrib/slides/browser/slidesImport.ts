import { office, readOfficePackage } from '../../../../base/browser/officePackage.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IAssetLibraryService, readAssetImage, type SavedFile } from '../../assets/browser/assetLibraryService.js';
import { openCanvasDocument } from '../../canvasEditor/browser/canvasOpener.js';
import { ICanvasWorkingCopyService } from '../../canvasEditor/browser/canvasWorkingCopyService.js';
import { hashCanvasMedia } from '../../canvasEditor/browser/rendering/canvasMedia.js';
import { videoPoster } from '../../canvasEditor/browser/rendering/canvasRaster.js';
import { presetMotion } from '../common/slideAnimation.js';
import { equationPreview } from './slideEquation.js';
import { child, color, descendant, drawGeometry, drawText, emuPerPixel, number, type SlideBounds } from './slideDrawing.js';
import type { CanvasAsset, CanvasMotionCue, CanvasShape, CanvasVideoSource } from '../../canvasEditor/common/model/canvasDocument.js';

type Package = Awaited<ReturnType<typeof readOfficePackage>>;
type Relationships = Package['rels'];
const invalid = (): never => { throw new TypeError('Invalid PowerPoint presentation'); };

function target(rels: Relationships, type: string, id?: string | null): string | undefined {
	const rel = id === undefined ? [...rels.values()].find(item => item.type === office + '/' + type) : rels.get(id ?? '');
	return rel && !rel.external && rel.type === office + '/' + type ? rel.target : undefined;
}

function paragraphs(body: Element): string {
	return Array.from(body.children).filter(p => p.localName === 'p').map(p =>
		Array.from(p.children).map(run => run.localName === 'br' ? '\n' : child(run, 't')?.textContent ?? '').join('')
	).join('\n');
}

/** A click advances a step. With-previous effects share that step, independently of the slide's z-order. */
function animations(slide: Element, unsupported: () => void) {
	const timing = child(slide, 'timing');
	const effects = new Map<string, { cue: CanvasMotionCue; duration: number; }>();
	let step = 0, index = 0;
	if (timing) for (const node of timing.getElementsByTagNameNS('*', 'cTn')) {
		const kind = node.getAttribute('presetClass');
		if (!kind) continue;
		const start = node.getAttribute('nodeType');
		const exit = kind === 'exit';
		const id = descendant(node, 'spTgt')?.getAttribute('spid');
		if (!id || !exit && kind !== 'entr') { unsupported(); continue; }
		if (start === 'clickEffect' || start === 'afterEffect') step++;
		const animation = descendant(node, 'animEffect');
		const filter = animation?.getAttribute('filter');
		if (filter && filter !== 'fade') unsupported();
		const effect = filter === 'wipe(down)' ? 'drop' : filter === 'wipe(up)' ? 'rise' : 'fade';
		const delay = Math.max(0, number(child(child(node, 'stCondLst'), 'cond'), 'delay'));
		const duration = Math.max(1, number(descendant(animation, 'cTn'), 'dur', animation ? 380 : 1));
		if (effects.has(id)) { unsupported(); continue; }
		effects.set(id, { cue: { step, index: index++, after: start === 'afterEffect', effect, delay, exit }, duration });
	}
	return (source: Element, shapes: CanvasShape[], first: number) => {
		const id = descendant(source, 'cNvPr')?.getAttribute('id');
		const animation = id && effects.get(id);
		if (!animation) return;
		const { cue, duration } = animation;
		for (let index = first; index < shapes.length; index++) {
			const shape = shapes[index];
			const motion = presetMotion(shape, cue.effect!, !!cue.exit, cue);
			shapes[index] = { ...shape, motion: { ...motion, duration } };
		}
	};
}

/** Only package-local relationships supply slide content. The library original is never rewritten. */
async function readPresentation(blob: Blob, signal: AbortSignal) {
	if (blob.size > 64 * 1024 * 1024) return invalid();
	const pkg = await readOfficePackage(new Uint8Array(await blob.arrayBuffer()), mainWindow.document, signal, invalid, { discardEmbeddings: true });
	const root = pkg.document.documentElement;
	const size = child(root, 'sldSz');
	const width = size ? number(size, 'cx') / emuPerPixel : 1280;
	const height = size ? number(size, 'cy') / emuPerPixel : 720;
	const ids = child(root, 'sldIdLst');
	if (root.localName !== 'presentation' || !ids?.children.length || width <= 0 || height <= 0) return invalid();
	const frames: CanvasShape[] = [];
	const assets = new Map<string, CanvasAsset>();
	const media = new Map<string, Uint8Array>();
	const seen = new Set<string>();
	let partial = false;

	async function picture(fill: Element, rels: Relationships, shape?: Element) {
		const path = target(rels, 'image', child(fill, 'blip')?.getAttributeNS(office, 'embed') ?? null);
		const video = descendant(shape, 'videoFile');
		const videoPath = video && target(rels, 'video', video.getAttributeNS(office, 'link'));
		const key = JSON.stringify([path, videoPath]);
		const cached = assets.get(key);
		if (cached) return cached;
		let bytes = path && pkg.files.get(path);
		let image = bytes ? await readAssetImage(new Blob([new Uint8Array(bytes)])).catch(() => undefined) : undefined;
		let source: CanvasVideoSource | undefined;
		if (video) {
			const clip = videoPath && pkg.files.get(videoPath);
			const mediaType = videoPath?.toLowerCase().endsWith('.webm') ? 'video/webm' : 'video/mp4';
			if (clip && /\.(mp4|webm)$/iu.test(videoPath!)) {
				if (!image) {
					const poster = await videoPoster(mainWindow.document, clip, mediaType, signal).catch(() => undefined);
					if (poster) {
						bytes = poster.poster;
						image = await readAssetImage(new Blob([new Uint8Array(bytes)]));
					}
				}
				const sha256 = await hashCanvasMedia(clip);
				source = { mediaType, sha256, path: 'assets/' + sha256 };
				media.set(sha256, clip);
			} else partial = true;
		}
		if (!image || !bytes) return undefined;
		const { mediaType, width, height } = image;
		const sha256 = await hashCanvasMedia(bytes);
		const id = generateUuid();
		const asset = {
			id, name: (videoPath ?? path)!.split('/').pop()!,
			versions: [{ id, mediaType, width, height, sha256, path: 'assets/' + sha256, ...(source && { video: source }) }],
		};
		media.set(sha256, bytes);
		assets.set(key, asset);
		return asset;
	}

	for (const ref of ids.children) {
		signal.throwIfAborted();
		const path = target(pkg.rels, 'slide', ref.getAttributeNS(office, 'id'));
		if (!path || seen.has(path)) return invalid();
		seen.add(path);
		const slide = pkg.parse(path, false).documentElement;
		const content = child(slide, 'cSld');
		const tree = child(content, 'spTree');
		if (slide.localName !== 'sld' || !tree) return invalid();
		const rels = pkg.relationships(path);
		const layoutPath = target(rels, 'slideLayout');
		const layout = layoutPath ? pkg.parse(layoutPath).documentElement : undefined;
		const layoutRels = layoutPath ? pkg.relationships(layoutPath) : undefined;
		const masterPath = layoutRels && target(layoutRels, 'slideMaster');
		const master = masterPath ? pkg.parse(masterPath).documentElement : undefined;
		const masterRels = masterPath ? pkg.relationships(masterPath) : undefined;
		const themePath = masterRels && target(masterRels, 'theme');
		const theme = themePath ? descendant(pkg.parse(themePath).documentElement, 'clrScheme') : undefined;
		const children: CanvasShape[] = [];
		const background = child(content, 'bg') ?? descendant(layout, 'bg') ?? descendant(master, 'bg');
		const fill = color(descendant(background, 'solidFill'), theme) ?? '#ffffff';
		const placeholders = layout ? Array.from(layout.getElementsByTagNameNS('*', 'sp')) : [];
		const animate = animations(slide, () => { partial = true; });
		if (child(slide, 'transition')) partial = true;

		async function appendPicture(source: Element, bounds: SlideBounds, relationships: Relationships, shape?: Element) {
			if (shape?.localName === 'graphicFrame') {
				const preview = target(relationships, 'image', child(source, 'blip')?.getAttributeNS(office, 'embed') ?? null);
				const bytes = preview?.toLowerCase().endsWith('.wmf') && pkg.files.get(preview);
				const equation = bytes && equationPreview(bytes, bounds);
				if (equation) { children.push(equation); return; }
			}
			const asset = await picture(source, relationships, shape);
			if (!asset) { partial = true; return; }
			const crop = child(source, 'srcRect');
			const x = number(crop, 'l') / 100000, y = number(crop, 't') / 100000;
			const w = 1 - x - number(crop, 'r') / 100000, h = 1 - y - number(crop, 'b') / 100000;
			const opacity = Math.min(1, Math.max(0, number(descendant(source, 'alphaModFix'), 'amt', 100000) / 100000));
			const left = Math.max(0, x), top = Math.max(0, y);
			const right = Math.min(1, x + w), bottom = Math.min(1, y + h);
			if (right <= left || bottom <= top) { partial = true; return; }
			// Negative crop values are padding outside the bitmap in DrawingML.
			children.push({
				...bounds, id: generateUuid(), kind: 'image', fill: '#ffffff', assetId: asset.id, assetVersionId: asset.id,
				x: bounds.x + bounds.width * (left - x) / w, y: bounds.y + bounds.height * (top - y) / h,
				width: bounds.width * (right - left) / w, height: bounds.height * (bottom - top) / h,
				...(opacity !== 1 && { opacity }), crop: { x: left, y: top, width: right - left, height: bottom - top },
			});
		}

		const backdrop = descendant(background, 'blipFill');
		if (backdrop) {
			const source = background?.ownerDocument === slide.ownerDocument ? rels : background?.ownerDocument === layout?.ownerDocument ? layoutRels : masterRels;
			if (source) await appendPicture(backdrop, { x: 0, y: 0, width, height, rotation: 0 }, source);
		}

		async function appendShapes(group: Element, relationships: Relationships, inheritedLayer: boolean,
			sx = 1 / emuPerPixel, sy = 1 / emuPerPixel, dx = 0, dy = 0): Promise<void> {
			for (const shape of group.children) {
				signal.throwIfAborted();
				if (['nvGrpSpPr', 'grpSpPr', 'extLst'].includes(shape.localName)) continue;
				const properties = child(shape, 'spPr') ?? child(shape, 'grpSpPr');
				const placeholder = descendant(shape, 'ph');
				if (inheritedLayer && placeholder) continue;
				const inherited = placeholder && placeholders.find(item => {
					const ph = descendant(item, 'ph');
					return ph && number(ph, 'idx') === number(placeholder, 'idx');
				});
				const transform = child(properties, 'xfrm') ?? child(shape, 'xfrm') ?? descendant(inherited, 'xfrm');
				const offset = child(transform, 'off'), extent = child(transform, 'ext');
				const title = /^(?:title|ctrTitle)$/u.test(placeholder?.getAttribute('type') ?? '');
				const bounds = {
					x: offset ? dx + number(offset, 'x') * sx : width * .06,
					y: offset ? dy + number(offset, 'y') * sy : height * (title ? .06 : .27),
					width: extent ? Math.max(1, number(extent, 'cx') * sx) : width * .88,
					height: extent ? Math.max(1, number(extent, 'cy') * sy) : height * (title ? .18 : .65),
					rotation: number(transform, 'rot') / 60000,
				};
				const start = children.length;
				if (shape.localName === 'grpSp') {
					const origin = child(transform, 'chOff'), scale = child(transform, 'chExt');
					const cx = number(scale, 'cx'), cy = number(scale, 'cy');
					const u = cx > 0 ? bounds.width / cx : sx, v = cy > 0 ? bounds.height / cy : sy;
					await appendShapes(shape, relationships, inheritedLayer, u, v, bounds.x - number(origin, 'x') * u, bounds.y - number(origin, 'y') * v);
				} else {
					const geometry = drawGeometry(shape, properties, bounds, theme);
					if (geometry) children.push(geometry);
					const image = child(shape, 'blipFill') ?? child(properties, 'blipFill') ?? descendant(descendant(shape, 'pic'), 'blipFill');
					if (image) await appendPicture(image, bounds, relationships, shape);
					const body = child(shape, 'txBody');
					if (body) {
						const style = child(child(master, 'txStyles'), title ? 'titleStyle' : placeholder ? 'bodyStyle' : 'otherStyle');
						const text = drawText(body, inherited, style, bounds, title, theme);
						if (text) children.push(text);
					}
					if (shape.localName === 'graphicFrame' || children.length === start && !placeholder) partial = true;
				}
				if (!inheritedLayer) animate(shape, children, start);
			}
		}
		const masterTree = child(child(master, 'cSld'), 'spTree');
		const layoutTree = child(child(layout, 'cSld'), 'spTree');
		if (slide.getAttribute('showMasterSp') !== '0') {
			if (masterTree && masterRels && layout?.getAttribute('showMasterSp') !== '0') await appendShapes(masterTree, masterRels, true);
			if (layoutTree && layoutRels) await appendShapes(layoutTree, layoutRels, true);
		}
		await appendShapes(tree, rels, false);
		const notesPath = target(rels, 'notesSlide');
		const notes = notesPath && Array.from(pkg.parse(notesPath, false).getElementsByTagNameNS('*', 'sp'))
			.find(shape => descendant(shape, 'ph')?.getAttribute('type') === 'body');
		const body = notes && child(notes, 'txBody');
		frames.push({
			id: generateUuid(), kind: 'frame', x: frames.length * (width + 40), y: 0, width, height, rotation: 0, clip: true,
			fill, children, ...(body && { speakerNotes: paragraphs(body) }),
		});
	}
	if (partial && frames.every(frame => frame.kind === 'frame' && !frame.children.length)) return invalid();
	return { frames, assets: [...assets.values()], media, partial };
}

export async function openPresentation(services: IInstantiationService, file: SavedFile, signal: AbortSignal): Promise<void> {
	const copies = services.get(ICanvasWorkingCopyService);
	// The asset UUID survives renames and keeps identically named imports independent.
	let copy = await copies.resolveArtifactDocument(file.id);
	signal.throwIfAborted();
	if (!copy) {
		const deck = await readPresentation(file.blob, signal);
		const original = await services.get(IAssetLibraryService).getAsset(file.id);
		signal.throwIfAborted();
		if (original?.kind !== 'file') return;
		const title = original.title.replace(/\.pptx$/iu, '').replace(/[\r\n\u0000]/gu, ' ').trim();
		copy = copies.createArtifactDocument('slides', deck.frames, title || undefined, deck.assets, deck.media, file.id);
		if (!await copy.flushAutoSave()) {
			await copies.deleteArtifactDocument(copy);
			throw new Error(copy.saveStatus);
		}
		if (deck.partial && !signal.aborted) services.get(INotificationService).warn(localize('sessions.artifacts.slides.partialImport', 'Some objects or effects may look different or be missing. The original PowerPoint file is in Assets.'));
	}
	if (copy.artifactKind !== 'slides') return invalid();
	if (!signal.aborted && !copy.isDisposed) await services.invokeFunction(openCanvasDocument, copy);
}
