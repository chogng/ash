import { artifactCanvasLayoutHelp, prototypeHelp } from '../../artifact/browser/properties/canvasPropertiesHelp.js';
import type { ArtifactEditorWidget } from '../../artifact/browser/widget/artifactEditorWidget.js';
import { CanvasPropertiesViewPane } from '../../artifact/browser/canvasPropertiesView.js';
import { ArtifactWorkspaceId } from '../../artifact/common/artifactWorkspace.js';

export class PrototypePropertiesViewPane extends CanvasPropertiesViewPane {
	public static readonly properties = {
		kind: ArtifactWorkspaceId.Prototype,
		title: 'Prototype properties', localizationKey: { bundle: 'ash', key: 'sessions.artifacts.prototype.properties' },
	} as const;

	protected override renderProperties(editor: ArtifactEditorWidget): void {
		const { properties } = editor;
		if (editor.prototypeProperties) properties.domNode.append(editor.prototypeProperties);
		properties.domNode.append(properties.page, properties.components, properties.resources, ...properties.shapeSections);
		properties.domNode.append(properties.getExportSection());
	}

	protected override getSectionHelp(): string[] {
		return [...super.getSectionHelp(), prototypeHelp(), artifactCanvasLayoutHelp()];
	}
}
