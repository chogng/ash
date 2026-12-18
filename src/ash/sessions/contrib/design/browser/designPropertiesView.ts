import { localize } from '../../../../nls.js';
import { artifactCanvasLayoutHelp, canvasSelectionHelp, prototypeHelp } from '../../artifact/browser/properties/canvasPropertiesHelp.js';
import type { ArtifactEditorWidget } from '../../artifact/browser/widget/artifactEditorWidget.js';
import { CanvasPropertiesViewPane } from '../../artifact/browser/canvasPropertiesView.js';
import { ArtifactWorkspaceId } from '../../artifact/common/artifactWorkspace.js';

export class DesignPropertiesViewPane extends CanvasPropertiesViewPane {
	public static readonly properties = {
		kind: ArtifactWorkspaceId.Design,
		title: 'Shape properties', localizationKey: { bundle: 'ash', key: 'sessions.design.properties' },
	} as const;

	protected override renderProperties(editor: ArtifactEditorWidget): void {
		const { properties } = editor;
		properties.domNode.append(properties.page, properties.components, properties.resources, ...properties.shapeSections);
		properties.domNode.append(properties.layoutGuide, properties.getExportSection(localize('sessions.design.exportArtifactCanvas', 'Export design')));
		if (editor.prototypeProperties) properties.domNode.append(editor.prototypeProperties);
	}

	protected override getSectionHelp(): string[] {
		const intro = localize('sessions.design.propertiesHelp', 'With no selection, Page edits the canvas background. Color controls combine a swatch, an editable hex value and opacity percentage; click the swatch to open the color picker. Hex edits preserve opacity unless an alpha value is included. Stroke, shadow, region, layout guide and color-variable fields use the same controls. Layout guide describes the canvas grid; Export saves the whole design as SVG or HTML. With one object selected, properties are grouped into collapsible sections. Use Tab to move between section headings and fields; press Enter or Space on a section heading to collapse or expand it. Position edits X, Y and rotation; Layout edits width, height and frame clipping. Appearance edits fill opacity and opens the color picker with Hex, RGB, CSS, HSL, HSB and opacity controls. Press Alt+F1 inside the color picker for keyboard help. Typography, Bézier path and Image crop show controls for the selected object type. Stroke width changes the selected path. Each committed change uses the design document undo history.');
		return [intro, canvasSelectionHelp(), prototypeHelp(), artifactCanvasLayoutHelp()];
	}
}
