import { RunOnceScheduler } from '../../../../base/common/async.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { ConfigurationTarget, type IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { Severity, type INotificationService } from '../../../../platform/notification/common/notification.js';
import type { IProfileStorageService } from '../../../../platform/storage/common/profileStorageService.js';
import type { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { SessionsConfiguration } from '../../../../workbench/services/sessions/common/configuration.js';
import type { ISessionsListModelService } from '../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';

export function registerWorktreeStorageSuggestion(
	sessions: ISessionsManagementService,
	storage: IProfileStorageService,
	notifications: INotificationService,
	list: ISessionsListModelService,
	configuration: IConfigurationService,
	openWorktrees: () => Promise<void>,
) {
	const store = new DisposableStore();
	const lifetime = new AbortController();
	store.add(toDisposable(() => lifetime.abort()));
	let archived = -1;
	let notified = false;
	let revision = 0;
	const presentation = store.add(new DisposableStore());
	const setting = SessionsConfiguration.storageCleanupSuggestion;
	const scheduler = store.add(new RunOnceScheduler(async () => {
		try {
			const requested = revision;
			const overview = await storage.readOverview(lifetime.signal);
			if (requested !== revision || !archived || lifetime.signal.aborted || notified || !configuration.getValue(setting) || !overview.worktrees.length) return;
			const gibibyte = 1024 ** 3;
			const lowDisk = overview.worktreeAvailableBytes !== undefined && overview.worktreeAvailableBytes < 5 * gibibyte;
			const reclaimable = overview.worktrees.reduce((total, worktree) => total + (worktree.sizeBytes ?? 0), 0);
			if (!lowDisk && reclaimable < 5 * gibibyte && overview.worktrees.length < 10) return;
			notified = true;
			const label = localize({ bundle: 'ash.sessions', key: 'sessions.storage.reviewWorktrees' }, 'Review worktrees');
			const message = lowDisk
				? localize({ bundle: 'ash.sessions', key: 'sessions.storage.lowDisk' }, 'The worktree volume is low on disk space. Archived worktrees can be cleaned up.')
				: localize({ bundle: 'ash.sessions', key: 'sessions.storage.cleanupSuggestion' }, 'Archived sessions have worktrees that can be cleaned up.');
			const dismiss = () => presentation.clear();
			const review = async () => { await openWorktrees(); dismiss(); };
			presentation.add(list.showNotice({
				message, dismiss,
				actions: [
					{ label, run: review },
					{ label: localize('sessions.storage.dismissSuggestion', 'Dismiss'), run: dismiss },
					{ label: localize('sessions.storage.disableSuggestion', "Don't show again"), run: () => configuration.updateValue(setting, false, ConfigurationTarget.USER_LOCAL) },
				],
			}));
			const notification = notifications.notify({
				severity: lowDisk ? Severity.Warning : Severity.Info, message,
				actions: { primary: [{ id: 'sessions.storage.reviewWorktrees', label, tooltip: label, enabled: true, run: review }] },
			});
			presentation.add(toDisposable(() => notification.close()));
		} catch {
			// Storage diagnostics are optional when the local backend is unavailable.
		}
	}, 5000));
	const schedule = () => {
		const count = sessions.state === 'ready' && configuration.getValue(setting) ? sessions.sessions.filter(session => session.isArchived.get() === true && session.workspace.get()?.authorityId === 'local').length : 0;
		if (count === archived) return;
		archived = count;
		revision++;
		if (!count) { scheduler.cancel(); presentation.clear(); }
		else if (!notified) scheduler.schedule();
	};
	store.add(configuration.onDidChangeConfiguration(event => {
		if (!event.affectsConfiguration(setting)) return;
		scheduler.cancel();
		presentation.clear();
		archived = -1;
		notified = false;
		schedule();
	}));
	store.add(sessions.onDidChange(schedule));
	schedule();
	return store;
}
