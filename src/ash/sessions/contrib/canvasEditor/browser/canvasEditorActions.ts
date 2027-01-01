import { standardShapes, type CanvasShapeDefinition } from './canvasShapeDefinitions.js';
import type { CanvasKind } from '../../canvas/common/canvasKinds.js';
import type { Constructor } from '../../../../platform/instantiation/common/descriptors.js';
import { getFocusedCanvasEditor } from './canvasEditorService.js';
import { Keybinding, logicalKey, type KeybindingChord } from '../../../../base/common/keybindings.js';
import { canvasEditable, canvasObjectWorkspace } from './widget/canvasObjectContext.js';
import { CanvasShapeActionViewItem } from './widget/canvasShapePicker.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ContextKeyExpr, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Action2, type IAction2Options, MenuId, MenuRegistry, registerAction2, SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import type { CanvasInteraction, ICanvasEditorContribution } from './canvasEditorBrowser.js';
import type { CanvasEditorWidget } from './widget/canvasEditorWidget.js';
import type { IAction } from '../../../../base/common/actions.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2, type ILocalizedString } from '../../../../nls.js';
import { CanvasEditorMode, CanvasTool } from '../common/canvasEditorModes.js';
import { ToolBarMenu } from '../../../../platform/actions/browser/toolbar.js';
import type { IFloatingToolbarOptions } from '../../../../platform/actions/browser/floatingToolbar.js';
import { DropdownWithPrimaryActionViewItem } from '../../../../platform/actions/browser/dropdownWithPrimaryActionViewItem.js';
import type { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import type { IContextMenuProvider } from '../../../../base/browser/contextmenu.js';
import type { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';

export const canvasLayerOrderOptions = [
	['front', localize('sessions.design.bringToFront', 'Bring to front'), 'bringToFront', 'BracketRight'],
	['back', localize('sessions.design.sendToBack', 'Send to back'), 'sendToBack', 'BracketLeft'],
	['forward', localize('sessions.design.bringForward', 'Bring forward'), 'bringForward', 'BracketRight'],
	['backward', localize('sessions.design.sendBackward', 'Send backward'), 'sendBackward', 'BracketLeft'],
] as const;

export const canvasBooleanOperations = [
	['union', () => localize('sessions.design.vectorUnion', 'Union selection'), 'KeyU'],
	['subtract', () => localize('sessions.design.vectorSubtract', 'Subtract selection'), 'KeyS'],
	['intersect', () => localize('sessions.design.vectorIntersect', 'Intersect selection'), 'KeyI'],
	['exclude', () => localize('sessions.design.vectorExclude', 'Exclude selection'), 'KeyE'],
] as const;
export const canvasVectorFlatten = () => localize('sessions.design.vectorFlatten', 'Flatten selection');
export const canvasVectorOutline = () => localize('sessions.design.vectorOutline', 'Outline stroke');

export const canvasAlignmentOptions = [
	['horizontal', 'start', localize('sessions.design.alignLeft', 'Align left')], ['horizontal', 'center', localize('sessions.design.alignHorizontalCenter', 'Align horizontal centers')], ['horizontal', 'end', localize('sessions.design.alignRight', 'Align right')],
	['vertical', 'start', localize('sessions.design.alignTop', 'Align top')], ['vertical', 'center', localize('sessions.design.alignVerticalCenter', 'Align vertical centers')], ['vertical', 'end', localize('sessions.design.alignBottom', 'Align bottom')],
] as const;

export function canvasShortcut(key: KeybindingChord, ...secondary: KeybindingChord[]) {
	return {
		primary: Keybinding.single(key), secondary: secondary.map(key => Keybinding.single(key)),
		when: ContextKeyExpr.has('sessionsDesignCanvasActive'), priority: 1100,
	};
}

/** Page editors supply their own drawing tools and zoom commands. */
export function canvasBoardShortcut(key: KeybindingChord, ...secondary: KeybindingChord[]) {
	const shortcut = canvasShortcut(key, ...secondary);
	return { ...shortcut, when: ContextKeyExpr.and(shortcut.when, ContextKeyExpr.not('sessionsCanvasPageBased')) };
}

export interface CanvasModeAction {
	readonly contribution?: Constructor<ICanvasEditorContribution>;
	readonly title: ILocalizedString;
	readonly icon: Icon;
	readonly help?: () => string;
	readonly interaction?: CanvasInteraction;
	readonly requiresFullBoard?: boolean;
	readonly acceptsAssets?: boolean;
}

const currentMode = new RawContextKey<CanvasEditorMode | undefined>('sessions.design.toolbar.mode', undefined);
export const currentTool = new RawContextKey<CanvasTool | undefined>('sessions.design.toolbar.tool', undefined);
export const canSelectTool = new RawContextKey<boolean>('sessions.design.toolbar.canSelectTool', false);
export const canEditCanvas = new RawContextKey<boolean>('sessions.design.toolbar.canEdit', false);
export const activeCanvasMode = ContextKeyExpr.has(currentMode.key);
const designToolbar = ContextKeyExpr.and(activeCanvasMode, canvasObjectWorkspace.isEqualTo('design'));
const toolbar = Menus.ArtifactFloatingToolbar;
export const canvasPointerMenu = new MenuId('sessions.design.tool.pointer');
export const canvasPointerToolsTitle = localize2('sessions.design.pointerTools', 'Selection tools');
export const canvasShapeToolsTitle = localize2('sessions.design.shapeTools', 'Shape tools');
const shapes = Menus.CanvasShapes;
export const canvasModeMenu = new MenuId('sessions.design.mode');

function registerToolAction(options: IAction2Options, run: (editor: CanvasEditorWidget) => unknown): void {
	registerAction2(class extends Action2 {
		constructor() { super(options); }
		override run(accessor: ServicesAccessor, editor?: CanvasEditorWidget) {
			const shortcut = editor === undefined && !!options.keybinding;
			if (shortcut) editor = getFocusedCanvasEditor(accessor);
			if (!editor || typeof editor.canRun !== 'function' || !editor.canRun(options.precondition) || (shortcut && editor.isGesturing)) return undefined;
			return run(editor);
		}
	});
}

const modes = new Map<CanvasEditorMode, CanvasModeAction>();

export function registerCanvasModeAction(mode: CanvasEditorMode, action: CanvasModeAction): void {
	if (modes.has(mode)) throw new Error(`Duplicate canvas mode: ${mode}`);
	modes.set(mode, action);
	const { title, icon } = action;
	const order = Object.values(CanvasEditorMode).indexOf(mode) + 1;
	registerToolAction({
		id: 'sessions.design.mode.' + mode, title, icon, toggled: currentMode.isEqualTo(mode),
		menu: [{ id: toolbar, group: 'navigation_2', order, when: designToolbar }, { id: canvasModeMenu, group: 'navigation', order }],
	}, editor => editor.setMode(mode));
}

export function getCanvasMode(mode: CanvasEditorMode) {
	return modes.get(mode);
}

export function canvasContextMenuHelp(): string {
	return localize('sessions.design.contextMenuHelp', 'Right-click the canvas background for insertion, history and file actions. Right-click an object for selection and path commands. Shift+F10 or the Menu key opens the menu for the current selection. Escape returns focus to the canvas.');
}

export function canvasModeHelp(): string {
	return Object.values(CanvasEditorMode).map(mode => modes.get(mode)?.help?.()).filter(Boolean).map(text => '\n\n' + text).join('');
}

registerCanvasModeAction(CanvasEditorMode.Draw, { title: localize2('sessions.design.drawMode', 'Draw'), icon: Lxicon.edit });
registerCanvasModeAction(CanvasEditorMode.Design, { title: localize2('sessions.design.designMode', 'Design'), icon: Lxicon.designLarge });

const toolActions = [
	[CanvasTool.Select, localize2('sessions.design.selectTool', 'Select (V)'), Lxicon.cursor, canvasShortcut(logicalKey('v')), localize2('sessions.shortcuts.selectTool', 'Switch to the selection tool'), Lxicon.cursorFilled],
	[CanvasTool.Hand, localize2('sessions.design.handTool', 'Move canvas (H)'), Lxicon.hand, canvasBoardShortcut(logicalKey('h')), localize2('sessions.shortcuts.handTool', 'Switch to the hand tool')],
	[CanvasTool.Pen, localize2('sessions.design.penTool', 'Pen (P)'), Lxicon.pen, canvasBoardShortcut(logicalKey('p')), localize2('sessions.shortcuts.penTool', 'Switch to the pen tool')],
	[CanvasTool.Text, localize2('sessions.design.textTool', 'Text (T)'), Lxicon.text, canvasBoardShortcut(logicalKey('t')), localize2('sessions.shortcuts.textTool', 'Switch to the text tool')],
] as const;
export const canvasToolCommands = new Map(toolActions.map(([tool, title, icon, keybinding, label, selectedIcon]) => [tool, {
	id: 'sessions.design.tool.' + tool, title, icon, keybinding, metadata: label && { description: title, title: label },
	toggled: { condition: currentTool.isEqualTo(tool), icon: selectedIcon }, precondition: canSelectTool.isEqualTo(true),
}] as const));
const preferredShape = new RawContextKey<string | undefined>('sessions.canvas.toolbar.shape', undefined);

export function canvasShapeAction(shape: CanvasShapeDefinition) {
	return { shapeId: shape.id, title: shape.label, icon: 'id' in shape.icon ? shape.icon : undefined, toggled: preferredShape.isEqualTo(shape.id) };
}

function supportsShape(id: string) {
	return ContextKeyExpr.has('sessions.canvas.shapes.' + id);
}

export function canvasShapeCommand(shape: CanvasShapeDefinition) {
	return {
		id: 'sessions.design.tool.' + shape.id, ...canvasShapeAction(shape),
		precondition: ContextKeyExpr.and(canEditCanvas.isEqualTo(true), supportsShape(shape.id)),
	};
}

// The existing board commands resolve their definition against the originating editor.
for (const shape of standardShapes) {
	registerToolAction(canvasShapeCommand(shape), editor => editor.startShape(shape.id));
}

export function registerCanvasShapeMenu(kind: CanvasKind, definitions: readonly CanvasShapeDefinition[]): void {
	const when = ContextKeyExpr.and(activeCanvasMode, canvasObjectWorkspace.isEqualTo(kind));
	definitions.forEach((shape, order) => {
		let command = canvasShapeCommand(shape);
		if (!standardShapes.includes(shape)) {
			command = { ...command, id: `sessions.${kind}.shape.${shape.id}`, precondition: ContextKeyExpr.and(when, command.precondition) };
			registerToolAction(command, editor => editor.startShape(shape.id));
		}
		MenuRegistry.appendMenuItem(shapes, { command, group: 'navigation', order, when });
	});
}

for (const [tool, command] of canvasToolCommands) {
	const pointer = tool === CanvasTool.Select || tool === CanvasTool.Hand;
	registerToolAction({
		...command,
		menu: pointer ? { id: canvasPointerMenu, group: 'navigation', order: tool === CanvasTool.Select ? 0 : 1 } : undefined,
	}, editor => editor.setTool(tool));
}

const addFrameTitle = localize2('sessions.design.addFrame', 'Add frame (F)');
export const canvasAddFrameCommand = {
	id: 'sessions.design.addFrame', title: addFrameTitle, metadata: { description: addFrameTitle, title: localize2('sessions.shortcuts.addFrame', 'Add a frame') }, icon: Lxicon.frame,
	precondition: canEditCanvas.isEqualTo(true),
} as const;
registerToolAction({
	...canvasAddFrameCommand, keybinding: canvasBoardShortcut(logicalKey('f')),
	menu: { id: canvasModeMenu, group: 'navigation', order: 0 },
}, editor => editor.addFrame());

const importImageTitle = localize2('sessions.design.importImage', 'Import image');
export const canvasImportImageCommand = {
	id: 'sessions.design.importImage', title: importImageTitle, metadata: { description: importImageTitle, title: localize2('sessions.shortcuts.importImage', 'Import an image') }, icon: Lxicon.imageSimple,
	precondition: canvasEditable.isEqualTo(true),
} as const;
registerToolAction({
	...canvasImportImageCommand, keybinding: canvasShortcut(logicalKey('i')),
	menu: { id: Menus.CanvasContext, group: 'navigation', order: 10 },
}, editor => editor.importImage());

// Toolbar tools wait for a click or drag. Shortcuts insert at the viewport center.
for (const [id, title, key, kind] of [
	['addRectangle', localize2('sessions.shortcuts.addRectangle', 'Add a rectangle'), 'r', 'rectangle'],
	['addEllipse', localize2('sessions.shortcuts.addEllipse', 'Add an ellipse'), 'e', 'ellipse'],
] as const) {
	registerToolAction({
		id: 'sessions.design.' + id, title, precondition: ContextKeyExpr.and(canEditCanvas.isEqualTo(true), supportsShape(kind)), keybinding: canvasBoardShortcut(logicalKey(key)),
	}, editor => editor.addShape(kind));
}

registerToolAction({
	id: 'sessions.design.addToSelection', title: localize2('sessions.shortcuts.addToSelection', 'Add the next layer to the selection'),
	precondition: canSelectTool.isEqualTo(true), keybinding: canvasShortcut(logicalKey('n')),
}, editor => editor.selectNextLayer());

for (const [id, title, keybinding, step] of [
	['zoomIn', localize2('sessions.shortcuts.zoomIn', 'Zoom in'), canvasBoardShortcut(logicalKey('='), logicalKey('+'), logicalKey('+', { shiftKey: true })), 1],
	['zoomOut', localize2('sessions.shortcuts.zoomOut', 'Zoom out'), canvasBoardShortcut(logicalKey('-'), logicalKey('_'), logicalKey('_', { shiftKey: true })), -1],
	['resetZoom', localize2('sessions.shortcuts.resetZoom', 'Reset the canvas view'), canvasBoardShortcut(logicalKey('0')), 0],
] as const) {
	registerToolAction({
		id: 'sessions.design.' + id, title, precondition: canSelectTool.isEqualTo(true), keybinding,
	}, editor => editor.zoomAtCenter(step));
}

/** The split buttons remember a preference independent of the active tool. */
export class CanvasEditorActions {
	private pointerTool: CanvasTool.Select | CanvasTool.Hand = CanvasTool.Select;
	private readonly shape;
	private readonly tool;
	private readonly mode;
	private readonly selectable;
	private readonly editable;

	constructor(private readonly context: IContextKeyService, private readonly definitions: readonly CanvasShapeDefinition[]) {
		this.shape = preferredShape.bindTo(context);
		this.shape.set(definitions[0]?.id);
		for (const definition of definitions) context.setContext('sessions.canvas.shapes.' + definition.id, true);
		this.tool = currentTool.bindTo(context);
		this.mode = currentMode.bindTo(context);
		this.selectable = canSelectTool.bindTo(context);
		this.editable = canEditCanvas.bindTo(context);
	}

	get preferredShape(): CanvasShapeDefinition | undefined {
		return this.definitions.find(definition => definition.id === this.shape.get());
	}

	chooseShape(id: string): void {
		this.shape.set(id);
	}

	update(tool: CanvasTool, mode: CanvasEditorMode, busy: boolean): void {
		if (tool === CanvasTool.Select || tool === CanvasTool.Hand) this.pointerTool = tool;
		this.context.bufferChangeEvents(() => {
			this.tool.set(tool);
			this.mode.set(mode);
			const interaction = getCanvasMode(mode)?.interaction ?? 'edit';
			this.selectable.set(!busy && interaction !== 'none');
			this.editable.set(!busy && interaction === 'edit');
		});
	}

	toolbarOptions(
		menus: IContextMenuProvider,
		views: IContextViewService,
		focusCanvas: () => void,
		extra?: Pick<IFloatingToolbarOptions, 'actionViewItemProvider' | 'responsiveBehavior'>,
	): Partial<IFloatingToolbarOptions> {
		return {
			contextKeyService: this.context,
			responsiveBehavior: {
				overflowsLast: action => action.id.startsWith('sessions.design.') || this.isGroup(action) || !!extra?.responsiveBehavior?.overflowsLast?.(action),
				getOverflowAction: (action, getAnchor) => this.isGroup(action) ? this.dropdown(action)
					: extra?.responsiveBehavior?.getOverflowAction?.(action, getAnchor) ?? action,
				...extra?.responsiveBehavior && {
					...extra.responsiveBehavior,
					overflowsLast: action => action.id.startsWith('sessions.design.') || this.isGroup(action) || !!extra.responsiveBehavior?.overflowsLast?.(action),
					getOverflowAction: (action, getAnchor) => this.isGroup(action) ? this.dropdown(action)
						: extra.responsiveBehavior?.getOverflowAction?.(action, getAnchor) ?? action,
				},
			},
			actionViewItemProvider: (action, options) => {
				if (!this.isGroup(action)) return extra?.actionViewItemProvider?.(action, options);
				if (action.item.submenu === shapes) {
					return new CanvasShapeActionViewItem(this.dropdown(action), views, options, this.definitions, this.tool.get() === CanvasTool.Shape, id => {
						this.chooseShape(id);
						focusCanvas();
					});
				}
				const primary = action.actions.find(item => item.id === canvasToolCommands.get(this.pointerTool)!.id) ?? action.actions[0];
				return new DropdownWithPrimaryActionViewItem(primary, this.dropdown(action), action.actions, menus, { ...options, iconOnly: true });
			},
		};
	}

	private isGroup(action: IAction): action is SubmenuItemAction {
		return action instanceof SubmenuItemAction && (action.item.submenu === canvasPointerMenu || action.item.submenu === shapes);
	}

	private dropdown(action: SubmenuItemAction): ToolBarMenu {
		return new ToolBarMenu(action.id, action.label, action.actions, action.icon, { enabled: action.actions.some(tool => tool.enabled) });
	}
}
