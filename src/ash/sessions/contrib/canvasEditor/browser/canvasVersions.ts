import { serializeCanvasDocument } from '../common/model/canvasDocument.js';
import type { CanvasWorkingCopy } from './canvasWorkingCopy.js';
import { versionConflict, type ArtifactVersionTarget } from '../../artifact/browser/artifactVersionHistory.js';

export function canvasVersions(document: CanvasWorkingCopy): ArtifactVersionTarget {
	return {
		resource: document.resource,
		lines: content => JSON.stringify(JSON.parse(content), undefined, 2).split('\n'),
		capture() {
			const expected = document.model.value;
			return {
				content: serializeCanvasDocument(expected),
				check() {
					if (document.isDisposed || document.hasExternalChange || document.isBusy || document.model.value !== expected) throw versionConflict();
				},
				async save() {
					if (!await document.flushAutoSave()) throw new Error(document.saveStatus);
				},
				restore: content => document.restoreVersion(content, expected),
			};
		},
	};
}
