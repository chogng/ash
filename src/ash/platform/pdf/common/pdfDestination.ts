import type { PdfRect } from './pdfService.js';

export interface PdfDestination {
	readonly page: number;
	readonly sha256?: string;
	readonly bounds: readonly PdfRect[];
}

/**
 * Decodes an explicit physical page or a versioned citation from the PDF plugin.
 * A rectangle uses integer millionths of the displayed page (left, top, right,
 * bottom). Reject the entire destination if any part cannot be interpreted.
 */
export function parsePdfDestination(fragment: string): PdfDestination | undefined {
	if (fragment.length > 640) { return undefined; }
	const match = /^page=([1-9]\d{0,9})(?:&sha256=([a-f0-9]{64})(?:&rect=([\d,;]+))?)?$/u.exec(fragment);
	if (!match || match[0] !== fragment) { return undefined; }
	const page = Number(match[1]);
	if (page > 0x7fffffff) { return undefined; }
	const bounds: PdfRect[] = [];
	if (match[3]) {
		for (const row of match[3].split(';')) {
			if (bounds.length >= 16 || !/^\d{1,7}(?:,\d{1,7}){3}$/u.test(row)) { return undefined; }
			const [left, top, right, bottom] = row.split(',').map(Number) as [number, number, number, number];
			if (left >= right || top >= bottom || right > 1_000_000 || bottom > 1_000_000) { return undefined; }
			bounds.push({ x: left / 1_000_000, y: top / 1_000_000, width: (right - left) / 1_000_000, height: (bottom - top) / 1_000_000 });
		}
	}
	return { page, sha256: match[2], bounds };
}
