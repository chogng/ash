import { localize } from '../../../../nls.js';
import type { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import type { IChangesPickerState, IChangesRepository } from '../../sessions/common/changesViewService.js';
import { ChangesPickerActionItem, pickChangesItem } from './changesPicker.js';

export const CHANGES_REPOSITORY_PICKER_ID = 'sessions.changes.pickRepository';

function allRepositories(): string {
	return localize('sessions.changes.allRepositories', 'All Repositories');
}

export function changeRepositories(ids: readonly string[]): IChangesRepository[] {
	return [...new Set(ids)].map(id => ({ id, label: id }));
}

export function pickChangesRepository(quickInput: IQuickInputService, repositories: readonly IChangesRepository[], current: string | undefined, allowAll: boolean, signal: AbortSignal) {
	const items = repositories.map(repository => ({
		id: repository.id, label: repository.label, description: repository.rootPath, detail: repository.failure, picked: repository.id === current,
	}));
	return pickChangesItem(quickInput, [
		...(allowAll ? [{ id: undefined, label: allRepositories(), picked: current === undefined }] : []),
		...items,
	], localize('sessions.changes.chooseRepository', 'Choose a session repository'), signal);
}

export class ChangesRepositoryPickerActionItem extends ChangesPickerActionItem {
	protected override getLabel(state: IChangesPickerState): string {
		const label = state.repositories.find(repo => repo.id === state.repositoryId)?.label ?? state.repositoryId ?? allRepositories();
		const failed = state.repositories.filter(repo => repo.failure).length;
		return failed ? label + ' · ' + localize('sessions.changes.repositoryFailures', '{0} repositories failed to load', failed) : label;
	}
}
