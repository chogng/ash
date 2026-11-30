import type { PdfCharacter, PdfPage } from '../../../../platform/pdf/common/pdfService.js';

export interface PdfTextPosition {
	readonly node: Text;
	readonly start: number;
	readonly end: number;
}

const fontSize = 16;
const fontFamily = 'sans-serif';
const compatibleText = /^[\p{Script=Latin}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}0-9]$/u;

/** Groups glyphs whose native caret stops can track the PDF geometry with one scale. */
export class PdfTextLayerRenderer {
	private readonly context: CanvasRenderingContext2D | null;
	private readonly widths = new Map<string, number>();
	readonly positions: PdfTextPosition[] = [];

	constructor(private readonly document: Document, private readonly page: PdfPage) {
		this.context = document.createElement('canvas').getContext('2d');
		if (this.context) {
			this.context.font = `${fontSize}px ${fontFamily}`;
			this.context.fontKerning = 'none';
		}
	}

	public appendNext(target: DocumentFragment): void {
		const first = this.positions.length;
		const characters = this.page.characters;
		const { bounds, text } = characters[first];
		const firstAdvance = this.advance(characters[first]);
		const firstCenter = bounds.x + bounds.width / 2;
		let minimumScale = 0;
		let maximumScale = Infinity;
		let lastScale = 0;
		let advance = firstAdvance;
		let top = bounds.y;
		let bottom = bounds.y + bounds.height;
		let end = first + 1;
		if (firstAdvance > 0) {
			while (end < characters.length && end - first < 48) {
				const next = characters[end];
				const nextAdvance = this.advance(next);
				const previous = characters[end - 1].bounds;
				const center = next.bounds.x + next.bounds.width / 2;
				const centerDistance = center - firstCenter;
				const advanceDistance = advance + nextAdvance / 2 - firstAdvance / 2;
				const verticalOffset = Math.abs(next.bounds.y + next.bounds.height / 2 - (bounds.y + bounds.height / 2));
				const heightRatio = next.bounds.height / bounds.height;
				const gap = next.bounds.x - previous.x - previous.width;
				if (!nextAdvance || center <= previous.x + previous.width / 2 || verticalOffset > bounds.height * 0.23 ||
					heightRatio < 0.65 || heightRatio > 1.54 || gap > Math.max(previous.width, next.bounds.width) * 0.8) { break; }
				const tolerance = Math.min(bounds.width, next.bounds.width) * 0.2;
				const lower = Math.max(minimumScale, (centerDistance - tolerance) / advanceDistance);
				const upper = Math.min(maximumScale, (centerDistance + tolerance) / advanceDistance);
				if (lower > upper) { break; }
				minimumScale = lower;
				maximumScale = upper;
				lastScale = centerDistance / advanceDistance;
				advance += nextAdvance;
				top = Math.min(top, next.bounds.y);
				bottom = Math.max(bottom, next.bounds.y + next.bounds.height);
				end++;
			}
		}

		const span = this.document.createElement('span');
		if (end === first + 1) {
			span.style.left = `${bounds.x * 100}%`;
			span.style.top = `${bounds.y * 100}%`;
			span.style.width = `${bounds.width * 100}%`;
			span.style.height = `${bounds.height * 100}%`;
			span.style.fontSize = `${bounds.height * this.page.height}px`;
			span.textContent = text;
		} else {
			const scale = Math.max(minimumScale, Math.min(maximumScale, lastScale));
			span.className = 'ash-sessions-pdf-text-run';
			span.style.left = `${(firstCenter - firstAdvance * scale / 2) * 100}%`;
			span.style.top = `${top * 100}%`;
			span.style.fontFamily = fontFamily;
			span.style.fontSize = `${fontSize}px`;
			span.style.transform = `scale(${scale * this.page.width}, ${(bottom - top) * this.page.height / fontSize})`;
			span.textContent = characters.slice(first, end).map(character => character.text).join('');
		}
		const node = span.firstChild as Text;
		let offset = 0;
		for (let index = first; index < end; index++) {
			const next = offset + characters[index].text.length;
			this.positions.push({ node, start: offset, end: next });
			offset = next;
		}
		target.append(span);
	}

	private advance({ bounds, text }: PdfCharacter): number {
		if (!this.context || !bounds.width || !bounds.height || !compatibleText.test(text)) { return 0; }
		let width = this.widths.get(text);
		if (width === undefined) {
			width = this.context.measureText(text).width;
			this.widths.set(text, width);
		}
		return width;
	}
}
