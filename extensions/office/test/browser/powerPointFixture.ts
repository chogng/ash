import assert from 'node:assert/strict';
import { PptxHandler } from 'pptx-viewer-core';
import { office } from '../../browser/officePackage.js';
import { PptxWorker } from '../../browser/powerPoint/pptxWorker.js';
import { readSlide } from '../../browser/powerPoint/drawing.js';

export function drawing(xml: string) {
	const files = drawingParts(xml);
	return new PptxWorker({ $readXml: async path => files[path] }).$parse(Object.keys(files));
}

export function encodePresentation(...args: Parameters<PptxWorker['$export']>) {
	const worker = new PptxWorker({ $readXml: async () => assert.fail('Export should not read a source deck') });
	return worker.$export(...args);
}

/** Check the written file independently of which effects the Ash reader supports. */
export async function inspectPowerPoint(bytes: ArrayBuffer) {
	const { width, height, slides } = await new PptxHandler().load(bytes);
	return {
		width, height,
		slides: slides.map(slide => ({
			decoded: readSlide(slide, { width, height }),
			notes: slide.notes,
			elements: slide.elements.map(item => ({
				id: item.id, type: item.type, width: item.width, height: item.height,
				text: item.type === 'text' ? item.text : undefined,
				imagePath: item.type === 'picture' ? item.imagePath : undefined,
				shapeType: item.type === 'shape' ? item.shapeType : undefined,
			})),
			effects: (slide.nativeAnimations ?? []).map(effect => ({
				targetId: effect.targetId, presetClass: effect.presetClass, presetId: effect.presetId, startMode: effect.startMode,
				durationMs: effect.durationMs, delayMs: effect.delayMs, groupDelay: effect.parGroupDelayMs, filter: effect.effectFilter?.raw,
				tracks: (effect.attributeAnimations ?? []).map(track => ({
					attrName: track.attrName, keyframes: (track.keyframes ?? []).map(({ tm, value }) => ({ tm, value })),
				})),
			})),
		})),
	};
}

export async function legacyPowerPoint(bytes: ArrayBuffer) {
	const handler = new PptxHandler();
	const { slides } = await handler.load(bytes);
	return handler.save(slides, { outputFormat: 'ppt' });
}

export function drawingParts(xml: string): Record<string, string> {
	return {
		'_rels/.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="id1" Type="${office}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
		'ppt/presentation.xml': `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="${office}"><p:sldIdLst><p:sldId id="256" r:id="s1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
		'ppt/_rels/presentation.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="s1" Type="${office}/slide" Target="slides/slide1.xml"/></Relationships>`,
		'ppt/slides/slide1.xml': `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>${xml}</p:spTree></p:cSld></p:sld>`,
	};
}
