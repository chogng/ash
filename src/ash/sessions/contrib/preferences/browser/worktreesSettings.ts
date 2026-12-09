import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { Checkbox } from '../../../../base/browser/ui/toggle/toggle.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IProfileStorageService, type ManagedWorktrees, type WorktreeCleanupTarget, type WorktreePreferences } from '../../../../platform/storage/common/profileStorageService.js';
import { defaultButtonStyles, defaultCheckboxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { SettingsPageRenderer } from '../../../../workbench/contrib/preferences/browser/settingsRenderers.js';
import { SettingsSectionRenderer } from '../../../../workbench/contrib/preferences/browser/settingsSectionRenderer.js';
import type { SettingsSectionReference, SettingsTreeNode } from '../../../../workbench/contrib/preferences/browser/settingsTreeModels.js';
import type { SettingsSectionField } from '../../../../workbench/services/preferences/common/preferences.js';

export class WorktreesSettings extends SettingsPageRenderer<SettingsSectionReference> {
	readonly categoryId = 'worktrees';
	readonly onDidChange = Event.None;
	private readonly domNode: HTMLElement;
	private readonly changes = this._register(new Emitter<void>());
	private readonly rows = this._register(new DisposableStore());
	private readonly settings: SettingsSectionRenderer;
	private readonly list: HTMLElement;
	private readonly status: HTMLElement;
	private readonly refreshButton: Button;
	private readonly cleanupButton: Button;
	private snapshot: ManagedWorktrees | undefined;
	private request: AbortController | undefined;
	private visible = false;
	private busy = false;
	private pickingRoot = false;
	private selectedRows: readonly { target: WorktreeCleanupTarget; checkbox: Checkbox; }[] = [];
	private draftCount: string | undefined;
	private countError: string | undefined;

	constructor(container: HTMLElement,
		@IProfileStorageService private readonly storage: IProfileStorageService,
		@IFileDialogService private readonly fileDialogs: IFileDialogService,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const document = container.ownerDocument;
		this.domNode = h(document, 'div', { className: 'ash-sessions-management-page' });
		const owner = this;
		this.settings = this._register(instantiation.createInstance(SettingsSectionRenderer, { container, rowPresentation: 'general' }, {
			categoryId: 'worktrees', groupId: null, title: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.createAndCleanup' }, 'Creation and cleanup'),
			description: '', help: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.help' }, 'Use Tab to move between settings. Activate Change to choose the worktree root directory. Press Enter to save the retention limit. Choose eligible worktrees with Space, then select Clean up.'),
			get fields() { return owner.fields; }, onDidChange: this.changes.event,
		}, AccessibleViewProviderId.SessionsSettings, AccessibilityVerbositySettingId.SessionsSettings));
		const panel = h(document, 'section', { className: 'ash-sessions-management-panel' });
		const header = h(document, 'div', { className: 'ash-sessions-management-header' });
		const title = h(document, 'h3', { className: 'ash-sessions-storage-section-title' },
			localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.managed' }, 'Managed worktrees'));
		const actions = h(document, 'div', { className: 'ash-sessions-management-actions' });
		this.refreshButton = this._register(new Button(actions, {
			...defaultButtonStyles, presentation: 'secondary', size: 'small', icon: Lxicon.refresh,
			label: localize({ bundle: 'ash.sessions', key: 'sessions.storage.refresh' }, 'Refresh'), onClick: () => { void this.refresh(); },
		}));
		this.cleanupButton = this._register(new Button(actions, {
			...defaultButtonStyles, presentation: 'secondary', size: 'small', enabled: false,
			label: localize({ bundle: 'ash.sessions', key: 'sessions.storage.confirmRemove' }, 'Clean up'),
			onClick: () => { void this.cleanup(); },
		}));
		header.append(title, actions);
		this.status = h(document, 'p', { className: 'ash-sessions-storage-details', attributes: { role: 'status' } });
		this.list = h(document, 'ul', { className: 'ash-sessions-management-list' });
		panel.append(header, this.status, this.list);
		this.domNode.append(this.settings.renderSection(), panel);
		this._register(toDisposable(() => this.request?.abort()));
	}

	private get fields(): readonly SettingsSectionField[] {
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
			description: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.confirmDeleteDescription' }, 'Show a confirmation for manual cleanup from this page.'),
			value: prefs?.confirmDelete ?? true, setValue: confirmDelete => { void this.save({ confirmDelete }); },
		}];
	}

	get keywords(): readonly string[] {
		return this.fields.flatMap(field => field.kind === 'status' ? [] : [field.label]);
	}

	protected override buildNodes(): readonly SettingsTreeNode<SettingsSectionReference>[] {
		return [this.retainSection({ id: 'worktrees', title: localize('sessions.settings.worktrees', 'Worktrees'), description: '' }, this.domNode)];
	}

	override setVisible(visible: boolean): void {
		const mounted = visible && this.domNode.isConnected;
		if (mounted === this.visible) return;
		this.visible = mounted;
		this.settings.setVisible(mounted);
		if (mounted) void this.refresh();
		else {
			this.request?.abort();
			this.request = undefined;
		}
	}

	private async refresh(): Promise<void> {
		if (!this.visible || this.request || this.busy) return;
		const request = this.request = new AbortController();
		this.updateControls();
		try {
			const snapshot = await this.storage.readWorktrees(request.signal);
			if (request.signal.aborted) return;
			this.snapshot = snapshot;
			this.renderWorktrees(snapshot);
		} catch {
			if (!request.signal.aborted) this.status.textContent = localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.loadFailed' }, 'Could not load worktrees. Try refreshing.');
		} finally {
			if (this.request === request) {
				this.request = undefined;
				this.updateControls();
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
				this.status.textContent = localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.chooseRootFailed' }, 'Could not open the folder picker.');
			}
		} finally {
			this.pickingRoot = false;
		}
	}

	private async save(update: Partial<WorktreePreferences>): Promise<void> {
		if (this.busy || this.request || !this.snapshot) return;
		const { preferences, revision } = this.snapshot;
		this.busy = true;
		this.updateControls();
		this.status.textContent = '';
		try {
			await this.storage.configureWorktrees({ ...preferences, ...update }, revision);
			if ('root' in update) {
				this.status.textContent = localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.rootSaved' }, 'Restart App Server to use the new worktree root.');
			}
			if ('keepCount' in update) this.draftCount = undefined;
		} catch {
			if ('keepCount' in update) this.countError = localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.saveFailed' }, 'Could not save worktree settings.');
			this.status.textContent = 'root' in update
				? localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.changeRootFailed' }, 'Could not change the worktree root. If managed worktrees remain, clean them up first.')
				: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.saveFailed' }, 'Could not save worktree settings.');
		} finally {
			this.busy = false;
			if (!this.isDisposed) {
				this.updateControls();
				await this.refresh();
			}
		}
	}

	private renderWorktrees(snapshot: ManagedWorktrees): void {
		const keys = new Set(this.selectedRows.filter(row => row.checkbox.checked).map(row => cleanupKey(row.target)));
		const document = this.domNode.ownerDocument;
		this.rows.clear();
		this.list.replaceChildren();
		this.selectedRows = snapshot.items.flatMap(({ title, path, cleanup, active }) => {
			const row = h(document, 'li', { className: 'ash-sessions-management-row' });
			const label = h(document, 'span', { className: 'ash-sessions-worktree-label' },
				h(document, 'span', {}, title || path),
				h(document, 'span', { className: 'ash-sessions-storage-details' }, path));
			this.list.append(row);
			if (!cleanup) {
				row.append(label, h(document, 'span', { className: 'ash-sessions-storage-details' }, active
					? localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.inUse' }, 'In use')
					: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.kept' }, 'Kept')));
				return [];
			}
			const checkbox = this.rows.add(new Checkbox(row, {
				...defaultCheckboxStyles, content: label, checked: keys.has(cleanupKey(cleanup)),
				ariaLabel: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.select' }, 'Select worktree {0} at {1}', title, path),
				onChange: () => this.updateControls(),
			}));
			return [{ target: cleanup, checkbox }];
		});
		if (!snapshot.items.length) {
			this.list.append(h(document, 'li', { className: 'ash-sessions-storage-details' },
				localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.empty' }, 'No worktrees')));
		}
	}

	private updateControls(): void {
		const blocked = this.busy || !!this.request;
		this.refreshButton.element.setAttribute('aria-disabled', String(blocked));
		this.cleanupButton.enabled = !blocked && this.selectedRows.some(({ checkbox }) => checkbox.checked);
		for (const { checkbox } of this.selectedRows) checkbox.enabled = !blocked;
		this.changes.fire();
	}

	private async cleanup(): Promise<void> {
		const selected = this.selectedRows.filter(row => row.checkbox.checked);
		if (this.busy || this.request || !selected.length || !this.snapshot) return;
		this.busy = true;
		this.updateControls();
		try {
			if (this.snapshot.preferences.confirmDelete) {
				using confirmation = new Dialog(this.domNode,
					localize({ bundle: 'ash.sessions', key: 'sessions.storage.confirmCleanup' }, 'Clean up selected worktrees?'), [
					localize({ bundle: 'ash.sessions', key: 'sessions.storage.confirmRemove' }, 'Clean up'),
					localize({ bundle: 'ash.sessions', key: 'sessions.storage.cancel' }, 'Cancel'),
				], createWorkbenchDialogOptions({
					type: 'warning', cancelId: 1, focusCancelButton: true,
					detail: localize({ bundle: 'ash.sessions', key: 'sessions.storage.cleanupDetail' }, 'Save open files in the selected worktrees first. Ash keeps the conversation history and skips worktrees with uncommitted changes or a changed detached HEAD. Files ignored by Git may be removed.'),
				}));
				if ((await confirmation.show()).button !== 0 || this.isDisposed || !this.visible) return;
			}
			this.refreshButton.element.focus();
			this.status.textContent = localize({ bundle: 'ash.sessions', key: 'sessions.storage.cleaning' }, 'Cleaning up selected worktrees…');
			let cleaned = 0;
			for (const { target, checkbox } of selected) {
				try {
					await this.storage.cleanWorktree(target);
					checkbox.checked = false;
					cleaned++;
				} catch {
					// A stale or dirty checkout does not prevent cleanup of the other selections.
				}
			}
			this.status.textContent = localize({ bundle: 'ash.sessions', key: 'sessions.storage.cleanupResult' }, 'Cleaned up {0} of {1} selected worktrees.', cleaned, selected.length);
		} finally {
			this.busy = false;
			if (!this.isDisposed) {
				this.updateControls();
				await this.refresh();
			}
		}
	}
}

function cleanupKey({ sessionId, threadId, path, revision }: WorktreeCleanupTarget): string {
	return JSON.stringify([sessionId, threadId, path, revision]);
}
