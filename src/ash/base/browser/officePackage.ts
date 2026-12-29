import { unzipFiles } from './zip.js';

export const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageNamespace = 'http://schemas.openxmlformats.org/package/2006/relationships';
const decodeXml = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);

/** Read XML parts and relationships inside an Office package. Never dereference external targets. */
export async function readOfficePackage(bytes: Uint8Array, owner: Document, signal: AbortSignal, invalid: () => never, options?: { discardVba?: boolean; discardEmbeddings?: boolean; }) {
	const files = await unzipFiles(bytes, signal);
	for (const path of files.keys()) {
		if (/\/activeX\//i.test(path)) return invalid();
		if (/\/embeddings\//i.test(path)) {
			// A presentation can supply a separate, inert preview for an embedded object.
			if (!options?.discardEmbeddings) return invalid();
			files.delete(path);
		}
		if (/vbaProject/i.test(path)) {
			if (!options?.discardVba) return invalid();
			files.delete(path);
		}
	}
	// Styles, relationships and running headers can be referenced by every page.
	const parsed = new Map<string, XMLDocument>();
	const parse = (path: string, cache = true): XMLDocument => {
		const cached = parsed.get(path);
		if (cached) return cached;
		const data = files.get(path);
		if (!data) return invalid();
		const text = decodeXml(data);
		if (/<!DOCTYPE|<!ENTITY/i.test(text)) return invalid();
		const xml = new owner.defaultView!.DOMParser().parseFromString(text, 'application/xml');
		if (xml.getElementsByTagName('parsererror').length || xml.doctype) return invalid();
		if (cache) parsed.set(path, xml);
		return xml;
	};
	const relationships = (path: string) => {
		const slash = path.lastIndexOf('/');
		const relPath = path.slice(0, slash + 1) + '_rels/' + path.slice(slash + 1) + '.rels';
		const result = new Map<string, { type: string; target: string; external: boolean; }>();
		if (!files.has(relPath)) return result;
		const root = parse(relPath).documentElement;
		if (root.namespaceURI !== packageNamespace || root.localName !== 'Relationships') return invalid();
		for (const element of root.children) {
			const id = element.getAttribute('Id'), type = element.getAttribute('Type'), target = element.getAttribute('Target');
			if (element.namespaceURI !== packageNamespace || element.localName !== 'Relationship' || !id || !type || !target || result.has(id)) return invalid();
			const external = element.getAttribute('TargetMode') === 'External';
			const resolved = new URL(target, 'https://package.invalid/' + path);
			if (!external && (resolved.origin !== 'https://package.invalid' || resolved.search || resolved.hash)) return invalid();
			result.set(id, { type, external, target: external ? target : decodeURIComponent(resolved.pathname.slice(1)) });
		}
		return result;
	};
	const main = [...relationships('').values()].find(rel => rel.type === office + '/officeDocument');
	if (!main || main.external) return invalid();
	const rels = relationships(main.target);
	const document = parse(main.target);
	return { files, main: main.target, document, rels, parse, relationships };
}
