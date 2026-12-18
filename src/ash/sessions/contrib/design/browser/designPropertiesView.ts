import { localize } from '../../../../nls.js';
import { canvasLayoutHelp, canvasSelectionHelp } from '../../canvasEditor/browser/properties/canvasPropertiesHelp.js';
import type { CanvasEditorWidget } from '../../canvasEditor/browser/widget/canvasEditorWidget.js';
import { CanvasPropertiesViewPane } from '../../canvasEditor/browser/canvasPropertiesView.js';
import { ArtifactWorkspaceId } from '../../artifact/common/artifactWorkspace.js';

export class DesignPropertiesViewPane extends CanvasPropertiesViewPane {
	public static readonly properties = {
		kind: ArtifactWorkspaceId.Design,
		title: 'Shape properties', localizationKey: { bundle: 'ash', key: 'sessions.design.properties' },
	} as const;

	protected override renderProperties(editor: CanvasEditorWidget): void {
		const { properties } = editor;
		properties.domNode.append(properties.page, properties.components, properties.resources, ...properties.shapeSections);
		properties.domNode.append(properties.layoutGuide, properties.getExportSection(localize('sessions.design.exportArtifactCanvas', 'Export design')));
		properties.domNode.append(...editor.propertySections);
	}

	protected override getSectionHelp(editor?: CanvasEditorWidget): string[] {
		const intro = localize('sessions.design.propertiesHelp', 'With no selection, Page edits the canvas background. Color controls combine a swatch, an editable hex value and opacity percentage; click the swatch to open the color picker. Hex edits preserve opacity unless an alpha value is included. Stroke, shadow, region, layout guide and color-variable fields use the same controls. Layout guide describes the canvas grid; Export saves the whole design as SVG or HTML. With one object selected, properties are grouped into collapsible sections. Use Tab to move between section headings and fields; press Enter or Space on a section heading to collapse or expand it. Position edits X, Y and rotation; Layout edits width, height and frame clipping. Appearance edits fill opacity and opens the color picker with Hex, RGB, CSS, HSL, HSB and opacity controls. Press Alt+F1 inside the color picker for keyboard help. Typography, Bézier path and Image crop show controls for the selected object type. Stroke width changes the selected path. Each committed change uses the design document undo history.');
		return [intro, canvasSelectionHelp(), ...(editor?.sectionHelp ?? []), canvasLayoutHelp()];
	}
}
