import type { ArtifactEditorWidget } from '../../artifact/browser/widget/artifactEditorWidget.js';
import { CanvasPropertiesViewPane } from '../../artifact/browser/canvasPropertiesView.js';
import { ArtifactWorkspaceId } from '../../artifact/common/artifactWorkspace.js';

export class SlidesPropertiesViewPane extends CanvasPropertiesViewPane {
	public static readonly properties = {
		kind: ArtifactWorkspaceId.Slides,
		title: 'Slide properties', localizationKey: { bundle: 'ash', key: 'sessions.artifacts.slides.properties' },
	} as const;

	protected override renderProperties(editor: ArtifactEditorWidget): void {
		const { properties } = editor;
		properties.domNode.append(properties.page, ...properties.shapeSections, properties.getExportSection());
	}
}
