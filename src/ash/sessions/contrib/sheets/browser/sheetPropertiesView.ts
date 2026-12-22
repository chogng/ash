import { WorkbookPropertiesViewPane } from './workbookPropertiesView.js';

export class SheetPropertiesViewPane extends WorkbookPropertiesViewPane {
	public static readonly properties = {
		kind: 'sheet',
		title: 'Sheets properties', localizationKey: { bundle: 'ash', key: 'sessions.artifacts.sheets.properties' },
	} as const;
}
