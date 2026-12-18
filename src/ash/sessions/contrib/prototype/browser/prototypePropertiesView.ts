import { canvasLayoutHelp } from '../../canvasEditor/browser/properties/canvasPropertiesHelp.js';
import type { CanvasEditorWidget } from '../../canvasEditor/browser/widget/canvasEditorWidget.js';
import { CanvasPropertiesViewPane } from '../../canvasEditor/browser/canvasPropertiesView.js';
import { ArtifactWorkspaceId } from '../../artifact/common/artifactWorkspace.js';

export class PrototypePropertiesViewPane extends CanvasPropertiesViewPane {
	public static readonly properties = {
		kind: ArtifactWorkspaceId.Prototype,
		title: 'Prototype properties', localizationKey: { bundle: 'ash', key: 'sessions.artifacts.prototype.properties' },
	} as const;

	protected override renderProperties(editor: CanvasEditorWidget): void {
		const { properties } = editor;
		properties.domNode.append(...editor.propertySections);
		properties.domNode.append(properties.page, properties.components, properties.resources, ...properties.shapeSections);
		properties.domNode.append(properties.getExportSection());
	}

	protected override getSectionHelp(editor?: CanvasEditorWidget): string[] {
		return [...super.getSectionHelp(), ...(editor?.sectionHelp ?? []), canvasLayoutHelp()];
	}
}
