import { VSBuffer } from '../../../../base/common/buffer.js';
import { createZip } from '../../../../base/common/zip.js';
import { localize } from '../../../../nls.js';
import { readArkdownImage } from '../../../../workbench/contrib/markdown/browser/arkdown/arkdownImages.js';
import type { ArtifactDocumentEdit } from '../../../services/appTools/common/artifactTools.js';
import { documentEditRanges } from '../../artifact/browser/tools/documentEdits.js';
import { type DocxPackage, office, readDocxPackage, unsupportedDocxImport, word } from './docxPackage.js';

export function children(node: Element | undefined, name: string): Element[] {
	return node ? Array.from(node.children).filter(item => item.namespaceURI === word && item.localName === name) : [];
}

export function child(node: Element | undefined, name: string): Element | undefined {
	return children(node, name)[0];
}

export function attr(node: Element | undefined, name = 'val'): string | undefined {
	return node?.getAttributeNS(word, name) ?? undefined;
}

function unsupportedEdit(): Error {
	return new Error(localize({ bundle: 'ash.docs', key: 'docxProtected' }, 'Choose plain text within one editable paragraph. Fields, drawings and revisions are preserved.'));
}

function createWordElement(parent: Element, name: string): Element {
	return parent.ownerDocument.createElementNS(word, 'w:' + name);
}

function setText(element: Element, text: string): void {
	element.textContent = text;
	if (/^\s|\s$/u.test(text)) element.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
}

function appendText(paragraph: Element, text: string): void {
	const run = createWordElement(paragraph, 'r');
	const node = createWordElement(run, 't');
	setText(node, text);
	run.append(node);
	paragraph.append(run);
}

function validateText(text: string): void {
	if (/[\u0000-\u0008\u000B-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/u.test(text)) throw unsupportedEdit();
}

/** Trim unchanged context at code-point boundaries so anchors can safely include styled runs. */
export function changedText(previous: string, current: string): { start: number; end: number; text: string; } {
	let start = 0;
	let tail = 0;
	const length = Math.min(previous.length, current.length);
	while (start < length && previous[start] === current[start]) start++;
	while (tail < length - start && previous.at(-1 - tail) === current.at(-1 - tail)) tail++;
	// Never send half a surrogate pair to the XML writer after replacing an emoji.
	if (start && /[\ud800-\udbff]/.test(previous[start - 1])) start--;
	if (tail && /[\udc00-\udfff]/.test(previous[previous.length - tail])) tail--;
	return { start, end: previous.length - tail, text: current.slice(start, current.length - tail) };
}

export interface WordParagraph {
	readonly node: Element;
	readonly text: string;
	readonly editable: boolean;
}

function isBodyParagraph(node: Element): boolean {
	for (let parent = node.parentElement; parent?.namespaceURI === word; parent = parent.parentElement) {
		if (parent.localName === 'body') return true;
		if (!['tc', 'tr', 'tbl'].includes(parent.localName)) break;
	}
	return false;
}

function textOfParagraph(node: Element): string {
	// A drawing can contain its own text paragraphs as well as a legacy fallback.
	// Neither copy belongs to the enclosing paragraph's editable character range.
	for (let parent = node.parentElement; parent; parent = parent.parentElement) {
		if (parent.localName === 'Fallback') return '';
	}
	let result = '';
	for (const part of node.getElementsByTagNameNS(word, 't')) {
		let parent = part.parentElement;
		while (parent && parent !== node && parent.localName !== 'Fallback' && !(parent.localName === 'p' && parent.namespaceURI === word)) {
			parent = parent.parentElement;
		}
		if (parent === node) result += part.textContent ?? '';
	}
	return result;
}

/** Only plain runs can be addressed by character offset. Preserve complex paragraphs as complete subtrees. */
function projectParagraph(node: Element, inField: boolean): WordParagraph {
	const runs = children(node, 'r');
	const markers = children(node, 'proofErr').length;
	const editable = !inField && markers + runs.length + children(node, 'pPr').length === node.childElementCount
		&& runs.every(run => children(run, 't').length + children(run, 'lastRenderedPageBreak').length + children(run, 'rPr').length === run.childElementCount)
		&& isBodyParagraph(node);
	const text = textOfParagraph(node);
	return { node, text, editable };
}

/** Preserve runs outside the changed interval, including their language, style and direct formatting. */
function replaceRange(paragraph: Element, start: number, end: number, text: string): void {
	validateText(text);
	if (text.includes('\n')) throw unsupportedEdit();
	const parts = Array.from(paragraph.getElementsByTagNameNS(word, 't'));
	if (!parts.length) return appendText(paragraph, text);
	let offset = 0;
	let inserted = false;
	for (const part of parts) {
		const value = part.textContent ?? '';
		const next = offset + value.length;
		if ((next > start || start === end && next === start) && (offset < end || !inserted)) {
			const before = value.slice(0, Math.max(0, start - offset));
			const after = value.slice(Math.max(0, end - offset));
			setText(part, before + (inserted ? '' : text) + after);
			inserted = true;
		}
		offset = next;
		if (offset >= end && inserted) break;
	}
}

interface Change {
	readonly before: Element | undefined;
	readonly after: Element;
	readonly following?: readonly Element[];
}

interface Transaction {
	readonly changes: readonly Change[];
	readonly previous: number;
	readonly next: number;
}

/** Keep the package and the live XML tree. Page DOM and agent text are disposable projections. */
export class DocxDocument {
	private readonly images = new WeakMap<Document, Map<string, string>>();
	private readonly fields = new WeakSet<Element>();
	private readonly projection = new WeakMap<Element, WordParagraph>();
	private readonly undoStack: Transaction[] = [];
	private readonly redoStack: Transaction[] = [];
	private sequence = 0;
	private state = 0;
	private readonly serializer: XMLSerializer;
	private constructor(readonly pkg: DocxPackage, owner: Document, readonly protectedDocument: boolean) {
		this.serializer = new owner.defaultView!.XMLSerializer();
		// A field, e.g. a TOC, can contain whole paragraphs with no markers of their own.
		// Field markers cannot be edited, so these paragraph identities survive undo and redo.
		let depth = 0;
		for (const node of pkg.body.getElementsByTagNameNS(word, 'p')) {
			if (depth) this.fields.add(node);
			for (const field of node.getElementsByTagNameNS(word, 'fldChar')) {
				let parent = field.parentElement;
				while (parent && !(parent.namespaceURI === word && parent.localName === 'p')) parent = parent.parentElement;
				if (parent !== node) continue;
				const kind = attr(field, 'fldCharType');
				if (kind === 'begin') depth++;
				if (kind === 'end' && depth) depth--;
			}
		}
	}

	static async open(bytes: Uint8Array, owner: Document, signal: AbortSignal): Promise<DocxDocument> {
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
		const model = new DocxDocument(pkg, owner, locked);
		const sources = new Map<string, string>();
		// Relationship ids are scoped to their owning part. Headers often reuse body image ids.
		for (const [path, relations] of stories) {
			const images = new Map<string, string>();
			model.images.set(pkg.parse(path), images);
			for (const [id, relation] of relations) {
				if (relation.external || relation.type !== office + '/image') continue;
				const bytes = pkg.files.get(relation.target);
				if (!bytes) continue;
				let source = sources.get(relation.target);
				if (!source) {
					try { source = (await readArkdownImage(bytes, relation.target)).source; }
					catch { continue; } // Retain unsupported images and flag their absence during layout.
					signal.throwIfAborted();
					sources.set(relation.target, source);
				}
				images.set(id, source);
			}
		}
		return model;
	}

	imageSource(part: Document, id: string): string | undefined {
		return this.images.get(part)?.get(id);
	}

	get version(): number { return this.state; }
	get canUndo(): boolean { return this.undoStack.length > 0; }
	get canRedo(): boolean { return this.redoStack.length > 0; }

	get paragraphs(): WordParagraph[] {
		return Array.from(this.pkg.body.getElementsByTagNameNS(word, 'p'), node => {
			// Transactions replace whole paragraphs, so unchanged XML nodes retain their projection.
			const cached = this.projection.get(node);
			if (cached) return cached;
			const paragraph = projectParagraph(node, this.fields.has(node));
			this.projection.set(node, paragraph);
			return paragraph;
		});
	}

	get text(): string { return this.paragraphs.map(p => p.text).join('\n'); }

	replace(index: number, start: number, end: number, text: string): void {
		const node = this.pkg.body.getElementsByTagNameNS(word, 'p')[index];
		const paragraph = node && (this.projection.get(node) ?? projectParagraph(node, this.fields.has(node)));
		if (!paragraph?.editable || start < 0 || end < start || end > paragraph.text.length) throw unsupportedEdit();
		if (paragraph.text.slice(start, end) === text) return;
		const after = paragraph.node.cloneNode(true) as Element;
		const lines = text.split('\n');
		if (lines.length === 1) {
			replaceRange(after, start, end, text);
			this.commit([{ before: paragraph.node, after }]);
			return;
		}
		if (lines.length > 1000 || child(child(after, 'pPr'), 'sectPr')) throw unsupportedEdit();
		replaceRange(after, start, paragraph.text.length, lines[0]);
		const following = lines.slice(1).map((line, i) => {
			const next = createWordElement(after, 'p');
			const properties = child(after, 'pPr');
			if (properties) next.append(properties.cloneNode(true));
			if (i === lines.length - 2) {
				for (const run of children(paragraph.node, 'r')) next.append(run.cloneNode(true));
				replaceRange(next, 0, end, line);
			} else {
				validateText(line);
				appendText(next, line);
			}
			return next;
		});
		this.commit([{ before: paragraph.node, after, following }]);
	}

	apply(edits: readonly ArtifactDocumentEdit[]): void {
		const paragraphs = this.paragraphs;
		const source = paragraphs.map(p => p.text).join('\n');
		const ranges = documentEditRanges(source, edits);
		const changes = new Map<Element, Element>();
		const additions: Change[] = [];
		const positions: number[] = [];
		let offset = 0;
		for (const p of paragraphs) {
			positions.push(offset);
			offset += p.text.length + 1;
		}
		// Validate the entire batch on detached paragraphs. Later edits cannot shift earlier offsets.
		let index = paragraphs.length - 1;
		for (const { start, end, text } of ranges.reverse()) {
			validateText(text);
			if (start === source.length && end === start) {
				if (!text) continue;
				for (const line of text.replace(/^\n/, '').split('\n')) {
					const after = createWordElement(this.pkg.body, 'p');
					appendText(after, line);
					additions.push({ before: undefined, after });
				}
				continue;
			}
			while (index >= 0 && positions[index] > start) index--;
			const paragraph = paragraphs[index];
			if (!paragraph?.editable || end > positions[index] + paragraph.text.length) throw unsupportedEdit();
			const original = paragraph.text.slice(start - positions[index], end - positions[index]);
			if (text === original) continue;
			const change = changedText(original, text);
			const after = changes.get(paragraph.node) ?? paragraph.node.cloneNode(true) as Element;
			const at = start - positions[index];
			replaceRange(after, at + change.start, at + change.end, change.text);
			changes.set(paragraph.node, after);
		}
		this.commit([...Array.from(changes, ([before, after]) => ({ before, after })), ...additions]);
	}

	private commit(changes: Change[]): void {
		if (this.protectedDocument) throw unsupportedEdit();
		if (!changes.length) return;
		this.redoStack.length = 0;
		this.applyTransaction({ changes, previous: this.state, next: ++this.sequence }, true);
		if (this.undoStack.length > 100) this.undoStack.shift();
	}

	private applyTransaction(transaction: Transaction, forward: boolean): void {
		for (const { before, after, following } of transaction.changes) {
			if (forward) {
				if (before) before.replaceWith(after);
				else this.pkg.body.insertBefore(after, child(this.pkg.body, 'sectPr') ?? null);
				if (following) after.after(...following);
			} else {
				for (const node of following ?? []) node.remove();
				if (before) after.replaceWith(before);
				else after.remove();
			}
		}
		this.state = forward ? transaction.next : transaction.previous;
		(forward ? this.undoStack : this.redoStack).push(transaction);
	}

	undo(): void {
		const transaction = this.undoStack.pop();
		if (transaction) this.applyTransaction(transaction, false);
	}

	redo(): void {
		const transaction = this.redoStack.pop();
		if (transaction) this.applyTransaction(transaction, true);
	}

	serialize(): Uint8Array {
		const { files, main, document } = this.pkg;
		const xml = this.serializer.serializeToString(document);
		const content = VSBuffer.fromString(xml);
		return createZip(Array.from(files, ([path, data]) => ({
			path, contents: path === main ? content : VSBuffer.wrap(new Uint8Array(data)),
		}))).buffer;
	}
}
