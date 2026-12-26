import { archivedChatsSettingsTitle } from '../browser/archivedChatsSettingsModel.js';
import type { ManagementFormField, ManagementFormModel } from '../../../../workbench/services/management/common/managementForms.js';
import { OpenSettingsCommandId } from '../../../../workbench/contrib/preferences/common/preferences.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { artifactFilesChannel, artifactFilesLocation, artifactFilesRoot } from '../../../../platform/artifactCatalog/common/artifactFiles.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { projectMaterialFilesChannel, projectMaterialFilesLocation, projectMaterialFilesSetting, resolveProjectMaterialFilesDirectory, type ProjectMaterialFilesConfiguration, type ProjectMaterialFilesRelocationResult } from '../../../../platform/projects/common/projectMaterialFiles.js';
import { desktopStorageChannelName, IProfileStorageService } from '../../../../platform/storage/common/profileStorageService.js';
import { localize } from '../../../../nls.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { autorun } from '../../../../base/common/observable.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Emitter } from '../../../../base/common/event.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { URI } from '../../../../base/common/uri.js';
import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import type { INativeHostApi } from '../../../../platform/native/common/nativeHost.js';
import { INativeHostService } from '../../../../workbench/common/services.js';
import { registerSettingsSection } from '../../../../workbench/contrib/preferences/browser/settingsTreeModels.js';
import { IWorkbenchEnvironmentService } from '../../../../workbench/services/environment/common/environmentService.js';
import { IWorkingCopyService } from '../../../../workbench/services/workingCopy/common/workingCopyService.js';

class DeviceStorageSettingsModel extends Disposable implements ManagementFormModel {
	readonly categoryId = 'storage';
	readonly groupId = null;
	readonly title = localize({ bundle: 'ash.sessions', key: 'sessions.storage.usage' }, 'Disk space used');
	readonly description = '';
	readonly help = localize({ bundle: 'ash.sessions', key: 'sessions.storage.help' }, 'Use Refresh to measure storage now. Use Open Location beside a directory to show it in the system file manager. Use Clear cache to clear Chromium’s web and code caches while keeping sign-ins and chats. Use Configure to open Worktrees settings or Manage to open Archived. Under Project file copies, use Change to move existing copies and their PDF annotations to a new folder. Disk usage updates after the move. Under Artifacts, choose a parent folder to copy the library and use the new location.');

	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private visible = false;
	private read: AbortController | undefined;
	private refreshing = false;
	private measurementError = '';
	private clearingCache = false;
	private cacheStatus = '';
	private isChangingProjectFilesFolder = false;
	private changingArtifacts = false;
	private chatFolder = '';
	private choosingChatFolder = false;

	constructor(
		@IProfileStorageService private readonly storage: IProfileStorageService,
		@ICommandService private readonly commands: ICommandService,
		@INativeHostService private readonly nativeHost: INativeHostApi,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IWorkbenchEnvironmentService private readonly environment: IWorkbenchEnvironmentService,
		@INotificationService private readonly notifications: INotificationService,
		@IMainProcessService private readonly mainProcess: IMainProcessService,
		@IWorkingCopyService private readonly workingCopies: IWorkingCopyService,
	) {
		super();
		this._register(toDisposable(() => this.read?.abort()));
		this._register(autorun(reader => {
			if (this.storage.overview.read(reader)) this.measurementError = '';
			if (this.visible && !this.isChangingProjectFilesFolder) this.changed.fire();
		}));
		this._register(configuration.onDidChangeConfiguration(event => {
			if (!event.affectsConfiguration(projectMaterialFilesLocation) && !event.affectsConfiguration(artifactFilesLocation) || this.isChangingProjectFilesFolder || this.changingArtifacts) return;
			if (this.visible) void this.readOverview();
			else this.changed.fire();
		}));
	}

	get fields(): readonly ManagementFormField[] {
		const overview = this.storage.overview.get();
		const worktree = localize({ bundle: 'ash.sessions', key: 'sessions.storage.worktrees' }, 'Worktrees');
		const desktop = localize({ bundle: 'ash.sessions', key: 'sessions.storage.desktop' }, 'Desktop app data');
		const entries = [];
		let total: string | undefined;
		if (overview) {
			entries.push(
				{ label: worktree, weight: overview.worktreeBytes },
				{ label: localize({ bundle: 'ash.sessions', key: 'sessions.storage.sessions' }, 'Session data'), weight: overview.sessionBytes },
				{ label: localize({ bundle: 'ash.sessions', key: 'sessions.storage.other' }, 'Other profile data'), weight: overview.otherBytes },
			);
			if (overview.artifactBytes !== undefined) {
				entries.push({ label: localize({ bundle: 'ash.sessions', key: 'sessions.storage.artifacts' }, 'Artifact storage'), weight: overview.artifactBytes });
			}
			if (overview.desktop) {
				entries.push({ label: desktop, weight: overview.desktop.bytes });
			}
			entries.push({ label: projectMaterialFilesSetting.title, weight: overview.projectFilesBytes });
			const formatted = formatStorageBytes(entries.reduce((bytes, entry) => bytes + entry.weight, 0));
			total = overview.complete ? formatted : localize({ bundle: 'ash.sessions', key: 'sessions.storage.partial' }, 'At least {0}', formatted);
		}
		const measuring = this.refreshing || !!this.read && !overview;
		const projectFilesFolder = this.projectFilesFolder();
		const profile = this.environment.userRoamingDataHome;
		const artifacts = profile && artifactFilesRoot(profile, this.configuration.getValue<string>(artifactFilesLocation)).fsPath;
		return [
			{ kind: 'group', id: 'measurement', nodeId: 'deviceStorage.usage', label: this.title },
			{ kind: 'breakdown', id: 'usage', parent: 'measurement', label: this.title, total, entries: entries.map(entry => ({ ...entry, value: formatStorageBytes(entry.weight) })) },
			{
				kind: 'action', id: 'refresh', parent: 'usage', enabled: !measuring && !this.isChangingProjectFilesFolder,
				label: localize({ bundle: 'ash.sessions', key: 'sessions.storage.refresh' }, 'Refresh'),
				run: () => this.refresh(),
			},
			{
				kind: 'status', id: 'measurement-status', parent: 'measurement', text: measuring
					? localize({ bundle: 'ash.sessions', key: 'sessions.storage.measuring' }, 'Measuring storage…')
					: this.measurementError || (overview ? (overview.complete
						? localize({ bundle: 'ash.sessions', key: 'sessions.storage.measured' }, 'Estimated file sizes. Session data includes the shared database and attachments.')
						: localize({ bundle: 'ash.sessions', key: 'sessions.storage.incomplete' }, 'Some locations could not be measured.')) : '')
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
				label: archivedChatsSettingsTitle.value,
				description: localize({ bundle: 'ash.sessions', key: 'sessions.storage.archivedChatsDescription' }, 'Manage archived sessions and projects.'),
				actionLabel: localize('sessions.settings.manage', 'Manage'),
				ariaLabel: localize({ bundle: 'ash.sessions', key: 'sessions.storage.manageArchivedChats' }, 'Manage archived content'),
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
			this.location('profileLocation', localize({ bundle: 'ash.sessions', key: 'sessions.storage.profileRoot' }, 'Ash profile directory'), overview?.profileRoot),
			this.location('desktopLocation', localize({ bundle: 'ash.sessions', key: 'sessions.storage.desktopRoot' }, 'Desktop app data directory'), overview?.desktop?.root),
			{
				kind: 'action', id: 'chat-folder', nodeId: 'deviceStorage.chatFolder', presentation: 'setting',
				label: localize({ bundle: 'ash.sessions', key: 'sessions.storage.chatFolder' }, 'Default working directory'),
				description: localize({ bundle: 'ash.sessions', key: 'sessions.storage.chatFolderDescription' }, 'New projects without a selected folder get a shared folder here. Sessions without a project folder get their own folders. Existing files stay in place.'),
				valueLabel: this.chatFolder,
				actionLabel: localize('projects.localFilesChange', 'Change'),
				ariaLabel: localize({ bundle: 'ash.sessions', key: 'sessions.storage.chatFolderChange' }, 'Change the default working directory'),
				hasPopup: 'dialog', enabled: !this.choosingChatFolder, run: () => this.updateChatFolder(true),
			},
			{
				kind: 'action', id: 'artifact-files', nodeId: artifactFilesLocation, presentation: 'setting',
				label: localize({ bundle: 'ash.sessions', key: 'sessions.storage.artifacts' }, 'Artifact storage'),
				description: localize({ bundle: 'ash.sessions', key: 'sessions.storage.artifactsDescription' }, 'Copies the library to a new Artifacts folder in the selected location. The original files remain as a backup.'),
				actionLabel: this.changingArtifacts ? localize('projects.localFilesChanging', 'Changing…') : localize('projects.localFilesChange', 'Change'),
				ariaLabel: localize({ bundle: 'ash.sessions', key: 'sessions.storage.artifactsChange' }, 'Change the artifact storage location'),
				hasPopup: 'dialog', enabled: !!artifacts, run: () => this.changeArtifacts(),
			},
			this.location('artifactLocation', localize({ bundle: 'ash.sessions', key: 'sessions.storage.artifactsOpen' }, 'Artifact directory'), artifacts),
			{
				kind: 'action', id: 'project-files', nodeId: projectMaterialFilesLocation, presentation: 'setting',
				label: projectMaterialFilesSetting.title,
				description: [projectMaterialFilesSetting.description, projectFilesFolder?.fsPath].filter(Boolean).join('\n'),
				actionLabel: this.isChangingProjectFilesFolder ? localize('projects.localFilesChanging', 'Changing…') : localize('projects.localFilesChange', 'Change'),
				ariaLabel: localize('projects.localFilesChangeAria', 'Change the folder for project file copies'),
				hasPopup: 'dialog',
				enabled: true,
				run: () => this.changeProjectFilesFolder(),
			},
		];
	}

	private async updateChatFolder(choose: boolean): Promise<void> {
		if (this.choosingChatFolder) return;
		if (choose) {
			this.choosingChatFolder = true;
			this.changed.fire();
		}
		try {
			const path = await this.mainProcess.getChannel(desktopStorageChannelName).call<string | undefined>(choose ? 'chooseChatFolder' : 'chatFolderRoot');
			if (path && (choose || !this.choosingChatFolder)) this.chatFolder = path;
		} catch {
			if (!this.isDisposed) this.notifications.error(localize({ bundle: 'ash.sessions', key: 'sessions.storage.chatFolderFailed' }, 'Could not access the default working directory.'));
		} finally {
			if (choose) this.choosingChatFolder = false;
			if (!this.isDisposed) this.changed.fire();
		}
	}

	private async changeArtifacts(): Promise<void> {
		if (this.changingArtifacts) return;
		const profile = this.environment.userRoamingDataHome;
		if (profile && this.workingCopies.isDirty(URI.joinPath(profile, 'settings.json'))) {
			this.notifications.error(localize({ bundle: 'ash.sessions', key: 'sessions.storage.artifactsDirty' }, 'Save settings.json before changing the artifact storage location.'));
			return;
		}
		this.changingArtifacts = true;
		this.changed.fire();
		try {
			const path = await this.mainProcess.getChannel(artifactFilesChannel).call<string | undefined>('relocate');
			if (!path || this.isDisposed) return;
			await this.configuration.reloadConfiguration(ConfigurationTarget.USER_LOCAL);
			if (this.visible && !this.isDisposed) await this.readOverview();
			status(localize({ bundle: 'ash.sessions', key: 'sessions.storage.artifactsChanged' }, 'Artifacts are now stored in {0}.', path));
		} catch {
			if (!this.isDisposed) this.notifications.error(localize({ bundle: 'ash.sessions', key: 'sessions.storage.artifactsFailed' }, 'Could not change the artifact storage location. Choose a writable folder without an existing Artifacts folder.'));
		} finally {
			this.changingArtifacts = false;
			if (!this.isDisposed) this.changed.fire();
		}
	}

	private projectFilesFolder(): URI | undefined {
		const profile = this.environment.userRoamingDataHome;
		return profile && resolveProjectMaterialFilesDirectory(profile, this.configuration.getValue<ProjectMaterialFilesConfiguration>(projectMaterialFilesLocation)).root;
	}

	private async changeProjectFilesFolder(): Promise<void> {
		// Keep the button focusable while the native picker is open.
		if (this.isChangingProjectFilesFolder) return;
		const profile = this.environment.userRoamingDataHome;
		if (profile && this.workingCopies.isDirty(URI.joinPath(profile, 'settings.json'))) {
			this.notifications.error(localize('projects.localFilesSettingsDirty', 'Save changes to settings.json before moving project file copies.'));
			return;
		}
		this.isChangingProjectFilesFolder = true;
		this.changed.fire();
		try {
			const result = await this.mainProcess.getChannel(projectMaterialFilesChannel).call<ProjectMaterialFilesRelocationResult>('relocate');
			if (this.isDisposed) return;
			if (result.kind === 'moved') {
				await this.configuration.reloadConfiguration(ConfigurationTarget.USER_LOCAL);
				if (this.isDisposed) return;
				// Present the new location and its usage after Main has finished relocating the copies.
				if (this.visible) await this.readOverview();
				if (this.isDisposed) return;
				status(localize('projects.localFilesChanged', 'Project file copies moved to {0}.', result.path));
				if (!result.cleanupComplete) this.notifications.warn(localize('projects.localFilesCleanupIncomplete', 'Project file copies moved, but some files could not be removed from the old folder.'));
			} else if (result.kind === 'conflict') {
				this.notifications.error(localize('projects.localFilesMoveConflict', 'The chosen folder contains conflicting project copies. Choose another folder.'));
			} else if (result.kind === 'sourceChanged') {
				this.notifications.error(localize('projects.localFilesSourceChanged', 'The project files folder changed during the move. Try again.'));
			}
		} catch {
			if (!this.isDisposed) this.notifications.error(localize('projects.localFilesChangeFailed', 'Could not move project file copies.'));
		} finally {
			this.isChangingProjectFilesFolder = false;
			if (!this.isDisposed) this.changed.fire();
		}
	}

	private location(id: string, label: string, path: string | undefined): ManagementFormField {
		return {
			kind: 'action', id, nodeId: `deviceStorage.${id}`, presentation: 'setting',
			label, description: path, enabled: !!path,
			actionLabel: localize({ bundle: 'ash.sessions', key: 'sessions.storage.openLocation' }, 'Open Location'),
			ariaLabel: localize({ bundle: 'ash.sessions', key: 'sessions.storage.openLocationAria' }, 'Show {0} in the file manager', label),
			run: async () => { if (path) await this.nativeHost.revealFile(path); },
		};
	}

	setVisible(visible: boolean): void {
		if (visible === this.visible) return;
		this.visible = visible;
		if (visible) {
			void this.updateChatFolder(false);
			void this.readOverview();
		}
		else {
			this.read?.abort();
			this.read = undefined;
		}
	}

	private async readOverview(): Promise<void> {
		this.read?.abort();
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
