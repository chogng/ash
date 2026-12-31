import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { CanvasEditor } from './canvasEditor.js';
import { CanvasWorkspace } from './canvasWorkspace.js';
import { parseCanvasResource } from '../../canvas/common/canvasKinds.js';
import { canvasAskCommandId } from './controller/canvasAskActions.js';
import './controller/canvasActions.js';
import './controller/canvasObjectActions.js';
import './canvasDrafts.js';
import { registerCanvasEditorCommands } from './canvasEditorCommands.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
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
import { ColorPicker } from '../../../../base/browser/ui/colorPicker/colorPicker.js';

registerSingleton(ICanvasWorkingCopyService, CanvasWorkingCopyService, InstantiationType.Delayed);
registerSingleton(IDesignSystemContextService, DesignSystemContextService, InstantiationType.Delayed);
registerSingleton(IDesignSystemService, DesignSystemService, InstantiationType.Delayed);
registerSingleton(ICanvasEditorService, CanvasEditorService, InstantiationType.Delayed);
registerCanvasEditorCommands();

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
			const page = CanvasWorkspace.getFocused(focused);
			if (!page) { return undefined; }
			return new AccessibleContentProvider(AccessibleViewProviderId.Artifacts, { type }, () => type === AccessibleViewType.Help ? `${localize('sessions.artifacts.help', 'Press Enter on the Artifact menu in the editor toolbar to open the available actions. Use Up and Down to move through the menu and Escape to return to the menu button. If Rename is available, choose it to edit the artifact name. Press Enter to save or Escape to cancel. In an artifact editor, the window title bar contains the open tabs, Add Tab, Maximize editor, Restore split view and Toggle Side Panel. Add Tab lists the available artifact types. Open Properties to choose a format and export the artifact. Toggle Side Panel hides the editor and returns focus to the chat. Use it again to restore the same tabs. The properties button opens the properties panel for the current artifact. Your library returns to the catalog and retains each workspace. The window title bar Back and Forward buttons revisit pages and restore the selected artifact workspace. In Chat, New Document creates a Word document (.docx). In Code, open a Markdown file to edit its source or use Arkdown. All editable artifacts save automatically. Export creates a separate copy. Preview supports Left and Right to change slides and Escape to return.')}\n\n${page.comments.help}\n${page.getAccessibleContent()}` : page.getAccessibleContent(), () => focused.focus(), AccessibilityVerbositySettingId.Artifacts);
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
					CanvasWorkspace.getFocused(focused)?.getAccessibleContent(),
					getCanvasDocumentOptions(editor.workingCopy.kind)?.toolsHelp?.(),
					editor.isCanvasEditing ? localize('sessions.artifacts.canvas.selectionHelp', 'Press <keybinding:{0}> to add the selection to a chat draft. Select a text box or edit its text and press <keybinding:sessions.design.text.link> to insert or edit a link.', canvasAskCommandId(editor.workingCopy.kind)) : undefined,
					editor.isCanvasEditing && getCanvasDocumentOptions(editor.workingCopy.kind)?.editableObjectLink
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
