import { addDisposableListener, h, stopEvent } from '../../../../base/browser/dom.js';
import { Button, type IButtonOptions } from '../../../../base/browser/ui/button/button.js';
import { SelectBox } from '../../../../base/browser/ui/selectbox/selectbox.js';
import type { IAction } from '../../../../base/common/actions.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IAssetLibraryService, unfiledAssetIds, type AssetCollection, type AssetLibrarySnapshot } from './assetLibraryService.js';

const rootScope = 'all';
const createLabel = localize('sessions.assets.newCollection', 'New collection');
const renameLabel = localize('sessions.assets.renameCollection', 'Rename collection');
const deleteLabel = localize('sessions.assets.deleteCollection', 'Delete collection');
const removeLabel = localize('sessions.assets.removeMembers', 'Remove from collection');

export interface AssetCollectionChangeEvent {
	readonly keepFilters?: boolean;
	readonly focusFolderId?: string;
}

/** Collection navigation, batch selection bar and collection dialogs for the Library Assets section. */
export class AssetCollectionToolbar extends Disposable {
	readonly selected = new Set<string>();
	private readonly changed = this._register(new Emitter<AssetCollectionChangeEvent>());
	readonly onDidChange = this.changed.event;
	private readonly selectingChanged = this._register(new Emitter<boolean>());
	readonly onDidChangeSelecting = this.selectingChanged.event;
	private readonly element: HTMLElement;
	private readonly actions = this._register(new DisposableStore());
	private unassigned = new Set<string>();
	private groups: readonly AssetCollection[] = [];
	private scope = rootScope;
	private destination?: string;
	private itemCount = 0;
	private adding = false;

	constructor(
		root: HTMLElement,
		@IAssetLibraryService private readonly library: IAssetLibraryService,
		@IDialogService private readonly dialogs: IDialogService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
		this.element = h(root.ownerDocument, 'div', { className: 'ash-assets-collection-tools' });
		root.append(this.element);
		this._register(addDisposableListener(root, 'keydown', event => {
			if (event.key === 'Escape' && this.selecting && !event.defaultPrevented) {
				stopEvent(event);
				this.choose(this.scope);
			}
		}));
	}

	get current(): AssetCollection | undefined { return this.groups.find(group => group.id === this.scope); }
	get selecting(): boolean { return this.adding || this.selected.size > 0; }
	get isAtRoot(): boolean { return this.scope === rootScope; }
	get folders(): readonly AssetCollection[] { return this.isAtRoot ? this.groups : []; }

	contains(id: string): boolean {
		if (this.isAtRoot) return this.unassigned.has(id);
		const current = this.current;
		return current ? current.assetIds.has(id) !== this.adding : true;
	}

	openFolder(id: string, keepFilters: boolean): void {
		this.choose(id, { keepFilters });
		this.element.querySelector('button')?.focus();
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
		if (this.scope !== rootScope && !this.current) {
			this.scope = rootScope;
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

	createAction(): IAction {
		return {
			id: 'sessions.assets.newCollection', label: createLabel, icon: Lxicon.newFolder, tooltip: '', enabled: true,
			run: () => this.promptCollectionName(),
		};
	}

	private choose(id: string, event: AssetCollectionChangeEvent = {}): void {
		this.scope = id;
		this.selected.clear();
		this.adding = false;
		this.render();
		this.changed.fire(event);
	}

	private async promptCollectionName(group?: AssetCollection): Promise<void> {
		const ids = [...this.selected];
		let value = group?.name ?? '';
		let detail: string | undefined;
		while (!this.isDisposed) {
			const result = await this.dialogs.input({
				message: group ? renameLabel : createLabel, detail,
				inputs: [{ placeholder: localize('sessions.assets.collectionName', 'Collection name'), value }],
				primaryButton: group ? localize('sessions.assets.save', 'Save') : localize('sessions.assets.create', 'Create'),
			});
			if (!result.confirmed || this.isDisposed) return;
			value = result.values?.[0]?.trim() ?? '';
			try {
				if (group) await this.library.renameCollection(group.id, value);
				else {
					const id = await this.library.createCollection(value, ids);
					if (!this.isDisposed) this.choose(id);
				}
				return;
			} catch (error) {
				detail = error instanceof Error ? error.message : String(error);
			}
		}
	}

	private async deleteCollection(group: AssetCollection): Promise<void> {
		const result = await this.dialogs.confirm({
			message: localize('sessions.assets.deleteQuestion', 'Delete “{0}”?', group.name),
			detail: localize('sessions.assets.keepAssets', 'All assets will stay in your library. This collection will be unpinned from artifacts.'),
			primaryButton: deleteLabel, destructive: true,
		});
		if (result.confirmed) await this.library.deleteCollection(group.id);
	}

	private async changeMembers(id: string, add: boolean): Promise<void> {
		await this.library.changeMembers(id, [...this.selected], add);
		if (!this.isDisposed) this.choose(id);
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
				button(localize('sessions.assets.back', 'Back to assets'), () => this.choose(rootScope, { focusFolderId: current.id }), Lxicon.arrowLeft);
				this.element.append(h(doc, 'h3', {}, current.name));
				button(renameLabel, () => this.promptCollectionName(current), Lxicon.edit);
				button(deleteLabel, () => this.deleteCollection(current), Lxicon.trash);
				button(localize('sessions.assets.addMembers', 'Add assets'), () => {
					this.adding = true;
					this.render();
					this.changed.fire({});
				}).enabled = current.assetIds.size < this.itemCount;
			}
			return;
		}

		const count = this.selected.size;
		this.element.append(h(doc, 'span', { attributes: { role: 'status' } }, localize('sessions.assets.selected', '{0} selected', count)));
		button(localize('sessions.assets.cancel', 'Cancel'), () => this.choose(this.scope));
		if (current && this.adding) {
			button(localize('sessions.assets.addToNamed', 'Add to {0}', current.name), () => this.changeMembers(current.id, true), undefined, true).enabled = count > 0;
			return;
		}
		if (current) button(removeLabel, () => this.changeMembers(current.id, false));
		const options = this.groups.filter(group => group !== current).map(group => ({ value: group.id, label: group.name }));
		if (options.length) {
			button(createLabel, () => this.promptCollectionName(), Lxicon.newFolder);
			const destination = this.actions.add(new SelectBox(this.element, {
				options, selectedValue: options.some(o => o.value === this.destination) ? this.destination : options[0].value,
				ariaLabel: localize('sessions.assets.destination', 'Destination collection'), compactIndicator: true,
			}));
			this.actions.add(destination.onDidSelect(({ value }) => this.destination = value));
			button(localize('sessions.assets.addToCollection', 'Add to collection'), () => this.changeMembers(destination.value!, true), undefined, true);
		} else {
			button(localize('sessions.assets.createFromSelection', 'Create from selection'), () => this.promptCollectionName(), undefined, true);
		}
	}
}
