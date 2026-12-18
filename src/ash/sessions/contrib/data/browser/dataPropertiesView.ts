import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import type { ArtifactTableEditorWidget } from '../../artifact/browser/artifactTableEditorWidget.js';
import { TablePropertiesViewPane } from '../../artifact/browser/tablePropertiesView.js';

export class DataPropertiesViewPane extends TablePropertiesViewPane {
	public static readonly properties = {
		kind: 'data',
		title: 'Data properties', localizationKey: { bundle: 'ash', key: 'sessions.artifacts.data.properties' },
	} as const;

	protected override renderTableProperties(widget: ArtifactTableEditorWidget, store: DisposableStore): void {
		this.renderDimensions(widget, store);
		this.renderActiveCell(widget, store);
	}
}
