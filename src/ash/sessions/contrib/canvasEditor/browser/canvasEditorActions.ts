import type { Icon } from '../../../../base/common/icon.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import type { CanvasInteraction } from './canvasEditorBrowser.js';
import type { CanvasEditorWidget } from './widget/canvasEditorWidget.js';
import type { IAction } from '../../../../base/common/actions.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize2, type ILocalizedString } from '../../../../nls.js';
import { CanvasEditorMode, CanvasTool } from '../common/config/canvasEditorConfiguration.js';
import type { ArtifactToolbarAction } from '../../artifact/browser/widget/artifactToolbar.js';

export const canvasToolActions = [
	[CanvasTool.Select, localize2('sessions.design.selectTool', 'Select (V)'), Lxicon.cursor2],
	[CanvasTool.Hand, localize2('sessions.design.handTool', 'Move canvas (H)'), Lxicon.hand],
	[CanvasTool.Rectangle, localize2('sessions.design.rectangle', 'Rectangle'), Lxicon.square],
	[CanvasTool.Ellipse, localize2('sessions.design.ellipse', 'Ellipse'), Lxicon.circleLarge],
	[CanvasTool.Pen, localize2('sessions.design.penTool', 'Pen (P)'), Lxicon.pen],
	[CanvasTool.Text, localize2('sessions.design.textTool', 'Text (T)'), Lxicon.text],
] as const;

export interface CanvasModeAction {
	readonly title: ILocalizedString;
	readonly icon: Icon;
	readonly help?: () => string;
	readonly interaction?: CanvasInteraction;
}

const modes = new Map<CanvasEditorMode, CanvasModeAction>();

export function registerCanvasModeAction(mode: CanvasEditorMode, action: CanvasModeAction): void {
	if (modes.has(mode)) throw new Error(`Duplicate canvas mode: ${mode}`);
	modes.set(mode, action);
	const { title, icon } = action;
	registerAction2(class SwitchCanvasMode extends Action2 {
		constructor() { super({ id: `sessions.design.mode.${mode}`, title, icon }); }
		public override run(_accessor: ServicesAccessor, editor: CanvasEditorWidget): void { editor.setMode(mode); }
	});
}

export function canvasInteraction(mode: CanvasEditorMode): CanvasInteraction {
	return modes.get(mode)?.interaction ?? 'edit';
}

export function canvasModeHelp(): string {
	return Object.values(CanvasEditorMode).map(mode => modes.get(mode)?.help?.()).filter(Boolean).map(text => '\n\n' + text).join('');
}

registerCanvasModeAction(CanvasEditorMode.Draw, { title: localize2('sessions.design.drawMode', 'Draw'), icon: Lxicon.pen });
registerCanvasModeAction(CanvasEditorMode.Design, { title: localize2('sessions.design.designMode', 'Design'), icon: Lxicon.design });

export const canvasDocumentActions = [
	['addFrame', localize2('sessions.design.addFrame', 'Add frame (F)'), Lxicon.square],
	['importImage', localize2('sessions.design.importImage', 'Import image'), Lxicon.add],
] as const;

type CanvasDocumentAction = typeof canvasDocumentActions[number][0];

export type CanvasToolLayout = (tools: ReadonlyMap<CanvasTool, IAction>, documents: ReadonlyMap<CanvasDocumentAction, IAction>, modes: readonly IAction[]) => readonly ArtifactToolbarAction[];

/** Projects editor state into actions and remembers the primary choice in each tool group. */
export class CanvasEditorActions {
	private pointerTool = CanvasTool.Select;
	private shapeTool = CanvasTool.Rectangle;
	private renderedState: { readonly tool: CanvasTool; readonly mode: CanvasEditorMode; readonly isBusy: boolean; } | undefined;

	constructor(
		private readonly selectTool: (tool: CanvasTool) => unknown,
		private readonly selectMode: (mode: CanvasEditorMode) => unknown,
		private readonly runDocumentAction: (action: CanvasDocumentAction) => unknown,
	) { }

	invalidateLabels(): void { this.renderedState = undefined; }

	update(tool: CanvasTool, mode: CanvasEditorMode, isBusy: boolean, layout?: CanvasToolLayout): { readonly tools: readonly ArtifactToolbarAction[]; readonly modes: readonly IAction[]; } | undefined {
		if (this.renderedState?.tool === tool && this.renderedState.mode === mode && this.renderedState.isBusy === isBusy) return undefined;
		this.renderedState = { tool, mode, isBusy };
		if (tool === CanvasTool.Select || tool === CanvasTool.Hand) this.pointerTool = tool;
		if (tool === CanvasTool.Rectangle || tool === CanvasTool.Ellipse) this.shapeTool = tool;

		const interaction = canvasInteraction(mode);
		const canEdit = !isBusy && interaction !== 'none';
		const tools = new Map<CanvasTool, IAction>(canvasToolActions.map(([id, title, icon]) => {
			const label = title.value;
			return [id, { id: `sessions.design.tool.${id}`, label, tooltip: label, icon, checked: id === tool, enabled: canEdit, run: () => this.selectTool(id) }];
		}));
		const documentActions = canvasDocumentActions.map(([id, title, icon]) => {
			const label = title.value;
			return { id: `sessions.design.${id}`, label, tooltip: label, icon, enabled: canEdit && interaction === 'edit', run: () => this.runDocumentAction(id) };
		});
		const modeActions = Object.values(CanvasEditorMode).filter(id => modes.has(id)).map(id => {
			const { title, icon } = modes.get(id)!;
			const label = title.value;
			return { id: `sessions.design.mode.${id}`, label, tooltip: label, icon, checked: id === mode, enabled: true, run: () => this.selectMode(id) };
		});
		if (layout) {
			const documents = new Map(canvasDocumentActions.map(([id], index) => [id, documentActions[index]]));
			return { tools: layout(tools, documents, modeActions), modes: [] };
		}
		return {
			tools: [
				{
					...tools.get(this.pointerTool)!,
					id: 'sessions.design.tool.pointer',
					dropdown: { label: localize2('sessions.design.pointerTools', 'Selection tools').value, actions: [tools.get(CanvasTool.Select)!, tools.get(CanvasTool.Hand)!] },
				},
				{
					...tools.get(this.shapeTool)!,
					id: 'sessions.design.tool.shape',
					dropdown: { label: localize2('sessions.design.shapeTools', 'Shape tools').value, actions: [tools.get(CanvasTool.Rectangle)!, tools.get(CanvasTool.Ellipse)!] },
				},
				tools.get(CanvasTool.Pen)!,
				tools.get(CanvasTool.Text)!,
				...documentActions,
			],
			modes: modeActions,
		};
	}
}
