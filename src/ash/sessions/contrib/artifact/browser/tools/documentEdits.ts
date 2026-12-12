import { Range } from '../../../../../editor/common/core/range.js';
import type { IIdentifiedSingleEditOperation, ITextModel } from '../../../../../editor/common/model.js';
import { localize } from '../../../../../nls.js';
import type { ArtifactDocumentEdit } from '../../../../services/appTools/common/artifactTools.js';

/** Resolve every edit against the same snapshot before touching the undoable text model. */
export function documentEditRanges(source: string, edits: readonly ArtifactDocumentEdit[]) {
	const ranges = edits.map(edit => {
		if (edit.type === 'append') return { start: source.length, end: source.length, text: edit.text };
		const start = source.indexOf(edit.old);
		if (!edit.old || start < 0 || source.indexOf(edit.old, start + 1) !== -1) {
			throw new Error(localize('sessions.artifacts.invalidDocumentEditAnchor', 'Each replacement must identify one exact passage in the document.'));
		}
		return { start, end: start + edit.old.length, text: edit.text };
	}).sort((a, b) => a.start - b.start);
	for (let i = 1; i < ranges.length; i++) {
		if (ranges[i].start < ranges[i - 1].end || ranges[i].start === ranges[i - 1].start) {
			throw new Error(localize('sessions.artifacts.overlappingDocumentEdits', 'Document edits must address separate passages.'));
		}
	}
	return ranges;
}

export function documentEdits(model: ITextModel, source: string, edits: readonly ArtifactDocumentEdit[]): IIdentifiedSingleEditOperation[] {
	return documentEditRanges(source, edits).map(({ start, end, text }) => ({
		range: Range.fromPositions(model.getPositionAt(start), model.getPositionAt(end)),
		text,
	}));
}
