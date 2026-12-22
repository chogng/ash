import { WorkbookPropertiesViewPane } from '../../sheets/browser/workbookPropertiesView.js';

export class DataPropertiesViewPane extends WorkbookPropertiesViewPane {
	public static readonly properties = {
		kind: 'data',
		title: 'Data properties', localizationKey: { bundle: 'ash', key: 'sessions.artifacts.data.properties' },
	} as const;
}
