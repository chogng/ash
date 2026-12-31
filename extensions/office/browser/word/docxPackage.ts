import { office, readOfficePackage } from '../officePackage.js';
import { VSBuffer, createZip, hash, decodeBase64 } from '../../../../sdk/builtin-editor/office.js';
import type { WordSourcePart } from '../../common/word.js';
import { localize } from '../../../../sdk/builtin-editor/nls.js';

export const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
export { office };
export const drawing = 'http://schemas.openxmlformats.org/drawingml/2006/main';
export function unsupportedDocxImport(): never { throw new Error(localize({ bundle: 'ash.office', key: 'unsupportedImport' }, 'This Word document contains unsupported content.')); }

export async function readDocxPackage(bytes: Uint8Array, owner: Document, signal: AbortSignal) {
	const pkg = await readOfficePackage(bytes, owner, signal, unsupportedDocxImport);
	const { document } = pkg;
	if (document.documentElement.namespaceURI !== word || document.documentElement.localName !== 'document') return unsupportedDocxImport();
	const body = document.getElementsByTagNameNS(word, 'body');
	if (body.length !== 1) return unsupportedDocxImport();
	return { ...pkg, body: body[0] };
}

export type DocxPackage = Awaited<ReturnType<typeof readDocxPackage>>;

export function sourcePath(part: WordSourcePart): string {
	if (!/^[a-zA-Z0-9_-]+$/u.test(part.name)) throw new TypeError('Invalid Word source name');
	return 'customXml/' + part.name + '.xml';
}

export function fingerprint(body: Uint8Array): string {
	return String(hash(new TextDecoder().decode(body)));
}

export function readSource(pkg: DocxPackage, part: WordSourcePart) {
	const path = sourcePath(part);
	if (!pkg.files.has(path)) return undefined;
	const root = pkg.parse(path).documentElement;
	if (root.namespaceURI !== part.namespace || root.localName !== 'source') return undefined;
	return {
		matchesBody: root.getAttribute('body') === fingerprint(pkg.files.get(pkg.main)!),
		get text() { return new TextDecoder('utf-8', { fatal: true }).decode(decodeBase64(root.textContent ?? '').buffer); },
	};
}

export function children(node: Element | undefined, name: string): Element[] {
	return node ? Array.from(node.children).filter(item => item.namespaceURI === word && item.localName === name) : [];
}

export function child(node: Element | undefined, name: string): Element | undefined {
	return children(node, name)[0];
}

export function attr(node: Element | undefined, name = 'val'): string | undefined {
	return node?.getAttributeNS(word, name) ?? undefined;
}

export async function readWordPackage(bytes: Uint8Array, owner: Document, signal: AbortSignal) {
	const pkg = await readDocxPackage(bytes, owner, signal);
	const types = pkg.parse('[Content_Types].xml');
	const main = Array.from(types.documentElement.children).find(e => e.getAttribute('PartName') === '/' + pkg.main);
	if (main?.getAttribute('ContentType') !== 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'
		|| [...pkg.files.keys()].some(path => /^_xmlsignatures\//i.test(path))) return unsupportedDocxImport();
	const settings = [...pkg.rels.values()].find(rel => rel.type === office + '/settings' && !rel.external);
	const protection = settings && child(pkg.parse(settings.target).documentElement, 'documentProtection');
	const locked = !!protection && !['0', 'false', 'off'].includes(attr(protection, 'enforcement') ?? '0');
	const stories = new Map([[pkg.main, pkg.rels]]);
	for (const relation of pkg.rels.values()) {
		if (!relation.external && [office + '/header', office + '/footer', office + '/footnotes'].includes(relation.type) && !stories.has(relation.target)) {
			stories.set(relation.target, pkg.relationships(relation.target));
		}
	}
	let remaining = 250000;
	for (const path of stories.keys()) {
		const elements = pkg.parse(path).getElementsByTagName('*');
		remaining -= elements.length;
		if (remaining < 0) return unsupportedDocxImport();
		// Deeply nested XML is never handed to the recursive layout walk.
		for (const element of elements) {
			let depth = 0;
			for (let parent = element.parentElement; parent; parent = parent.parentElement) {
				if (++depth > 96) return unsupportedDocxImport();
			}
		}
	}
	return { pkg, stories, locked };
}

export function serializeWordDocument(pkg: DocxPackage, serializer: XMLSerializer): Uint8Array {
	const { files, main, document } = pkg;
	const xml = serializer.serializeToString(document);
	const content = VSBuffer.fromString(xml);
	return createZip(Array.from(files, ([path, data]) => ({
		path, contents: path === main ? content : VSBuffer.wrap(new Uint8Array(data)),
	}))).buffer;
}
