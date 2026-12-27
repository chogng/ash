import { IArtifactAssetAccess } from './artifactAssetAccess.js';
import { addDisposableListener, h, stopEvent } from '../../../../base/browser/dom.js';
import { Button, type IButtonOptions } from '../../../../base/browser/ui/button/button.js';
import { SelectBox } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { ISavedAssets, type AssetCollection, type AssetLibrarySnapshot } from './savedAssets.js';

const all = 'all';
const unfiled = 'unfiled';
const createLabel = localize('sessions.assets.newCollection', 'New collection');
const renameLabel = localize('sessions.assets.renameCollection', 'Rename collection');
const deleteLabel = localize('sessions.assets.deleteCollection', 'Delete collection');
const removeLabel = localize('sessions.assets.removeMembers', 'Remove from collection');

/** The library shows collections as folders. Editors use a flat picker with a collection filter. */
export class AssetCollectionsView extends Disposable {
	readonly selected = new Set<string>();
	private readonly create?: Button;
	private readonly switcher?: SelectBox;
	private readonly tools: HTMLElement;
	private readonly pinStatus?: HTMLElement;
	private readonly actions = this._register(new DisposableStore());
	private readonly unassigned = new Set<string>();
	private groups: readonly AssetCollection[] = [];
	private scope = all;
	private pinned?: string;
	private documentId?: string;
	private destination?: string;
	private itemCount = 0;
	private adding = false;

	constructor(
		private readonly root: HTMLElement,
		private readonly refresh: (keepFilters?: boolean) => void,
		private readonly importActions: HTMLElement | undefined,
		@ISavedAssets private readonly library: ISavedAssets,
		@IDialogService private readonly dialogs: IDialogService,
		@INotificationService private readonly notifications: INotificationService,
		@IArtifactAssetAccess private readonly access: IArtifactAssetAccess,
	) {
		super();
		const doc = root.ownerDocument;
		this.tools = h(doc, 'div', { className: 'ash-assets-collection-tools' });
		if (!importActions) {
			const line = h(doc, 'div', { className: 'ash-assets-switcher' });
			this.switcher = this._register(new SelectBox(line, {
				ariaLabel: localize('sessions.assets.chooseCollection', 'Choose collection'), options: [], compactIndicator: true,
			}));
			this._register(this.switcher.onDidSelect(({ value }) => this.choose(value)));
			this._register(this.access.onDidChange(() => this.renderTools()));
			line.append(this.tools);
			this.pinStatus = h(doc, 'div', { className: 'ash-assets-pin-status', attributes: { role: 'status' } });
			root.append(line, this.pinStatus);
		} else {
			root.append(this.tools);
			this.create = this._register(new Button(importActions, {
				...defaultButtonStyles, iconOnly: true, icon: Lxicon.newFolder, label: createLabel, title: createLabel, onClick: () => this.nameCollection(),
			}));
			this._register(addDisposableListener(root, 'keydown', event => {
				if (event.key === 'Escape' && this.selecting && !event.defaultPrevented) {
					stopEvent(event);
					this.choose(this.scope);
				}
			}));
		}
	}

	get current() { return this.groups.find(group => group.id === this.scope); }
	get selecting() { return this.adding || this.selected.size > 0; }
	get isAll() { return this.scope === all; }
	private get atLibraryRoot() { return !this.switcher && this.isAll; }
	get folders() { return this.atLibraryRoot ? this.groups : []; }

	contains(id: string): boolean {
		if (this.scope === unfiled || this.atLibraryRoot) return this.unassigned.has(id);
		const current = this.current;
		return current ? current.assetIds.has(id) !== this.adding : this.isAll;
	}

	openFolder(id: string, keepFilters: boolean): void {
		this.choose(id, keepFilters);
		this.tools.querySelector('button')?.focus();
	}

	private choose(id: string, keepFilters = false): void {
		this.scope = id;
		this.selected.clear();
		this.adding = false;
		if (this.switcher) this.switcher.value = id;
		this.renderTools();
		this.refresh(keepFilters);
	}

	setSelected(ids: readonly string[], checked: boolean): void {
		for (const id of ids) {
			if (checked) this.selected.add(id);
			else this.selected.delete(id);
		}
		this.renderTools();
	}

	update(snapshot: AssetLibrarySnapshot, documentId?: string, restore = false): void {
		const previous = this.pinned;
		this.groups = snapshot.collections;
		this.pinned = documentId ? snapshot.pins.get(documentId) : undefined;
		const followPin = documentId && (restore || documentId !== this.documentId || (this.pinned && previous !== this.pinned));
		this.documentId = documentId;
		if (followPin) this.scope = this.pinned ?? all;
		if (this.scope !== all && this.scope !== unfiled && !this.current) {
			this.scope = all;
			this.selected.clear();
			this.adding = false;
		}
		this.itemCount = snapshot.assets.length;
		this.unassigned.clear();
		for (const asset of snapshot.assets) this.unassigned.add(asset.id);
		for (const group of this.groups) for (const id of group.assetIds) this.unassigned.delete(id);
		if (this.selected.size) {
			const ids = new Set(snapshot.assets.map(asset => asset.id));
			for (const id of this.selected) if (!ids.has(id) || !this.contains(id)) this.selected.delete(id);
		}
		if (this.switcher) {
			this.switcher.setOptions([
				{ value: all, label: localize('sessions.assets.allAssets', 'All assets'), description: String(this.itemCount) },
				{ value: unfiled, label: localize('sessions.assets.unfiled', 'Unfiled'), description: String(this.unassigned.size) },
				...this.groups.map(g => ({ value: g.id, label: g.name, description: String(g.assetIds.size) })),
			]);
			this.switcher.value = this.scope;
		}
		this.renderTools();
	}

	private async nameCollection(group?: AssetCollection): Promise<void> {
		const ids = [...this.selected];
		let value = group?.name ?? '';
		let detail: string | undefined;
		while (!this.isDisposed) {
			const result = await this.dialogs.input({
				message: group ? renameLabel : createLabel, detail,
				inputs: [{ placeholder: localize('sessions.assets.collectionName', 'Collection name'), value }],
				primaryButton: group ? localize('sessions.assets.save', 'Save') : localize('sessions.artifacts.create', 'Create'),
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

	private renderTools(): void {
		const doc = this.root.ownerDocument;
		const tools = this.tools;
		this.actions.clear();
		tools.replaceChildren();
		const current = this.current;
		const button = (label: string, run: () => void | Promise<void>, icon?: IButtonOptions['icon'], primary = false) => {
			const action = this.actions.add(new Button(tools, {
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
		if (this.pinStatus) {
			this.pinStatus.replaceChildren();
			const documentId = this.documentId;
			if (!documentId) return;
			const pinned = this.groups.find(group => group.id === this.pinned);
			if (current) {
				const active = pinned === current;
				const action = button(active ? localize('sessions.assets.unpinArtifact', 'Unpin from this artifact') : localize('sessions.assets.pinArtifact', 'Pin to this artifact'),
					() => this.library.pinCollection(documentId, active ? undefined : current.id), active ? Lxicon.unpin : Lxicon.pin);
				action.checked = active;
			}
			if (pinned && pinned === current) {
				this.pinStatus.textContent = localize('sessions.assets.pinnedArtifact', 'Pinned to this artifact');
				this.actions.add(new Button(this.pinStatus, {
					...defaultButtonStyles, presentation: 'quiet',
					label: this.access.enabled(documentId, pinned) ? localize('sessions.assets.pauseAsh', 'Pause Ash access') : localize('sessions.assets.enableAsh', 'Let Ash use this collection'),
					onClick: () => this.access.toggle(documentId, pinned),
				}));
			} else if (pinned) {
				this.actions.add(new Button(this.pinStatus, {
					...defaultButtonStyles, icon: Lxicon.arrowLeft, presentation: 'quiet', size: 'small',
					label: localize('sessions.assets.returnToPin', 'Return to {0}', pinned.name),
					onClick: () => { this.choose(pinned.id); this.switcher?.focus(); },
				}));
			}
			return;
		}
		this.root.classList.toggle('selecting', this.selecting);
		if (this.importActions) this.importActions.hidden = this.selecting;
		if (this.create) this.create.hidden = !!current;
		if (!this.selecting) {
			if (current) {
				button(localize('sessions.assets.back', 'Back to assets'), () => {
					this.choose(all);
					this.root.querySelector<HTMLElement>(`[data-collection="${CSS.escape(current.id)}"]`)?.focus();
				}, Lxicon.arrowLeft);
				tools.append(h(doc, 'h3', {}, current.name));
				button(renameLabel, () => this.nameCollection(current), Lxicon.edit);
				button(deleteLabel, () => this.deleteCollection(current), Lxicon.trash);
				button(localize('sessions.assets.addMembers', 'Add assets'), () => {
					this.adding = true;
					this.renderTools();
					this.refresh();
				}).enabled = current.assetIds.size < this.itemCount;
			}
			return;
		}

		const count = this.selected.size;
		tools.append(h(doc, 'span', { attributes: { role: 'status' } }, localize('sessions.assets.selected', '{0} selected', count)));
		button(localize('sessions.assets.cancel', 'Cancel'), () => this.choose(this.scope));
		if (current && this.adding) {
			button(localize('sessions.assets.addToNamed', 'Add to {0}', current.name), () => this.changeMembers(current.id, true), undefined, true).enabled = count > 0;
			return;
		}
		if (current) button(removeLabel, () => this.changeMembers(current.id, false));
		const options = this.groups.filter(group => group !== current).map(group => ({ value: group.id, label: group.name }));
		if (options.length) {
			button(createLabel, () => this.nameCollection(), Lxicon.newFolder);
			const destination = this.actions.add(new SelectBox(tools, {
				options, selectedValue: options.some(o => o.value === this.destination) ? this.destination : options[0].value,
				ariaLabel: localize('sessions.assets.destination', 'Destination collection'), compactIndicator: true,
			}));
			this.actions.add(destination.onDidSelect(({ value }) => this.destination = value));
			button(localize('sessions.assets.addToCollection', 'Add to collection'), () => this.changeMembers(destination.value!, true), undefined, true);
		} else {
			button(localize('sessions.assets.createFromSelection', 'Create from selection'), () => this.nameCollection(), undefined, true);
		}
	}
}
