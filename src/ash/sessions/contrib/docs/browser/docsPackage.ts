import { readOfficePackage } from '../../../../base/browser/officePackage.js';
import { localize } from '../../../../nls.js';

export const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
export { office } from '../../../../base/browser/officePackage.js';
export const drawing = 'http://schemas.openxmlformats.org/drawingml/2006/main';
export function unsupportedDocxImport(): never { throw new Error(localize({ bundle: 'ash.docs', key: 'unsupportedImport' }, 'This document contains content that Docs cannot import.')); }

export async function readDocxPackage(bytes: Uint8Array, owner: Document, signal: AbortSignal) {
	const pkg = await readOfficePackage(bytes, owner, signal, unsupportedDocxImport);
	const { document } = pkg;
	if (document.documentElement.namespaceURI !== word || document.documentElement.localName !== 'document') return unsupportedDocxImport();
	const body = document.getElementsByTagNameNS(word, 'body');
	if (body.length !== 1) return unsupportedDocxImport();
	return { ...pkg, body: body[0] };
}

export type DocxPackage = Awaited<ReturnType<typeof readDocxPackage>>;
