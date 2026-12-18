import type { ICanvasModeProperties } from '../../canvasEditor/browser/canvasEditorBrowser.js';
import type { CanvasEditorWidget } from '../../canvasEditor/browser/widget/canvasEditorWidget.js';
import { CanvasPropertiesViewPane } from '../../canvasEditor/browser/canvasPropertiesView.js';

export class MotionPropertiesViewPane extends CanvasPropertiesViewPane {
	public static readonly properties = {
		kind: 'motion',
		title: 'Motion properties', localizationKey: { bundle: 'ash', key: 'sessions.artifacts.motion.properties' },
	} as const;

	protected override renderProperties(editor: CanvasEditorWidget): void {
		const { properties } = editor;
		properties.domNode.append(properties.page, ...properties.shapeSections, properties.getExportSection());
	}

	protected override getModeProperties(editor: CanvasEditorWidget): ICanvasModeProperties | undefined {
		return editor.modeProperties;
	}
}
