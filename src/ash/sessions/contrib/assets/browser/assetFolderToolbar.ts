import { addDisposableListener, h, stopEvent } from '../../../../base/browser/dom.js';
import { Button, type IButtonOptions } from '../../../../base/browser/ui/button/button.js';
import { SelectBox } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import type { LibraryFolderProvider } from '../../library/browser/library.js';
import { newFolderLabel } from '../../library/browser/libraryActions.js';
import { LibraryFolders } from '../../library/browser/libraryWidgets.js';
import { IAssetLibraryService, unfiledAssetIds, type AssetFolder, type AssetLibrarySnapshot } from './assetLibraryService.js';

const removeLabel = localize('sessions.assets.removeMembers', 'Remove from folder');

/** Asset membership, bulk selection and the Add assets action inside a Library folder. */
export class AssetFolderToolbar extends Disposable {
	readonly navigation: LibraryFolders;
	readonly selected = new Set<string>();
	private readonly changed = this._register(new Emitter<boolean>());
	readonly onDidChange = this.changed.event;
	private readonly selectingChanged = this._register(new Emitter<boolean>());
	readonly onDidChangeSelecting = this.selectingChanged.event;
	private readonly element: HTMLElement;
	private readonly actions = this._register(new DisposableStore());
	private unassigned = new Set<string>();
	private groups: readonly AssetFolder[] = [];
	private destination?: string;
	private itemCount = 0;
	private adding = false;

	constructor(
		root: HTMLElement, updated: () => Promise<void>, focusSearch: () => void,
		@IAssetLibraryService private readonly library: IAssetLibraryService,
		@IInstantiationService instantiation: IInstantiationService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
		this.navigation = this._register(instantiation.createInstance(LibraryFolders, root, {
			backLabel: localize('sessions.assets.back', 'Back to assets'),
			deleteDetail: localize('sessions.assets.keepAssets', 'All assets will stay in your library. This folder will be unpinned from artifacts.'),
			create: name => library.createFolder(name, [...this.selected]),
			rename: (id, name) => library.renameFolder(id, name),
			delete: id => library.deleteFolder(id),
			navigate: keepFilters => this.resetSelection(keepFilters),
			updated, focusSearch,
		} satisfies LibraryFolderProvider));
		this.element = h(root.ownerDocument, 'div', { className: 'ash-asset-folder-tools' });
		root.append(this.element);
		this._register(addDisposableListener(root, 'keydown', event => {
			if (event.key === 'Escape' && this.selecting && !event.defaultPrevented) {
				stopEvent(event);
				this.resetSelection();
			}
		}));
	}

	get current(): AssetFolder | undefined { return this.groups.find(group => group.id === this.navigation.currentId); }
	get selecting(): boolean { return this.adding || this.selected.size > 0; }
	get isAtRoot(): boolean { return !this.navigation.currentId; }
	get folders(): readonly AssetFolder[] { return this.isAtRoot ? this.groups : []; }

	contains(id: string): boolean {
		if (this.isAtRoot) return this.unassigned.has(id);
		const current = this.current;
		return current ? current.assetIds.has(id) !== this.adding : true;
	}

	setSelected(ids: readonly string[], checked: boolean): void {
		for (const id of ids) {
			if (checked) this.selected.add(id);
			else this.selected.delete(id);
		}
		this.render();
	}

	update(snapshot: AssetLibrarySnapshot): void {
		this.groups = snapshot.collections;
		if (this.navigation.currentId && !this.current) {
			this.navigation.currentId = undefined;
			this.selected.clear();
			this.adding = false;
		}
		this.itemCount = snapshot.assets.length;
		this.unassigned = unfiledAssetIds(snapshot);
		if (this.selected.size) {
			const ids = new Set(snapshot.assets.map(asset => asset.id));
			for (const id of this.selected) {
				if (!ids.has(id) || !this.contains(id)) this.selected.delete(id);
			}
		}
		this.render();
	}

	private resetSelection(keepFilters = false): void {
		this.selected.clear();
		this.adding = false;
		this.render();
		this.changed.fire(keepFilters);
	}

	private async changeMembers(id: string, add: boolean): Promise<void> {
		await this.library.changeMembers(id, [...this.selected], add);
		if (!this.isDisposed) this.navigation.open(id);
	}

	private render(): void {
		const doc = this.element.ownerDocument;
		this.actions.clear();
		this.element.replaceChildren();
		this.selectingChanged.fire(this.selecting);
		const current = this.current;
		const button = (label: string, run: () => void | Promise<void>, icon?: IButtonOptions['icon'], primary = false) => {
			const action = this.actions.add(new Button(this.element, {
				...defaultButtonStyles, label, icon, iconOnly: !!icon, title: icon ? label : undefined, presentation: primary ? 'primary' : icon ? 'quiet' : 'secondary',
				onClick: async () => {
					action.busy = true;
					try { await run(); }
					catch (error) { this.notifications.error(String(error)); }
					finally { if (action.element.isConnected) action.busy = false; }
				},
			}));
			return action;
		};

		if (!this.selecting) {
			if (current) {
				const header = this.navigation.createHeader(this.actions, current);
				this.element.append(header);
				this.actions.add(new Button(header, {
					...defaultButtonStyles, label: localize('sessions.assets.addMembers', 'Add assets'), icon: Lxicon.addLarge,
					onClick: () => {
						this.adding = true;
						this.render();
						this.changed.fire(false);
					},
				})).enabled = current.assetIds.size < this.itemCount;
			}
			return;
		}

		const count = this.selected.size;
		this.element.append(h(doc, 'span', { attributes: { role: 'status' } }, localize('sessions.assets.selected', '{0} selected', count)));
		button(localize('sessions.assets.cancel', 'Cancel'), () => this.resetSelection());
		if (current && this.adding) {
			button(localize('sessions.assets.addToNamed', 'Add to {0}', current.name), () => this.changeMembers(current.id, true), undefined, true).enabled = count > 0;
			return;
		}
		if (current) button(removeLabel, () => this.changeMembers(current.id, false));
		const options = this.groups.filter(group => group !== current).map(group => ({ value: group.id, label: group.name }));
		if (options.length) {
			button(newFolderLabel, () => this.navigation.create(), Lxicon.newFolder);
			const destination = this.actions.add(new SelectBox(this.element, {
				options, selectedValue: options.some(o => o.value === this.destination) ? this.destination : options[0].value,
				ariaLabel: localize('sessions.assets.destination', 'Destination folder'), compactIndicator: true,
			}));
			this.actions.add(destination.onDidSelect(({ value }) => this.destination = value));
			button(localize('sessions.assets.addToCollection', 'Add to folder'), () => this.changeMembers(destination.value!, true), undefined, true);
		} else {
			button(newFolderLabel, () => this.navigation.create(), undefined, true);
		}
	}
}
