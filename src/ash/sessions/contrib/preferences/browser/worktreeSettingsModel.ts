import { Emitter } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IProfileStorageService, type ManagedWorktrees, type WorktreePreferences } from '../../../../platform/storage/common/profileStorageService.js';
import type { ManagementFormField, ManagementFormModel } from '../../../../workbench/services/management/common/managementForms.js';

export class WorktreeSettingsModel extends Disposable implements ManagementFormModel {
	readonly categoryId = 'worktrees';
	readonly groupId = null;
	readonly title = localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.createAndCleanup' }, 'Creation and cleanup');
	readonly description = '';
	readonly help = localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.help' }, 'Use Tab to move between settings. Activate Change to choose the worktree root directory. Press Enter to save the retention limit. In Code, run Clean Up Archived Worktrees from the Command Palette to clean up worktrees manually.');

	private readonly changes = this._register(new Emitter<void>());
	readonly onDidChange = this.changes.event;
	private snapshot: Pick<ManagedWorktrees, 'defaultRoot' | 'preferences' | 'revision'> | undefined;
	private request: AbortController | undefined;
	private visible = false;
	private busy = false;
	private pickingRoot = false;
	private draftCount: string | undefined;
	private countError: string | undefined;
	private status = '';

	constructor(
		@IProfileStorageService private readonly storage: IProfileStorageService,
		@IFileDialogService private readonly fileDialogs: IFileDialogService,
	) {
		super();
		this._register(toDisposable(() => this.request?.abort()));
	}

	get fields(): readonly ManagementFormField[] {
		const snapshot = this.snapshot;
		const prefs = snapshot?.preferences;
		const enabled = !!prefs && !this.busy && !this.request;
		return [{
			kind: 'action', id: 'root', presentation: 'setting', enabled,
			label: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.root' }, 'Worktree root directory'),
			description: prefs?.root ?? snapshot?.defaultRoot ?? localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.rootUnavailable' }, 'Directory unavailable'),
			actionLabel: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.changeRoot' }, 'Change'),
			run: () => this.changeRoot(),
		}, {
			kind: 'boolean', id: 'fetch', enabled,
			label: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.fetch' }, 'Fetch remote updates before creating a worktree'),
			description: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.fetchDescription' }, 'Update remote-tracking branches before creating a worktree.'),
			value: prefs?.fetchBeforeCreate ?? false, setValue: fetchBeforeCreate => { void this.save({ fetchBeforeCreate }); },
		}, {
			kind: 'boolean', id: 'auto-cleanup', enabled,
			label: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.autoCleanup' }, 'Automatically clean up old worktrees'),
			description: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.autoCleanupDescription' }, 'Clean up eligible archived worktrees when the retention limit is exceeded.'),
			value: prefs?.autoCleanupEnabled ?? false, setValue: autoCleanupEnabled => { void this.save({ autoCleanupEnabled }); },
		}, {
			kind: 'text', id: 'keep-count', enabled, placeholder: '', commitOnChange: true,
			label: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.keepCount' }, 'Worktrees to keep'),
			description: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.keepCountDescription' }, 'Worktrees linked to active chats count toward the limit and are kept.'),
			value: this.draftCount ?? (prefs ? String(prefs.keepCount) : ''), validationMessage: this.countError,
			setValue: value => {
				this.draftCount = value;
				const count = Number(value);
				this.countError = /^\d+$/u.test(value.trim()) && count > 0 && count <= 0xffffffff ? undefined
					: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.invalidCount' }, 'Enter a positive whole number.');
				if (this.countError) this.changes.fire();
				else void this.save({ keepCount: count });
			},
		}, {
			kind: 'boolean', id: 'confirm', enabled,
			label: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.confirmDelete' }, 'Ask before deleting worktrees'),
			description: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.confirmDeleteDescription' }, 'Confirm before manually cleaning up archived worktrees.'),
			value: prefs?.confirmDelete ?? true, setValue: confirmDelete => { void this.save({ confirmDelete }); },
		}, { kind: 'status', id: 'status', text: this.status }];
	}

	setVisible(visible: boolean): void {
		if (visible === this.visible) return;
		this.visible = visible;
		if (visible) {
			void this.refresh();
		} else {
			this.request?.abort();
			this.request = undefined;
		}
	}

	private async refresh(): Promise<void> {
		if (!this.visible || this.request || this.busy) return;
		const request = this.request = new AbortController();
		this.changes.fire();
		try {
			const { defaultRoot, preferences, revision } = await this.storage.readWorktrees(request.signal);
			if (!request.signal.aborted) {
				if (!this.snapshot) this.status = '';
				this.snapshot = { defaultRoot, preferences, revision };
			}
		} catch {
			if (!request.signal.aborted) {
				this.snapshot = undefined;
				this.status = localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.loadFailed' }, 'Could not load worktree preferences. Reopen this section to try again.');
			}
		} finally {
			if (this.request === request) {
				this.request = undefined;
				this.changes.fire();
			}
		}
	}

	private async changeRoot(): Promise<void> {
		const snapshot = this.snapshot;
		if (!snapshot || this.pickingRoot || this.busy || this.request) return;
		const defaultFolder = URI.file(snapshot.defaultRoot);
		const currentFolder = snapshot.preferences.root === null ? defaultFolder : URI.file(snapshot.preferences.root);
		this.pickingRoot = true;
		try {
			const folder = (await this.fileDialogs.showOpenDialog({
				title: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.chooseRoot' }, 'Choose a worktree root directory'),
				defaultUri: currentFolder,
				canSelectFolders: true, canSelectFiles: false, availableFileSystems: [Schemas.file],
			}))?.[0];
			if (folder?.scheme !== Schemas.file || this.isDisposed || !this.visible) return;
			const root = folder.fsPath;
			if (root !== currentFolder.fsPath) {
				await this.save({ root: root === defaultFolder.fsPath ? null : root });
			}
		} catch {
			if (!this.isDisposed && this.visible) {
				this.status = localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.chooseRootFailed' }, 'Could not open the folder picker.');
				this.changes.fire();
			}
		} finally {
			this.pickingRoot = false;
		}
	}

	private async save(update: Partial<WorktreePreferences>): Promise<void> {
		if (this.busy || this.request || !this.snapshot) return;
		const { preferences, revision } = this.snapshot;
		this.busy = true;
		this.status = '';
		this.changes.fire();
		try {
			await this.storage.configureWorktrees({ ...preferences, ...update }, revision);
			if ('root' in update) {
				this.status = localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.rootSaved' }, 'Restart App Server to use the new worktree root.');
			}
			if ('keepCount' in update) {
				this.draftCount = undefined;
				this.countError = undefined;
			}
		} catch {
			if ('keepCount' in update) this.countError = localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.saveFailed' }, 'Could not save worktree settings.');
			this.status = 'root' in update
				? localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.changeRootFailed' }, 'Could not change the worktree root. If managed worktrees remain, clean them up first.')
				: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.saveFailed' }, 'Could not save worktree settings.');
		} finally {
			this.busy = false;
			if (!this.isDisposed) {
				this.changes.fire();
				await this.refresh();
			}
		}
	}
}
