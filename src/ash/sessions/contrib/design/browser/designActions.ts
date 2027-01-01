import { logicalKey, physicalKey } from '../../../../base/common/keybindings.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { MenuRegistry } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ArtifactKindContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { artifactPresentationAction } from '../../artifact/browser/artifactPresentationActions.js';
import { activeCanvasMode, canvasAddFrameCommand, canvasBoardShortcut, canvasImportImageCommand, canvasPointerMenu, canvasPointerToolsTitle, canvasShapeToolsTitle, canvasToolCommands } from '../../canvasEditor/browser/canvasEditorActions.js';
import { ActiveArtifactWorkspace, ArtifactWorkspaceCanEdit, CanvasWorkspace, registerCanvasWorkspaceAction } from '../../canvasEditor/browser/canvasWorkspace.js';
import { CanvasTool } from '../../canvasEditor/common/canvasEditorModes.js';
import { registerCanvasAction, registerCanvasLayoutAction } from '../../canvasEditor/browser/controller/canvasActions.js';
import { registerCanvasObjectAction } from '../../canvasEditor/browser/controller/canvasObjectActions.js';
import { canvasCanModify, canvasHasContent, canvasObjectSelection, canvasObjectWorkspace } from '../../canvasEditor/browser/widget/canvasObjectContext.js';
import { CanvasWorkspaceId } from '../../canvas/common/canvasKinds.js';
import { DesignContext, designPlayId, DesignWorkspace, framePresets, variantPresets } from './designWorkspace.js';

registerCanvasWorkspaceAction(DesignWorkspace, artifactPresentationAction({
	id: designPlayId, title: localize2('sessions.design.play', 'Play'),
	when: ContextKeyExpr.and(ActiveArtifactWorkspace.isEqualTo(CanvasWorkspaceId.Design), ArtifactKindContext.isEqualTo('design')),
	precondition: DesignContext.canPlay.isEqualTo(true),
	keybinding: canvasBoardShortcut(physicalKey('Enter', { primaryKey: true })),
}), workspace => workspace.play());

const design = canvasObjectWorkspace.isEqualTo(CanvasWorkspaceId.Design);
const designTools = ContextKeyExpr.and(activeCanvasMode, design);
MenuRegistry.appendMenuItems([
	{ id: Menus.ArtifactFloatingToolbar, item: { submenu: canvasPointerMenu, title: canvasPointerToolsTitle, isSplitButton: true, when: designTools, group: 'navigation_1', order: 0 } },
	{ id: Menus.ArtifactFloatingToolbar, item: { submenu: Menus.CanvasShapes, title: canvasShapeToolsTitle, icon: Lxicon.square, isSplitButton: true, when: designTools, group: 'navigation_1', order: 1 } },
	{ id: Menus.ArtifactFloatingToolbar, item: { command: canvasToolCommands.get(CanvasTool.Pen)!, when: designTools, group: 'navigation_1', order: 2 } },
	{ id: Menus.ArtifactFloatingToolbar, item: { command: canvasToolCommands.get(CanvasTool.Text)!, when: designTools, group: 'navigation_1', order: 3 } },
	{ id: Menus.ArtifactFloatingToolbar, item: { command: canvasAddFrameCommand, when: designTools, group: 'navigation_1', order: 4 } },
	{ id: Menus.ArtifactFloatingToolbar, item: { command: canvasImportImageCommand, when: designTools, group: 'navigation_1', order: 5 } },
]);
MenuRegistry.appendMenuItem(Menus.CanvasContext, {
	command: { id: 'sessions.design.addFrame', title: localize('sessions.design.addFrame', 'Add frame (F)') },
	group: 'navigation', order: 0, when: design,
});
MenuRegistry.appendMenuItem(Menus.CanvasContext, {
	submenu: Menus.DesignFramePresets, title: localize2('sessions.design.framePresets', 'Frame presets'),
	group: 'navigation', order: 1, when: ContextKeyExpr.and(design, canvasHasContent.isEqualTo(true)),
});
for (const [order, preset] of framePresets.entries()) {
	registerCanvasAction({
		id: 'sessions.design.addFrame.' + preset.id, title: preset.label, precondition: design,
		menu: { id: Menus.DesignFramePresets, group: 'navigation', order },
	}, editor => CanvasWorkspace.resolveActionTarget(DesignWorkspace, editor, ArtifactWorkspaceCanEdit.isEqualTo(true))?.insertPreset(preset));
}

const editableDesign = ContextKeyExpr.and(design, canvasCanModify.isEqualTo(true));
for (const [order, [id, title, capability, shortcut]] of ([
	['createComponent', localize2('sessions.design.createComponent', 'Create component'), DesignContext.canCreateComponent, physicalKey('KeyK', { primaryKey: true, altKey: true })],
	['addAutoLayout', localize2('sessions.design.addAutoLayout', 'Add auto layout'), DesignContext.canAddLayout, logicalKey('a', { shiftKey: true })],
	['detachInstance', localize2('sessions.design.detachInstance', 'Detach instance'), DesignContext.canDetachInstance, physicalKey('KeyB', { primaryKey: true, altKey: true })],
] as const).entries()) {
	const enabled = ContextKeyExpr.and(editableDesign, capability.isEqualTo(true));
	registerCanvasLayoutAction({
		id: 'sessions.design.' + id, title, precondition: editableDesign,
		menu: [
			{ id: Menus.CanvasObjectToolbar, group: '2_design', order, when: ContextKeyExpr.and(enabled, canvasObjectSelection.isEqualTo(true)) },
			{ id: Menus.CanvasObjectContext, group: 'navigation', order: 5 + order, when: enabled },
		],
	}, shortcut, editor => editor[id]());
}

registerCanvasObjectAction({
	id: 'sessions.design.createSizeVariants', title: localize2('sessions.design.createSizeVariants', 'Create size variants'),
	icon: Lxicon.layoutGrid, group: 'navigation_1', order: 4,
	contextMenu: { group: 'navigation', order: 8 },
	when: ContextKeyExpr.and(design, DesignContext.canCreateSizeVariants.isEqualTo(true)),
}, (editor) => {
	const [first] = editor.commands.createSizeVariants(editor.selection.ids, variantPresets);
	if (first) editor.revealShape(first);
});
