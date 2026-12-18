import type { ISession } from '../../../../services/sessions/common/session.js';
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

export function sessionOrderActions(ids: readonly string[], id: string, move: (target: string) => void): IAction[] {
	const index = ids.indexOf(id);
	const action = (delta: number, label: string): IAction => ({
		id: delta < 0 ? 'sessions.list.moveUp' : 'sessions.list.moveDown',
		label,
		tooltip: label,
		enabled: ids[index + delta] !== undefined,
		run: () => { const target = ids[index + delta]; if (target !== undefined) move(target); },
	});
	return ids.length < 2 ? [] : [
		action(-1, localize('sessions.list.moveUp', 'Move Up')),
		action(1, localize('sessions.list.moveDown', 'Move Down')),
	];
}

export function automationVisibilityActions(model: ISessionsListModelService, session: ISession): IAction[] {
	if (session.source !== 'automation') return [];
	const listed = model.isSessionListed(session);
	const actions: IAction[] = [{
		id: 'sessions.list.overrideAutomationVisibility',
		label: listed
			? localize('sessions.list.hideAutomationSession', 'Hide from Sessions List')
			: localize('sessions.list.showAutomationSession', 'Show in Sessions List'),
		tooltip: '',
		enabled: true,
		run: () => model.setAutomationSessionOverride(session, listed ? 'hide' : 'show'),
	}];
	if (model.getAutomationSessionOverride(session) !== undefined) {
		actions.push({
			id: 'sessions.list.resetAutomationVisibility',
			label: localize('sessions.list.resetAutomationVisibility', 'Use Default Session Visibility'),
			tooltip: '',
			enabled: true,
			run: () => model.setAutomationSessionOverride(session, undefined),
		});
	}
	return actions;
}
