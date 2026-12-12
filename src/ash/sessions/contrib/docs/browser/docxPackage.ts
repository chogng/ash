import { unzipFiles } from '../../../../base/browser/zip.js';
import { localize } from '../../../../nls.js';

export const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
export const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageNamespace = 'http://schemas.openxmlformats.org/package/2006/relationships';
export const drawing = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const decodeDocxXml = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);
export function unsupportedDocxImport(): never { throw new Error(localize({ bundle: 'ash.docs', key: 'unsupportedImport' }, 'This document contains content that Docs cannot import.')); }

/** One bounded OPC reader for conversion and connected documents. Never dereference external targets. */
export async function readDocxPackage(bytes: Uint8Array, owner: Document, signal: AbortSignal) {
	const files = await unzipFiles(bytes, signal);
	// Styles, relationships and running headers can be referenced by every page.
	const parsed = new Map<string, XMLDocument>();
	const parse = (path: string): XMLDocument => {
		const cached = parsed.get(path);
		if (cached) return cached;
		const data = files.get(path);
		if (!data) return unsupportedDocxImport();
		const text = decodeDocxXml(data);
		if (/<!DOCTYPE|<!ENTITY/i.test(text)) return unsupportedDocxImport();
		const xml = new owner.defaultView!.DOMParser().parseFromString(text, 'application/xml');
		if (xml.getElementsByTagName('parsererror').length || xml.doctype) return unsupportedDocxImport();
		parsed.set(path, xml);
		return xml;
	};
	const relationships = (path: string) => {
		const slash = path.lastIndexOf('/');
		const relPath = path.slice(0, slash + 1) + '_rels/' + path.slice(slash + 1) + '.rels';
		const result = new Map<string, { type: string; target: string; external: boolean; }>();
		if (!files.has(relPath)) return result;
		const root = parse(relPath).documentElement;
		if (root.namespaceURI !== packageNamespace || root.localName !== 'Relationships') return unsupportedDocxImport();
		for (const element of root.children) {
			const id = element.getAttribute('Id'), type = element.getAttribute('Type'), target = element.getAttribute('Target');
			if (element.namespaceURI !== packageNamespace || element.localName !== 'Relationship' || !id || !type || !target || result.has(id)) return unsupportedDocxImport();
			const external = element.getAttribute('TargetMode') === 'External';
			const resolved = new URL(target, 'https://package.invalid/' + path);
			if (!external && (resolved.origin !== 'https://package.invalid' || resolved.search || resolved.hash)) return unsupportedDocxImport();
			result.set(id, { type, external, target: external ? target : decodeURIComponent(resolved.pathname.slice(1)) });
		}
		return result;
	};
	if ([...files.keys()].some(path => /vbaProject|\/embeddings\/|\/activeX\//i.test(path))) return unsupportedDocxImport();
	const main = [...relationships('').values()].find(rel => rel.type === office + '/officeDocument');
	if (!main || main.external) return unsupportedDocxImport();
	const rels = relationships(main.target);
	const document = parse(main.target);
	if (document.documentElement.namespaceURI !== word || document.documentElement.localName !== 'document') return unsupportedDocxImport();
	const body = document.getElementsByTagNameNS(word, 'body');
	if (body.length !== 1) return unsupportedDocxImport();
	return { files, document, body: body[0], main: main.target, rels, parse, relationships };
}

export type DocxPackage = Awaited<ReturnType<typeof readDocxPackage>>;
