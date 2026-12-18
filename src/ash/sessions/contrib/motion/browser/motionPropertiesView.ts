import type { IArtifactCanvasModeProperties } from '../../artifact/browser/artifactCanvasEditorBrowser.js';
import type { ArtifactEditorWidget } from '../../artifact/browser/widget/artifactEditorWidget.js';
import { CanvasPropertiesViewPane } from '../../artifact/browser/canvasPropertiesView.js';

export class MotionPropertiesViewPane extends CanvasPropertiesViewPane {
	public static readonly properties = {
		kind: 'motion',
		title: 'Motion properties', localizationKey: { bundle: 'ash', key: 'sessions.artifacts.motion.properties' },
	} as const;

	protected override renderProperties(editor: ArtifactEditorWidget): void {
		const { properties } = editor;
		properties.domNode.append(properties.page, ...properties.shapeSections, properties.getExportSection());
	}

	protected override getModeProperties(editor: ArtifactEditorWidget): IArtifactCanvasModeProperties | undefined {
		return editor.activeMotion;
	}
}
