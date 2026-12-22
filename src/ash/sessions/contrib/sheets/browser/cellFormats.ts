import { localize } from '../../../../nls.js';
import { borderFlags, borderSides, CellFormat, cellFontSize, type CellColors, type CellBorders } from '../common/worksheet.js';

export const lineLabels = {
	thin: localize({ bundle: 'ash.artifacts', key: 'borderThin' }, 'Thin'),
	medium: localize({ bundle: 'ash.artifacts', key: 'borderMedium' }, 'Medium'),
	thick: localize({ bundle: 'ash.artifacts', key: 'borderThick' }, 'Thick'),
	dashed: localize({ bundle: 'ash.artifacts', key: 'borderDashed' }, 'Dashed'),
	dotted: localize({ bundle: 'ash.artifacts', key: 'borderDotted' }, 'Dotted'),
	double: localize({ bundle: 'ash.artifacts', key: 'borderDouble' }, 'Double'),
};

export const colorLabels = {
	text: localize({ bundle: 'ash.artifacts', key: 'cellTextColor' }, 'Text color'),
	fill: localize({ bundle: 'ash.artifacts', key: 'cellFillColor' }, 'Fill color'),
};

export const wrappingLabels = new Map<number, string>([
	[0, localize({ bundle: 'ash.artifacts', key: 'wrapOverflow' }, 'Overflow')],
	[CellFormat.Wrap, localize({ bundle: 'ash.artifacts', key: 'wrapLines' }, 'Wrap')],
	[CellFormat.Clip, localize({ bundle: 'ash.artifacts', key: 'wrapClip' }, 'Clip')],
]);

export const cellFormatLabels = new Map<CellFormat, string>([
	[CellFormat.Bold, localize({ bundle: 'ash.artifacts', key: 'bold' }, 'Bold')],
	[CellFormat.Italic, localize({ bundle: 'ash.artifacts', key: 'italic' }, 'Italic')],
	[CellFormat.Underline, localize({ bundle: 'ash.artifacts', key: 'underline' }, 'Underline')],
	[CellFormat.Strikethrough, localize({ bundle: 'ash.artifacts', key: 'strikethrough' }, 'Strikethrough')],
	[CellFormat.Left, localize({ bundle: 'ash.artifacts', key: 'alignLeft' }, 'Left')],
	[CellFormat.Center, localize({ bundle: 'ash.artifacts', key: 'alignCenter' }, 'Center')],
	[CellFormat.Right, localize({ bundle: 'ash.artifacts', key: 'alignRight' }, 'Right')],
	[CellFormat.Automatic, localize({ bundle: 'ash.artifacts', key: 'alignAutomatic' }, 'Automatic')],
	[CellFormat.Top, localize({ bundle: 'ash.artifacts', key: 'alignTop' }, 'Top')],
	[CellFormat.Middle, localize({ bundle: 'ash.artifacts', key: 'alignMiddle' }, 'Middle')],
	[CellFormat.Bottom, localize({ bundle: 'ash.artifacts', key: 'alignBottom' }, 'Bottom')],
	[CellFormat.Percent, localize({ bundle: 'ash.artifacts', key: 'percent' }, 'Percentage')],
	[CellFormat.BorderTop, localize({ bundle: 'ash.artifacts', key: 'borderTop' }, 'Top border')],
	[CellFormat.BorderRight, localize({ bundle: 'ash.artifacts', key: 'borderRight' }, 'Right border')],
	[CellFormat.BorderBottom, localize({ bundle: 'ash.artifacts', key: 'borderBottom' }, 'Bottom border')],
	[CellFormat.BorderLeft, localize({ bundle: 'ash.artifacts', key: 'borderLeft' }, 'Left border')],
]);

export function describeCellFormat(flags: number, colors?: CellColors, borders?: CellBorders): string[] {
	const labels = Array.from(cellFormatLabels).filter(([flag]) => flags & flag && !(flag & CellFormat.Borders)).map(([, label]) => label);
	for (const side of borderSides) {
		if (!(flags & borderFlags[side])) continue;
		const stroke = borders?.[side];
		const label = cellFormatLabels.get(borderFlags[side])!;
		labels.push(stroke ? [label, lineLabels[stroke.line], stroke.color].filter(Boolean).join(' ') : label);
	}
	if (flags & CellFormat.FontSize) labels.push(cellFontSize(flags) + ' pt');
	if (flags & CellFormat.Wrapping) labels.push(wrappingLabels.get(flags & CellFormat.Wrapping)!);
	if (colors?.text) labels.push(colorLabels.text + ' ' + colors.text);
	if (colors?.fill) labels.push(colorLabels.fill + ' ' + colors.fill);
	return labels;
}
