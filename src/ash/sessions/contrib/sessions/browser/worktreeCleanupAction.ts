import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2 } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService, type IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { IProfileStorageService, type WorktreeCleanupTarget } from '../../../../platform/storage/common/profileStorageService.js';
import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';

interface WorktreeCleanupItem extends IQuickPickItem {
	readonly target: WorktreeCleanupTarget;
}

export class WorktreeCleanupAction extends Action2 {
	static readonly ID = 'sessions.action.cleanUpArchivedWorktrees';

	constructor() {
		super({
			id: WorktreeCleanupAction.ID,
			title: localize2({ bundle: 'ash.sessions', key: 'sessions.worktrees.cleanupCommand' }, 'Clean Up Archived Worktrees'),
			f1: true,
			precondition: AgentWindowModeContext.isEqualTo('code'),
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const context = accessor.get(IContextKeyService);
		const isCode = () => context.getValue(AgentWindowModeContext.key) === 'code';
		if (!isCode()) return;

		const storage = accessor.get(IProfileStorageService);
		const quickInput = accessor.get(IQuickInputService);
		const dialogs = accessor.get(IDialogService);
		const notifications = accessor.get(INotificationService);
		using resources = new DisposableStore();
		const request = new AbortController();
		const picker = resources.add(quickInput.createQuickPick<WorktreeCleanupItem>());
		const title = this.desc.title;
		picker.title = picker.ariaLabel = typeof title === 'string' ? title : title.value;
		picker.placeholder = localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.cleanupPickerHelp' }, 'Select worktrees, then press Enter to continue.');
		picker.canSelectMany = true;
		picker.busy = true;
		let confirmDelete = true;
		const selection = new Promise<readonly WorktreeCleanupItem[]>(resolve => {
			resources.add(picker.onDidHide(() => {
				request.abort();
				resolve([]);
			}));
			resources.add(picker.onDidAccept(() => {
				if (!picker.selectedItems.length) return;
				resolve(picker.selectedItems);
				picker.hide();
			}));
		});
		const modeKeys = new Set([AgentWindowModeContext.key]);
		resources.add(context.onDidChangeContext(event => {
			if (event.affectsSome(modeKeys) && !isCode()) picker.hide();
		}));
		picker.show();
		void storage.readWorktrees(request.signal).then(snapshot => {
			if (request.signal.aborted) return;
			confirmDelete = snapshot.preferences.confirmDelete;
			picker.items = snapshot.items.flatMap(({ title, path, cleanup }) =>
				cleanup ? [{ label: title || path, description: title ? path : undefined, target: cleanup }] : []);
			picker.busy = false;
			if (!picker.items.length) {
				picker.hide();
				notifications.info(localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.noCleanupCandidates' }, 'No archived worktrees are eligible for cleanup.'));
			}
		}, () => {
			if (request.signal.aborted) return;
			picker.hide();
			notifications.error(localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.cleanupLoadFailed' }, 'Could not load archived worktrees.'));
		});
		const selected = await selection;
		if (!selected.length || !isCode()) return;
		if (confirmDelete) {
			const { confirmed } = await dialogs.confirm({
				message: localize({ bundle: 'ash.sessions', key: 'sessions.storage.confirmCleanup' }, 'Clean up selected worktrees?'),
				primaryButton: localize({ bundle: 'ash.sessions', key: 'sessions.storage.confirmRemove' }, 'Clean up'),
				detail: localize({ bundle: 'ash.sessions', key: 'sessions.storage.cleanupDetail' }, 'Save open files in the selected worktrees first. Ash keeps the session history and skips worktrees with uncommitted changes or a changed detached HEAD. Files ignored by Git may be removed.'),
				destructive: true,
			});
			if (!confirmed || !isCode()) return;
		}
		const progress = notifications.status(localize({ bundle: 'ash.sessions', key: 'sessions.storage.cleaning' }, 'Cleaning up selected worktrees…'));
		let cleaned = 0;
		try {
			for (const { target } of selected) {
				try {
					await storage.cleanWorktree(target);
					cleaned++;
				} catch {
					// A stale or dirty checkout does not prevent cleanup of the other selections.
				}
			}
		} finally {
			progress.close();
		}
		const result = localize({ bundle: 'ash.sessions', key: 'sessions.storage.cleanupResult' }, 'Cleaned up {0} of {1} selected worktrees.', cleaned, selected.length);
		if (cleaned === selected.length) notifications.info(result);
		else notifications.warn(result);
	}
}
