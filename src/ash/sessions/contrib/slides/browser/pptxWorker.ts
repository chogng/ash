import { captureNativeAnimationTemplate, convertPptToPptx, isLegacyPpt, parseOle2, PptxAnimationWriteService, PptxHandlerRuntime, Presentation, visitXmlObjects, type PptxElementAnimation, type XmlObject } from 'pptx-viewer-core';
import type { SlideCurveTable } from './slideCurves.js';
import type { CanvasMotionCue } from '../../canvasEditor/common/model/canvasDocument.js';
import { Lazy } from '../../../../base/common/lazy.js';

export interface PptxHost {
	$readXml(path: string): Promise<string>;
}

type Slide = ReturnType<Presentation['addSlide']>;
export type PptxLayer = {
	[K in 'addText' | 'addImage' | 'addShape' | 'addFreeform']: { kind: K; args: Parameters<Slide[K]>; }
}['addText' | 'addImage' | 'addShape' | 'addFreeform'];

export type PptxAnimation = Omit<PptxElementAnimation, 'elementId'> & { readonly layer: number; readonly transform?: { points: { tm: number; values: number[]; }[]; cover?: boolean; }; readonly travel?: number; readonly groupDelay?: number; readonly additiveMotion?: boolean; readonly offsets?: readonly number[]; readonly easing?: CanvasMotionCue['easing']; };

// PowerPoint's acceleration percentages collapse ease and ease-in-out into the same motion.
function motionSamples(effect: PptxAnimation, curves: SlideCurveTable) {
	const parts = effect.motionPath!.split(' ');
	const { easing, offsets = [0, 1] } = effect;
	const curve = easing && easing !== 'linear' ? curves.find(([key]) => key === easing)?.[1] : undefined;
	if (!curve && !effect.offsets && !effect.additiveMotion || parts.length !== offsets.length * 3 + 1) return undefined;
	const times = new Map(curve?.map(({ tm, progress }) => [tm, progress]));
	// PowerPoint distributes path time by length. Slides interpolates between explicit offsets after easing.
	let i = 1;
	for (const offset of offsets) {
		let time = offset * 100000;
		if (curve) {
			while (curve[i].progress < offset) i++;
			const a = curve[i - 1], b = curve[i];
			time = a.tm + (b.tm - a.tm) * (offset - a.progress) / (b.progress - a.progress);
		}
		times.set(Math.round(time), offset);
	}
	let segment = 1;
	return [...times].sort(([a], [b]) => a - b).map(([tm, progress]) => {
		while (offsets[segment] < progress) segment++;
		const t = (progress - offsets[segment - 1]) / (offsets[segment] - offsets[segment - 1]);
		const values = [1, 2].map(axis => {
			const end = segment * 3 + axis;
			return Number(parts[end - 3]) * (1 - t) + Number(parts[end]) * t;
		});
		return { tm, values };
	});
}

function applySlideTiming(timing: XmlObject, effects: readonly PptxAnimation[], curves: SlideCurveTable) {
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
		const points = effect.transform?.points ?? (motion && effect.motionPath ? motionSamples(effect, curves) : undefined);
		if (!points || !(motion || spin || zoom?.[0])) return;
		// A second position track must add its displacement to the ancestor's current position.
		const additive = effect.additiveMotion;
		const tracks: XmlObject[] = [];
		const properties = spin ? ['ppt_x', 'ppt_y', 'r'] : zoom ? ['ppt_x', 'ppt_y', 'ppt_w', 'ppt_h'] : ['ppt_x', 'ppt_y'];
		const behavior = (motion ?? spin ?? zoom![0])['p:cBhvr'] as XmlObject;
		for (const [axis, property] of properties.entries()) {
			if (axis < 2 && !points.some(point => Math.abs(point.values[axis]) > 1e-12)) continue;
			const value = (n: number) => axis < 2 ? (additive ? '0' : '#' + property) + (n >= 0 ? '+' : '-') + Math.abs(n).toFixed(9)
				: spin ? n.toFixed(6) : n.toFixed(9) + '*#' + property;
			tracks.push({
				'@_calcmode': 'lin', '@_valueType': 'num',
				'p:cBhvr': { ...behavior, '@_additive': axis < 2 && additive ? 'sum' : 'base', 'p:cTn': { ...behavior['p:cTn'] as XmlObject, '@_id': String(++nextId) }, 'p:attrNameLst': { 'p:attrName': property } },
				'p:tavLst': {
					'p:tav': points.map(({ tm, values }) => ({
						'@_tm': String(tm), 'p:val': { 'p:strVal': { '@_val': value(values[axis]) } },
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

/** Keep PowerPoint's native timing and visibility nodes but match the canvas endpoints and simultaneous fade. */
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

export interface PptxPage {
	readonly name?: string;
	readonly notes?: string;
	readonly background: string;
	readonly layers: PptxLayer[];
	readonly animations: PptxAnimation[];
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
	async $export(curves: SlideCurveTable, title: string, width: number, height: number, pages: readonly PptxPage[]): Promise<ArrayBuffer> {
		const deck = await Presentation.create({ title, width, height });
		try {
			for (const page of pages) {
				const slide = deck.addSlide('Blank');
				slide.setBackground({ type: 'solid', color: page.background });
				if (page.name) slide.setName(page.name);
				if (page.notes) slide.setNotes(page.notes);
				for (const layer of page.layers) {
					switch (layer.kind) {
						case 'addText': slide.addText(...layer.args); break;
						case 'addShape': slide.addShape(...layer.args); break;
						case 'addImage': slide.addImage(...layer.args); break;
						case 'addFreeform': slide.addFreeform(...layer.args); break;
					}
				}
				// The builder's addAnimation always sets entrance, even for exit presets.
				// Let the SDK write the complete timeline against the generated element IDs.
				if (page.animations.length) {
					const model = slide.build();
					const customTiming = page.animations.some(a => a.transform || a.groupDelay || a.additiveMotion || a.motionPath && (a.offsets || a.easing && a.easing !== 'linear'));
					if (customTiming) model.elements.forEach((element, i) => element.shapeId = String(i + 2));
					const animations = page.animations.map(({ layer, travel, easing, offsets, groupDelay, additiveMotion, transform, ...effect }, order) => {
						const animation = { ...effect, order, elementId: customTiming ? model.elements[layer].shapeId! : model.elements[layer].id };
						if (effect.motionPath && (offsets || easing)) animation.timingCurve = 'linear';
						return { ...animation, nativePaintTemplate: animationTemplate(animation, travel) };
					});
					if (customTiming) {
						model.rawTiming = new PptxAnimationWriteService().buildTimingXml(animations, undefined);
						if (model.rawTiming) applySlideTiming(model.rawTiming, page.animations, curves);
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

	async $parse(paths: readonly string[], indices?: readonly number[]) {
		const { width, height, slides } = await new PresentationReader(paths, this.host).read(indices);
		return {
			width, height,
			slides: slides.map(({ id, elements, backgroundColor, backgroundImagePath, backgroundImageProperties, backgroundGradientFill, notes, nativeAnimations, transition }) => ({
				id, elements, backgroundColor, backgroundImagePath, backgroundImageProperties, backgroundGradientFill, notes, nativeAnimations, transition,
			})),
		};
	}
}
