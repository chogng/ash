import { standardShapes } from '../../canvasEditor/browser/canvasShapeDefinitions.js';
import { DesignResourceProperties } from './designResourceProperties.js';
import { localize, localize2 } from '../../../../nls.js';
import { canvasLayoutHelp, canvasSelectionHelp, CanvasPropertiesViewPane, registerCanvasProperties } from '../../canvasEditor/browser/canvasPropertiesView.js';
import type { CanvasEditorWidget } from '../../canvasEditor/browser/widget/canvasEditorWidget.js';
import { CanvasWorkspaceId } from '../../canvas/common/canvasKinds.js';
import './designActions.js';
import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { extractDesignSystem } from './designSystemExtraction.js';
import { registerSettingsSection } from '../../../../workbench/contrib/preferences/browser/settingsTreeModels.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IDesignSystemTools } from '../../../services/artifact/common/artifactHost.js';
import { DesignSystemTools } from './designSystemTools.js';
import { DesignSystemSettings } from './designSystemSettings.js';
import { IDesignSystemService } from '../../designSystem/common/designSystem.js';
import { canvasObjectLink } from '../../canvas/common/model/canvasInteractions.js';
import { designExports, websitePages } from './designExport.js';
import { canvasContextMenuHelp, canvasModeHelp } from '../../canvasEditor/browser/canvasEditorActions.js';
import { registerCanvasEditorContribution } from '../../canvasEditor/browser/canvasEditorBrowser.js';
import { InteractionEditor } from './interactionEditor.js';
import { registerCanvasFrameLinks } from '../../canvasEditor/browser/canvasFrameNavigator.js';
import { registerCanvasAskActions } from '../../canvasEditor/browser/controller/canvasAskActions.js';
import { DesignWorkspace } from './designWorkspace.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { openCanvasDocument, registerCanvasSource, registerCanvasWorkspace } from '../../canvasEditor/browser/canvasEditorCommands.js';

registerSingleton(IDesignSystemTools, DesignSystemTools, InstantiationType.Delayed);
CommandsRegistry.register('sessions.design.extractSystem', accessor => extractDesignSystem(accessor.get(IInstantiationService)));
registerCanvasAskActions('design');
registerSettingsSection({
	id: 'design.systems', categoryId: 'design', host: 'sessions', loadOnMount: true,
	isAvailable: services => !!services.getOptional(IDesignSystemService),
	createForm: (services, context, owner) => owner.add(services.createInstance(DesignSystemSettings, context.runAfterClose)),
	accessibleViewProviderId: AccessibleViewProviderId.SessionsSettings,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.SessionsSettings,
});
registerCanvasFrameLinks('design', localize('sessions.artifacts.links.artboards', 'Artboards'), (frame, index) => {
	const number = localize('sessions.artifacts.links.artboard', 'Artboard {0}', index + 1);
	return { label: frame.name || number, description: frame.name ? number : undefined };
});
registerCanvasSource(CanvasWorkspaceId.Design);
registerCanvasWorkspace(CanvasWorkspaceId.Design, {
	shapes: standardShapes,
	workspace: {
		ctor: DesignWorkspace,
		help: localize('sessions.artifacts.design.help', 'Choose a frame size or import a design system from tokens.json or an Ash library. Select a preview to insert editable layers. Use Design resources to switch modes and review library updates. Use Frame presets in the canvas context menu to add another. Select a frame and choose Create size variants to make square, portrait and landscape copies in one undo step. Interactions connect layers to screens. Use Play in the top right to preview the selection or choose an artboard from its menu. Play above an interactive frame starts a preview in place. Escape dismisses an overlay or stops playback. The canvas context menu offers Add frame and Import image. In Properties, choose Export to save an Ash source file, SVG, PNG or a website. Use the Artifacts navigation item to return home. Draw and Motion are editing tools within this workspace.'),
		detail: document => document.saveStatus,
	},
	editableObjectLink: canvasObjectLink,
	publicHtmlLayout: websitePages, textStyles: true, grid: { size: 12 }, designSystems: true,
	provideExports: designExports,
	toolsHelp: () => [
		localize('sessions.design.mediaHelp', 'Press F or choose Add frame to create a fixed-size artboard. Resizing a free-layout frame applies child constraints; the default keeps child geometry. Import image (I) places a PNG, JPEG or WebP image in the selected frame or at the viewport center. Drawn objects inside a frame use frame-local coordinates. Select frame contents in Layers, or click them on the canvas. Change Crop left, top, width and height percentages in Shape properties; the original image stays intact. Clip contents controls the frame boundary. Duplicate creates independent objects and reuses saved image versions. Design automatically saves a package with manifest.json and original images, including untitled drafts. Ctrl or Command+S saves pending changes immediately. Choose Ash source file in Properties under Export to keep an independent editable package. Publishing a library remains manual. Open design accepts a package or a version 1 JSON file. Export embeds images so SVG and HTML work outside Ash.'),
		localize('sessions.design.toolsHelp', 'The floating toolbar at the bottom of the canvas selects tools and modes. Use arrow keys within each toolbar. Selection tools groups Select and Move canvas. Shape tools includes rectangles, an ellipse, a diamond, arrows, a line and a connector. Each group remembers its last tool. Use the dropdown arrow or Up/Down to open its menu; Escape returns focus to the trigger. Select chooses objects; Move canvas pans without moving objects. The mode icons switch the current design tab. Hold Ctrl and scroll, or use Plus and Minus, to zoom. Use the arrow keys and Enter to choose a shape in the grid. Click the shape button, then click the canvas to place it or drag to set its size. Select Text and click to place text. In Design mode, Pen places anchors; drag an anchor to create curve handles and press Enter to finish. In Draw mode, Pen draws a freehand stroke. Escape finishes a pen path or cancels another drawing.') + canvasModeHelp(),
		canvasContextMenuHelp(),
		localize('sessions.design.help', 'Design canvas\nOne design unit equals one pixel; grid lines are 12 units apart. Press R to add a rectangle or E to add an ellipse at the viewport center. Click a shape to select it, then drag or use arrow keys to move it; hold Shift for 10-pixel keyboard steps. Use Tab and Shift+Tab on the canvas to select shapes in paint order. Edit position, size, rotation and fill in Shape properties. Press Delete to remove the selection and Escape to cancel a drag or clear selection. <keybinding:sessions.design.undo> undoes an edit; <keybinding:sessions.design.redo> redoes it. Drag empty space or use the middle mouse button to pan. Arrow keys pan when no shape is selected. Hold Ctrl and scroll, or press Plus or Minus, to zoom. Press 0 to reset the view. <keybinding:sessions.design.save> writes an editable Ash design file; Open design loads one. Settings > Design lets you choose a pointer or hand cursor. Press T to choose the text tool; click or drag on the canvas to create text. Press P to draw a Bézier path; drag its anchors and handles, or edit anchors and incoming/outgoing handles in path-local pixels, choose a node, add or remove nodes, and toggle Closed path. Shift-click toggles objects in the selection; N adds the next unselected object, and Select all selects every object. Press G to group the selection and U to ungroup. Groups move and rotate together and resize proportionally. Design automatically saves changes, including untitled drafts, and restores the last document when reopened. Ctrl or Command+S saves pending changes immediately. In Properties, use Export to save an editable Ash source file or an SVG without the grid or selection.'),
	].join('\n\n'),
	untitled: localize2('sessions.design.untitled', 'Untitled design'),
});

registerCanvasEditorContribution(DesignResourceProperties, { kind: 'design' });

registerCanvasEditorContribution(InteractionEditor, { kind: 'design' });

export class DesignPropertiesViewPane extends CanvasPropertiesViewPane {
	public static readonly properties = {
		kind: CanvasWorkspaceId.Design,
		title: 'Shape properties', localizationKey: { bundle: 'ash', key: 'sessions.design.properties' },
	} as const;

	protected override renderProperties(editor: CanvasEditorWidget): void {
		const { properties } = editor;
		const sections = editor.getContribution(DesignResourceProperties)!;
		sections.update();
		properties.domNode.append(properties.page, sections.components, sections.resources, ...properties.shapeSections);
		if (properties.layoutGuide) properties.domNode.append(properties.layoutGuide);
		properties.domNode.append(...editor.propertySections);
	}

	protected override getSectionHelp(editor?: CanvasEditorWidget): string[] {
		const intro = localize('sessions.design.propertiesHelp', 'With no selection, Page edits the canvas background. Color controls combine a swatch, an editable hex value and opacity percentage; click the swatch to open the color picker. Hex edits preserve opacity unless an alpha value is included. Stroke, shadow, region, layout guide and color-variable fields use the same controls. Layout guide toggles the canvas grid; Export saves the whole design as SVG or HTML. With one object selected, properties are grouped into collapsible sections. Use Tab to move between section headings and fields; press Enter or Space on a section heading to collapse or expand it. Position edits X, Y and rotation; Layout edits width, height and frame clipping. Appearance edits fill opacity and opens the color picker with Hex, RGB, CSS, HSL, HSB and opacity controls. Press Alt+F1 inside the color picker for keyboard help. Typography, Bézier path and Image crop show controls for the selected object type. Stroke width changes the selected path. Each committed change uses the design document undo history.');
		return [intro, canvasSelectionHelp(), ...(editor?.sectionHelp ?? []), canvasLayoutHelp()];
	}
}

registerCanvasProperties(DesignPropertiesViewPane);

CommandsRegistry.register('sessions.restore.artifactsDesign', (accessor, source) => openCanvasDocument(accessor, CanvasWorkspaceId.Design, { source: source === 'restore' ? source : undefined }));
