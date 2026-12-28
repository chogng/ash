import { flattenCanvasShapes, type CanvasShape } from '../model/canvasDocument.js';
import type { CanvasModel } from '../model/canvasModel.js';
import { canvasSelectionStyles, canvasTextFormatPatch, formatCanvasText, hasCanvasTextFormat, type CanvasTextToggle, replaceCanvasText, type CanvasTextRun, type CanvasTextShape, type CanvasTextStyle } from '../model/canvasText.js';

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
	public toggle(id: string, start: number, end: number, format: CanvasTextToggle): void {
		this.edit(id, shape => {
			const enable = !canvasSelectionStyles(shape, { start, end }).every(style => hasCanvasTextFormat(style, format));
			return formatCanvasText(shape, start, end, style => canvasTextFormatPatch(style, format, enable));
		});
	}

	public format(id: string, start: number, end: number, style: CanvasTextStyle, styleId?: string): void {
		this.edit(id, shape => formatCanvasText(shape, start, end, style, styleId));
	}
}
