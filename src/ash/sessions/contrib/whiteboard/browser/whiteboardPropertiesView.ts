import type { CanvasEditorWidget } from '../../canvasEditor/browser/widget/canvasEditorWidget.js';
import { CanvasPropertiesViewPane } from '../../canvasEditor/browser/canvasPropertiesView.js';
import { ArtifactWorkspaceId } from '../../artifact/common/artifactWorkspace.js';

export class WhiteboardPropertiesViewPane extends CanvasPropertiesViewPane {
	public static readonly properties = {
		kind: ArtifactWorkspaceId.Whiteboard,
		title: 'Whiteboard properties', localizationKey: { bundle: 'ash', key: 'sessions.artifacts.whiteboard.properties' },
	} as const;

	protected override renderProperties(editor: CanvasEditorWidget): void {
		const { properties } = editor;
		properties.domNode.append(properties.page, ...properties.shapeSections, properties.getExportSection());
	}
}
