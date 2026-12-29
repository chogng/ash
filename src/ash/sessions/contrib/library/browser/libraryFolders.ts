import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import type { IAction } from '../../../../base/common/actions.js';
import { Disposable, type DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import type { LibraryFolder } from '../common/libraryFolders.js';
import type { LibraryFolderActions } from './libraryActions.js';
import { LibraryItem, LibraryItemToolbar, type LibraryItemMenu } from './libraryWidgets.js';

export interface LibraryFolderProvider {
	readonly backLabel: string;
	readonly deleteDetail: string;
	create(name: string): string | Promise<string>;
	rename(id: string, name: string): void | Promise<void>;
	delete(id: string): void | Promise<void>;
	/** Wait for async catalog updates before restoring focus. */
	updated?(): Promise<void>;
	navigate(keepFilters: boolean): void;
	focusSearch(): void;
}

export const newFolderLabel = localize('sessions.library.newFolder', 'New folder');
export const folderLabel = localize('sessions.library.folder', 'Folder');
export const emptyFolderLabel = localize('sessions.library.emptyFolder', 'This folder is empty.');

/** Move to can submit a search term directly. Invalid names stay editable in the same form. */
export async function promptFolderName<T>(
	dialogs: IDialogService, submit: (name: string) => T | Promise<T>,
	options: { rename?: string; query?: string; disposed?: () => boolean; } = {},
): Promise<T | undefined> {
	const rename = options.rename !== undefined;
	let value = options.rename ?? options.query ?? '';
	let detail: string | undefined;
	while (!options.disposed?.()) {
		if (!options.query || detail) {
			const result = await dialogs.input({
				message: rename ? localize('sessions.library.renameFolderTitle', 'Rename folder') : newFolderLabel,
				detail, inputs: [{ placeholder: localize('sessions.library.folderName', 'Folder name'), value }],
				primaryButton: rename ? localize('sessions.library.save', 'Save') : localize('sessions.library.create', 'Create'),
			});
			if (!result.confirmed || options.disposed?.()) return;
			value = result.values?.[0]?.trim() ?? '';
		}
		try {
			return await submit(value);
		} catch (error) {
			detail = error instanceof Error ? error.message : String(error);
		}
	}
}

/** Shared folder navigation and controls. The section owns membership, persistence and filtering. */
export class LibraryFolders extends Disposable {
	currentId: string | undefined;

	constructor(
		private readonly root: HTMLElement,
		private readonly provider: LibraryFolderProvider,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IDialogService private readonly dialogs: IDialogService,
		@IAccessibilityService private readonly accessibility: IAccessibilityService,
		@INotificationService private readonly notifications: INotificationService,
	) { super(); }

	createAction(): IAction {
		return {
			id: 'sessions.library.newFolder', label: newFolderLabel, icon: Lxicon.newFolder, tooltip: '', enabled: true,
			run: () => this.create(),
		};
	}

	async create(): Promise<void> {
		const folder = await promptFolderName(this.dialogs, async name => ({ id: await this.provider.create(name), name }), { disposed: () => this.isDisposed });
		if (!folder || this.isDisposed) return;
		await this.provider.updated?.();
		if (this.isDisposed) return;
		this.open(folder.id);
		this.accessibility.status(localize('sessions.library.folderCreated', 'Created folder “{0}”.', folder.name));
	}

	open(id: string, keepFilters = false): void {
		this.currentId = id;
		this.provider.navigate(keepFilters);
		this.root.querySelector<HTMLElement>('.ash-library-folder-back')?.focus();
	}

	private back(id: string): void {
		this.currentId = undefined;
		this.provider.navigate(false);
		this.focusFolder(id);
	}

	private focusFolder(id: string, more = false): void {
		const folder = Array.from(this.root.querySelectorAll<HTMLElement>('[data-library-folder]')).find(node => node.dataset.libraryFolder === id);
		const target = folder?.querySelector<HTMLElement>(more ? '.ash-toolbar button' : '.ash-library-card');
		if (target) target.focus();
		else this.provider.focusSearch();
	}

	/** Capture focus before a catalog refresh replaces folder controls. */
	rememberFocus(): () => void {
		const active = this.root.ownerDocument.activeElement;
		if (!active || !this.root.contains(active)) return () => { };
		const id = active.closest<HTMLElement>('[data-library-folder]')?.dataset.libraryFolder;
		const more = !!active.closest('.ash-toolbar');
		if (id) return () => this.focusFolder(id, more);
		if (active.closest('.ash-library-folder-header')) {
			return () => this.root.querySelector<HTMLElement>(more ? '.ash-library-folder-header .ash-toolbar button' : '.ash-library-folder-back')?.focus();
		}
		return () => { };
	}

	createItem(parent: HTMLElement, folder: LibraryFolder, detail: string | HTMLElement, keepFilters = false): LibraryItem {
		const item = this.instantiation.createInstance(LibraryItem, parent, {
			title: folder.name, icon: Lxicon.folder, detail, menu: this.menu(folder),
			onOpen: () => this.open(folder.id, keepFilters),
		});
		item.element.dataset.libraryFolder = folder.id;
		return item;
	}

	createHeader(store: DisposableStore, folder: LibraryFolder): HTMLElement {
		const doc = this.root.ownerDocument;
		const header = h(doc, 'div', { className: 'ash-library-folder-header' });
		const back = store.add(new Button(header, {
			...defaultButtonStyles, icon: Lxicon.arrowLeft, iconOnly: true, label: this.provider.backLabel,
			title: this.provider.backLabel, onClick: () => this.back(folder.id),
		}));
		back.element.classList.add('ash-library-folder-back');
		const heading = h(doc, 'div', { className: 'ash-library-folder-heading' }, h(doc, 'h2', {}, folder.name));
		header.append(heading);
		store.add(this.instantiation.createInstance(LibraryItemToolbar, heading, folder.name, this.menu(folder)));
		return header;
	}

	private menu(folder: LibraryFolder): LibraryItemMenu {
		return {
			toolbar: Menus.LibraryFolderToolbar,
			bind: (): LibraryFolderActions => ({
				rename: () => this.rename(folder),
				delete: () => this.delete(folder),
			}),
		};
	}

	private async rename(folder: LibraryFolder): Promise<void> {
		const name = await promptFolderName(this.dialogs, async value => {
			if (value !== folder.name) await this.provider.rename(folder.id, value);
			return value;
		}, { rename: folder.name, disposed: () => this.isDisposed });
		if (!name || this.isDisposed) return;
		await this.provider.updated?.();
		if (this.isDisposed) return;
		if (this.currentId === folder.id) this.root.querySelector<HTMLElement>('.ash-library-folder-header .ash-toolbar button')?.focus();
		else this.focusFolder(folder.id, true);
	}

	private async delete(folder: LibraryFolder): Promise<void> {
		const result = await this.dialogs.confirm({
			message: localize('sessions.library.deleteFolderQuestion', 'Delete folder “{0}”?', folder.name),
			detail: this.provider.deleteDetail, primaryButton: localize('sessions.library.deleteFolderButton', 'Delete folder'), destructive: true,
		});
		if (!result.confirmed || this.isDisposed) return;
		try {
			await this.provider.delete(folder.id);
			await this.provider.updated?.();
			if (this.isDisposed) return;
			if (this.currentId === folder.id) {
				this.currentId = undefined;
				this.provider.navigate(false);
			}
			this.provider.focusSearch();
		} catch (error) {
			this.notifications.error(String(error));
		}
	}
}
