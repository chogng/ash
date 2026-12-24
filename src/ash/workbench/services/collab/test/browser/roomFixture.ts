import { createArkdownCollabProfile } from '../../../../contrib/markdown/browser/arkdown/arkdownCollabProfile.js';

export const { codec, schemaId } = createArkdownCollabProfile({
	createBuffer() { throw new Error('Transport tests only use the wire codec'); },
});

/** Yrs v1 snapshots for an empty buffer and one insertion at the start of the Markdown text. */
export function note(text = ''): Uint8Array {
	if (!text) return Uint8Array.of(0, 0);
	const bytes = new TextEncoder().encode(text);
	return Uint8Array.of(1, 1, 11, 0, 4, 1, 8, ...new TextEncoder().encode('markdown'), bytes.length, ...bytes, 0);
}
