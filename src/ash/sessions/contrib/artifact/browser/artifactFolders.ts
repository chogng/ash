import { addDisposableListener, stopEvent } from '../../../../base/browser/dom.js';
import { ActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import type { MenuActionViewItemOptions } from '../../../../base/browser/ui/menu/menu.js';
import { Separator, type IAction } from '../../../../base/common/actions.js';
import { isRecord } from '../../../../base/common/types.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { SessionsSearchBox } from '../../../../workbench/contrib/sessions/browser/ui/sessionsSearchBox.js';
import { newFolderLabel, promptFolderName } from '../../library/browser/libraryFolders.js';
import { requireFolder, validateFolderName, type LibraryFolder } from '../../library/common/libraryFolders.js';
import { isArtifactName } from '../common/artifactWorkspace.js';

export const artifactFoldersKey = 'sessions.artifacts.folders';

interface Folder extends LibraryFolder {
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
			return Array.isArray(data) ? data.filter((folder): folder is Omit<Folder, 'id'> & { id?: unknown; } =>
				isRecord(folder) && (folder.modifiedAt === undefined || (typeof folder.modifiedAt === 'number' && Number.isFinite(new Date(folder.modifiedAt).getTime())))
				&& isArtifactName(folder.name) && Array.isArray(folder.items) && folder.items.every(id => typeof id === 'string'))
				// Older workspaces keyed folders by name. The next write persists the stable ID.
				.map(folder => ({ ...folder, id: typeof folder.id === 'string' && folder.id ? folder.id : 'legacy:' + folder.name })) : [];
		} catch { return []; }
	}

	list(): readonly Folder[] {
		return this.read().sort((a, b) => (b.modifiedAt ?? 0) - (a.modifiedAt ?? 0) || a.name.localeCompare(b.name));
	}

	create(name: string, item?: string): string {
		const folders = this.read();
		if (item) {
			const lower = name.trim().toLocaleLowerCase();
			const existing = folders.find(folder => folder.name.toLocaleLowerCase() === lower);
			if (existing) {
				this.move(item, existing.id);
				return existing.id;
			}
		}
		name = validateFolderName(folders, name);
		const id = generateUuid();
		const modifiedAt = Date.now();
		if (item) this.detach(folders, item, modifiedAt);
		this.save([...folders, { id, name, items: item ? [item] : [], modifiedAt }]);
		return id;
	}

	rename(id: string, name: string): void {
		const folders = this.read();
		const folder = requireFolder(folders, id);
		folders[folders.indexOf(folder)] = { ...folder, name: validateFolderName(folders, name, id), modifiedAt: Date.now() };
		this.save(folders);
	}

	delete(id: string): void {
		this.save(this.read().filter(folder => folder.id !== id));
	}

	private save(folders: Folder[]): void {
		this.storage.store(artifactFoldersKey, JSON.stringify(folders), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	private detach(folders: Folder[], id: string, modifiedAt: number): void {
		const current = folders.find(folder => folder.items.includes(id));
		if (current) {
			current.items = current.items.filter(item => item !== id);
			current.modifiedAt = modifiedAt;
		}
	}

	move(id: string, destinationId?: string): void {
		const folders = this.read();
		const destination = destinationId ? requireFolder(folders, destinationId) : undefined;
		if (folders.find(folder => folder.items.includes(id)) === destination) return;
		const modifiedAt = Date.now();
		this.detach(folders, id, modifiedAt);
		if (destination) {
			destination.items.push(id);
			destination.modifiedAt = modifiedAt;
		}
		this.save(folders);
	}

	private createAndMove(id: string, query = ''): IAction {
		return {
			id: 'sessions.artifacts.newFolder', tooltip: '', enabled: true,
			label: query ? localize('sessions.artifacts.createFolder', 'Create “{0}”', query) : newFolderLabel,
			run: async () => {
				await promptFolderName(this.dialogs, name => {
					this.create(name, id);
					this.accessibility.status(localize('sessions.artifacts.moved', 'Moved to {0}.', name));
				}, { query });
			},
		};
	}

	actions(id: string): readonly IAction[] {
		const folders = this.read().sort((a, b) => a.name.localeCompare(b.name));
		const current = folders.find(folder => folder.items.includes(id));
		const move = (folder?: Folder) => {
			this.move(id, folder?.id);
			const name = folder?.name;
			this.accessibility.status(name ? localize('sessions.artifacts.moved', 'Moved to {0}.', name)
				: localize('sessions.artifacts.removedFromFolder', 'Removed from folder.'));
		};
		const destinations = folders.map((folder, index): IAction => ({
			id: `sessions.artifacts.folder.${index}`, label: folder.name, tooltip: '', enabled: true,
			checked: folder === current, menuHint: localize('sessions.artifacts.onlyYou', 'Only you'),
			run: () => move(folder),
		}));
		const none: IAction = {
			id: 'sessions.artifacts.noFolder', label: localize('sessions.artifacts.noFolder', 'No folder'), tooltip: '',
			menuDescription: localize('sessions.artifacts.noFolderDetail', 'Moves it out of any folder.'),
			enabled: true, checked: !current, run: () => move(),
		};
		const search = new FolderSearchAction(query => {
			if (!query) return Separator.join([none], destinations, [this.createAndMove(id)]);
			const lower = query.toLocaleLowerCase();
			const matches = destinations.filter(item => item.label.toLocaleLowerCase().includes(lower));
			const exact = matches.find(item => item.label.toLocaleLowerCase() === lower);
			return exact ? [exact, ...matches.filter(item => item !== exact)] : Separator.join(matches, [this.createAndMove(id, query)]);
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
