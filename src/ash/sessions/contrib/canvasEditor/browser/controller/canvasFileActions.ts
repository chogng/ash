import type { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { localize } from '../../../../../nls.js';
import { withArtifactSource } from '../../../artifact/browser/artifactSource.js';
import { type ArtifactExportFormat, type ArtifactExportSource, exportArtifact } from '../../../artifact/browser/artifactExport.js';
import type { CanvasEditorWidget } from '../widget/canvasEditorWidget.js';
import type { ArtifactCardOutput } from '../../../artifact/browser/artifactCatalog.js';
import { canvasDocumentResource } from '../../common/canvasKinds.js';
import { canvasHtmlPreview } from '../rendering/canvasPreview.js';
import { getCanvasDocumentOptions } from '../canvasDocumentOptions.js';
import type { CanvasWorkingCopy } from '../canvasWorkingCopy.js';

export function canvasCardOutput(services: IInstantiationService, document: CanvasWorkingCopy, active: () => boolean = () => true): ArtifactCardOutput {
	const id = document.model.value.documentId;
	const isCurrent = () => active() && !document.isDisposed && document.model.value.documentId === id;
	return {
		export: () => exportArtifact(services, canvasExportSource(document, { isCurrent })),
		get snapshot() {
			const preview = canvasHtmlPreview(document);
			return preview && {
				...preview, resource: canvasDocumentResource(document.resource, id),
				get title() { return document.name; },
				isCurrent: () => isCurrent() && !document.isBusy,
			};
		},
	};
}

/** A card can outlive a document replacement in the same workspace. */
export function canvasExportSource(document: CanvasWorkingCopy, options?: { editor?: CanvasEditorWidget; isCurrent?(): boolean; }): ArtifactExportSource {
	const id = document.model.value.documentId;
	const editor = options?.editor;
	const formats = getCanvasDocumentOptions(document.kind)?.provideExports(document, editor) ?? [canvasSvgExport(document)];
	return {
		title: document.name,
		formats: withArtifactSource(formats, {
			kind: document.kind,
			get enabled() { return !document.isFileBusy; },
			save: title => document.exportSource(title),
		}),
		isCurrent: () => !document.isDisposed && document.model.value.documentId === id
			&& (!editor || editor.canRun(undefined) && document.model.value.shapes.length > 0)
			&& options?.isCurrent?.() !== false,
	};
}

export function canvasSvgExport(document: CanvasWorkingCopy): ArtifactExportFormat {
	return {
		id: 'sessions.artifacts.canvas.exportSvg', label: localize('sessions.design.export', 'Export SVG'),
		property: { value: 'svg', label: 'SVG' },
		get enabled() { return !document.isDisposed && !document.isBusy; },
		run: () => document.exportImage('svg'),
	};
}
