import './canvasDrafts.js';
import './canvasEditorCommands.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import './canvasCatalog.js';
import { CanvasWorkspace } from './canvasWorkspace.js';
import { localize2, localize } from '../../../../nls.js';
import { Keybinding, logicalKey, physicalKey } from '../../../../base/common/keybindings.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { getActiveElement } from '../../../../base/browser/dom.js';

import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { ViewContainerLocation, type IView } from '../../../../workbench/common/views.js';
import { SessionsViewRegistry } from '../../../common/views.js';
import { CanvasEditorWidget } from './widget/canvasEditorWidget.js';
import { CanvasWorkingCopyService, ICanvasWorkingCopyService } from './canvasWorkingCopyService.js';
import { CanvasEditorService, ICanvasEditorService, ARTIFACT_CANVAS_LAYERS_CONTAINER_ID } from './canvasEditorService.js';
import { CanvasLayersViewPane } from './canvasLayersView.js';
import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { CanvasPropertiesViewContext, CanvasPropertiesViewPane } from './canvasPropertiesView.js';
import { canvasLayoutHelp, canvasSelectionHelp } from './properties/canvasPropertiesHelp.js';
import { canvasDocumentActions, canvasModeHelp, canvasToolActions } from './canvasEditorActions.js';
import { ColorPicker } from '../../../../base/browser/ui/colorPicker/colorPicker.js';
import { ArtifactWorkspaceHost } from '../../artifact/browser/artifactWorkspaceHost.js';

registerSingleton(ICanvasWorkingCopyService, CanvasWorkingCopyService, InstantiationType.Delayed);
registerSingleton(ICanvasEditorService, CanvasEditorService, InstantiationType.Delayed);

for (const [tool, title, icon] of canvasToolActions) {
	registerAction2(class SelectCanvasTool extends Action2 {
		constructor() { super({ id: `sessions.design.tool.${tool}`, title, icon }); }
		public override run(_accessor: ServicesAccessor, editor: CanvasEditorWidget): void { editor.setTool(tool); }
	});
}

for (const [id, title] of canvasDocumentActions) {
	registerAction2(class EditCanvasMedia extends Action2 {
		constructor() { super({ id: `sessions.design.${id}`, title }); }
		public override async run(_accessor: ServicesAccessor, editor: CanvasEditorWidget): Promise<void> {
			if (id === 'addFrame') { editor.addFrame(); }
			else { await editor.importImage(); }
		}
	});
}

const layers = { title: 'Layers', localizationKey: { bundle: 'ash', key: 'sessions.design.layers' } };
SessionsViewRegistry.registerStaticViewContainer({ id: ARTIFACT_CANVAS_LAYERS_CONTAINER_ID, ...layers, location: ViewContainerLocation.Sidebar, order: 2 });
SessionsViewRegistry.registerStaticViews(ARTIFACT_CANVAS_LAYERS_CONTAINER_ID, [{
	id: `${ARTIFACT_CANVAS_LAYERS_CONTAINER_ID}.view`, ...layers, ctorDescriptor: new SyncDescriptor<IView>(CanvasLayersViewPane), canToggleVisibility: false,
}]);

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.DesignCanvas,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') {
			throw new TypeError('Design canvas accessibility verbosity must be boolean');
		}
		return value;
	},
	setting: {
		included: false,
		valueType: 'boolean',
		get title() { return localize('sessions.design.verbosityTitle', 'Design canvas accessibility help'); },
		get description() { return localize('sessions.design.verbosityDescription', 'Announce how to open accessibility help when the Design canvas receives focus.'); }
	},
});

function focusedCanvas(accessor: ServicesAccessor, focused: HTMLElement): CanvasEditorWidget | undefined {
	return CanvasEditorWidget.getFocused(focused) ?? (focused.closest('.ash-design-layers') ? accessor.get(ICanvasEditorService).activeEditor.get() : undefined);
}

AccessibleViewRegistry.register({
	type: AccessibleViewType.Help,
	priority: 100,
	name: 'sessionsDesignCanvasHelp',
	when: ContextKeyExpr.or(ContextKeyExpr.has('sessionsDesignCanvasFocused'), ContextKeyExpr.has('sessionsDesignLayersFocused')),
	getProvider: accessor => {
		const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument) as HTMLElement;
		const editor = focusedCanvas(accessor, focused);
		return new AccessibleContentProvider(
			AccessibleViewProviderId.DesignCanvas,
			{ type: AccessibleViewType.Help },
			() => [canvasSelectionHelp(), ...(editor?.sectionHelp ?? []), canvasLayoutHelp()].filter(Boolean).join('\n\n') + '\n\n' + (ArtifactWorkspaceHost.getFocused(focused)?.getAccessibleContent() ?? '') + '\n\n' + localize('sessions.design.mediaHelp', 'Press F or choose Add frame to create a fixed-size artboard. Resizing a free-layout frame applies child constraints; the default keeps child geometry. Import image (I) places a PNG, JPEG or WebP image in the selected frame or at the viewport center. Drawn objects inside a frame use frame-local coordinates. Select frame contents in Layers, or click them on the canvas. Change Crop left, top, width and height percentages in Shape properties; the original image stays intact. Clip contents controls the frame boundary. Duplicate creates independent objects and reuses saved image versions. Design automatically saves a package with manifest.json and original images, including untitled drafts. Ctrl or Command+S saves pending changes immediately. Save a copy, Export and Publish library remain manual. Open design accepts a package or a version 1 JSON file. Export embeds images so SVG and HTML work outside Ash.') + '\n\n' + localize('sessions.design.toolsHelp', 'The floating toolbar at the bottom of the canvas selects tools and modes. Use arrow keys within each toolbar. Selection tools groups Select and Move canvas; Shape tools groups Rectangle and Ellipse. Each group remembers its last tool. Use the dropdown arrow or Up/Down to open its menu; Escape returns focus to the trigger. Select chooses objects; Move canvas pans without moving objects. The mode icons switch the current design tab. Hold Ctrl and scroll, or use Plus and Minus, to zoom. Select Rectangle or Ellipse and drag to draw. Select Text and click to place text. In Design mode, Pen places anchors; drag an anchor to create curve handles and press Enter to finish. In Draw mode, Pen draws a freehand stroke. Escape finishes a pen path or cancels another drawing.') + canvasModeHelp() + '\n\n' + localize('sessions.design.contextMenuHelp', 'Right-click the canvas, or press Shift+F10 or the Menu key while the canvas is focused, to open editing, path node, export and open actions. Escape closes the menu and returns focus to the canvas.') + '\n\n' + localize('sessions.design.help', 'Design canvas\nOne design unit equals one pixel; grid lines are 12 units apart. Press R to add a rectangle or E to add an ellipse at the viewport center. Click a shape to select it, then drag or use arrow keys to move it; hold Shift for 10-pixel keyboard steps. Use Tab and Shift+Tab on the canvas to select shapes in paint order. Edit position, size, rotation and fill in Shape properties. Press Delete to remove the selection and Escape to cancel a drag or clear selection. <keybinding:sessions.design.undo> undoes an edit; <keybinding:sessions.design.redo> redoes it. Drag empty space or use the middle mouse button to pan. Arrow keys pan when no shape is selected. Hold Ctrl and scroll, or press Plus or Minus, to zoom. Press 0 to reset the view. <keybinding:sessions.design.save> writes an editable Ash design file; Open design loads one. Settings > Design lets you choose a pointer or hand cursor. Press T to choose the text tool; click or drag on the canvas to create text. Press P to draw a Bézier path; drag its anchors and handles, or edit anchors and incoming/outgoing handles in path-local pixels, choose a node, add or remove nodes, and toggle Closed path. Shift-click toggles objects in the selection; N adds the next unselected object, and Select all selects every object. Press G to group the selection and U to ungroup. Groups move and rotate together and resize proportionally. Design automatically saves changes, including untitled drafts, and restores the last document when reopened. Ctrl or Command+S saves pending changes immediately. Save a copy creates a design file; Export SVG and Publish library remain manual. Export SVG saves artwork without the grid or selection.'),
			() => focused.focus(),
			AccessibilityVerbositySettingId.DesignCanvas,
		);
	},
});

AccessibleViewRegistry.register({
	type: AccessibleViewType.Help,
	priority: 100,
	name: 'sessionsDesignPropertiesHelp',
	when: ContextKeyExpr.has(CanvasPropertiesViewContext.key),
	getProvider: accessor => {
		const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument) as HTMLElement;
		const id = accessor.get(IContextKeyService).getContext(focused).getValue<string>(CanvasPropertiesViewContext.key);
		const pane = id && accessor.get(IViewsService).getActiveViewWithId(id);
		if (!(pane instanceof CanvasPropertiesViewPane)) return undefined;
		return new AccessibleContentProvider(AccessibleViewProviderId.DesignCanvas, { type: AccessibleViewType.Help },
			() => pane.getPropertiesHelp(),
			() => focused.focus(), AccessibilityVerbositySettingId.DesignCanvas);
	},
});

AccessibleViewRegistry.register({
	type: AccessibleViewType.View,
	priority: 100,
	name: 'sessionsDesignCanvasContent',
	when: ContextKeyExpr.or(ContextKeyExpr.has('sessionsDesignCanvasFocused'), ContextKeyExpr.has('sessionsDesignLayersFocused')),
	getProvider: accessor => {
		const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument) as HTMLElement;
		const editor = focusedCanvas(accessor, focused);
		const content = editor?.getAccessibleContent();
		if (content === undefined) { return undefined; }
		return new AccessibleContentProvider(
			AccessibleViewProviderId.DesignCanvas,
			{ type: AccessibleViewType.View },
			() => content,
			() => focused.focus(),
			AccessibilityVerbositySettingId.DesignCanvas,
		);
	},
});

AccessibleViewRegistry.register({
	type: AccessibleViewType.Help,
	priority: 110,
	name: 'sessionsDesignColorPickerHelp',
	when: ContextKeyExpr.has('sessionsDesignColorPickerFocused'),
	getProvider: accessor => {
		const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument) as HTMLElement;
		return new AccessibleContentProvider(
			AccessibleViewProviderId.DesignCanvas,
			{ type: AccessibleViewType.Help },
			() => localize('sessions.design.colorHelp', 'Color picker\nUse Left and Right to change saturation, Up and Down to change brightness. Hold Shift for larger steps. Tab moves through hue, opacity, format, color values and palettes. Choose Hex, RGB, CSS, HSL or HSB; HSB means hue, saturation and brightness. CSS accepts absolute CSS color values. Opacity ranges from 0 to 100%. Arrow keys navigate palette colors; Enter selects a color. Dragging previews the canvas and commits once when released. Escape discards an unfinished edit and returns focus to the color control. Close or clicking outside commits a valid edit. <keybinding:editor.action.accessibleView> reads the current color in all formats.'),
			() => focused.focus(),
			AccessibilityVerbositySettingId.DesignCanvas,
		);
	},
});

AccessibleViewRegistry.register({
	type: AccessibleViewType.View,
	priority: 110,
	name: 'sessionsDesignColorPickerContent',
	when: ContextKeyExpr.has('sessionsDesignColorPickerFocused'),
	getProvider: accessor => {
		const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument) as HTMLElement;
		const picker = ColorPicker.getFocused(focused);
		if (!picker) { return undefined; }
		return new AccessibleContentProvider(AccessibleViewProviderId.DesignCanvas, { type: AccessibleViewType.View }, () => picker.getAccessibleContent(), () => focused.focus(), AccessibilityVerbositySettingId.DesignCanvas);
	},
});

registerAction2(class UndoCanvas extends Action2 {
	constructor() {
		super({ id: 'sessions.design.undo', title: localize2({ bundle: 'ash', key: 'sessions.design.undo' }, 'Undo'), keybinding: { primary: Keybinding.single(logicalKey('z', { primaryKey: true })), when: ContextKeyExpr.or(ContextKeyExpr.has('sessionsDesignCanvasActive'), ContextKeyExpr.has('sessionsDesignTextEditing')), priority: 1000 } });
	}
	public override run(accessor: ServicesAccessor): void {
		const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument) as HTMLElement;
		CanvasEditorWidget.getFocused(focused)?.undo();
	}
});

registerAction2(class RedoCanvas extends Action2 {
	constructor() {
		super({ id: 'sessions.design.redo', title: localize2({ bundle: 'ash', key: 'sessions.design.redo' }, 'Redo'), keybinding: { primary: Keybinding.single(logicalKey('z', { primaryKey: true, shiftKey: true })), secondary: [Keybinding.single(logicalKey('y', { primaryKey: true }))], when: ContextKeyExpr.or(ContextKeyExpr.has('sessionsDesignCanvasActive'), ContextKeyExpr.has('sessionsDesignTextEditing')), priority: 1000 } });
	}
	public override run(accessor: ServicesAccessor): void {
		const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument) as HTMLElement;
		CanvasEditorWidget.getFocused(focused)?.redo();
	}
});

// The shared text editor registers Select All globally; the focused canvas must resolve first.
registerAction2(class SelectAllCanvas extends Action2 {
	constructor() {
		super({ id: 'sessions.design.selectAll', title: localize2({ bundle: 'ash', key: 'sessions.design.selectAll' }, 'Select all'), keybinding: { primary: Keybinding.single(logicalKey('a', { primaryKey: true })), when: ContextKeyExpr.or(ContextKeyExpr.has('sessionsDesignCanvasActive'), ContextKeyExpr.has('sessionsDesignTextEditing')), priority: 1000 } });
	}
	public override run(accessor: ServicesAccessor): void {
		const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument) as HTMLElement;
		CanvasEditorWidget.getFocused(focused)?.selectAll();
	}
});

registerAction2(class SaveCanvas extends Action2 {
	constructor() {
		super({ id: 'sessions.design.save', title: localize2({ bundle: 'ash', key: 'sessions.design.save' }, 'Save design'), keybinding: { primary: Keybinding.single(logicalKey('s', { primaryKey: true })), when: ContextKeyExpr.has('sessionsDesignCanvasActive'), priority: 1000 } });
	}
	public override async run(accessor: ServicesAccessor): Promise<void> {
		const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument) as HTMLElement;
		const editor = CanvasEditorWidget.getFocused(focused);
		if (editor?.workingCopy.automaticallySaves) { await editor.workingCopy.flushAutoSave(); }
		else { await editor?.saveDocument(); }
	}
});

// These chords also exist in text editors; resolve them in the owning design context first.
for (const [id, key, title, chord, run] of [
	['duplicate', 'sessions.design.duplicate', 'Duplicate', logicalKey('d', { primaryKey: true }), (editor: CanvasEditorWidget) => editor.duplicateSelected()],
	['bringForward', 'sessions.design.bringForward', 'Bring forward', physicalKey('BracketRight', { primaryKey: true }), (editor: CanvasEditorWidget) => editor.reorderSelected('forward')],
	['sendBackward', 'sessions.design.sendBackward', 'Send backward', physicalKey('BracketLeft', { primaryKey: true }), (editor: CanvasEditorWidget) => editor.reorderSelected('backward')],
	['bringToFront', 'sessions.design.bringToFront', 'Bring to front', physicalKey('BracketRight', { primaryKey: true, shiftKey: true }), (editor: CanvasEditorWidget) => editor.reorderSelected('front')],
	['sendToBack', 'sessions.design.sendToBack', 'Send to back', physicalKey('BracketLeft', { primaryKey: true, shiftKey: true }), (editor: CanvasEditorWidget) => editor.reorderSelected('back')],
	['addAutoLayout', 'sessions.design.addAutoLayout', 'Add auto layout', logicalKey('a', { shiftKey: true }), (editor: CanvasEditorWidget) => editor.addAutoLayout()],
	['createComponent', 'sessions.design.createComponent', 'Create component', physicalKey('KeyK', { primaryKey: true, altKey: true }), (editor: CanvasEditorWidget) => editor.createComponent()],
	['detachInstance', 'sessions.design.detachInstance', 'Detach instance', physicalKey('KeyB', { primaryKey: true, altKey: true }), (editor: CanvasEditorWidget) => editor.detachInstance()],
] as const) {
	registerAction2(class EditCanvasLayout extends Action2 {
		constructor() {
			super({ id: `sessions.design.${id}`, title: localize2({ bundle: 'ash', key }, title), keybinding: { primary: Keybinding.single(chord), when: ContextKeyExpr.or(ContextKeyExpr.has('sessionsDesignCanvasActive'), ContextKeyExpr.has('sessionsDesignLayersFocused')), priority: 1000 } });
		}
		public override run(accessor: ServicesAccessor): void {
			const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument) as HTMLElement;
			const editor = focusedCanvas(accessor, focused);
			if (editor) { run(editor); }
		}
	});
}

for (const [format, key, title] of [
	['bold', 'b', localize2('sessions.design.textBold', 'Bold')],
	['italic', 'i', localize2('sessions.design.textItalic', 'Italic')],
	['underline', 'u', localize2('sessions.design.textUnderline', 'Underline')],
] as const) {
	registerAction2(class extends Action2 {
		constructor() { super({ id: `sessions.design.text.${format}`, title, keybinding: { primary: Keybinding.single(logicalKey(key, { primaryKey: true })), when: ContextKeyExpr.has('sessionsDesignTextEditing'), priority: 1000 } }); }
		public override run(accessor: ServicesAccessor): void {
			const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument) as HTMLElement;
			CanvasEditorWidget.getFocused(focused)?.formatText(format);
		}
	});
}

CanvasWorkspace.registerFileActions();
