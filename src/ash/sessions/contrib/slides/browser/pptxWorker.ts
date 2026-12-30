import { captureNativeAnimationTemplate, convertPptToPptx, isLegacyPpt, parseOle2, PptxAnimationWriteService, PptxHandlerRuntime, Presentation, type PptxElementAnimation } from 'pptx-viewer-core';
import { Lazy } from '../../../../base/common/lazy.js';

export interface PptxHost {
	$readXml(path: string): Promise<string>;
}

type Slide = ReturnType<Presentation['addSlide']>;
export type PptxLayer = {
	[K in 'addText' | 'addImage' | 'addShape' | 'addFreeform']: { kind: K; args: Parameters<Slide[K]>; }
}['addText' | 'addImage' | 'addShape' | 'addFreeform'];

export type PptxAnimation = Omit<PptxElementAnimation, 'elementId'> & { readonly layer: number; readonly travel?: number; };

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

	async $export(title: string, width: number, height: number, pages: readonly PptxPage[]): Promise<ArrayBuffer> {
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
					model.animations = page.animations.map(({ layer, travel, ...effect }, order) => {
						const animation = { ...effect, order, elementId: model.elements[layer].id };
						return { ...animation, nativePaintTemplate: animationTemplate(animation, travel) };
					});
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
