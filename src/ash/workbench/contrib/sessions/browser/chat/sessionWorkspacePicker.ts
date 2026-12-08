import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { basename } from '../../../../../base/common/resources.js';
import type { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { isRemoteResource } from '../../../../../platform/remote/common/remote.js';
import { IWorkspacesService, type IRecentlyOpened } from '../../../../../platform/workspaces/common/workspaces.js';
import { sessionWorkspaceUri } from '../../../../services/sessions/common/session.js';
import { type SessionExecutionTarget, selectionFromResource } from '../../../../services/sessions/common/workspaceSelection.js';
import { buildAgentHostSessionWorkspace } from '../../common/agentHostSessionWorkspace.js';

/** Owns execution-folder choices and the lifetime of the pending quick pick. */
export class SessionWorkspaceFolderPicker extends Disposable {
	private readonly pending = this._register(new MutableDisposable<DisposableStore>());

	constructor(
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@IWorkspacesService private readonly workspaces: IWorkspacesService,
	) { super(); }

	public async getRecentFolders(
		folders: readonly { readonly label: string; readonly target: SessionExecutionTarget; }[],
		accepts: (target: SessionExecutionTarget) => boolean,
	): Promise<readonly { readonly label: string; readonly target: SessionExecutionTarget; }[]> {
		const known = new Set(folders.map(({ target }) => sessionWorkspaceUri(buildAgentHostSessionWorkspace(target)!).toString()));
		return this.resolveRecentFolders(await this.workspaces.getRecentlyOpened(), known, accepts);
	}

	private resolveRecentFolders(history: IRecentlyOpened, known: Set<string>, accepts: (target: SessionExecutionTarget) => boolean) {
		return history.workspaces.flatMap(recent => {
			if (!('folderUri' in recent) || known.has(recent.folderUri.toString()) || (recent.folderUri.scheme !== 'file' && !isRemoteResource(recent.folderUri))) { return []; }
			let target: SessionExecutionTarget;
			try { target = selectionFromResource(recent.folderUri); }
			catch { return []; }
			if (!accepts(target)) { return []; }
			known.add(recent.folderUri.toString());
			const label = recent.label && recent.label !== recent.folderUri.path && recent.label !== target.root
				? recent.label : basename(recent.folderUri) || target.root;
			return [{ label, target }];
		});
	}

	public pick(folders: readonly { readonly label: string; readonly target: SessionExecutionTarget; }[], accepts: (target: SessionExecutionTarget) => boolean = () => true): Promise<SessionExecutionTarget | undefined> {
		this.pending.clear();
		if (this.isDisposed) { return Promise.resolve(undefined); }
		const lifetime = new DisposableStore();
		this.pending.value = lifetime;
		const picker = lifetime.add(this.quickInput.createQuickPick<{ label: string; description: string; folderUri: URI; target: SessionExecutionTarget; }>());
		picker.items = folders.filter(folder => accepts(folder.target)).map(folder => ({
			label: folder.label, description: folder.target.root,
			folderUri: sessionWorkspaceUri(buildAgentHostSessionWorkspace(folder.target)!), target: folder.target,
		}));
		picker.placeholder = localize('sessions.selectExecutionFolder', 'Select a folder for this session');
		picker.ariaLabel = picker.placeholder;
		picker.busy = true;
		return new Promise(resolve => {
			let settled = false;
			const finish = (target: SessionExecutionTarget | undefined): void => {
				if (settled) { return; }
				settled = true;
				resolve(target);
				lifetime.dispose();
			};
			lifetime.add(toDisposable(() => finish(undefined)));
			lifetime.add(picker.onDidAccept(() => {
				const item = picker.selectedItems[0];
				if (!item) { return; }
				finish(item.target);
			}));
			lifetime.add(picker.onDidHide(() => finish(undefined)));
			picker.show();
			void this.workspaces.getRecentlyOpened().then(history => {
				if (settled) { return; }
				const known = new Set(picker.items.flatMap(item => 'folderUri' in item ? [item.folderUri.toString()] : []));
				const recents = this.resolveRecentFolders(history, known, accepts).map(({ label, target }) => ({
					label, description: target.root, folderUri: sessionWorkspaceUri(buildAgentHostSessionWorkspace(target)!),
					target,
				}));
				picker.items = [...picker.items, ...recents];
				picker.busy = false;
			}, () => {
				if (settled) { return; }
				picker.busy = false;
			});
		});
	}
}
