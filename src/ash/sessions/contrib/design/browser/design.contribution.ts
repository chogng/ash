import { DesignResourceProperties } from './designResourceProperties.js';
import { localize, localize2 } from '../../../../nls.js';
import { canvasLayoutHelp, canvasSelectionHelp, CanvasPropertiesViewPane, registerCanvasProperties } from '../../canvasEditor/browser/canvasPropertiesView.js';
import type { CanvasEditorWidget } from '../../canvasEditor/browser/widget/canvasEditorWidget.js';
import { CanvasWorkspaceId } from '../../canvasEditor/common/canvasKinds.js';
import './designCode.contribution.js';
import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { extractDesignSystem } from './designSystemExtraction.js';
import { registerSettingsSection } from '../../../../workbench/contrib/preferences/browser/settingsTreeModels.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IDesignSystemTools } from '../../../services/artifact/common/artifactHost.js';
import { DesignSystemTools } from './designSystemTools.js';
import { DesignSystemSettings } from './designSystemSettings.js';
import { IDesignSystemService } from '../../canvasEditor/browser/designSystemService.js';
import { generateStandaloneWebsite, isVisibleFrame } from '../../canvasEditor/browser/canvasShare.js';
import { registerCanvasEditorContribution } from '../../canvasEditor/browser/canvasEditorBrowser.js';
import { InteractionEditor } from './interactionEditor.js';
import { registerCanvasFrameLinks } from '../../canvasEditor/browser/canvasFrameNavigator.js';
import { registerCanvasAskActions } from '../../canvasEditor/browser/controller/canvasAskActions.js';
import { DesignWorkspace } from './designWorkspace.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { openCanvasDocument, registerCanvasWorkspace } from '../../canvasEditor/browser/canvasEditorCommands.js';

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
registerCanvasWorkspace(CanvasWorkspaceId.Design, {
	workspace: {
		ctor: DesignWorkspace,
		help: localize('sessions.artifacts.design.help', 'Choose a frame size or import a design system from tokens.json or an Ash library. Select a preview to insert editable layers. Use Design resources to switch modes and review library updates. Use Frame presets in the canvas context menu to add another. Select a frame and choose Create size variants to make square, portrait and landscape copies in one undo step. Interactions connect layers to screens. Use Play in the top right to preview the selection or choose an artboard from its menu. Play above an interactive frame starts a preview in place. Escape dismisses an overlay or stops playback. The canvas context menu offers Add frame, Import image, Open design, Save a copy and Export SVG. Use the Artifacts navigation item to return home. Draw, Motion and Code are editing tools within this workspace.'),
		detail: document => document.saveStatus,
	},
	objectLinks: 'objects',
	share: 'pages', textStyles: true,
	exportActions: (document, defaults) => [...defaults, {
		id: 'sessions.artifacts.design.exportWebsite', label: localize('sessions.design.exportWebsite', 'Export website'), tooltip: '',
		get enabled() { return !document.isBusy && document.model.value.shapes.some(isVisibleFrame); },
		async run() {
			const snapshot = document.model.value;
			const content = generateStandaloneWebsite(snapshot, document.getEmbeddedImageSources(snapshot));
			if (content) await document.exportDocument({ title: this.label, filename: 'site.html', extension: 'html', content });
		},
	}],
	standaloneFileAction: 'saveCopy',
	untitled: localize2('sessions.design.untitled', 'Untitled design'),
	openTitle: localize2('sessions.design.open', 'Open design'),
	saveTitle: localize2('sessions.design.save', 'Save design'),
});

registerCanvasEditorContribution(DesignResourceProperties, { kind: 'design' });

registerCanvasEditorContribution(InteractionEditor, { kind: 'design' });

DesignWorkspace.registerToolbarActions();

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
		properties.domNode.append(properties.layoutGuide, properties.getExportSection(localize('sessions.design.exportArtifactCanvas', 'Export design')));
		properties.domNode.append(...editor.propertySections);
	}

	protected override getSectionHelp(editor?: CanvasEditorWidget): string[] {
		const intro = localize('sessions.design.propertiesHelp', 'With no selection, Page edits the canvas background. Color controls combine a swatch, an editable hex value and opacity percentage; click the swatch to open the color picker. Hex edits preserve opacity unless an alpha value is included. Stroke, shadow, region, layout guide and color-variable fields use the same controls. Layout guide describes the canvas grid; Export saves the whole design as SVG or HTML. With one object selected, properties are grouped into collapsible sections. Use Tab to move between section headings and fields; press Enter or Space on a section heading to collapse or expand it. Position edits X, Y and rotation; Layout edits width, height and frame clipping. Appearance edits fill opacity and opens the color picker with Hex, RGB, CSS, HSL, HSB and opacity controls. Press Alt+F1 inside the color picker for keyboard help. Typography, Bézier path and Image crop show controls for the selected object type. Stroke width changes the selected path. Each committed change uses the design document undo history.');
		return [intro, canvasSelectionHelp(), ...(editor?.sectionHelp ?? []), canvasLayoutHelp()];
	}
}

registerCanvasProperties(DesignPropertiesViewPane);

CommandsRegistry.register('sessions.restore.artifactsDesign', (accessor, source) => openCanvasDocument(accessor, CanvasWorkspaceId.Design, { source: source === 'restore' ? source : undefined }));
