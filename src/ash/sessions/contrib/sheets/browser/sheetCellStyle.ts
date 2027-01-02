import { Color } from '../../../../base/common/color.js';
import { cellName, type SheetRange } from '../common/sheetCells.js';
import type { SheetRules } from '../common/sheetConditions.js';
import { borderFlags, borderSides, CellFormat, cellFontSize, cellVerticalAlignment, type CellBorders } from '../common/sheetFormats.js';
import type { Worksheet } from '../common/worksheet.js';

function renderBorders(cell: HTMLElement, flags: number, near?: CellBorders, far?: CellBorders): void {
	for (const side of borderSides) cell.classList.toggle('border-' + side, !!(flags & borderFlags[side]));
	if (!near && !far) {
		if (cell.style.getPropertyValue('--ash-sheet-border-inset')) {
			cell.style.removeProperty('--ash-sheet-border-inset');
			for (const side of borderSides) cell.style.removeProperty('--ash-sheet-border-' + side);
		}
		return;
	}
	const insets: string[] = [];
	for (const side of borderSides) {
		const visible = !!(flags & borderFlags[side]);
		const leading = side === 'top' || side === 'left';
		const stroke = visible ? (leading ? near : far)?.[side] : undefined;
		const line = stroke?.line;
		const width = line === 'medium' ? 2 : line === 'thick' || line === 'double' ? 3 : 1;
		const style = line === 'dashed' || line === 'dotted' || line === 'double' ? line : 'solid';
		const color = stroke?.color ?? 'var(--ash-sheet-auto-ink, var(--ash-foreground))';
		cell.style.setProperty('--ash-sheet-border-' + side, stroke ? width + 'px ' + style + ' ' + color : '');
		// Opposing edges must cover exactly the same pixels, including even widths.
		insets.push(width === 3 || width === 2 && !leading ? '-2px' : '-1px');
	}
	cell.style.setProperty('--ash-sheet-border-inset', insets.join(' '));
}

/** Automatic ink follows the painted background, including a translucent fill over the theme. */
function automaticInk(fill: string): string {
	if (fill.length === 7) return `contrast-color(${fill})`;
	const { r, g, b, a } = Color.Format.CSS.parseHex(fill)!.rgba;
	return `contrast-color(color-mix(in srgb, rgb(${r} ${g} ${b}) ${a * 100}%, var(--ash-sheet-surface)))`;
}

/** The measured label includes its padding. Allow one pixel above and below for grid lines. */
export function measureSheetCellHeight(label: HTMLElement): number {
	return label.scrollHeight + 2;
}

/** Grid and printed cells share formatting, including the far borders of merged ranges. */
export function styleSheetCell(cell: HTMLElement, sheet: Worksheet, key: string, flags: number, align: string,
	merge: SheetRange | undefined, conditional: ReturnType<SheetRules['style']>): number {
	const colors = sheet.colors?.[key];
	const fill = conditional?.fill ?? colors?.fill;
	cell.style.setProperty('--ash-sheet-auto-ink', fill ? automaticInk(fill) : '');
	cell.style.color = colors?.text ?? '';
	cell.style.backgroundColor = fill ?? '';
	const bar = conditional?.bar;
	cell.style.backgroundImage = bar && bar.to > bar.from
		? `linear-gradient(to right, transparent ${bar.from}%, ${bar.color}55 ${bar.from}% ${bar.to}%, transparent ${bar.to}%)` : '';
	let borders = flags & CellFormat.Borders;
	let farKey = key;
	if (merge) {
		// The far sides of a merged cell belong to the opposite corner, not the anchor.
		farKey = cellName({ row: merge.bottom, column: merge.right });
		const last = sheet.formats[farKey] ?? 0;
		borders = (flags & (CellFormat.BorderTop | CellFormat.BorderLeft)) | (last & (CellFormat.BorderRight | CellFormat.BorderBottom));
	}
	const styles = sheet.borderStyles;
	renderBorders(cell, borders, styles?.[key], styles?.[farKey]);
	cell.classList.toggle('bold', !!(flags & CellFormat.Bold));
	cell.classList.toggle('italic', !!(flags & CellFormat.Italic));
	cell.classList.toggle('underline', !!(flags & CellFormat.Underline));
	cell.classList.toggle('strikethrough', !!(flags & CellFormat.Strikethrough));
	const vertical = cellVerticalAlignment(flags);
	cell.classList.toggle('align-top', vertical === CellFormat.Top);
	cell.classList.toggle('align-bottom', vertical === CellFormat.Bottom);
	const points = cellFontSize(flags);
	cell.style.fontSize = points + 'pt';
	cell.style.textAlign = align;
	const wrap = !!(flags & CellFormat.Wrap);
	cell.classList.toggle('wrap', wrap);
	return points;
}
