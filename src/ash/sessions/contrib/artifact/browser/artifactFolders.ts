import { addDisposableListener, stopEvent } from '../../../../base/browser/dom.js';
import { ActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import type { MenuActionViewItemOptions } from '../../../../base/browser/ui/menu/menu.js';
import { Separator, type IAction } from '../../../../base/common/actions.js';
import { isRecord } from '../../../../base/common/types.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { SessionsSearchBox } from '../../../../workbench/contrib/sessions/browser/ui/sessionsSearchBox.js';
import { isArtifactName } from '../common/artifactWorkspace.js';

export const artifactFoldersKey = 'sessions.artifacts.folders';

interface Folder {
	readonly name: string;
	items: string[];
	modifiedAt?: number;
}

/** Workspace folders organize references only. Moving never changes a document's URI. */
export class ArtifactFolders {
	constructor(
		@IStorageService private readonly storage: IStorageService,
		@IDialogService private readonly dialogs: IDialogService,
		@IAccessibilityService private readonly accessibility: IAccessibilityService,
	) { }

	private read(): Folder[] {
		try {
			const data: unknown = JSON.parse(this.storage.get(artifactFoldersKey, StorageScope.WORKSPACE, '[]'));
			return Array.isArray(data) ? data.filter((folder): folder is Folder =>
				isRecord(folder) && (folder.modifiedAt === undefined || (typeof folder.modifiedAt === 'number' && Number.isFinite(new Date(folder.modifiedAt).getTime())))
				&& isArtifactName(folder.name) && Array.isArray(folder.items) && folder.items.every(id => typeof id === 'string')) : [];
		} catch { return []; }
	}

	list(): readonly Folder[] {
		return this.read().sort((a, b) => (b.modifiedAt ?? 0) - (a.modifiedAt ?? 0) || a.name.localeCompare(b.name));
	}

	names(): string[] {
		return this.read().map(folder => folder.name).sort((a, b) => a.localeCompare(b));
	}

	private save(folders: Folder[]): void {
		this.storage.store(artifactFoldersKey, JSON.stringify(folders), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	membership(): ReadonlyMap<string, string> {
		return new Map(this.read().flatMap(folder => folder.items.map(id => [id, folder.name] as const)));
	}

	move(id: string, name?: string): void {
		const folders = this.read();
		const current = folders.find(folder => folder.items.includes(id));
		if (current?.name === name) return;
		const modifiedAt = Date.now();
		if (current) {
			current.items = current.items.filter(item => item !== id);
			current.modifiedAt = modifiedAt;
		}
		if (name) {
			const existing = folders.find(folder => folder.name === name);
			if (existing) {
				existing.items.push(id);
				existing.modifiedAt = modifiedAt;
			} else folders.push({ name, items: [id], modifiedAt });
		}
		this.save(folders);
	}

	createAction(query = '', move?: (name: string) => void): IAction {
		return {
			id: 'sessions.artifacts.newFolder', tooltip: '', enabled: true, icon: move ? undefined : Lxicon.newFolder,
			label: query ? localize('sessions.artifacts.createFolder', 'Create “{0}”', query) : localize('sessions.artifacts.newFolder', 'New folder'),
			run: async () => {
				let name = query;
				let detail: string | undefined;
				while (true) {
					if (!query || detail) {
						const result = await this.dialogs.input({
							message: localize('sessions.artifacts.newFolder', 'New folder'), detail,
							inputs: [{ placeholder: localize('sessions.artifacts.folderName', 'Folder name'), value: name }],
							primaryButton: localize('sessions.artifacts.create', 'Create'),
						});
						if (!result.confirmed) return;
						name = result.values?.[0]?.trim() ?? '';
					}
					if (!isArtifactName(name)) {
						detail = localize('sessions.artifacts.invalidName', 'Enter a name of up to 200 characters.');
						continue;
					}
					const folders = this.read();
					const existing = folders.find(folder => folder.name.toLocaleLowerCase() === name.toLocaleLowerCase());
					if (move) return move(existing?.name ?? name);
					if (existing) {
						detail = localize('sessions.artifacts.folderExists', 'A folder named “{0}” already exists.', existing.name);
						continue;
					}
					this.save([...folders, { name, items: [], modifiedAt: Date.now() }]);
					this.accessibility.status(localize('sessions.artifacts.folderCreated', 'Created folder “{0}”.', name));
					return;
				}
			},
		};
	}

	actions(id: string): readonly IAction[] {
		const folders = this.read().sort((a, b) => a.name.localeCompare(b.name));
		const current = folders.find(folder => folder.items.includes(id));
		const move = (name?: string) => {
			this.move(id, name);
			this.accessibility.status(name ? localize('sessions.artifacts.moved', 'Moved to {0}.', name)
				: localize('sessions.artifacts.removedFromFolder', 'Removed from folder.'));
		};
		const destinations = folders.map((folder, index): IAction => ({
			id: `sessions.artifacts.folder.${index}`, label: folder.name, tooltip: '', enabled: true,
			checked: folder === current, labelDescription: localize('sessions.artifacts.onlyYou', 'Only you'),
			run: () => move(folder.name),
		}));
		const none: IAction = {
			id: 'sessions.artifacts.noFolder', label: localize('sessions.artifacts.noFolder', 'No folder'), tooltip: '',
			class: 'ash-artifacts-no-folder', labelDescription: localize('sessions.artifacts.noFolderDetail', 'Moves it out of any folder.'),
			enabled: true, checked: !current, run: () => move(),
		};
		const search = new FolderSearchAction(query => {
			if (!query) return Separator.join([none], destinations, [this.createAction('', move)]);
			const lower = query.toLocaleLowerCase();
			const matches = destinations.filter(item => item.label.toLocaleLowerCase().includes(lower));
			const exact = matches.find(item => item.label.toLocaleLowerCase() === lower);
			return exact ? [exact, ...matches.filter(item => item !== exact)] : Separator.join(matches, [this.createAction(query, move)]);
		});
		return [search, ...search.results('')];
	}
}

class FolderSearchAction implements IAction {
	readonly id = 'sessions.artifacts.searchFolders';
	readonly label = localize('sessions.artifacts.searchFolders', 'Search or create a folder');
	readonly tooltip = '';
	readonly enabled = true;
	constructor(readonly results: (query: string) => readonly IAction[]) { }
	run(): void { }
}

export function folderSearchViewItem(action: IAction, options: MenuActionViewItemOptions): ActionViewItem | undefined {
	return action instanceof FolderSearchAction ? new FolderSearchViewItem(action, options) : undefined;
}

class FolderSearchViewItem extends ActionViewItem {
	private search!: SessionsSearchBox;

	constructor(private readonly filter: FolderSearchAction, private readonly options: MenuActionViewItemOptions) {
		super(filter, options);
	}

	override render(container: HTMLElement): void {
		container.classList.add('ash-artifacts-folder-search');
		const search = this.search = this._register(new SessionsSearchBox(container, this.filter.label, { variant: 'embedded' }));
		const results = () => this.filter.results(search.value.trim());
		this._register(search.onDidChange(() => this.options.setMenuActions?.([this.filter, ...results()])));
		this._register(addDisposableListener(search.inputElement, 'keydown', event => {
			if (!event.isComposing && (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Tab' || event.key === 'Escape')) return;
			event.stopPropagation();
			if (event.key === 'Enter' && !event.isComposing) {
				stopEvent(event);
				if (search.value.trim()) this.runActionWithContext(results()[0]);
			}
		}));
	}

	override focus(): void { this.search.focus(); }
	override setTabbable(tabbable: boolean): void { this.search.inputElement.tabIndex = tabbable ? 0 : -1; }
}
