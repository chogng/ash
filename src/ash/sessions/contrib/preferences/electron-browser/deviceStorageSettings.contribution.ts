import { archivedChatsSettingsTitle } from '../browser/archivedChatsSettingsModel.js';
import type { ManagementFormField, ManagementFormModel } from '../../../../workbench/services/management/common/managementForms.js';
import { OpenSettingsCommandId } from '../../../../workbench/contrib/preferences/common/preferences.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IProfileStorageService } from '../../../../platform/storage/common/profileStorageService.js';
import { localize } from '../../../../nls.js';
import { autorun } from '../../../../base/common/observable.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Emitter } from '../../../../base/common/event.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { registerSettingsSection } from '../../../../workbench/contrib/preferences/browser/settingsTreeModels.js';

class DeviceStorageSettingsModel extends Disposable implements ManagementFormModel {
	readonly categoryId = 'storage';
	readonly groupId = null;
	readonly title = localize({ bundle: 'ash.sessions', key: 'sessions.storage.usage' }, 'Disk space used');
	readonly description = '';
	readonly help = localize({ bundle: 'ash.sessions', key: 'sessions.storage.help' }, 'Device Storage shows the last measurement and updates it when local data changes. Use Refresh to measure now, or expand Storage locations to see where files are stored. Use Clear cache beside Desktop app data to clear Chromium’s web and code caches while keeping sign-ins and chats. Use Configure beside Worktrees to open its settings. Use Manage beside Archived Chats to open its settings.');

	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private visible = false;
	private read: AbortController | undefined;
	private refreshing = false;
	private measurementError = '';
	private clearingCache = false;
	private cacheStatus = '';

	constructor(
		@IProfileStorageService private readonly storage: IProfileStorageService,
		@ICommandService private readonly commands: ICommandService,
	) {
		super();
		this._register(toDisposable(() => this.read?.abort()));
		this._register(autorun(reader => {
			if (this.storage.overview.read(reader)) this.measurementError = '';
			if (this.visible) this.changed.fire();
		}));
	}

	get fields(): readonly ManagementFormField[] {
		const overview = this.storage.overview.get();
		const worktree = localize({ bundle: 'ash.sessions', key: 'sessions.storage.worktrees' }, 'Worktrees');
		const desktop = localize({ bundle: 'ash.sessions', key: 'sessions.storage.desktop' }, 'Desktop app data');
		const entries = [];
		const locations = [];
		let total: string | undefined;
		if (overview) {
			entries.push(
				{ label: worktree, weight: overview.worktreeBytes },
				{ label: localize({ bundle: 'ash.sessions', key: 'sessions.storage.sessions' }, 'Session data'), weight: overview.sessionBytes },
				{ label: localize({ bundle: 'ash.sessions', key: 'sessions.storage.other' }, 'Other profile data'), weight: overview.otherBytes },
			);
			locations.push(
				localize({ bundle: 'ash.sessions', key: 'sessions.storage.profileRoot' }, 'Ash profile (settings, local chat data, and caches)\n{0}', overview.profileRoot),
				localize({ bundle: 'ash.sessions', key: 'sessions.storage.worktreeRoot' }, 'Worktree directory\n{0}', overview.worktreeRoot),
			);
			if (overview.desktop) {
				entries.push({ label: desktop, weight: overview.desktop.bytes });
				locations.push(localize({ bundle: 'ash.sessions', key: 'sessions.storage.desktopRoot' }, 'Desktop app data (Chromium caches, site data, and logs)\n{0}', overview.desktop.root));
			}
			const formatted = formatStorageBytes(entries.reduce((bytes, entry) => bytes + entry.weight, 0));
			total = overview.complete ? formatted : localize({ bundle: 'ash.sessions', key: 'sessions.storage.partial' }, 'At least {0}', formatted);
		}
		const measuring = this.refreshing || !!this.read && !overview;
		return [
			{ kind: 'group', id: 'measurement', nodeId: 'deviceStorage.usage', label: this.title },
			{ kind: 'breakdown', id: 'usage', parent: 'measurement', label: this.title, total, entries: entries.map(entry => ({ ...entry, value: formatStorageBytes(entry.weight) })) },
			{
				kind: 'status', id: 'measurement-status', parent: 'measurement', text: measuring
					? localize({ bundle: 'ash.sessions', key: 'sessions.storage.measuring' }, 'Measuring storage…')
					: this.measurementError || (overview ? (overview.complete
						? localize({ bundle: 'ash.sessions', key: 'sessions.storage.measured' }, 'Estimated file sizes. Session data includes the shared database and attachments.')
						: localize({ bundle: 'ash.sessions', key: 'sessions.storage.incomplete' }, 'Some locations could not be measured.')) : '')
			},
			{
				kind: 'action', id: 'refresh', parent: 'measurement', presentation: 'setting', enabled: !measuring,
				label: localize({ bundle: 'ash.sessions', key: 'sessions.storage.measurement' }, 'Storage measurement'),
				actionLabel: localize({ bundle: 'ash.sessions', key: 'sessions.storage.refresh' }, 'Refresh'),
				run: () => this.refresh(),
			},
			{
				kind: 'action', id: 'worktrees', nodeId: 'deviceStorage.worktrees', presentation: 'setting', enabled: true,
				label: worktree,
				description: localize({ bundle: 'ash.sessions', key: 'sessions.storage.worktreesDescription' }, 'Set the worktree location and retention policy.'),
				actionLabel: localize({ bundle: 'ash.sessions', key: 'sessions.storage.configureWorktrees' }, 'Configure'),
				ariaLabel: localize({ bundle: 'ash.sessions', key: 'sessions.storage.openWorktreeSettings' }, 'Open worktree settings'),
				run: async () => { await this.commands.executeCommand(OpenSettingsCommandId, { section: 'worktrees' }); },
			},
			{
				kind: 'action', id: 'archived-chats', nodeId: 'deviceStorage.archivedChats', presentation: 'setting', enabled: true,
				label: archivedChatsSettingsTitle(),
				description: localize({ bundle: 'ash.sessions', key: 'sessions.storage.archivedChatsDescription' }, 'Restore or permanently delete archived Chat and Code sessions.'),
				actionLabel: localize('sessions.settings.manage', 'Manage'),
				ariaLabel: localize({ bundle: 'ash.sessions', key: 'sessions.storage.manageArchivedChats' }, 'Manage archived chats'),
				run: async () => { await this.commands.executeCommand(OpenSettingsCommandId, { section: 'archived-chats' }); },
			},
			{ kind: 'group', id: 'desktop-data', nodeId: 'deviceStorage.desktopData', label: desktop },
			{
				kind: 'action', id: 'clear-cache', parent: 'desktop-data', presentation: 'setting', enabled: !this.clearingCache,
				label: desktop,
				description: localize({ bundle: 'ash.sessions', key: 'sessions.storage.clearCacheDescription' }, 'Clear Chromium’s web and code caches. Sign-ins and chats are kept.'),
				actionLabel: localize({ bundle: 'ash.sessions', key: 'sessions.storage.clearCache' }, 'Clear cache'),
				run: () => this.clearCache(),
			},
			{ kind: 'status', id: 'cache-status', parent: 'desktop-data', text: this.cacheStatus },
			{ kind: 'details', id: 'locations', nodeId: 'deviceStorage.locations', label: localize({ bundle: 'ash.sessions', key: 'sessions.storage.pathDetails' }, 'Storage locations'), lines: locations },
		];
	}

	setVisible(visible: boolean): void {
		if (visible === this.visible) return;
		this.visible = visible;
		if (visible) void this.readOverview();
		else {
			this.read?.abort();
			this.read = undefined;
		}
	}

	private async readOverview(): Promise<void> {
		const request = this.read = new AbortController();
		this.changed.fire();
		try {
			// The service presents its saved estimate immediately while checking for offline changes.
			await this.storage.readOverview(request.signal);
			if (!request.signal.aborted) this.measurementError = '';
		} catch (error) {
			if (!request.signal.aborted && !isCancellationError(error) && !this.storage.overview.get()) this.reportMeasurementFailure();
		} finally {
			if (this.read === request) {
				this.read = undefined;
				this.changed.fire();
			}
		}
	}

	private async refresh(): Promise<void> {
		if (this.refreshing || this.read && !this.storage.overview.get()) return;
		this.refreshing = true;
		this.measurementError = '';
		this.changed.fire();
		try { await this.storage.refreshOverview(); }
		catch (error) { if (!isCancellationError(error)) this.reportMeasurementFailure(); }
		finally {
			this.refreshing = false;
			if (!this.isDisposed) this.changed.fire();
		}
	}

	private reportMeasurementFailure(): void {
		this.measurementError = localize({ bundle: 'ash.sessions', key: 'sessions.storage.failed' }, 'Could not measure local storage. Try refreshing.');
	}

	private async clearCache(): Promise<void> {
		if (this.clearingCache) return;
		this.clearingCache = true;
		this.cacheStatus = localize({ bundle: 'ash.sessions', key: 'sessions.storage.clearingCache' }, 'Clearing Chromium caches…');
		this.changed.fire();
		try {
			await this.storage.clearDesktopCache();
			this.cacheStatus = localize({ bundle: 'ash.sessions', key: 'sessions.storage.cacheCleared' }, 'Chromium caches cleared.');
		} catch {
			this.cacheStatus = localize({ bundle: 'ash.sessions', key: 'sessions.storage.clearCacheFailed' }, 'Could not clear all Chromium caches. Try again.');
		} finally {
			this.clearingCache = false;
			if (!this.isDisposed) this.changed.fire();
		}
	}
}

function formatStorageBytes(bytes: number): string {
	const unit = bytes >= 10 ** 9 ? 'gigabyte' : bytes >= 10 ** 6 ? 'megabyte' : bytes >= 10 ** 3 ? 'kilobyte' : 'byte';
	const divisor = { gigabyte: 10 ** 9, megabyte: 10 ** 6, kilobyte: 10 ** 3, byte: 1 }[unit];
	return new Intl.NumberFormat(undefined, { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: 1 }).format(bytes / divisor);
}

registerSettingsSection({
	id: 'device-storage',
	categoryId: 'storage',
	host: 'sessions',
	loadOnMount: true,
	model: new SyncDescriptor(DeviceStorageSettingsModel),
	accessibleViewProviderId: AccessibleViewProviderId.SessionsSettings,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.SessionsSettings,
});
