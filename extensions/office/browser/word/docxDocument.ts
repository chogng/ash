import { localize } from '../../../../sdk/builtin-editor/nls.js';
import { stringDiff } from '../../../../sdk/builtin-editor/office.js';
import type { WordEdit, WordImageSource } from '../../common/word.js';
import { attr, child, children, type DocxPackage, office, readWordPackage, serializeWordDocument, word } from './docxPackage.js';

function unsupportedEdit(): Error {
	return new Error(localize({ bundle: 'ash.office', key: 'docxProtected' }, 'Choose plain text within one editable paragraph. Fields, drawings and revisions are preserved.'));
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
function changedText(previous: string, current: string): { start: number; end: number; text: string; } {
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

/** A temporary Word package for conversion, layout and preservation of connected files. */
export class DocxDocument {
	private readonly images = new WeakMap<Document, Map<string, string>>();
	private readonly fields = new WeakSet<Element>();
	private readonly projection = new WeakMap<Element, WordParagraph>();
	private readonly serializer: XMLSerializer;
	private constructor(readonly pkg: DocxPackage, owner: Document, readonly protectedDocument: boolean) {
		this.serializer = new owner.defaultView!.XMLSerializer();
		// A field, e.g. a TOC, can contain whole paragraphs with no markers of their own.
		// Field markers cannot be edited, including the text of their projected result.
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

	static async open(bytes: Uint8Array, owner: Document, signal: AbortSignal, imageSource?: WordImageSource): Promise<DocxDocument> {
		const { pkg, stories, locked } = await readWordPackage(bytes, owner, signal);
		const model = new DocxDocument(pkg, owner, locked);
		if (!imageSource) return model;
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
					try { source = await imageSource(bytes, relation.target.split('/').pop()!); }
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

	/** Split a detached paragraph without losing properties or the remaining styled runs. */
	private replace(after: Element, start: number, end: number, text: string): Element[] {
		const lines = text.split('\n');
		if (lines.length === 1) {
			replaceRange(after, start, end, text);
			return [];
		}
		if (lines.length > 1000 || child(child(after, 'pPr'), 'sectPr')) throw unsupportedEdit();
		const tail = after.cloneNode(true) as Element;
		replaceRange(after, start, textOfParagraph(after).length, lines[0]);
		replaceRange(tail, 0, end, lines.at(-1)!);
		const following = lines.slice(1, -1).map(line => {
			const next = createWordElement(after, 'p');
			const properties = child(after, 'pPr');
			if (properties) next.append(properties.cloneNode(true));
			appendText(next, line);
			return next;
		});
		return [...following, tail];
	}

	apply(ranges: readonly WordEdit[]): void {
		const paragraphs = this.paragraphs;
		const source = paragraphs.map(p => p.text).join('\n');
		let previous: WordEdit | undefined;
		for (const range of ranges) {
			if (!Number.isInteger(range.start) || !Number.isInteger(range.end) || range.start < 0 || range.end < range.start || range.end > source.length
				|| previous && (range.start < previous.end || range.start === previous.start)) throw unsupportedEdit();
			previous = range;
		}
		const changes = new Map<Element, Change>();
		const additions: Change[] = [];
		const positions: number[] = [];
		let offset = 0;
		for (const p of paragraphs) {
			positions.push(offset);
			offset += p.text.length + 1;
		}
		// Validate the entire batch on detached paragraphs. Later edits cannot shift earlier offsets.
		let index = paragraphs.length - 1;
		for (let i = ranges.length - 1; i >= 0; i--) {
			const { start, end, text } = ranges[i];
			validateText(text);
			if (start === source.length && end === start && (!paragraphs.length || source && text.startsWith('\n'))) {
				if (!text) continue;
				const lines = text.replace(/^\n/, '').split('\n');
				for (const line of lines) {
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
			const existing = changes.get(paragraph.node);
			const after = existing?.after ?? paragraph.node.cloneNode(true) as Element;
			const at = start - positions[index];
			const following = this.replace(after, at + change.start, at + change.end, change.text);
			changes.set(paragraph.node, { before: paragraph.node, after, following: [...following, ...(existing?.following ?? [])] });
		}
		this.commit([...changes.values(), ...additions]);
	}

	private commit(changes: Change[]): void {
		if (this.protectedDocument) throw unsupportedEdit();
		for (const { before, after, following } of changes) {
			if (before) before.replaceWith(after);
			else this.pkg.body.insertBefore(after, child(this.pkg.body, 'sectPr') ?? null);
			if (following) after.after(...following);
		}
	}

	updateText(source: string, changes?: readonly WordEdit[]): void {
		const before = this.paragraphs;
		const initial = before.map(p => p.text).join('\n');
		if (changes && !changes.some(edit => initial.slice(edit.start, edit.end).includes('\n'))) {
			this.apply(changes);
		} else {
			this.applySnapshot(before, initial, source);
		}
		if (this.text !== source) throw unsupportedEdit();
	}

	private applySnapshot(before: readonly WordParagraph[], initial: string, source: string): void {
		const after = source.split('\n');
		// A line break inside a paragraph must not overwrite the following Word paragraph.
		if (after.length > before.length && !source.startsWith(initial + '\n')) {
			const change = changedText(initial, source);
			const prefix = initial.slice(0, change.start);
			const index = prefix.split('\n').length - 1;
			const start = prefix.length - 1 - prefix.lastIndexOf('\n');
			if (index < before.length && change.end - change.start + start <= before[index].text.length) {
				this.apply([change]);
				return;
			}
		}
		if (after.length < before.length) throw unsupportedEdit();
		const edits: WordEdit[] = [];
		let position = 0;
		for (const [index, paragraph] of before.entries()) {
			const next = after[index];
			if (paragraph.text !== next) {
				// Bound diff work for large pastes. A snapshot lacks the positions of disjoint edits.
				if (paragraph.text.length + next.length <= 5000 && children(paragraph.node, 'r').length > 1) {
					for (const diff of stringDiff(paragraph.text, next, false)) {
						const start = position + diff.originalStart;
						edits.push({ start, end: start + diff.originalLength, text: next.slice(diff.modifiedStart, diff.modifiedStart + diff.modifiedLength) });
					}
				} else {
					edits.push({ start: position, end: position + paragraph.text.length, text: next });
				}
			}
			position += paragraph.text.length + 1;
		}
		if (after.length > before.length) {
			const extra = after.slice(before.length).join('\n');
			const last = edits.at(-1);
			if (last && last.start === initial.length) edits[edits.length - 1] = { ...last, text: last.text + '\n' + extra };
			else edits.push({ start: initial.length, end: initial.length, text: before.length ? '\n' + extra : extra });
		}
		this.apply(edits);
	}

	serialize(): Uint8Array {
		return serializeWordDocument(this.pkg, this.serializer);
	}
}
