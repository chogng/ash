import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import type { TableWidget } from '../../table/browser/artifactTableEditorWidget.js';
import { TablePropertiesViewPane } from '../../table/browser/tablePropertiesView.js';

export class DataPropertiesViewPane extends TablePropertiesViewPane {
	public static readonly properties = {
		kind: 'data',
		title: 'Data properties', localizationKey: { bundle: 'ash', key: 'sessions.artifacts.data.properties' },
	} as const;

	protected override renderTableProperties(widget: TableWidget, store: DisposableStore): void {
		this.renderDimensions(widget, store);
		this.renderActiveCell(widget, store);
	}
}
