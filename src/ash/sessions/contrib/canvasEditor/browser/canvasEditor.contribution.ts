import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { CanvasEditor, CanvasWorkspaceHost } from './canvasEditor.js';
import { parseCanvasResource } from '../common/canvasKinds.js';
import { canvasAskCommandId } from './controller/canvasAskActions.js';
import './controller/canvasActions.js';
import './controller/canvasSelectionActions.js';
import './controller/canvasObjectActions.js';
import './canvasDrafts.js';
import { registerCanvasEditorCommands } from './canvasEditorCommands.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { registerCanvasCatalog } from './canvasCatalog.js';
import { getCanvasDocumentOptions } from './canvasDocumentOptions.js';
import { localize } from '../../../../nls.js';
import { isHTMLElement } from '../../../../base/browser/dom.js';

import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { ViewContainerLocation, type IView } from '../../../../workbench/common/views.js';
import { SessionsViewRegistry } from '../../../common/views.js';
import { CanvasWorkingCopyService, ICanvasWorkingCopyService } from './canvasWorkingCopyService.js';
import { DesignSystemContextService, IDesignSystemContextService } from './designSystemContext.js';
import { DesignSystemService, IDesignSystemService } from './designSystemService.js';
import { CanvasEditorService, getCanvasEditor, ICanvasEditorService, ARTIFACT_CANVAS_LAYERS_CONTAINER_ID } from './canvasEditorService.js';
import { CanvasLayersViewPane } from './canvasLayersView.js';
import { canvasLayoutHelp, canvasSelectionHelp } from './canvasPropertiesView.js';
import { canvasModeHelp } from './canvasEditorActions.js';
import { ColorPicker } from '../../../../base/browser/ui/colorPicker/colorPicker.js';

registerSingleton(ICanvasWorkingCopyService, CanvasWorkingCopyService, InstantiationType.Delayed);
registerSingleton(IDesignSystemContextService, DesignSystemContextService, InstantiationType.Delayed);
registerSingleton(IDesignSystemService, DesignSystemService, InstantiationType.Delayed);
registerSingleton(ICanvasEditorService, CanvasEditorService, InstantiationType.Delayed);
registerCanvasEditorCommands();
registerCanvasCatalog();

registerEditorPane({
	id: CanvasEditor.ID, name: 'Artifact',
	canOpen: input => input.editorId === CanvasEditor.ID && parseCanvasResource(input.resource) ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create: options => options.instantiationService!.createInstance(CanvasEditor),
});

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

for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
	AccessibleViewRegistry.register({
		type,
		priority: 90,
		name: `sessionsArtifacts${type}`,
		when: ContextKeyExpr.has('sessionsArtifactsFocused'),
		getProvider: (_accessor, focused) => {
			if (!isHTMLElement(focused)) return undefined;
			const page = CanvasWorkspaceHost.getFocused(focused);
			if (!page) { return undefined; }
			return new AccessibleContentProvider(AccessibleViewProviderId.Artifacts, { type }, () => type === AccessibleViewType.Help ? `${localize('sessions.artifacts.help', 'Press Enter on the Artifact menu in the editor toolbar to open the available actions. Use Up and Down to move through the menu and Escape to return to the menu button. If Rename is available, choose it to edit the artifact name. Press Enter to save or Escape to cancel. In an artifact editor, the window title bar contains the open tabs, Add Tab, Maximize editor, Restore split view and Toggle Side Panel. Add Tab lists the available artifact types. Choose Export from the Artifact menu. Toggle Side Panel hides the editor and returns focus to the chat. Use it again to restore the same tabs. The properties button opens the properties panel for the current artifact. Your library returns to the catalog and retains each workspace. The window title bar Back and Forward buttons revisit pages and restore the selected artifact workspace. In Chat, New Document creates a Word document (.docx). In Code, open a Markdown file to edit its source or use Arkdown. All editable artifacts save automatically. Export creates a separate copy. Preview supports Left and Right to change slides and Escape to return.')}\n\n${page.getWorkspaceAccessibilityHelp() ?? ''}${page.getAccessibleContent()}` : page.getAccessibleContent(), () => focused.focus(), AccessibilityVerbositySettingId.Artifacts);
		},
	});
	AccessibleViewRegistry.register({
		type, priority: 100, name: type === AccessibleViewType.Help ? 'sessionsDesignCanvasHelp' : 'sessionsDesignCanvasContent',
		when: ContextKeyExpr.or(ContextKeyExpr.has('sessionsDesignCanvasFocused'), ContextKeyExpr.has('sessionsDesignLayersFocused')),
		getProvider: (_accessor, focused) => {
			if (!isHTMLElement(focused)) return undefined;
			const editor = getCanvasEditor(focused);
			if (!editor) return undefined;
			return new AccessibleContentProvider(AccessibleViewProviderId.DesignCanvas, { type },
				() => type === AccessibleViewType.Help ? [
					...(editor.workingCopy.isPageBased ? [] : [canvasSelectionHelp(), ...(editor.sectionHelp ?? []), canvasLayoutHelp()]),
					CanvasWorkspaceHost.getFocused(focused)?.getAccessibleContent(),
					getCanvasDocumentOptions(editor.workingCopy.kind)?.toolsHelp?.() ?? [
						localize('sessions.design.mediaHelp', 'Press F or choose Add frame to create a fixed-size artboard. Resizing a free-layout frame applies child constraints; the default keeps child geometry. Import image (I) places a PNG, JPEG or WebP image in the selected frame or at the viewport center. Drawn objects inside a frame use frame-local coordinates. Select frame contents in Layers, or click them on the canvas. Change Crop left, top, width and height percentages in Shape properties; the original image stays intact. Clip contents controls the frame boundary. Duplicate creates independent objects and reuses saved image versions. Design automatically saves a package with manifest.json and original images, including untitled drafts. Ctrl or Command+S saves pending changes immediately. Save a copy, Export and Publish library remain manual. Open design accepts a package or a version 1 JSON file. Export embeds images so SVG and HTML work outside Ash.'),
						localize('sessions.design.toolsHelp', 'The floating toolbar at the bottom of the canvas selects tools and modes. Use arrow keys within each toolbar. Selection tools groups Select and Move canvas; Shape tools groups Rectangle and Ellipse. Each group remembers its last tool. Use the dropdown arrow or Up/Down to open its menu; Escape returns focus to the trigger. Select chooses objects; Move canvas pans without moving objects. The mode icons switch the current design tab. Hold Ctrl and scroll, or use Plus and Minus, to zoom. Select Rectangle or Ellipse and drag to draw. Select Text and click to place text. In Design mode, Pen places anchors; drag an anchor to create curve handles and press Enter to finish. In Draw mode, Pen draws a freehand stroke. Escape finishes a pen path or cancels another drawing.') + canvasModeHelp(),
						localize('sessions.design.contextMenuHelp', 'Right-click the canvas background for insertion, history and file actions. Right-click an object for selection and path commands. Shift+F10 or the Menu key opens the menu for the current selection. Escape returns focus to the canvas.'),
						localize('sessions.design.help', 'Design canvas\nOne design unit equals one pixel; grid lines are 12 units apart. Press R to add a rectangle or E to add an ellipse at the viewport center. Click a shape to select it, then drag or use arrow keys to move it; hold Shift for 10-pixel keyboard steps. Use Tab and Shift+Tab on the canvas to select shapes in paint order. Edit position, size, rotation and fill in Shape properties. Press Delete to remove the selection and Escape to cancel a drag or clear selection. <keybinding:sessions.design.undo> undoes an edit; <keybinding:sessions.design.redo> redoes it. Drag empty space or use the middle mouse button to pan. Arrow keys pan when no shape is selected. Hold Ctrl and scroll, or press Plus or Minus, to zoom. Press 0 to reset the view. <keybinding:sessions.design.save> writes an editable Ash design file; Open design loads one. Settings > Design lets you choose a pointer or hand cursor. Press T to choose the text tool; click or drag on the canvas to create text. Press P to draw a Bézier path; drag its anchors and handles, or edit anchors and incoming/outgoing handles in path-local pixels, choose a node, add or remove nodes, and toggle Closed path. Shift-click toggles objects in the selection; N adds the next unselected object, and Select all selects every object. Press G to group the selection and U to ungroup. Groups move and rotate together and resize proportionally. Design automatically saves changes, including untitled drafts, and restores the last document when reopened. Ctrl or Command+S saves pending changes immediately. Save a copy creates a design file; Export SVG and Publish library remain manual. Export SVG saves artwork without the grid or selection.'),
					].join('\n\n'),
					editor.isCanvasEditing ? localize('sessions.artifacts.canvas.selectionHelp', 'Press <keybinding:{0}> to add the selection to a chat draft. Select a text box or edit its text and press <keybinding:sessions.design.text.link> to insert or edit a link.', canvasAskCommandId(editor.workingCopy.kind)) : undefined,
					editor.isCanvasEditing && getCanvasDocumentOptions(editor.workingCopy.kind)?.objectLinks
						? localize('sessions.artifacts.canvas.objectLinkHelp', 'When Insert link or Edit link is available for a selected object, press <keybinding:sessions.canvas.object.link> to set the destination. Paste a web address or use the arrow keys to select a destination. Press Enter to apply or Escape to cancel. Use the Link menu to open, copy or remove it.') : undefined,
					editor.isCanvasEditing ? localize('sessions.artifacts.canvas.commentHelp', 'Choose Add comment from the context menu or press <keybinding:sessions.canvas.object.comment> to comment on one selected object. With no selection, the comment attaches to the current slide in Slides. On other canvases, it marks the clicked point or the center of the view when using the keyboard.') : undefined,
				].filter(Boolean).join('\n\n') : editor.getAccessibleContent(),
				() => focused.focus(), AccessibilityVerbositySettingId.DesignCanvas);
		},
	});
	AccessibleViewRegistry.register({
		type, priority: 110, name: type === AccessibleViewType.Help ? 'sessionsDesignColorPickerHelp' : 'sessionsDesignColorPickerContent',
		when: ContextKeyExpr.has('sessionsDesignColorPickerFocused'),
		getProvider: (_accessor, focused) => {
			if (!isHTMLElement(focused)) return undefined;
			const picker = ColorPicker.getFocused(focused);
			if (!picker) return undefined;
			return new AccessibleContentProvider(AccessibleViewProviderId.DesignCanvas, { type },
				() => type === AccessibleViewType.Help ? localize('sessions.design.colorHelp', 'Color picker\nUse Left and Right to change saturation, Up and Down to change brightness. Hold Shift for larger steps. Tab moves through hue, opacity, format, color values and palettes. Choose Hex, RGB, CSS, HSL or HSB; HSB means hue, saturation and brightness. CSS accepts absolute CSS color values. Opacity ranges from 0 to 100%. Arrow keys navigate palette colors; Enter selects a color. Dragging previews the canvas and commits once when released. Escape discards an unfinished edit and returns focus to the color control. Close or clicking outside commits a valid edit. <keybinding:editor.action.accessibleView> reads the current color in all formats.') : picker.getAccessibleContent(),
				() => focused.focus(), AccessibilityVerbositySettingId.DesignCanvas);
		},
	});
}
