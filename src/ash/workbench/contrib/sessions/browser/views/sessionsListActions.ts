import { Separator, type IAction } from '../../../../../base/common/actions.js';
import { localize } from '../../../../../nls.js';
import type { ISessionsListModelService, SessionSortDirection, SessionSortMode, SessionsListMode } from '../sessionsListModelService.js';

export function sessionSortActions(model: ISessionsListModelService, mode: SessionsListMode): IAction[] {
	const current = model.getSort(mode);
	const sort = (value: SessionSortMode, label: string): IAction => ({
		id: `sessions.list.sortBy.${value}`, label, tooltip: '', enabled: true,
		checked: current.field === value, run: () => model.setSortMode(mode, value),
	});
	const direction = (value: SessionSortDirection, label: string): IAction => ({
		id: `sessions.list.sortDirection.${value}`, label, tooltip: '', enabled: true,
		checked: current.direction === value, run: () => model.setSortDirection(mode, value),
	});
	return [
		sort('name', localize('sessions.list.sortName', 'Name')),
		sort('updated', localize('sessions.list.sortUpdated', 'Last Updated')),
		sort('created', localize('sessions.list.sortCreated', 'Date Created')),
		new Separator(),
		direction('ascending', localize('sessions.list.sortAscending', 'Ascending')),
		direction('descending', localize('sessions.list.sortDescending', 'Descending')),
	];
}
