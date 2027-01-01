import type { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { canvasSvgExport } from '../export/canvasImageFormats.js';
import { withArtifactSource } from '../../../artifact/browser/artifactSource.js';
import { type ArtifactExportSource, exportArtifact } from '../../../artifact/browser/artifactExport.js';
import { versionConflict, type ArtifactVersionTarget } from '../../../artifact/browser/artifactVersionHistory.js';
import type { CanvasEditorWidget } from '../widget/canvasEditorWidget.js';
import type { ArtifactCardOutput } from '../../../artifact/browser/artifactCatalog.js';
import { canvasDocumentResource } from '../../../canvas/common/canvasKinds.js';
import { canvasHtmlPreview } from '../export/canvasPreview.js';
import { getCanvasDocumentOptions } from '../canvasDocumentOptions.js';
import type { CanvasWorkingCopy } from '../workingCopy/canvasWorkingCopy.js';

export function canvasVersions(document: CanvasWorkingCopy): ArtifactVersionTarget {
	return {
		resource: document.resource,
		lines: content => JSON.stringify(JSON.parse(content), undefined, 2).split('\n'),
		capture() {
			const expected = document.model.version;
			const canWrite = document.captureWriteCheck(true);
			return {
				content: document.model.serialized,
				check() {
					if (!canWrite(expected)) throw versionConflict();
				},
				async save() {
					if (!await document.flushAutoSave()) throw new Error(document.saveStatus);
				},
				restore: content => document.restoreVersion(content, expected),
			};
		},
	};
}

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
