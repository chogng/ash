import { flattenCanvasShapes, type CanvasShape } from '../model/canvasDocument.js';
import type { CanvasModel } from '../model/canvasModel.js';
import { canvasTextSegments, formatCanvasText, replaceCanvasText, type CanvasTextRun, type CanvasTextShape, type CanvasTextStyle } from '../model/canvasText.js';

/** Content and character formatting enter the same model transaction as all other edits. */
export class TextCommands {
	constructor(private readonly model: CanvasModel) { }
	public get(id: string): CanvasTextShape | undefined {
		const shape = flattenCanvasShapes(this.model.value.shapes).find(shape => shape.id === id);
		return shape?.kind === 'text' ? shape : undefined;
	}
	private edit(id: string, update: (shape: CanvasTextShape) => CanvasTextShape, undoGroup?: object): void {
		const visit = (shape: CanvasShape): CanvasShape => shape.id === id && shape.kind === 'text' ? update(shape) : shape.kind === 'frame' || shape.kind === 'group' ? { ...shape, children: shape.children.map(visit) } : shape;
		this.model.applyEdit(this.model.value.shapes.map(visit), undefined, undefined, undoGroup);
	}
	public replace(id: string, start: number, end: number, text: string, style?: CanvasTextStyle, undoGroup?: object, runs?: readonly CanvasTextRun[]): void {
		this.edit(id, shape => replaceCanvasText(shape, start, end, text, style, runs), undoGroup);
	}
	public toggle(id: string, start: number, end: number, format: 'bold' | 'italic' | 'underline'): void {
		this.edit(id, shape => {
			const runs = canvasTextSegments(shape, start, end);
			const enabled = runs.every(run => {
				const style = { ...shape, ...run.style };
				return format === 'bold' ? (style.fontWeight ?? 400) >= 600 : format === 'italic' ? style.fontStyle === 'italic' : style.textDecoration?.includes('underline');
			});
			let result = shape;
			for (const run of runs) {
				const style = { ...shape, ...run.style };
				const strike = style.textDecoration?.includes('line-through');
				const patch: CanvasTextStyle = format === 'bold' ? { fontWeight: enabled ? 400 : 700 } : format === 'italic' ? { fontStyle: enabled ? 'normal' : 'italic' } : { textDecoration: enabled ? strike ? 'line-through' : 'none' : strike ? 'underline line-through' : 'underline' };
				result = formatCanvasText(result, run.start, run.end, patch);
			}
			return result;
		});
	}

	public format(id: string, start: number, end: number, style: CanvasTextStyle, styleId?: string): void {
		this.edit(id, shape => formatCanvasText(shape, start, end, style, styleId));
	}
}
