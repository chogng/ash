import { openZip, unzipFiles, type IZipEntry } from '../../../sdk/builtin-editor/office.js';

export const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageNamespace = 'http://schemas.openxmlformats.org/package/2006/relationships';
const decoder = new TextDecoder('utf-8', { fatal: true });
const xmlPart = /\.(xml|rels)$/iu;

function decodeXml(bytes: Uint8Array, invalid: () => never): string {
	const text = decoder.decode(bytes);
	if (/<!DOCTYPE|<!ENTITY/iu.test(text)) return invalid();
	return text;
}

function relationshipsPath(path: string): string {
	const slash = path.lastIndexOf('/');
	return path.slice(0, slash + 1) + '_rels/' + path.slice(slash + 1) + '.rels';
}

interface OfficePackageOptions {
	readonly discardVba?: boolean;
	readonly discardEmbeddings?: boolean;
	readonly maxBytes?: number;
}

/** Apply the same policy to a ZIP directory before lazy reads and to fully extracted packages. */
function filterOfficeParts<T>(files: Map<string, T>, invalid: () => never, options?: OfficePackageOptions): ReadonlyMap<string, T> {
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
	return files;
}

/** Read the package root separately from the XML parts requested by a format parser. */
export async function openOfficePackage(source: Blob | Uint8Array, signal: AbortSignal, invalid: () => never, options?: OfficePackageOptions) {
	const parts = filterOfficeParts(await openZip(source, signal, options?.maxBytes), invalid, options);
	return {
		parts,
		readMain(owner: Document) {
			return parseOfficePackage(new Map(), owner, invalid, parts);
		},
		async readXml(path: string, owner: Document): Promise<string> {
			const entry = parts.get(path);
			if (!entry || !xmlPart.test(path)) return invalid();
			const text = decodeXml(await entry.buffer(), invalid);
			if (!/\.rels$/iu.test(path) || !text.includes('TargetMode')) return text;
			const xml = new owner.defaultView!.DOMParser().parseFromString(text, 'application/xml');
			const root = xml.documentElement;
			if (root.namespaceURI !== packageNamespace || root.localName !== 'Relationships' || xml.doctype) return invalid();
			for (const rel of Array.from(root.children)) {
				if (rel.getAttribute('TargetMode') === 'External') rel.remove();
			}
			return new owner.defaultView!.XMLSerializer().serializeToString(xml);
		},
		get xmlPaths() { return [...parts.keys()].filter(path => xmlPart.test(path)); },
	};
}

export async function readOfficePackage(bytes: Uint8Array, owner: Document, signal: AbortSignal, invalid: () => never, options?: OfficePackageOptions) {
	const files = await unzipFiles(bytes, signal, options?.maxBytes);
	filterOfficeParts(files, invalid, options);
	return parseOfficePackage(files, owner, invalid);
}

/** Read XML parts and relationships inside an Office package. Never dereference external targets. */
async function parseOfficePackage(files: Map<string, Uint8Array>, owner: Document, invalid: () => never, parts?: ReadonlyMap<string, IZipEntry>) {
	const load = async (path: string) => {
		const entry = parts?.get(path);
		if (entry && xmlPart.test(path)) files.set(path, await entry.buffer());
	};
	// Styles, relationships and running headers can be referenced by every page.
	const parsed = new Map<string, XMLDocument>();
	const parse = (path: string, cache = true): XMLDocument => {
		const cached = parsed.get(path);
		if (cached) return cached;
		const data = files.get(path);
		if (!data) return invalid();
		const text = decodeXml(data, invalid);
		const xml = new owner.defaultView!.DOMParser().parseFromString(text, 'application/xml');
		if (xml.getElementsByTagName('parsererror').length || xml.doctype) return invalid();
		if (cache) parsed.set(path, xml);
		return xml;
	};
	const relationships = (path: string) => {
		const relPath = relationshipsPath(path);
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
	if (parts) await load(relationshipsPath(''));
	const main = [...relationships('').values()].find(rel => rel.type === office + '/officeDocument');
	if (!main || main.external) return invalid();
	if (parts) await Promise.all([load(main.target), load(relationshipsPath(main.target))]);
	const rels = relationships(main.target);
	const document = parse(main.target);
	async function readPart(path: string, cache = true): Promise<XMLDocument> {
		if (!files.has(path)) await load(path);
		return parse(path, cache);
	}
	return { files, main: main.target, document, rels, parse, readPart, relationships };
}
