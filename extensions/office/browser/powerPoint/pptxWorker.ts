import { captureNativeAnimationTemplate, convertPptToPptx, isLegacyPpt, parseOle2, PptxAnimationWriteService, PptxHandlerRuntime, Presentation, visitXmlObjects, type PptxElementAnimation, type XmlObject } from 'pptx-viewer-core';
import { Lazy } from '../../../../sdk/builtin-editor/worker.js';
import type { PptxAnimation, PptxCurves, PptxPage, PptxPresentation } from '../../common/powerPoint.js';
import { emuPerPixel, readSlide } from './drawing.js';

export interface PptxHost {
	$readXml(path: string): Promise<string>;
}

const timeUnits = 100000;

function textStyle<T extends { letterSpacing?: number; }>({ letterSpacing, ...style }: T) {
	return { ...style, characterSpacing: letterSpacing === undefined ? undefined : letterSpacing * 75 };
}

// PowerPoint distributes path time by length. The input supplies explicit times after easing.
function motionSamples(effect: PptxAnimation, curves: PptxCurves) {
	const { easing, motion } = effect;
	if (!motion || motion.length < 2) return undefined;
	const curve = easing && easing !== 'linear' ? curves.find(([key]) => key === easing)?.[1] : undefined;
	if (!curve && motion.length === 2 && !effect.additiveMotion) return undefined;
	const times = new Map(curve?.map(({ offset, progress }) => [Math.round(offset * timeUnits), progress]));
	let i = 1;
	for (const { offset } of motion) {
		let time = offset;
		if (curve) {
			while (curve[i].progress < offset) i++;
			const a = curve[i - 1], b = curve[i];
			time = a.offset + (b.offset - a.offset) * (offset - a.progress) / (b.progress - a.progress);
		}
		times.set(Math.round(time * timeUnits), offset);
	}
	let segment = 1;
	return [...times].sort(([a], [b]) => a - b).map(([tm, progress]) => {
		while (motion[segment].offset < progress) segment++;
		const a = motion[segment - 1], b = motion[segment];
		const t = (progress - a.offset) / (b.offset - a.offset);
		return { offset: tm / timeUnits, values: [a.x * (1 - t) + b.x * t, a.y * (1 - t) + b.y * t] };
	});
}

function applySlideTiming(timing: XmlObject, effects: readonly PptxAnimation[], curves: PptxCurves, width: number, height: number) {
	let nextId = 0, effectIndex = 0;
	visitXmlObjects(timing, (node, tag) => {
		if (tag === 'p:cTn') nextId = Math.max(nextId, Number(node['@_id']));
	});
	visitXmlObjects(timing, node => {
		// Each SDK effect has its own parallel wrapper. PowerPoint starts these relative to the click,
		// even for afterEffect. Keep the cue delay on the child and set the step origin on the wrapper.
		const children = node['p:childTnLst'] as XmlObject | undefined;
		const wrapper = children?.['p:par'] as XmlObject | undefined;
		const child = wrapper?.['p:cTn'] as XmlObject | undefined;
		if (!child?.['@_presetClass']) return;
		const effect = effects[effectIndex++];
		const conditions = node['p:stCondLst'] as XmlObject | undefined;
		const condition = conditions?.['p:cond'] as XmlObject | undefined;
		if (condition && effect?.groupDelay !== undefined) condition['@_delay'] = String(effect.groupDelay);
		const tracksNode = child['p:childTnLst'] as XmlObject | undefined;
		if (!tracksNode || !effect) return;
		const motion = tracksNode['p:animMotion'] as XmlObject | undefined;
		const spin = tracksNode['p:animRot'] as XmlObject | undefined;
		const zoom = tracksNode['p:anim'] as XmlObject[] | undefined;
		const points = effect.transform?.points ?? (motion && effect.motion ? motionSamples(effect, curves) : undefined);
		if (!points || !(motion || spin || zoom?.[0])) return;
		// A second position track must add its displacement to the ancestor's current position.
		const additive = effect.additiveMotion;
		const tracks: XmlObject[] = [];
		const properties = spin ? ['ppt_x', 'ppt_y', 'r'] : zoom ? ['ppt_x', 'ppt_y', 'ppt_w', 'ppt_h'] : ['ppt_x', 'ppt_y'];
		const behavior = (motion ?? spin ?? zoom![0])['p:cBhvr'] as XmlObject;
		for (const [axis, property] of properties.entries()) {
			if (axis < 2 && !points.some(point => Math.abs(point.values[axis]) > 1e-12)) continue;
			const value = (n: number) => axis < 2 ? (additive ? '0' : '#' + property) + (n >= 0 ? '+' : '-') + Math.abs(n / (axis ? height : width)).toFixed(9)
				: spin ? n.toFixed(6) : n.toFixed(9) + '*#' + property;
			tracks.push({
				'@_calcmode': 'lin', '@_valueType': 'num',
				'p:cBhvr': { ...behavior, '@_additive': axis < 2 && additive ? 'sum' : 'base', 'p:cTn': { ...behavior['p:cTn'] as XmlObject, '@_id': String(++nextId) }, 'p:attrNameLst': { 'p:attrName': property } },
				'p:tavLst': {
					'p:tav': points.map(({ offset, values }) => ({
						'@_tm': String(Math.round(offset * timeUnits)), 'p:val': { 'p:strVal': { '@_val': value(values[axis]) } },
					}))
				},
			});
		}
		if (!tracks.length) return;
		delete tracksNode['p:animMotion'];
		delete tracksNode['p:animRot'];
		if (effect.transform?.cover) delete tracksNode['p:animEffect'];
		tracksNode['p:anim'] = tracks;
	});
}

/** Keep PowerPoint's native timing and visibility nodes but match the requested endpoints and simultaneous fade. */
function animationTemplate(effect: PptxElementAnimation, travel?: number) {
	const preset = effect.entrance ?? effect.exit;
	if (!travel && preset !== 'zoomIn' && preset !== 'zoomOut') return undefined;
	const capture = (input: Partial<PptxElementAnimation>) => {
		const timing = new PptxAnimationWriteService().buildTimingXml([{ ...input, durationMs: effect.durationMs, elementId: '2' }], undefined);
		// One isolated effect is allocated first by the SDK.
		return timing && captureNativeAnimationTemplate(timing, 1);
	};
	const template = capture(effect);
	const fade = capture(effect.exit ? { exit: 'fadeOut' } : { entrance: 'fadeIn' });
	if (!template || !fade) return undefined;
	const tracks = template.children['p:anim'];
	if (!Array.isArray(tracks)) return undefined;
	type Track = { 'p:cBhvr': { 'p:attrNameLst': { 'p:attrName': string; }; }; 'p:tavLst': { 'p:tav': { 'p:val': { 'p:strVal': { '@_val': string; }; }; }[]; }; };
	for (const track of tracks as Track[]) {
		const property = track['p:cBhvr']?.['p:attrNameLst']?.['p:attrName'];
		const endpoint = track['p:tavLst']?.['p:tav']?.[effect.exit ? 1 : 0]?.['p:val']?.['p:strVal'];
		if (!property || !endpoint) return undefined;
		if (!travel) endpoint['@_val'] = '0.8*#' + property;
		else if (property === (effect.direction === 'fromLeft' || effect.direction === 'fromRight' ? 'ppt_x' : 'ppt_y')) {
			endpoint['@_val'] = '#' + property + (travel > 0 ? '+' : '') + travel;
		}
	}
	template.children['p:animEffect'] = fade.children['p:animEffect'];
	return template;
}

/** One read-only runtime per import. The host owns ZIP validation, decompression and media. */
class PresentationReader extends PptxHandlerRuntime {
	constructor(private readonly paths: readonly string[], private readonly host: PptxHost) {
		super();
	}

	read(indices?: readonly number[]) {
		// The runtime requires a binary argument, but our session is initialized from the host directory.
		return super.load(new ArrayBuffer(0), { slideIndices: indices });
	}

	protected override async initializeLoadSession(): Promise<void> {
		// JSZip resolves promise inputs immediately. Give the parser the directory first,
		// then materialize a normal JSZip entry on its first request for content.
		for (const path of this.paths) {
			const entry = this.zip.file(path, '', { createFolders: false }).files[path];
			const part = new Lazy(async () => {
				const text = await this.host.$readXml(path);
				return this.zip.file(path, text, { createFolders: false }).files[path];
			});
			entry.async = async (type, update) => (await part.value).async(type, update);
		}
	}
}

/** Keep the OOXML parser and the full package model off the editor thread. */
export class PptxWorker {
	constructor(private readonly host: PptxHost) { }

	// Pass the sampled table once per export so worker startup never waits for WASM.
	async $export(curves: PptxCurves, title: string, width: number, height: number, pages: readonly PptxPage[]): Promise<ArrayBuffer> {
		const deck = await Presentation.create({ title, width: Math.round(width * emuPerPixel), height: Math.round(height * emuPerPixel) });
		try {
			for (const page of pages) {
				const slide = deck.addSlide('Blank');
				slide.setBackground({ type: 'solid', color: page.background });
				if (page.name) slide.setName(page.name);
				if (page.notes) slide.setNotes(page.notes);
				for (const layer of page.layers) {
					switch (layer.kind) {
						case 'text': {
							const text = typeof layer.text === 'string' ? layer.text : layer.text.map(run => ({ text: run.text, style: textStyle(run.style) }));
							slide.addText(text, { ...textStyle(layer.box), insets: { left: 0, top: 0, right: 0, bottom: 0 }, autoFit: 'none' });
							break;
						}
						case 'shape': slide.addShape(layer.shape, { ...layer.box, stroke: { width: 0 } }); break;
						case 'image': {
							const { crop, ...box } = layer.box;
							slide.addImage(layer.source, crop ? {
								...box, cropLeft: crop.x, cropTop: crop.y, cropRight: 1 - crop.x - crop.width, cropBottom: 1 - crop.y - crop.height,
							} : box);
							break;
						}
						case 'path': slide.addFreeform(layer.path, layer.box); break;
					}
				}
				// The builder's addAnimation always sets entrance, even for exit presets.
				// Let the SDK write the complete timeline against the generated element IDs.
				if (page.animations.length) {
					const model = slide.build();
					const customTiming = page.animations.some(a => a.transform || a.groupDelay || a.additiveMotion || a.motion && (a.motion.length > 2 || a.easing && a.easing !== 'linear'));
					if (customTiming) model.elements.forEach((element, i) => element.shapeId = String(i + 2));
					const animations = page.animations.map(({ layer, travel, easing, motion, groupDelay, additiveMotion, transform, ...effect }, order) => {
						const motionPath = motion?.map(({ x, y }, i) => (i ? 'L ' : 'M ') + x / width + ' ' + y / height).join(' ');
						const animation: PptxElementAnimation = {
							...effect, order, elementId: customTiming ? model.elements[layer].shapeId! : model.elements[layer].id,
							motionPath: motionPath && motionPath + ' E',
							timingCurve: transform || motion && (motion.length > 2 || easing) ? 'linear' : easing === 'ease-in-out' ? 'ease' : easing,
						};
						const horizontal = effect.direction === 'fromLeft' || effect.direction === 'fromRight';
						return { ...animation, nativePaintTemplate: animationTemplate(animation, travel && travel / (horizontal ? width : height)) };
					});
					if (customTiming) {
						model.rawTiming = new PptxAnimationWriteService().buildTimingXml(animations, undefined);
						if (model.rawTiming) applySlideTiming(model.rawTiming, page.animations, curves, width, height);
					} else model.animations = animations;
				}
			}
			return (await deck.save()).slice().buffer;
		} finally {
			deck.dispose();
		}
	}

	async $convertLegacy(bytes: ArrayBuffer): Promise<ArrayBuffer> {
		const compound = parseOle2(bytes);
		if (!isLegacyPpt(compound)) throw new TypeError('Invalid PowerPoint presentation');
		return convertPptToPptx(compound);
	}

	async $parse(paths: readonly string[], indices?: readonly number[]): Promise<PptxPresentation> {
		const { width, height, slides } = await new PresentationReader(paths, this.host).read(indices);
		return { width, height, slides: slides.map(slide => readSlide(slide, { width, height })) };
	}
}
