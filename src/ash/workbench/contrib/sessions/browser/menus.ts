import { MenuId } from '../../../../platform/actions/common/actions.js';

export const Menus = {
	AgentsChangesToolbar: new MenuId('AgentsChangesToolbar'),
	ChangesOperationsDropdown: new MenuId('SessionsChangesOperationsDropdown'),
	EmptyChangesActions: new MenuId('SessionsEmptyChangesActions'),
} as const;
