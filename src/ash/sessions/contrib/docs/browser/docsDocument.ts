import { localize } from '../../../../nls.js';
import { readArkdownImage } from '../../../../workbench/contrib/markdown/browser/arkdown/arkdownImages.js';
import type { ArtifactDocumentEdit } from '../../../../platform/agentHost/common/appServerApi.js';
import { openWordPreview } from '../../../../../../extensions/office/browser/word/api.js';

/** Stable identifier for existing managed documents. External imports never restore it. */
export const docsSourcePart = { name: 'arkdown', namespace: 'urn:ash:arkdown' } as const;

export async function docsImageSource(bytes: Uint8Array, name: string) {
	return (await readArkdownImage(bytes, name)).source;
}

export function openDocsPreview(bytes: Uint8Array, owner: Document, signal: AbortSignal) {
	return openWordPreview(bytes, owner, signal, docsImageSource);
}

/** Resolve every edit against the same snapshot before touching the undoable text model. */
export function documentEditRanges(source: string, edits: readonly ArtifactDocumentEdit[]) {
	const ranges = edits.map(edit => {
		if (edit.type === 'append') {
			const separate = source && edit.text && !source.endsWith('\n') && !edit.text.startsWith('\n');
			return { start: source.length, end: source.length, text: separate ? '\n' + edit.text : edit.text };
		}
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
