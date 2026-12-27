import type { IAction } from '../../../../base/common/actions.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ByteSize } from '../../../../platform/files/common/files.js';
import { IProfileStorageService, type RetainedDirectory } from '../../../../platform/storage/common/profileStorageService.js';
import type { ManagementFormField, ManagementFormListRow, ManagementFormModel } from '../../../../workbench/services/management/common/managementForms.js';
import { IWorkingCopyService } from '../../../../workbench/services/workingCopy/common/workingCopyService.js';

function reason(directory: RetainedDirectory): string {
	switch (directory.reason) {
		case 'shared': return localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.shared' }, 'In use by another session or window');
		case 'unavailable': return localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.unavailable' }, 'Cannot verify safe removal');
		case 'pending': return localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.pending' }, 'Pending cleanup');
		case 'changes': return directory.git
			? localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.changes' }, 'Uncommitted changes or ignored files')
			: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.files' }, 'Files have changed');
	}
}

export class RetainedDirectoriesModel extends Disposable implements ManagementFormModel {
	readonly categoryId = 'worktrees';
	readonly itemId = 'worktrees.retained';
	readonly hideInnerTitle = true;
	readonly groupId = null;
	readonly title = localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.title' }, 'Retained directories');
	readonly description = '';
	readonly help = localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.help' }, 'Open a folder to save your work. Use More actions to review files, copy the path, or delete a directory.');
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private rows: readonly ManagementFormListRow[] = [];
	private request: AbortController | undefined;
	private deleting = false;
	private visible = false;
	private failed = false;

	constructor(
		@IProfileStorageService private readonly storage: IProfileStorageService,
		@IDialogService private readonly dialogs: IDialogService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@IWorkingCopyService private readonly workingCopies: IWorkingCopyService,
	) {
		super();
		this._register(toDisposable(() => this.request?.abort()));
	}

	get fields(): readonly ManagementFormField[] {
		const enabled = !this.request && !this.deleting;
		return [{
			kind: 'action', id: 'refresh', presentation: 'setting', enabled,
			label: this.title,
			description: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.description' }, 'Folders kept after session deletion. Shared folders cannot be deleted here.'),
			actionLabel: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.refresh' }, 'Refresh'),
			run: () => this.refresh(),
		}, {
			kind: 'list', id: 'directories', label: this.title, rows: this.rows, actionsEnabled: enabled,
		}, {
			kind: 'status', id: 'status', error: this.failed,
			text: this.failed ? localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.loadFailed' }, 'Could not load retained directories. Refresh to try again.')
				: this.request ? localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.loading' }, 'Checking directories…')
					: this.rows.length ? '' : localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.empty' }, 'No retained directories.'),
		}];
	}

	setVisible(visible: boolean): void {
		if (this.visible === visible) return;
		this.visible = visible;
		if (visible) void this.refresh();
		else {
			this.request?.abort();
			this.request = undefined;
		}
	}

	private async refresh(): Promise<void> {
		if (!this.visible || this.isDisposed || this.request || this.deleting) return;
		const request = this.request = new AbortController();
		this.failed = false;
		this.changed.fire();
		try {
			const items = await this.storage.readRetainedDirectories([], request.signal);
			if (!request.signal.aborted) this.rows = items.map(item => this.row(item));
		} catch {
			if (!request.signal.aborted) {
				this.rows = [];
				this.failed = true;
			}
		} finally {
			if (this.request === request) {
				this.request = undefined;
				this.changed.fire();
			}
		}
	}

	private row(item: RetainedDirectory): ManagementFormListRow {
		const title = item.title || localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.legacy' }, 'Earlier session');
		const size = item.sizeBytes === null ? '' : ByteSize.formatSize(item.sizeBytes);
		const action = (id: string, label: string, run: () => Promise<void>): IAction => ({ id, label, tooltip: label, enabled: true, run });
		const open = action('open', localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.open' }, 'Open folder'), async () => {
			try { await this.storage.openWorktreeDirectory(item.path); }
			catch { await this.dialogs.error(localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.openFailed' }, 'Could not open the folder.'), item.path); }
		});
		const menu = [
			open,
			action('copy', localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.copy' }, 'Copy path'), () => this.clipboard.writeText(item.path)),
		];
		if (item.changes.length || item.reason === 'changes') {
			const view = item.git ? localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.view' }, 'View changes') : localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.viewFiles' }, 'View files');
			menu.push(action('view', view, () => this.dialogs.info(view, [
				item.path,
				...item.git ? [] : [localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.summary' }, 'Only a folder snapshot is available. These are the remaining files.')],
				...item.changes,
				...item.truncated ? [localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.truncated' }, 'Open the folder to see all files.')] : [],
			].join('\n'))));
		}
		if (item.discardRevision && (item.reason === 'changes' || item.reason === 'pending')) {
			menu.push({ ...action('discard', localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.delete' }, 'Delete directory'), () => this.discard(item, title)), destructive: true });
		}
		return {
			id: item.path, label: [title, size, reason(item)].filter(Boolean).join(' · '), description: item.path, actions: [],
			toolbar: {
				primary: [{ ...open, icon: Lxicon.folder }],
				moreLabel: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.more' }, 'More actions for {0}', title),
				menu,
			},
		};
	}

	private hasUnsavedFiles(path: string): boolean {
		const root = URI.file(path);
		return this.workingCopies.dirtyWorkingCopies.some(copy => extUriBiasedIgnorePathCase.isEqualOrParent(copy.resource, root));
	}

	private async discard(item: RetainedDirectory, title: string): Promise<void> {
		if (this.deleting || this.request || !this.visible || this.isDisposed) return;
		this.deleting = true;
		this.changed.fire();
		const unsaved = () => this.dialogs.warn(localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.unsaved' }, 'Save or close unsaved files before deleting this directory.'), item.path);
		try {
			if (this.hasUnsavedFiles(item.path)) return await unsaved();
			const review = await this.dialogs.confirm({
				message: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.review' }, 'Delete the directory for “{0}”?', title),
				detail: [item.path, reason(item), localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.backup' }, 'Copy any files you want to keep to another folder first.')].join('\n\n'),
				primaryButton: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.continue' }, 'Continue'),
			});
			if (!review.confirmed || this.isDisposed || !this.visible) return;
			const result = await this.dialogs.confirm({
				message: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.permanent' }, 'Permanently delete this directory and all its files?'),
				detail: [item.path, localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.irreversible' }, 'Uncommitted changes and ignored files will be lost. This cannot be undone.')].join('\n\n'),
				primaryButton: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.delete' }, 'Delete directory'), destructive: true,
			});
			if (!result.confirmed || this.isDisposed || !this.visible) return;
			if (this.hasUnsavedFiles(item.path)) return await unsaved();
			try { await this.storage.discardRetainedDirectory(item); }
			catch { await this.dialogs.warn(localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.discardFailed' }, 'Could not delete the directory. Check for new changes or other sessions using it.'), item.path); }
		} finally {
			this.deleting = false;
			await this.refresh();
		}
	}
}
