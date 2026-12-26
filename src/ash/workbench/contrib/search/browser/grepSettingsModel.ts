import { TaskQueue } from '../../../../base/common/async.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IContentSearchConfigurationService, type ContentSearchConfiguration } from '../../../../platform/search/common/search.js';
import type { ManagementFormField, ManagementFormModel } from '../../../services/management/common/managementForms.js';
import { IAppServerRemoteAgentService } from '../../../services/remote/common/appServerRemoteAgentService.js';

export const GrepSettingId = 'grep';

type GrepSettingsOperation =
	| { readonly kind: 'loading'; }
	| { readonly kind: 'saving'; readonly change: boolean; };

/** Projects the connected App Server's profile settings and serializes edits to its shared revision. */
export class GrepSettingsModel extends Disposable implements ManagementFormModel {
	public readonly categoryId = 'editor-suggestions';
	public readonly groupId = null;
	public readonly itemId = GrepSettingId;
	public readonly keywords = ['grep.backend', 'tgrep', 'ripgrep', 'indexed search engine'];

	private readonly changed = this._register(new Emitter<void>());
	public readonly onDidChange = this.changed.event;
	private snapshot: ContentSearchConfiguration | undefined;
	private writes = new TaskQueue();
	private visible = false;
	private connectionVersion = 0;
	private operation: GrepSettingsOperation | undefined;
	private needsRefresh = false;
	private message = '';

	constructor(
		@IContentSearchConfigurationService private readonly grep: IContentSearchConfigurationService,
		@IAppServerRemoteAgentService private readonly remote: IAppServerRemoteAgentService,
	) {
		super();
		this._register(grep.onDidChangeConfig(() => {
			if (this.visible) { this.refresh(); }
		}));
		this._register(remote.onDidChangeConnection(() => {
			this.invalidateConnection();
			if (this.visible) { this.refresh(); }
		}));
		this._register(remote.onDidChangeConnectionState(state => {
			if (state !== 'connected') {
				this.invalidateConnection();
			} else if (this.visible && !this.snapshot && !this.operation) {
				this.refresh();
			}
		}));
	}

	public get title(): string {
		return localize({ bundle: 'ash.settings', key: 'grep.title' }, 'Grep');
	}

	public get description(): string {
		return localize({ bundle: 'ash.settings', key: 'grep.description' }, 'Configure local repository indexing for Grep.');
	}

	public get help(): string {
		return localize({ bundle: 'ash.settings', key: 'grep.help' }, 'Grep settings\nUse Tab to reach the switch and Space to toggle repository indexing. Ash prepares the index in the background after you open an authorized repository. Press Escape to return to the switch.');
	}

	public get fields(): readonly ManagementFormField[] {
		const editable = !!this.snapshot;
		const saving = this.operation?.kind === 'saving' ? this.operation.change : undefined;
		return [
			{
				id: 'grep', settingId: 'grep.indexForGrep', kind: 'boolean',
				label: localize({ bundle: 'ash.settings', key: 'grep.indexForGrep' }, 'Index repositories for instant Grep'),
				description: localize({ bundle: 'ash.settings', key: 'grep.indexForGrepDescription' }, 'Automatically index repositories to speed up Grep searches. All index data is stored locally.'),
				value: saving ?? (this.snapshot?.engine === 'tgrep'), enabled: editable,
				setValue: value => this.save(value),
			},
			{ id: 'status', kind: 'status', text: this.status },
		];
	}

	public setVisible(visible: boolean): void {
		if (this.visible === visible) { return; }
		this.visible = visible;
		if (visible) { this.refresh(); }
	}

	private get status(): string {
		if (this.remote.connectionState !== 'connected') {
			return localize({ bundle: 'ash.settings', key: 'grep.disconnected' }, 'Connect to App Server to edit Grep settings.');
		}
		if (this.operation?.kind === 'loading') {
			return localize({ bundle: 'ash.settings', key: 'grep.loading' }, 'Loading Grep settings…');
		}
		if (this.operation?.kind === 'saving') {
			return localize({ bundle: 'ash.settings', key: 'grep.saving' }, 'Saving Grep settings…');
		}
		return this.message;
	}

	private invalidateConnection(): void {
		this.connectionVersion++;
		this.writes.clearPending();
		this.writes = new TaskQueue();
		this.operation = undefined;
		this.snapshot = undefined;
		this.message = '';
		this.changed.fire();
	}

	private refresh(): void {
		if (this.remote.connectionState !== 'connected') { return; }
		if (this.operation) {
			this.needsRefresh = true;
			return;
		}
		const version = this.connectionVersion;
		void this.writes.scheduleSkipIfCleared(() => {
			if (this.isCurrent(version)) {
				return this.run({ kind: 'loading' });
			}
		});
	}

	private save(change: boolean): void {
		if (!this.visible || !this.snapshot) { return; }
		const version = this.connectionVersion;
		void this.writes.scheduleSkipIfCleared(() => {
			if (this.isCurrent(version) && this.snapshot) {
				return this.run({ kind: 'saving', change });
			}
		});
	}

	private async run(operation: GrepSettingsOperation): Promise<void> {
		const version = this.connectionVersion;
		this.operation = operation;
		this.message = '';
		this.changed.fire();
		if (!this.isCurrent(version)) { return; }
		if (operation.kind === 'saving' && this.snapshot) {
			try {
				await this.applyChange(this.snapshot, operation.change);
			} catch {
				if (!this.isCurrent(version)) { return; }
				this.message = localize({ bundle: 'ash.settings', key: 'grep.saveFailed' }, 'Could not save Grep settings. Try the change again.');
			}
		}
		if (!this.isCurrent(version)) { return; }
		do {
			this.needsRefresh = false;
			try {
				const grep = await this.grep.read();
				if (!this.isCurrent(version)) { return; }
				this.snapshot = grep;
			} catch {
				if (!this.isCurrent(version)) { return; }
				this.snapshot = undefined;
			}
		} while (this.needsRefresh);
		if (!this.snapshot) {
			this.message = localize({ bundle: 'ash.settings', key: 'grep.readFailed' }, 'Could not load Grep settings. Reopen settings to try again.');
		}
		this.operation = undefined;
		this.changed.fire();
	}

	private async applyChange(snapshot: ContentSearchConfiguration, change: boolean): Promise<void> {
		const engine = change ? 'tgrep' : 'ripgrep';
		if (engine !== snapshot.engine) {
			await this.grep.configure(engine, snapshot.revision);
		}
	}

	private isCurrent(version: number): boolean {
		return !this.isDisposed && version === this.connectionVersion;
	}
}
