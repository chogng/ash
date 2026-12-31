export enum CanvasTool {
	Select = 'select',
	Hand = 'hand',
	Rectangle = 'rectangle',
	RoundedRectangle = 'roundedRectangle',
	Ellipse = 'ellipse',
	Diamond = 'diamond',
	ArrowRight = 'arrowRight',
	ArrowLeft = 'arrowLeft',
	ArrowUp = 'arrowUp',
	ArrowDown = 'arrowDown',
	Line = 'line',
	Connector = 'connector',
	Pen = 'pen',
	Text = 'text',
}

export type CanvasShapeTool = Exclude<CanvasTool, CanvasTool.Select | CanvasTool.Hand | CanvasTool.Pen | CanvasTool.Text>;

export function isCanvasShapeTool(tool: CanvasTool | undefined): tool is CanvasShapeTool {
	return tool !== undefined && tool !== CanvasTool.Select && tool !== CanvasTool.Hand && tool !== CanvasTool.Pen && tool !== CanvasTool.Text;
}

export enum CanvasEditorMode {
	Draw = 'draw',
	Design = 'design',
	Motion = 'motion',
	Code = 'code',
	Scene = 'scene',
}
