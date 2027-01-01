import { Emitter, type Event } from '../../../base/common/event.js';
import type { IServerChannel } from '../../../base/parts/ipc/common/ipc.js';
import { Disposable, DisposableStore, toDisposable, type IDisposable } from '../../../base/common/lifecycle.js';
import { TaskQueue } from '../../../base/common/async.js';
import { Schemas } from '../../../base/common/network.js';
import { extUriBiasedIgnorePathCase } from '../../../base/common/resources.js';
import type { URI } from '../../../base/common/uri.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { IStateService } from '../../state/node/state.js';
import { getWorkspacePrimaryFolderUri, type IWorkspace } from '../../workspace/common/workspace.js';
import { mergeRecentlyOpened, recentWorkspaceUri, restoreRecentlyOpened, toStoreData, RECENTLY_OPENED_STORAGE_KEY, type IRecent, type IRecentlyOpened, type IWorkspacesService } from '../common/workspaces.js';
import { basename } from 'node:path';
import type { JumpListCategory } from 'electron';
import { windowsCommandLine } from '../../environment/node/argvHelper.js';
import { stat } from 'node:fs/promises';

export function workspacesHistoryChannel(service: IWorkspacesService): IServerChannel {
	return {
		async call<T>(_context: string, command: string, arg?: unknown): Promise<T> {
			switch (command) {
				case 'getRecentlyOpened':
					if (arg !== undefined) { throw new TypeError('Recent projects read takes no arguments'); }
					return toStoreData(await service.getRecentlyOpened()) as T;
				case 'addRecentlyOpened': return await service.addRecentlyOpened(restoreRecentlyOpened(arg).workspaces) as T;
				case 'removeRecentlyOpened':
					if (!Array.isArray(arg)) { throw new TypeError('Recent project removal requires URI paths'); }
					return await service.removeRecentlyOpened(restoreRecentlyOpened({ workspaces: arg.map(folderUri => ({ folderUri })) }).workspaces.map(recentWorkspaceUri)) as T;
				case 'clearRecentlyOpened':
					if (arg !== undefined) { throw new TypeError('Recent projects clear takes no arguments'); }
					return await service.clearRecentlyOpened() as T;
				default: throw new Error(`Unknown workspaces command: ${command}`);
			}
		},
		listen<T>(_context: string, event: string, arg?: unknown): Event<T> {
			if (event !== 'onDidChangeRecentlyOpened' || arg !== undefined) { throw new TypeError('Invalid recent projects subscription'); }
			return service.onDidChangeRecentlyOpened as Event<T>;
		},
	};
}

export interface IWindowsJumpListOptions {
	readonly executable: string;
	readonly launchArguments: readonly string[];
	readonly iconPath: string;
	readonly recentProjectsTitle: string;
	readonly tasks: readonly { readonly title: string; readonly description: string; readonly argument: string; }[];
}

export interface IWorkspacesHistoryMainService extends IWorkspacesService {
	recordWorkspace(workspace: IWorkspace): Promise<void>;
	updateWindowsJumpList(options: IWindowsJumpListOptions): Promise<void>;
	updateMacOSRecentDocuments(): Promise<void>;
	startMacOSRecentDocumentsSync(onError?: (error: unknown) => void): IDisposable;
	startWindowsJumpListSync(getOptions: () => IWindowsJumpListOptions, sources?: readonly Event<unknown>[], onError?: (error: unknown) => void): IDisposable;
	getWorkspaceLaunchArguments(recent: IRecent): string[];
}

export const IWorkspacesHistoryMainService = createDecorator<IWorkspacesHistoryMainService>('workspacesHistoryMainService');

/** Owns the Desktop history shared by every window, the taskbar, and the tray. */
export class WorkspacesHistoryMainService extends Disposable implements IWorkspacesHistoryMainService {
	declare readonly _serviceBrand: undefined;
	private readonly changed = this._register(new Emitter<void>());
	public readonly onDidChangeRecentlyOpened = this.changed.event;
	private recentlyOpened: IRecentlyOpened;
	private readonly macOSRecentDocumentsUpdates = new TaskQueue();
	private readonly windowsJumpListUpdates = new TaskQueue();

	constructor(@IStateService private readonly state: IStateService) {
		super();
		this.recentlyOpened = restoreRecentlyOpened(state.getItem(RECENTLY_OPENED_STORAGE_KEY));
		this._register(toDisposable(() => {
			this.macOSRecentDocumentsUpdates.clearPending();
			this.windowsJumpListUpdates.clearPending();
		}));
	}

	public async recordWorkspace(workspace: IWorkspace): Promise<void> {
		let recent: IRecent;
		if (workspace.configuration?.scheme === Schemas.file) {
			recent = { workspace: { id: workspace.id, configPath: workspace.configuration }, label: workspace.name ?? basename(workspace.configuration.fsPath) };
		} else {
			const primary = getWorkspacePrimaryFolderUri(workspace);
			if (primary?.scheme !== Schemas.file) return;
			recent = { folderUri: primary, label: workspace.folders[0]!.name };
		}
		await this.addRecentlyOpened([recent]);
	}

	public async getRecentlyOpened(): Promise<IRecentlyOpened> {
		return this.recentlyOpened;
	}

	public async addRecentlyOpened(recents: readonly IRecent[]): Promise<void> {
		this.recentlyOpened = mergeRecentlyOpened(this.recentlyOpened, recents);
		await this.save();
	}

	public async removeRecentlyOpened(paths: readonly URI[]): Promise<void> {
		const workspaces = this.recentlyOpened.workspaces.filter(recent => !paths.some(path => extUriBiasedIgnorePathCase.isEqual(path, recentWorkspaceUri(recent))));
		if (workspaces.length === this.recentlyOpened.workspaces.length) {
			return;
		}
		this.recentlyOpened = { workspaces };
		await this.save();
	}

	public async clearRecentlyOpened(): Promise<void> {
		this.recentlyOpened = { workspaces: [] };
		await this.save();
	}

	public async updateWindowsJumpList(options: IWindowsJumpListOptions): Promise<void> {
		this.assertNotDisposed();
		const { app } = await import('electron/main');
		const { executable, launchArguments, iconPath } = options;
		const categories: JumpListCategory[] = [{
			type: 'tasks',
			items: options.tasks.map(task => ({
				type: 'task',
				program: executable,
				args: windowsCommandLine([...launchArguments, task.argument]),
				iconPath,
				iconIndex: 0,
				title: task.title,
				description: task.description,
			})),
		}];
		const settings = app.getJumpListSettings();
		const removed = this.recentlyOpened.workspaces.filter(recent => settings.removedItems.some(item => item.args === windowsCommandLine([...launchArguments, ...this.getWorkspaceLaunchArguments(recent)])));
		// Explorer rejects a whole category if it contains an item the user removed.
		if (removed.length > 0) await this.removeRecentlyOpened(removed.map(recentWorkspaceUri));
		const items = this.recentlyOpened.workspaces.slice(0, settings.minItems).map(recent => ({
			type: 'task' as const,
			program: executable,
			args: windowsCommandLine([...launchArguments, ...this.getWorkspaceLaunchArguments(recent)]),
			iconPath,
			iconIndex: 0,
			title: (recent.label ?? basename(recentWorkspaceUri(recent).fsPath)).slice(0, 255),
			description: recentWorkspaceUri(recent).fsPath.slice(0, 255),
		}));
		if (items.length > 0) categories.push({ type: 'custom', name: options.recentProjectsTitle, items });
		categories.push({ type: 'recent' });
		if (this.isDisposed) return;
		const result = app.setJumpList(categories);
		if (result !== 'ok') console.error(`Failed to update Windows Jump List: ${result}`);
	}

	public async updateMacOSRecentDocuments(): Promise<void> {
		if (process.platform !== 'darwin' || this.isDisposed) return;
		await this.macOSRecentDocumentsUpdates.scheduleSkipIfCleared(async () => {
			if (this.isDisposed) return;
			const recents = this.recentlyOpened;
			const paths: string[] = [];
			for (const recent of recents.workspaces) {
				const uri = recentWorkspaceUri(recent);
				if (uri.scheme !== Schemas.file) continue;
				try {
					await stat(uri.fsPath);
					paths.push(uri.fsPath);
				} catch (error) {
					const code = (error as NodeJS.ErrnoException).code;
					if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
				}
				if (paths.length === 7) break;
			}
			const { app } = await import('electron/main');
			if (this.isDisposed || recents !== this.recentlyOpened) return;
			app.clearRecentDocuments();
			// macOS places the last added item nearest the Dock, so add the newest last.
			for (const path of paths.reverse()) app.addRecentDocument(path);
		});
	}

	public startMacOSRecentDocumentsSync(onError: (error: unknown) => void = error => console.error('Failed to update Dock recent projects', error)): IDisposable {
		if (process.platform !== 'darwin') return Disposable.None;
		const sync = (): void => {
			void this.updateMacOSRecentDocuments().catch(onError);
		};
		const subscription = this.onDidChangeRecentlyOpened(sync);
		sync();
		return subscription;
	}

	public startWindowsJumpListSync(
		getOptions: () => IWindowsJumpListOptions,
		sources: readonly Event<unknown>[] = [],
		onError: (error: unknown) => void = error => console.error('Failed to update Windows Jump List', error),
	): IDisposable {
		if (process.platform !== 'win32') return Disposable.None;
		const disposables = new DisposableStore();
		const sync = (): void => {
			void this.windowsJumpListUpdates.scheduleSkipIfCleared(async () => {
				if (this.isDisposed || disposables.isDisposed) return;
				await this.updateWindowsJumpList(getOptions());
			}).catch(onError);
		};
		disposables.add(this.onDidChangeRecentlyOpened(sync));
		for (const source of sources) disposables.add(source(sync));
		sync();
		return disposables;
	}

	public getWorkspaceLaunchArguments(recent: IRecent): string[] {
		return 'workspace' in recent ? ['--workspace', recent.workspace.configPath.fsPath] : ['--folder-uri', recent.folderUri.toString()];
	}

	private async save(): Promise<void> {
		// Mutate before awaiting disk I/O so simultaneous window requests cannot overwrite one another.
		this.state.setItem(RECENTLY_OPENED_STORAGE_KEY, toStoreData(this.recentlyOpened));
		this.changed.fire();
		await this.state.flush();
	}
}
