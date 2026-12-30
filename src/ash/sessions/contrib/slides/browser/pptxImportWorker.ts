import { PptxHandler } from 'pptx-viewer-core';

/** Keep the OOXML parser and the full package model off the editor thread. */
export class PptxImportWorker {
	async $parse(archive: ArrayBuffer) {
		const { width, height, slides } = await new PptxHandler().load(archive, { eagerDecodeImages: false });
		return {
			width, height,
			slides: slides.map(({ id, elements, backgroundColor, backgroundImagePath, backgroundImageProperties, backgroundGradientFill, notes, nativeAnimations, transition }) => ({
				id, elements, backgroundColor, backgroundImagePath, backgroundImageProperties, backgroundGradientFill, notes, nativeAnimations, transition,
			})),
		};
	}
}
