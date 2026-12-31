import type { WordDocument, WordEdit, WordImageSource, WordPreview } from '../../common/word.js';
import { DocxDocument } from './docxDocument.js';
import { readDocxPackage, readSource, sourcePath, word } from './docxPackage.js';
import { readWordContent } from './docxReader.js';
export { writeWordContent } from './docxWriter.js';

/** The caller chooses whether a managed file may restore its private draft. */
export async function openWordDocument(bytes: Uint8Array, owner: Document, signal: AbortSignal): Promise<WordDocument<HTMLElement>> {
	const model = await DocxDocument.open(bytes, owner, signal);
	let edited = false;
	return {
		get text() { return model.text; },
		protectedDocument: model.protectedDocument,
		hasSource: part => model.pkg.files.has(sourcePath(part)),
		readSource: part => edited ? undefined : readSource(model.pkg, part),
		readContent: imageSource => readWordContent(model.pkg, owner, signal, imageSource),
		apply: ranges => { model.apply(ranges); edited = true; },
		serialize: () => model.serialize(),
	};
}

/** Use precise changes when available. A recovered snapshot can lack the original edit ranges. */
export async function updateWordText(bytes: Uint8Array, source: string, owner: Document, signal: AbortSignal, edits?: readonly WordEdit[]): Promise<Uint8Array> {
	const model = await DocxDocument.open(bytes, owner, signal);
	signal.throwIfAborted();
	model.updateText(source, edits);
	return model.serialize();
}

export async function importWordContent(bytes: Uint8Array, owner: Document, signal: AbortSignal, imageSource: WordImageSource): Promise<HTMLElement> {
	return readWordContent(await readDocxPackage(bytes, owner, signal), owner, signal, imageSource);
}

export async function readWordExcerpt(bytes: Uint8Array, owner: Document, signal: AbortSignal, limit: number): Promise<string[]> {
	const { body } = await readDocxPackage(bytes, owner, signal);
	const lines: string[] = [];
	for (const paragraph of body.getElementsByTagNameNS(word, 'p')) {
		if (lines.length >= limit) break;
		const text = Array.from(paragraph.getElementsByTagNameNS(word, 't'), run => run.textContent).join('').trim();
		if (text) lines.push(text);
	}
	return lines;
}

/** Word pagination needs a mounted host, but only a preview needs drawings and layout code. */
export async function openWordPreview(bytes: Uint8Array, owner: Document, signal: AbortSignal, imageSource: WordImageSource): Promise<WordPreview<HTMLElement>> {
	const [model, { WordLayout }] = await Promise.all([DocxDocument.open(bytes, owner, signal, imageSource), import('./layout.js')]);
	signal.throwIfAborted();
	return { render: host => new WordLayout(host, model).render() };
}
