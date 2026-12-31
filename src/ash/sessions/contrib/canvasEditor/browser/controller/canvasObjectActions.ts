import { isCanvasColor, withCanvasPaintColor } from '../../../canvas/common/model/canvasPaint.js';
import { saveToLibrary } from '../../../assets/browser/assetsActions.js';
import { getCanvasImage } from '../../../canvas/common/model/canvasShapes.js';
import { canvasCanSaveToLibrary, canvasObjectType, canvasFillCommand, canvasObjectFill, canvasObjectStroke, canvasCanLock, canvasCanModify, canvasCanPaintRegions, canvasEditingHandles, canvasCanScale, canvasLocked, canvasCanArrange, canvasCanDistribute, canvasCanGroup, canvasCanReorder, canvasCanUngroup, canvasObjectSelection } from '../widget/canvasObjectContext.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { localize } from '../../../../../nls.js';
import { IAgentWorkbenchLayoutService } from '../../../../browser/workbench.js';
import { Color } from '../../../../../base/common/color.js';
import { ContextKeyExpr, type ContextKeyExpression } from '../../../../../platform/contextkey/common/contextkey.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { canvasFillTarget } from '../canvasDocumentOptions.js';
import { logicalKey, physicalKey } from '../../../../../base/common/keybindings.js';
import { registerCanvasAction, registerCanvasLayoutAction } from './canvasActions.js';
import { type IAction2Options, type MenuId, MenusRegistry } from '../../../../../platform/actions/common/actions.js';
import type { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { toggleArtifactDetails } from '../../../artifact/browser/artifactProperties.js';
import type { CanvasShape } from '../../../canvas/common/model/canvasDocument.js';
import { canvasBoardShortcut, canvasShortcut, canvasAlignmentOptions, canvasBooleanOperations, canvasLayerOrderOptions, canvasVectorFlatten, canvasVectorOutline } from '../canvasEditorActions.js';
import type { CanvasEditorWidget } from '../widget/canvasEditorWidget.js';

type ObjectAction = Pick<IAction2Options, 'id' | 'title' | 'icon'> & {
	readonly menu?: MenuId;
	readonly contextMenu?: { group: string; order: number; };
	readonly group: string;
	readonly order: number;
	readonly when?: ContextKeyExpression;
};

export function registerCanvasObjectAction(
	{ menu = Menus.CanvasObjectToolbar, group, order, when, contextMenu, ...command }: ObjectAction,
	run: (editor: CanvasEditorWidget, shapes: readonly CanvasShape[], accessor: ServicesAccessor) => unknown,
): void {
	const toolbarOnly = menu === Menus.CanvasObjectToolbar && !contextMenu;
	const enabled = ContextKeyExpr.and((toolbarOnly ? canvasObjectSelection : canvasCanModify).isEqualTo(true), when);
	const placement = { id: menu, group, order, when: menu === Menus.CanvasObjectToolbar ? ContextKeyExpr.and(canvasObjectSelection.isEqualTo(true), when) : when };
	registerCanvasAction({
		...command, precondition: enabled, menu: contextMenu ? [placement, { id: Menus.CanvasObjectContext, ...contextMenu, when }] : placement,
	}, (editor, accessor) => {
		const shapes = toolbarOnly ? editor.objectContext.toolbarSelection : editor.objectContext.current;
		if (shapes) return run(editor, shapes, accessor);
		return undefined;
	});
}

// The visible button is a ColorPicker. Overflow and keyboard activation can also enter a value.
registerCanvasObjectAction({
	id: canvasFillCommand, title: localize('sessions.design.fill', 'Fill'), icon: Lxicon.fillColor,
	group: 'navigation_1', order: 1, when: canvasObjectFill.isEqualTo(true),
}, async (editor, shapes, accessor) => {
	const shape = canvasFillTarget(editor.workingCopy.kind, shapes[0]);
	const { commands, selection } = editor;
	const value = await accessor.get(IQuickInputService).input({
		title: localize('sessions.design.fillColor', 'Fill color'), value: editor.objectContext.fillColor,
		validateInput: async value => isCanvasColor(value.trim()) ? undefined : localize('sessions.artifacts.canvas.invalidColor', 'Enter a color as #RRGGBB or #RRGGBBAA.'),
	});
	if (value && editor.objectContext.toolbarSelection === shapes) {
		const color = Color.Format.CSS.parseHex(value.trim());
		if (color) commands.updateShape(withCanvasPaintColor(shape, selection.paintId, selection.gradientStopId, Color.Format.CSS.formatHexA(color, true)));
	}
});
registerCanvasObjectAction({
	id: 'sessions.canvas.object.strokeWidth', title: localize('sessions.design.strokeWidth', 'Stroke width'), icon: Lxicon.menuLarge,
	group: 'navigation_1', order: 2, when: canvasObjectStroke.isEqualTo(true),
}, async (editor, shapes, accessor) => {
	const shape = canvasFillTarget(editor.workingCopy.kind, shapes[0]);
	if (shape.kind !== 'path') return;
	const valid = (input: string) => !!input.trim() && Number.isFinite(Number(input)) && Number(input) >= 0;
	const value = await accessor.get(IQuickInputService).input({
		title: localize('sessions.design.strokeWidth', 'Stroke width'), value: String(shape.strokeWidth),
		validateInput: async value => valid(value) ? undefined : localize('sessions.artifacts.canvas.invalidStroke', 'Enter a width of zero or more.'),
	});
	if (value && valid(value) && editor.objectContext.toolbarSelection === shapes) editor.commands.updateShape({ ...shape, strokeWidth: Number(value) });
});
registerCanvasObjectAction({
	id: 'sessions.canvas.object.opacity', title: localize('sessions.design.layerOpacityPercent', 'Layer opacity (%)'), icon: Lxicon.colorScale,
	group: 'navigation_1', order: 3, when: ContextKeyExpr.notEquals(canvasObjectType.key, 'placeholder'),
}, async (editor, shapes, accessor) => {
	const initial = shapes[0].opacity ?? 1;
	const valid = (input: string) => !!input.trim() && Number(input) >= 0 && Number(input) <= 100;
	const value = await accessor.get(IQuickInputService).input({
		title: localize('sessions.design.layerOpacityPercent', 'Layer opacity (%)'),
		value: shapes.every(shape => (shape.opacity ?? 1) === initial) ? String(Number((initial * 100).toFixed(2))) : '',
		validateInput: async value => valid(value) ? undefined : localize('sessions.artifacts.canvas.invalidOpacity', 'Enter a percentage from 0 to 100.'),
	});
	if (value && valid(value) && editor.objectContext.toolbarSelection === shapes) editor.commands.updateShapes(shapes.map(shape => ({ ...shape, opacity: Number(value) / 100 })));
});

const image = canvasObjectType.isEqualTo('image');
registerCanvasObjectAction({
	id: 'sessions.canvas.image.replace', title: localize('sessions.artifacts.canvas.replaceImage', 'Replace image'), icon: Lxicon.arrowSwap,
	group: 'navigation_1', order: 0, when: image, contextMenu: { group: 'navigation', order: 0 },
}, (editor, [shape]) => editor.replaceImage(shape));
registerCanvasObjectAction({
	id: 'sessions.canvas.image.crop', title: localize('sessions.design.imageCrop', 'Image crop'), icon: Lxicon.frame,
	group: 'navigation_1', order: 1, when: image, contextMenu: { group: 'navigation', order: 1 },
}, (editor, shapes, accessor) => {
	editor.focus();
	accessor.get(IAgentWorkbenchLayoutService).showPart('auxiliarybar');
	if (editor.objectContext.current === shapes) editor.properties.focusImageCrop();
});
registerCanvasObjectAction({
	id: 'sessions.canvas.image.resetCrop', title: localize('sessions.artifacts.canvas.resetCrop', 'Reset crop'), icon: Lxicon.refresh,
	group: '1_edit', order: 2, when: image, contextMenu: { group: 'navigation', order: 2 },
}, (editor, [shape]) => {
	if (shape.kind === 'image') editor.commands.updateShape({ ...shape, crop: { x: 0, y: 0, width: 1, height: 1 } });
	editor.focus();
});

registerCanvasObjectAction({
	id: 'sessions.canvas.object.saveToLibrary', title: localize('sessions.assets.saveSelection', 'Save to library'), icon: Lxicon.library,
	group: '1_edit', order: 3, contextMenu: { group: 'navigation', order: 3 }, when: canvasCanSaveToLibrary.isEqualTo(true),
}, ({ workingCopy }, [shape], accessor) => {
	if (shape.kind === 'text') return saveToLibrary(accessor, library => library.addText(shape.text));
	const media = getCanvasImage(workingCopy.model.value, shape);
	if (media && !media.version.video) return saveToLibrary(accessor, library => {
		const blob = new Blob([new Uint8Array(workingCopy.readMedia(media.version))], { type: media.version.mediaType });
		return library.addImage(blob, media.asset.name);
	});
	return undefined;
});

const reorder = canvasCanReorder.isEqualTo(true);
const showLayers = ContextKeyExpr.and(canvasObjectSelection.isEqualTo(true), reorder);
MenusRegistry.appendMenuItem(Menus.CanvasObjectToolbar, {
	submenu: Menus.CanvasObjectLayers, title: localize('sessions.design.layers', 'Layers'), icon: Lxicon.layers,
	group: 'navigation_2', order: 0, when: showLayers,
});
MenusRegistry.appendMenuItem(Menus.CanvasObjectContext, {
	submenu: Menus.CanvasObjectLayers, title: localize('sessions.design.layers', 'Layers'),
	group: '2_organize', order: 0, when: canvasCanReorder.isEqualTo(true),
});
for (const [order, [direction, title, name, key]] of canvasLayerOrderOptions.entries()) {
	const edge = direction === 'front' || direction === 'back';
	registerCanvasLayoutAction({
		id: 'sessions.design.' + name, title, precondition: reorder,
		menu: { id: Menus.CanvasObjectLayers, group: 'navigation', order, when: reorder },
	}, physicalKey(key, { primaryKey: true, shiftKey: edge }), editor => editor.reorderSelected(direction), edge ? physicalKey(key) : undefined);
}

const duplicate = { id: 'sessions.design.duplicate', title: localize('sessions.design.duplicate', 'Duplicate'), precondition: reorder };
registerCanvasLayoutAction(duplicate, logicalKey('d', { primaryKey: true }), editor => editor.duplicateSelected());
MenusRegistry.appendMenuItem(Menus.CanvasObjectContext, {
	command: duplicate, group: '3_copy', order: 5,
});
MenusRegistry.appendMenuItem(Menus.CanvasObjectToolbar, {
	command: { ...duplicate, icon: Lxicon.copy }, group: '1_edit', order: 1, when: showLayers,
});

const altShift = { altKey: true, shiftKey: true };
for (const [name, title, key, alternate] of [
	['vectorFlatten', canvasVectorFlatten, physicalKey('KeyF', altShift), physicalKey('KeyE', { primaryKey: true })],
	['vectorOutline', canvasVectorOutline, physicalKey('KeyO', { primaryKey: true, altKey: true }), physicalKey('KeyE', { primaryKey: true, shiftKey: true })],
	...canvasBooleanOperations.map(([name, title, key]) => ['vector' + name, title, physicalKey(key, altShift), undefined] as const),
] as const) {
	const id = 'sessions.design.' + name;
	registerCanvasLayoutAction({ id, title: title(), precondition: ContextKeyExpr.not('sessionsCanvasPageBased') }, key, editor => {
		const action = editor.properties.getActions().find(action => action.id === id);
		if (action?.enabled) return action.run();
		return undefined;
	}, alternate);
}

const menu = Menus.CanvasObjectAlignment;
const canAlign = canvasCanArrange.isEqualTo(true);
MenusRegistry.appendMenuItem(Menus.CanvasObjectToolbar, {
	submenu: menu, title: localize('sessions.artifacts.canvas.align', 'Align'), icon: Lxicon.alignLeft,
	group: 'navigation_2', order: 1, when: ContextKeyExpr.and(canvasObjectSelection.isEqualTo(true), canAlign),
});
MenusRegistry.appendMenuItem(Menus.CanvasObjectContext, {
	submenu: menu, title: localize('sessions.artifacts.canvas.align', 'Align'), group: '2_organize', order: 1, when: canAlign,
});
for (const [order, [axis, alignment, title]] of canvasAlignmentOptions.entries()) {
	registerCanvasObjectAction({
		id: 'sessions.canvas.align.' + axis + '.' + alignment, title, menu, group: '1_align', order, when: canAlign,
	}, (editor) => {
		editor.commands.align(editor.selection.ids, axis, alignment);
		editor.focus();
	});
}
for (const [axis, title] of [
	['horizontal', localize('sessions.design.distributeHorizontal', 'Distribute horizontal spacing')],
	['vertical', localize('sessions.design.distributeVertical', 'Distribute vertical spacing')],
] as const) {
	registerCanvasObjectAction({
		id: 'sessions.canvas.distribute.' + axis, title, menu, group: '2_distribute', order: axis === 'horizontal' ? 0 : 1,
		when: canvasCanDistribute.isEqualTo(true),
	}, (editor) => {
		editor.commands.distribute(editor.selection.ids, axis);
		editor.focus();
	});
}

for (const [id, title, icon, available] of [
	['group', localize('sessions.design.group', 'Group'), Lxicon.frame, canvasCanGroup],
	['ungroup', localize('sessions.design.ungroup', 'Ungroup'), Lxicon.splitHorizontal, canvasCanUngroup],
] as const) {
	const when = available.isEqualTo(true);
	registerCanvasAction({
		id: 'sessions.canvas.object.' + id, title, icon, precondition: when,
		menu: [
			{ id: Menus.CanvasObjectToolbar, group: 'navigation_1', order: 0, when: ContextKeyExpr.and(canvasObjectSelection.isEqualTo(true), when) },
			{ id: Menus.CanvasObjectContext, group: '2_organize', order: 2, when },
		],
		keybinding: [
			canvasShortcut(logicalKey('g', { primaryKey: true, shiftKey: id === 'ungroup' })),
			canvasBoardShortcut(logicalKey(id === 'group' ? 'g' : 'u')),
		],
	}, editor => id === 'group' ? editor.groupSelected() : editor.ungroupSelected());
}

registerCanvasAction({
	id: 'sessions.design.vectorPaintRegions', title: localize('sessions.shortcuts.paintRegions', 'Toggle painting vector regions'),
	precondition: ContextKeyExpr.and(canvasCanModify.isEqualTo(true), canvasCanPaintRegions.isEqualTo(true)),
	keybinding: canvasShortcut(physicalKey('KeyB', { shiftKey: true })),
}, editor => editor.togglePaintRegions());

const objects = canvasObjectSelection.isEqualTo(true);
MenusRegistry.appendMenuItem(Menus.CanvasObjectToolbar, {
	command: { id: toggleArtifactDetails, title: localize('sessions.artifacts.canvas.shapeProperties', 'Shape properties'), icon: Lxicon.settings },
	group: 'navigation_3', order: 1, when: objects,
});
for (const [id, title, locked] of [
	['lock', localize('sessions.artifacts.canvas.lock', 'Lock'), false],
	['unlock', localize('sessions.artifacts.canvas.unlock', 'Unlock'), true],
] as const) {
	const available = ContextKeyExpr.and(canvasCanLock.isEqualTo(true), canvasLocked.isEqualTo(locked));
	registerCanvasAction({
		id: 'sessions.canvas.object.' + id, title, icon: Lxicon.lock, precondition: available,
		menu: [
			{ id: Menus.CanvasObjectContext, group: '1_state', order: 0, when: available },
			{ id: Menus.CanvasObjectToolbar, group: '1_edit', order: 4, when: ContextKeyExpr.and(objects, available) },
		],
		keybinding: canvasShortcut(logicalKey('l', { primaryKey: true, shiftKey: true })),
	}, editor => { editor.toggleSelectedLock(); editor.focus(); });
}
registerCanvasAction({
	id: 'sessions.canvas.object.scale', title: localize('sessions.artifacts.canvas.scale', 'Scale…'),
	precondition: canvasCanScale.isEqualTo(true), keybinding: canvasShortcut(logicalKey('k')),
	menu: [
		{ id: Menus.CanvasObjectContext, group: '2_organize', order: 3, when: canvasCanScale.isEqualTo(true) },
		{ id: Menus.CanvasObjectToolbar, group: '3_arrange', order: 2, when: ContextKeyExpr.and(objects, canvasCanScale.isEqualTo(true)) },
	],
}, async (editor, accessor) => {
	const current = editor.captureSelection();
	const percent = (value: string) => Number(value.trim().replace(/%$/, ''));
	const valid = (value: string) => percent(value) > 0 && percent(value) <= 10000;
	const value = await accessor.get(IQuickInputService).input({
		title: localize('sessions.artifacts.canvas.scaleTitle', 'Scale selection (%)'), placeHolder: '100',
		validateInput: async input => valid(input) ? undefined : localize('sessions.artifacts.canvas.scaleError', 'Enter a percentage above 0 and up to 10,000.'),
	});
	if (value && valid(value) && current()) editor.scaleSelected(percent(value) / 100);
});
registerCanvasAction({
	id: 'sessions.design.delete', title: localize('sessions.design.delete', 'Delete'), destructive: true,
	precondition: ContextKeyExpr.and(canvasCanModify.isEqualTo(true), canvasEditingHandles.isEqualTo(false)),
	menu: { id: Menus.CanvasObjectContext, group: '4_manage', order: 100 },
	keybinding: canvasShortcut(logicalKey('Backspace'), logicalKey('Delete')),
}, editor => editor.deleteSelected());
