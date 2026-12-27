import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ArtifactKindContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { artifactFloatingToolbarOptions } from '../../artifact/browser/artifactToolbarActions.js';
import { ContextKeyExpr, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Action2, MenuId, MenusRegistry, registerAction2, SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import type { CanvasInteraction } from './canvasEditorBrowser.js';
import type { CanvasEditorWidget } from './widget/canvasEditorWidget.js';
import type { IAction } from '../../../../base/common/actions.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2, type ILocalizedString } from '../../../../nls.js';
import { CanvasEditorMode, CanvasTool } from '../common/config/canvasEditorConfiguration.js';
import { ToolBarMenu } from '../../../../platform/actions/browser/toolbar.js';
import type { IFloatingToolbarOptions } from '../../../../platform/actions/browser/floatingToolbar.js';
import { DropdownWithPrimaryActionViewItem } from '../../../../platform/actions/browser/dropdownWithPrimaryActionViewItem.js';
import type { IContextMenuProvider } from '../../../../base/browser/contextmenu.js';
import type { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';

export const canvasLayerOrderOptions = [
	['front', localize('sessions.design.bringToFront', 'Bring to front')], ['back', localize('sessions.design.sendToBack', 'Send to back')],
	['forward', localize('sessions.design.bringForward', 'Bring forward')], ['backward', localize('sessions.design.sendBackward', 'Send backward')],
] as const;

export const canvasAlignmentOptions = [
	['horizontal', 'start', localize('sessions.design.alignLeft', 'Align left')], ['horizontal', 'center', localize('sessions.design.alignHorizontalCenter', 'Align horizontal centers')], ['horizontal', 'end', localize('sessions.design.alignRight', 'Align right')],
	['vertical', 'start', localize('sessions.design.alignTop', 'Align top')], ['vertical', 'center', localize('sessions.design.alignVerticalCenter', 'Align vertical centers')], ['vertical', 'end', localize('sessions.design.alignBottom', 'Align bottom')],
] as const;

const canvasToolActions = [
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

const currentMode = new RawContextKey<CanvasEditorMode | undefined>('sessions.design.toolbar.mode', undefined);
export const currentTool = new RawContextKey<CanvasTool | undefined>('sessions.design.toolbar.tool', undefined);
export const canSelectTool = new RawContextKey<boolean>('sessions.design.toolbar.canSelectTool', false);
export const canEditCanvas = new RawContextKey<boolean>('sessions.design.toolbar.canEdit', false);
const active = ContextKeyExpr.has(currentMode.key);
const standard = ContextKeyExpr.and(active, ContextKeyExpr.notEquals(ArtifactKindContext.key, 'whiteboard'));
export const whiteboard = ContextKeyExpr.and(active, ArtifactKindContext.isEqualTo('whiteboard'));
const toolbar = Menus.ArtifactFloatingToolbar;
const pointers = new MenuId('sessions.design.tool.pointer');
const shapes = new MenuId('sessions.design.tool.shape');
export const canvasModeMenu = new MenuId('sessions.design.mode');

export type CanvasTarget = CanvasEditorWidget | { readonly canvasEditor: CanvasEditorWidget; };

export function canvasEditor(target?: CanvasTarget): CanvasEditorWidget | undefined {
	const editor = target && typeof target === 'object' && ('canvasEditor' in target ? target.canvasEditor : target);
	return editor && !editor.isDisposed ? editor : undefined;
}

const modes = new Map<CanvasEditorMode, CanvasModeAction>();

export function registerCanvasModeAction(mode: CanvasEditorMode, action: CanvasModeAction): void {
	if (modes.has(mode)) throw new Error(`Duplicate canvas mode: ${mode}`);
	modes.set(mode, action);
	const { title, icon } = action;
	registerAction2(class SwitchCanvasMode extends Action2 {
		constructor() {
			const order = Object.values(CanvasEditorMode).indexOf(mode) + 1;
			super({
				id: `sessions.design.mode.${mode}`, title, icon, toggled: currentMode.isEqualTo(mode),
				menu: [{ id: toolbar, group: 'navigation_2', order, when: standard }, { id: canvasModeMenu, group: 'navigation', order }],
			});
		}
		override run(_accessor: ServicesAccessor, target?: CanvasTarget): void { canvasEditor(target)?.setMode(mode); }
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

MenusRegistry.appendMenuItems([
	{ id: toolbar, item: { submenu: pointers, title: localize2('sessions.design.pointerTools', 'Selection tools'), isSplitButton: true, when: standard, group: 'navigation_1', order: 0 } },
	{ id: toolbar, item: { submenu: shapes, title: localize2('sessions.design.shapeTools', 'Shape tools'), isSplitButton: true, when: standard, group: 'navigation_1', order: 1 } },
]);

for (const [tool, title, icon] of canvasToolActions) {
	const whiteboardOrder = [CanvasTool.Select, CanvasTool.Hand, CanvasTool.Text, CanvasTool.Pen].indexOf(tool);
	const group = tool === CanvasTool.Select || tool === CanvasTool.Hand ? pointers
		: tool === CanvasTool.Rectangle || tool === CanvasTool.Ellipse ? shapes : undefined;
	registerAction2(class SelectCanvasTool extends Action2 {
		constructor() {
			super({
				id: `sessions.design.tool.${tool}`, title, icon, toggled: currentTool.isEqualTo(tool), precondition: canSelectTool.isEqualTo(true),
				menu: [
					group ? { id: group, group: 'navigation', order: tool === CanvasTool.Select || tool === CanvasTool.Rectangle ? 0 : 1 }
						: { id: toolbar, group: 'navigation_1', order: tool === CanvasTool.Pen ? 2 : 3, when: standard },
					...(whiteboardOrder < 0 ? [] : [{ id: toolbar, group: 'navigation_1', order: whiteboardOrder, when: whiteboard }]),
				],
			});
		}
		override run(_accessor: ServicesAccessor, target?: CanvasTarget): void { canvasEditor(target)?.setTool(tool); }
	});
}

registerAction2(class AddCanvasFrame extends Action2 {
	constructor() {
		super({
			id: 'sessions.design.addFrame', title: localize2('sessions.design.addFrame', 'Add frame (F)'), icon: Lxicon.square,
			precondition: canEditCanvas.isEqualTo(true),
			menu: [{ id: toolbar, group: 'navigation_1', order: 4, when: standard }, { id: canvasModeMenu, group: 'navigation', order: 0 }],
		});
	}
	override run(_accessor: ServicesAccessor, target?: CanvasTarget): void { canvasEditor(target)?.addFrame(); }
});

registerAction2(class ImportCanvasImage extends Action2 {
	constructor() {
		super({
			id: 'sessions.design.importImage', title: localize2('sessions.design.importImage', 'Import image'), icon: Lxicon.add,
			precondition: canEditCanvas.isEqualTo(true), menu: { id: toolbar, group: 'navigation_1', order: 5, when: standard },
		});
	}
	override run(_accessor: ServicesAccessor, target?: CanvasTarget) { return canvasEditor(target)?.importImage(); }
});

/** The split buttons remember a preference independent of the active tool. */
export class CanvasEditorActions {
	private pointerTool = CanvasTool.Select;
	private shapeTool = CanvasTool.Rectangle;
	private readonly tool;
	private readonly mode;
	private readonly selectable;
	private readonly editable;

	constructor(private readonly context: IContextKeyService) {
		this.tool = currentTool.bindTo(context);
		this.mode = currentMode.bindTo(context);
		this.selectable = canSelectTool.bindTo(context);
		this.editable = canEditCanvas.bindTo(context);
	}

	update(tool: CanvasTool, mode: CanvasEditorMode, busy: boolean): void {
		if (tool === CanvasTool.Select || tool === CanvasTool.Hand) this.pointerTool = tool;
		if (tool === CanvasTool.Rectangle || tool === CanvasTool.Ellipse) this.shapeTool = tool;
		this.context.bufferChangeEvents(() => {
			this.tool.set(tool);
			this.mode.set(mode);
			this.selectable.set(!busy && canvasInteraction(mode) !== 'none');
			this.editable.set(!busy && canvasInteraction(mode) === 'edit');
		});
	}

	toolbarOptions(menus: IContextMenuProvider): Partial<IFloatingToolbarOptions> {
		return {
			contextKeyService: this.context,
			toolbarOptions: artifactFloatingToolbarOptions,
			responsiveBehavior: {
				overflowsLast: action => action.id.startsWith('sessions.design.') || this.isGroup(action),
				getOverflowAction: action => this.isGroup(action) ? this.dropdown(action) : action,
			},
			actionViewItemProvider: (action, options) => {
				if (!this.isGroup(action)) return undefined;
				const choice = action.item.submenu === pointers ? this.pointerTool : this.shapeTool;
				const primary = action.actions.find(item => item.id === 'sessions.design.tool.' + choice) ?? action.actions[0];
				return new DropdownWithPrimaryActionViewItem(primary, this.dropdown(action), action.actions, menus, { ...options, iconOnly: true });
			},
		};
	}

	private isGroup(action: IAction): action is SubmenuItemAction {
		return action instanceof SubmenuItemAction && (action.item.submenu === pointers || action.item.submenu === shapes);
	}

	private dropdown(action: SubmenuItemAction): ToolBarMenu {
		return new ToolBarMenu(action.id, action.label, action.actions, undefined, { enabled: action.actions.some(tool => tool.enabled) });
	}
}
