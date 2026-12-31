import { mainWindow } from '../../../../../base/browser/window.js';
import { localize } from '../../../../../nls.js';
import type { ArtifactExportFormat } from '../../../artifact/browser/artifactExport.js';
import { ensureCanvasVectorGeometry } from '../rendering/canvasVectorGeometry.js';
import { renderCanvasSnapshot } from './canvasBitmapExport.js';
import type { CanvasExportTarget } from './canvasExport.js';
import { exportCanvasSvg } from './canvasSvgExport.js';

function imageFormat(target: CanvasExportTarget, extension: 'png' | 'svg', id: string, label: string): ArtifactExportFormat {
	return {
		id, label, property: { value: extension, label: extension.toUpperCase() },
		get enabled() { return !target.isDisposed && !target.isBusy; },
		run: () => target.exportDocument({
			title: label, filename: `${target.mode}.${extension}`, extension,
			async render(document, signal) {
				const images = target.getEmbeddedImageSources(document);
				if (extension === 'png') return (await renderCanvasSnapshot(mainWindow.document, document, images, { margin: 16, signal })).bytes;
				await ensureCanvasVectorGeometry(document.shapes);
				signal.throwIfAborted();
				return exportCanvasSvg(document, images);
			},
		}),
	};
}

export function canvasSvgExport(target: CanvasExportTarget): ArtifactExportFormat {
	return imageFormat(target, 'svg', 'sessions.artifacts.canvas.exportSvg', localize('sessions.design.export', 'Export SVG'));
}

export function canvasPngExport(target: CanvasExportTarget): ArtifactExportFormat {
	return imageFormat(target, 'png', `sessions.artifacts.${target.kind}.exportPng`, localize('sessions.design.exportPng', 'Export PNG'));
}
