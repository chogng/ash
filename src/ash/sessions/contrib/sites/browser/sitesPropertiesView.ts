import { canvasLayoutHelp } from '../../canvasEditor/browser/properties/canvasPropertiesHelp.js';
import type { CanvasEditorWidget } from '../../canvasEditor/browser/widget/canvasEditorWidget.js';
import { CanvasPropertiesViewPane } from '../../canvasEditor/browser/canvasPropertiesView.js';
import { ArtifactWorkspaceId } from '../../artifact/common/artifactWorkspace.js';

export class SitesPropertiesViewPane extends CanvasPropertiesViewPane {
	public static readonly properties = {
		kind: ArtifactWorkspaceId.Sites,
		title: 'Site properties', localizationKey: { bundle: 'ash', key: 'sessions.artifacts.sites.properties' },
	} as const;

	protected override renderProperties(editor: CanvasEditorWidget): void {
		const { properties } = editor;
		properties.domNode.append(properties.page, properties.components, properties.resources, ...properties.shapeSections);
		properties.domNode.append(properties.layoutGuide, properties.getExportSection());
	}

	protected override getSectionHelp(): string[] {
		return [...super.getSectionHelp(), canvasLayoutHelp()];
	}
}
