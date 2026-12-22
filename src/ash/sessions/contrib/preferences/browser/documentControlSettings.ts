import { Emitter } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import type { SettingsCompositionItem, SettingsCompositionModel } from '../../../../workbench/contrib/preferences/browser/settingsTree.js';
import type { ManagementFormField } from '../../../../workbench/services/management/common/managementForms.js';
import { IDocumentControlService, type DocumentApplication } from '../../documentControl/browser/documentControlService.js';

const title = localize({ bundle: 'ash.settings', key: 'documents.title' }, 'Document access');
const scope = localize({ bundle: 'ash.settings', key: 'documents.scope' }, 'Local chats in this window can read and edit named open documents, including unsaved changes. Turning access off disconnects all chats from this app.');

/** Each application is a searchable service row, never a workspace setting. */
export class DocumentControlSettings extends Disposable implements SettingsCompositionModel {
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	readonly loadForSearch = true;
	private readonly pending = new Set<string>();
	private readonly errors = new Set<string>();
	private apps: readonly DocumentApplication[] = [];
	private visible = false;
	private loadFailed = false;
	private generation = 0;
	private view = 0;

	constructor(@IDocumentControlService private readonly service: IDocumentControlService) {
		super();
		this._register(service.onDidChange(() => { if (this.visible) void this.load(); }));
		this._register(toDisposable(() => this.setVisible(false)));
	}

	setVisible(visible: boolean): void {
		if (visible === this.visible) return;
		this.visible = visible;
		this.view++;
		this.generation++;
		if (visible) void this.load();
	}

	private async load(): Promise<void> {
		const generation = ++this.generation;
		try {
			const apps = await this.service.listApplications();
			if (generation !== this.generation) return;
			this.apps = apps;
			this.loadFailed = false;
		} catch {
			if (generation !== this.generation) return;
			this.loadFailed = true;
		}
		this.changed.fire();
	}

	private async change(app: DocumentApplication, enabled: boolean): Promise<void> {
		if (!this.visible || this.pending.has(app.id) || app.busy || app.enabled === enabled) return;
		const view = this.view;
		this.pending.add(app.id);
		this.errors.delete(app.id);
		this.changed.fire();
		try {
			await app.setEnabled(enabled, () => this.view === view);
		} catch {
			this.errors.add(app.id);
		} finally {
			this.pending.delete(app.id);
			if (this.visible) await this.load();
		}
	}

	private item(id: string): SettingsCompositionItem {
		const owner = this;
		// The Settings tree retains form instances across installation changes.
		const current = () => owner.apps.find(app => app.id === id);
		return {
			kind: 'form', transient: true, model: {
				categoryId: 'computer-use', itemId: 'computer-use.documents.' + id,
				presentation: 'row', keywords: [id, title], help: scope,
				get title() { return current()?.name ?? id; },
				get description() {
					const app = current();
					if (app?.revokeFailed) return localize({ bundle: 'ash.settings', key: 'documents.revokeFailed' }, 'Disconnection could not be confirmed. Turn access off again to retry.');
					if (owner.errors.has(id)) return localize({ bundle: 'ash.settings', key: 'documents.unavailable' }, 'Could not change access. Check the app and plugin, then try again.');
					return localize({ bundle: 'ash.settings', key: 'documents.access' }, 'Allow local chats in this window to read and edit open documents in {0}, including unsaved changes.', app?.name ?? id);
				},
				get fields(): readonly ManagementFormField[] {
					const app = current();
					if (!app) return [];
					const busy = app.busy || owner.pending.has(id);
					return [{
						id: 'access', kind: 'boolean', presentation: 'heading', value: app.enabled, busy,
						enabled: !busy && (!owner.loadFailed || app.enabled),
						label: localize({ bundle: 'ash.settings', key: 'documents.toggle' }, 'Document access for {0}', app.name),
						description: this.description, setValue: value => { void owner.change(app, value); },
					}];
				},
			}
		};
	}

	getItems(): readonly SettingsCompositionItem[] {
		const children = this.apps.map(app => this.item(app.id));
		if (!children.length || this.loadFailed) children.push({
			kind: 'form', transient: true, model: {
				categoryId: 'computer-use', itemId: this.loadFailed ? 'computer-use.documents.error' : 'computer-use.documents.empty', presentation: 'row',
				title, help: scope, fields: [],
				description: this.loadFailed
					? localize({ bundle: 'ash.settings', key: 'documents.failed' }, 'Could not load app permissions. Reopen this page to retry.')
					: localize({ bundle: 'ash.settings', key: 'documents.empty' }, 'Install or enable a supported document plugin to manage access.'),
			},
		});
		if (!this.apps.length) return children;
		return [{ kind: 'group', group: { kind: 'group', id: 'computer-use.documents', title, description: '' }, children }];
	}
}
