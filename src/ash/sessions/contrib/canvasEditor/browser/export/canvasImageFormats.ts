import { mainWindow } from '../../../../../base/browser/window.js';
import { localize } from '../../../../../nls.js';
import type { ArtifactExportFormat } from '../../../artifact/browser/artifactExport.js';
import { ensureCanvasVectorGeometry } from '../../../canvas/browser/rendering/canvasVectorGeometry.js';
import { generateCanvasSnapshot } from '../../../canvas/browser/export/canvasBitmapExport.js';
import type { CanvasExportTarget } from './canvasExport.js';
import { exportCanvasSvg } from '../../../canvas/browser/export/canvasSvgExport.js';

function imageFormat(target: CanvasExportTarget, extension: 'png' | 'svg', id: string, label: string): ArtifactExportFormat {
	return {
		id, label, property: { value: extension, label: extension.toUpperCase() },
		get enabled() { return !target.isDisposed && !target.isBusy; },
		run: () => {
			const output = { title: label, filename: `${target.mode}.${extension}`, extension };
			return target.exportDocument(extension === 'png' ? {
				...output,
				async generate(signal, report, _services, document) {
					const snapshot = await generateCanvasSnapshot(mainWindow.document, document, () => target.getEmbeddedImageSources(document), {
						margin: 16, native: target, signal, report,
					});
					return snapshot.data;
				},
			} : {
				...output,
				async render(document, signal) {
					const images = target.getEmbeddedImageSources(document);
					await ensureCanvasVectorGeometry(document.shapes);
					signal.throwIfAborted();
					return exportCanvasSvg(document, images);
				},
			});
		},
	};
}

export function canvasSvgExport(target: CanvasExportTarget): ArtifactExportFormat {
	return imageFormat(target, 'svg', 'sessions.artifacts.canvas.exportSvg', localize('sessions.design.export', 'Export SVG'));
}

export function canvasPngExport(target: CanvasExportTarget): ArtifactExportFormat {
	return imageFormat(target, 'png', `sessions.artifacts.${target.kind}.exportPng`, localize('sessions.design.exportPng', 'Export PNG'));
}
