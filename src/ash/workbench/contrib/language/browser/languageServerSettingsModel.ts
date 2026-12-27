import { validateJsonValue, type JsonValue } from '../../../../base/common/jsonValue.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { ICodeEditorService } from '../../../../editor/browser/services/codeEditorService.js';
import { AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IExtensionManagementService, OPEN_EXTENSIONS_COMMAND_ID } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { ILanguageServerService, type LanguageServerConfiguration, type LanguageServerInventory, type LanguageServerSnapshot, type LanguageServerEnablement, type LanguageServerEnablementScope } from '../../../../platform/language/common/languageServerService.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { CLOSE_EDITOR_COMMAND_ID } from '../../../browser/parts/editor/editorCommands.js';
import { ILocalizationService } from '../../../services/localization/common/localizationService.js';
import type { ManagementFormField, ManagementFormModel } from '../../../services/management/common/managementForms.js';
import { languageWorkspaceDirId } from '../../../services/language/browser/appServerLanguageWorkspace.js';
import { languageServerStateLabel } from '../../../services/language/browser/languageServerState.js';
import { IAppServerRemoteAgentService } from '../../../services/remote/common/appServerRemoteAgentService.js';

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.LanguageServers, defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') { throw new TypeError('Language servers accessibility verbosity must be boolean'); }
		return value;
	},
	setting: {
		valueType: 'boolean',
		get title() { return localize({ bundle: 'ash.settings', key: 'lsp.verbosity' }, 'Language Servers Accessibility Help'); },
		get description() { return localize({ bundle: 'ash.settings', key: 'lsp.verbosityDescription' }, 'Announce keyboard help when language server settings receive focus.'); },
	},
});

interface LanguageServerDraft {
	enabled: boolean;
	executable: string;
	advanced: string;
}

/** Keeps the draft and revision for the selected configuration; Settings supplies all controls. */
export class LanguageServerSettingsModel extends Disposable implements ManagementFormModel {
	readonly categoryId = 'editor-language';
	readonly itemId = 'language-servers.configuration';
	readonly groupId = null;
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly fieldFocus = this._register(new Emitter<string>());
	readonly onDidRequestFieldFocus = this.fieldFocus.event;
	readonly sectionQuery = {
		fieldId: 'language',
		apply: (query: string) => { this.language = query; this.changed.fire(); },
	};
	private snapshot: LanguageServerSnapshot | undefined;
	private directory: string | undefined;
	private serverIds: readonly string[] = [];
	private serverId = '';
	private language = '';
	private draft: LanguageServerDraft = { enabled: false, executable: '', advanced: '{}' };
	private visible = false;
	private loading = false;
	private working = false;
	private reloadOnWrite = false;
	private generation = 0;
	private status = '';

	constructor(
		@ILanguageServerService private readonly servers: ILanguageServerService,
		@IExtensionManagementService extensionManagement: IExtensionManagementService,
		@ICommandService private readonly commands: ICommandService,
		@ICodeEditorService private readonly editors: ICodeEditorService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@ILocalizationService private readonly localization: ILocalizationService,
		@IAppServerRemoteAgentService remote: IAppServerRemoteAgentService,
	) {
		super();
		this._register(extensionManagement.onDidChangeInstalled(() => {
			// A new catalog can invalidate the revision without invalidating the user's draft.
			this.invalidate('changed', 'Installed packages changed. Refresh before saving.');
		}));
		this._register(workspace.onDidChangeWorkspace(() => {
			this.generation++;
			this.snapshot = undefined;
			if (this.visible) this.reload();
		}));
		this._register(remote.onDidChangeConnection(() => this.disconnect()));
		this._register(remote.onDidChangeConnectionState(state => {
			if (state === 'connected' && this.visible) this.reload();
			else if (state !== 'connected') this.disconnect();
		}));
	}

	get title(): string { return this.label('title', 'Language Servers'); }
	get description(): string { return this.label('description', 'Configure language servers. View their logs and failures in Output.'); }
	get help(): string { return this.label('helpText', 'Language Servers\nUse Tab and Shift+Tab to reach the workspace folder, language, Extensions, server selection, enable switch, executable path, Save, Use Default, Refresh, and Help. Use arrow keys in server and folder lists. Configuration applies to the App Server profile; the folder only controls availability checks. Leave the executable path empty to use the installed package or PATH. Opening a matching file offers the required plugin. After installation, Rust and Python can download a verified server on first use. An explicit path takes priority. Disabling the server prevents installation. Advanced configuration accepts languageIds, args, environment, initializationOptions, and settings as JSON. A custom server requires an executable path and languageIds. Arguments are appended to the server launch command without shell expansion. Settings are returned to the server through workspace/configuration. Use Default removes the override. After a conflict or an installation change, Refresh before saving. Find opens Extensions for the exact language and executable capability. Logs and startup failures are in Output; open Language Services in the status bar, then choose View Logs for a server.') + '\n' + this.label('idle.help', 'Started language servers stay running by default to retain their in-memory analysis. Enable automatic release in Language Servers settings to reclaim process memory after the last matching file closes and the waiting time passes. Restarting Rust rebuilds its analysis cache; Cargo build artifacts do not restore it. Basic highlighting and folding are unaffected. Cache capacities in Rust settings count entries, not megabytes or a total memory limit.'); }
	get helpButtonLabel(): string { return this.label('help', 'Help'); }
	get ariaBusy(): boolean { return this.working || this.loading; }
	get keywords(): readonly string[] {
		return ['lsp', 'language servers', 'output', 'extensionManagement', 'executable', this.language, ...this.serverIds,
			...(this.snapshot?.servers.flatMap(server => server.languageIds) ?? [])];
	}

	get fields(): readonly ManagementFormField[] {
		const enabled = !this.ariaBusy;
		const selected = this.serverId.trim();
		const addresses = this.directories();
		return [
			{ id: 'intro', kind: 'report', label: this.title, blocks: [{ kind: 'paragraph', text: this.label('note', 'Opening a file offers the matching language plugin when needed. Install the plugin or set an executable path. Logs and startup failures appear in Output.') }] },
			{ id: 'directory', kind: 'select', label: this.label('directory', 'Workspace folder'), options: addresses, value: this.directoryValue(addresses), enabled, setValue: value => { this.directory = value; void this.load(); } },
			{ id: 'language', kind: 'text', label: this.label('language', 'Language ID'), placeholder: '', value: this.language, enabled, setValue: this.sectionQuery.apply },
			{ id: 'find', kind: 'action', presentation: 'inline', label: this.label('find', 'Find language servers in Extensions'), enabled, run: () => this.findServers() },
			{ id: 'list', kind: 'select', label: this.label('list', 'Language servers'), options: this.serverIds.map(id => ({ label: id, value: id })), value: this.serverIds.includes(this.serverId) ? this.serverId : undefined, enabled, setValue: id => this.selectServer(id ?? '') },
			{ id: 'server', kind: 'text', label: this.label('server', 'Server ID'), placeholder: '', value: this.serverId, enabled, setValue: id => this.selectServer(id) },
			{ id: 'enabled', kind: 'boolean', label: this.label('enabled', 'Enable server'), value: this.draft.enabled, enabled, setValue: checked => { this.draft.enabled = checked; this.changed.fire(); } },
			{ id: 'executable', kind: 'text', label: this.label('executable', 'Executable path (optional)'), placeholder: '', value: this.draft.executable, enabled, setValue: path => { this.draft.executable = path; this.changed.fire(); } },
			{ id: 'advanced', kind: 'text', label: this.label('advanced', 'Advanced configuration (JSON)'), placeholder: '{ "languageIds": ["python"], "args": [], "environment": {}, "initializationOptions": {}, "settings": {} }', value: this.draft.advanced, multiline: true, enabled, setValue: text => { this.draft.advanced = text; this.changed.fire(); } },
			{ id: 'save', kind: 'action', label: this.label('save', 'Save server configuration'), enabled: enabled && !!this.snapshot && !!selected, run: () => this.mutate('save') },
			{ id: 'reset', kind: 'action', label: this.label('reset', 'Use default configuration'), enabled: enabled && !!this.snapshot?.configurations[selected], run: () => this.mutate('reset') },
			{ id: 'refresh', kind: 'action', label: this.label('refresh', 'Refresh'), enabled, run: () => this.load() },
			{ id: 'status', kind: 'status', text: this.status },
		];
	}

	setVisible(visible: boolean): void {
		if (this.visible === visible) return;
		this.visible = visible;
		if (visible) {
			if (!this.language) this.language = this.editors.getActiveCodeEditor()?.getModel()?.getLanguageId() ?? '';
			this.reload();
		} else {
			this.reloadOnWrite = false;
			this.loading = false;
			this.generation++;
		}
	}

	private reload(): void {
		if (this.working) this.reloadOnWrite = true;
		else void this.load();
	}

	private invalidate(key: string, text: string): void {
		this.generation++;
		this.loading = false;
		this.snapshot = undefined;
		this.setStatus(key, text);
	}

	private disconnect(): void {
		this.serverIds = [];
		this.invalidate('disconnected', 'App Server is disconnected.');
	}

	private directories(): readonly { label: string; value: string; }[] {
		const folders = this.workspace.getWorkspace().folders;
		return folders.length ? folders.map(folder => ({ label: folder.name, value: folders.length === 1 ? '' : folder.id }))
			: [{ label: this.label('currentWorkspace', 'Current workspace'), value: '' }];
	}

	private directoryValue(options = this.directories()): string {
		return options.find(option => option.value === this.directory)?.value ?? options[0].value;
	}

	private async load(): Promise<void> {
		if (this.working || !this.visible) return;
		const generation = ++this.generation;
		this.snapshot = undefined;
		this.loading = true;
		this.setStatus('loading', 'Loading language servers…');
		try {
			const snapshot = await this.servers.read(this.directoryValue() || undefined);
			if (!this.current(generation)) return;
			this.snapshot = snapshot;
			this.serverIds = [...new Set([...Object.keys(snapshot.configurations), ...snapshot.servers.map(server => server.id)])].sort();
			this.selectServer(this.serverIds.includes(this.serverId) ? this.serverId : this.serverIds[0] ?? '');
			if (snapshot.servers.length) this.setStatus('available', '{0} servers available. They start when a matching document needs them.', [snapshot.servers.length]);
			else this.setStatus('empty', 'No enabled server is available. Find a package in Extensions or configure an executable.');
		} catch (error) {
			if (this.current(generation)) this.setStatus('loadFailed', 'Could not load language servers: {0}', [error instanceof Error ? error.message : String(error)]);
		} finally {
			if (this.current(generation)) {
				this.loading = false;
				this.changed.fire();
			}
		}
	}

	private selectServer(id: string): void {
		this.serverId = id;
		const config = this.snapshot?.configurations[id.trim()];
		const { mode, executable, ...advanced } = config ?? {};
		this.draft = {
			enabled: config ? mode === 'enabled' : !!this.snapshot?.servers.some(server => server.id === id.trim()),
			executable: executable ?? '',
			advanced: JSON.stringify(advanced, undefined, 2),
		};
		this.changed.fire();
	}

	private async mutate(action: 'save' | 'reset'): Promise<void> {
		const snapshot = this.snapshot;
		const id = this.serverId.trim();
		if (!snapshot || !id || this.ariaBusy || !this.visible) return;
		let patch: LanguageServerConfiguration | undefined;
		if (action === 'save') {
			try {
				patch = { ...parseAdvancedConfiguration(this.draft.advanced), mode: this.draft.enabled ? 'enabled' : 'disabled', executable: this.draft.executable.trim() || undefined };
			} catch {
				this.setStatus('invalidAdvanced', 'Enter valid JSON with languageIds, args, environment, initializationOptions, or settings. Language IDs and arguments are arrays of strings; environment values are strings; settings is an object.');
				this.fieldFocus.fire('advanced');
				return;
			}
		}
		const generation = this.generation;
		this.working = true;
		this.changed.fire();
		try {
			if (patch) await this.servers.configure(id, patch, snapshot.revision);
			else await this.servers.removeConfiguration(id, snapshot.revision);
		} catch (error) {
			if (this.current(generation)) {
				// Keep the draft and require a fresh revision before retrying.
				this.snapshot = undefined;
				this.setStatus('saveFailed', 'Could not save language server configuration: {0}. Refresh before saving again.', [error instanceof Error ? error.message : String(error)]);
			}
			return;
		} finally {
			this.working = false;
			if (!this.isDisposed) {
				this.changed.fire();
				if (this.reloadOnWrite) {
					this.reloadOnWrite = false;
					void this.load();
				}
			}
		}
		if (this.current(generation)) {
			await this.load();
			if (this.current(generation + 1)) this.fieldFocus.fire('server');
		}
	}

	private async findServers(): Promise<void> {
		const languageId = this.language.trim();
		if (!languageId) {
			this.setStatus('missingLanguage', 'Open a code file or enter a language ID first.');
			this.fieldFocus.fire('language');
			return;
		}
		try {
			await this.commands.executeCommand(CLOSE_EDITOR_COMMAND_ID);
			await this.commands.executeCommand(OPEN_EXTENSIONS_COMMAND_ID, { languageId, capabilityKind: 'executable' });
		} catch (error) {
			if (!this.isDisposed) this.setStatus('findFailed', 'Could not open Extensions: {0}', [error instanceof Error ? error.message : String(error)]);
		}
	}

	private current(generation: number): boolean { return !this.isDisposed && this.visible && this.generation === generation; }

	private setStatus(key: string, text: string, parameters: readonly (string | number)[] = []): void {
		this.status = this.label(key, text, parameters);
		this.changed.fire();
	}

	private label(key: string, text: string, parameters: readonly (string | number)[] = []): string {
		return this.localization.translate('ash.settings', `lsp.${key}`, text, Object.fromEntries(parameters.map((value, index) => [String(index), value])));
	}
}

function parseAdvancedConfiguration(text: string): Omit<LanguageServerConfiguration, 'mode' | 'executable'> {
	const value = validateJsonValue(JSON.parse(text || '{}'));
	const object = (value: JsonValue): value is { readonly [key: string]: JsonValue; } => value !== null && typeof value === 'object' && !Array.isArray(value);
	if (!object(value) || Object.keys(value).some(key => !['languageIds', 'args', 'environment', 'initializationOptions', 'settings'].includes(key))) throw new TypeError('configuration');
	const strings = (value: JsonValue | undefined): readonly string[] | undefined => {
		if (value === undefined) return undefined;
		if (!Array.isArray(value) || !value.every((entry): entry is string => typeof entry === 'string')) throw new TypeError('string array');
		return value;
	};
	const environment: Record<string, string> = {};
	if (value.environment !== undefined) {
		if (!object(value.environment)) throw new TypeError('environment');
		for (const [key, entry] of Object.entries(value.environment)) {
			if (typeof entry !== 'string') throw new TypeError('environment value');
			environment[key] = entry;
		}
	}
	if (value.settings !== undefined && !object(value.settings)) throw new TypeError('settings');
	return {
		...(value.languageIds === undefined ? {} : { languageIds: strings(value.languageIds) }),
		...(value.args === undefined ? {} : { args: strings(value.args) }),
		...(value.environment === undefined ? {} : { environment }),
		...(value.initializationOptions === undefined ? {} : { initializationOptions: value.initializationOptions }),
		...(value.settings === undefined ? {} : { settings: value.settings as Readonly<Record<string, JsonValue>> }),
	};
}

export class LanguageServerEnablementSettingsModel extends Disposable implements ManagementFormModel {
	readonly categoryId = 'code';
	readonly groupId = null;
	readonly itemId = 'languageServers.enabled';
	readonly keywords = ['lsp', 'language servers', 'worktrees'];
	readonly description = '';

	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private visible = false;
	private version = 0;
	private snapshot: LanguageServerEnablement | undefined;
	private catalog: LanguageServerSnapshot | undefined;
	private folderId: string | undefined;
	private catalogGeneration = 0;
	private loadingProject = false;
	private catalogMessage = '';
	private saving = false;
	private message = '';

	constructor(
		@ILanguageServerService private readonly servers: ILanguageServerService,
		@IAppServerRemoteAgentService private readonly remote: IAppServerRemoteAgentService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
	) {
		super();
		this._register(workspace.onDidChangeWorkspace(() => this.reset()));
		if (servers.onDidChangeInventory) {
			this._register(servers.onDidChangeInventory(() => {
				if (this.visible && this.snapshot && !this.saving) void this.loadCatalog(this.version);
			}));
		}
		this._register(servers.onDidChangeConfig(() => {
			if (!this.saving) { void this.refresh(); }
		}));
		this._register(remote.onDidChangeConnection(() => this.reset()));
		this._register(remote.onDidChangeConnectionState(() => this.reset()));
	}

	get title(): string {
		return localize({ bundle: 'ash.settings', key: 'lsp.enablement.title' }, 'LSP');
	}

	get help(): string {
		return localize({ bundle: 'ash.settings', key: 'lsp.enablement.help' }, 'LSP settings\nPress Tab to move between switches and Space to toggle. Enable LSPs controls all language servers in the connected App Server profile. Enable LSPs for Worktrees controls Agent worktrees while Enable LSPs is on. Choose a project to enable its language servers individually. Open a matching file to start a server. The installed list is shared across projects. Turning off a switch stops the language servers it controls. Escape closes help and returns focus.');
	}

	get fields(): readonly ManagementFormField[] {
		return [{
			id: 'enabled', kind: 'boolean', nodeId: 'languageServers.enabled',
			label: localize({ bundle: 'ash.settings', key: 'lsp.enablement.label' }, 'Enable LSPs'),
			description: localize({ bundle: 'ash.settings', key: 'lsp.enablement.description' }, 'Use language servers for code features in this App Server profile.'),
			value: this.snapshot?.enabled ?? false, enabled: !!this.snapshot && !this.saving,
			setValue: value => { void this.setEnabled(value, 'all'); },
		}, {
			id: 'worktrees-enabled', kind: 'boolean', nodeId: 'languageServers.worktreesEnabled',
			label: localize({ bundle: 'ash.settings', key: 'lsp.enablement.worktreesLabel' }, 'Enable LSPs for Worktrees'),
			description: localize({ bundle: 'ash.settings', key: 'lsp.enablement.worktreesDescription' }, 'Use language servers in Agent worktrees. Requires Enable LSPs.'),
			value: this.snapshot?.worktreesEnabled ?? false,
			enabled: this.snapshot?.enabled === true && this.snapshot.worktreesEnabled !== undefined && !this.saving,
			setValue: value => { void this.setEnabled(value, 'worktrees'); },
		}, { id: 'status', kind: 'status', text: this.message }, ...this.inventoryFields()];
	}

	private get folder() {
		const folders = this.workspace.getWorkspace().folders;
		return folders.find(folder => folder.id === this.folderId) ?? folders[0];
	}

	private get dirId(): string | undefined {
		return this.folder && languageWorkspaceDirId(this.folder.id, this.workspace.getWorkspace().folders.length);
	}

	private inventoryFields(): ManagementFormField[] {
		const folders = this.workspace.getWorkspace().folders;
		const inventory = this.catalog?.inventory;
		const current = !!inventory?.projectId && !!this.folder;
		const editable = !!this.snapshot?.enabled && current && !!inventory?.allowed && !this.saving && !this.loadingProject;
		const project = localize({ bundle: 'ash.settings', key: 'lsp.project' }, 'Current project');
		const installed = localize({ bundle: 'ash.settings', key: 'lsp.installed' }, 'Installed language servers');
		const available = localize({ bundle: 'ash.settings', key: 'lsp.availableProject' }, 'Available in this project');
		const entries = inventory?.entries ?? [];
		const routes = new Map(this.catalog?.servers.map(server => [server.id, server]));
		const candidates = entries.filter(entry => entry.enabled);
		const installedServers = entries.filter(entry => entry.source !== 'onDemand');
		const enable = localize({ bundle: 'ash.settings', key: 'lsp.projectEnabled' }, 'Enable LSPs for this project');
		const toggle = (value: boolean, serverId?: string) => {
			if (!inventory?.projectId || !editable || this.catalog?.inventory !== inventory) return;
			void this.setEnabled(value, { projectId: inventory.projectId, dirId: this.dirId, serverId });
		};
		return [
			{ id: 'folder', kind: 'group', nodeId: 'languageServers.folder', label: project, hidden: folders.length < 2 },
			{
				id: 'folder-picker', kind: 'select', parent: 'folder', label: project, value: this.folder?.id,
				options: folders.map(folder => ({ value: folder.id, label: folder.name })), enabled: !this.saving,
				setValue: id => { this.folderId = id; this.reset(); }
			},
			{ id: 'project', kind: 'group', nodeId: 'languageServers.project', label: project, hidden: !current },
			{
				id: 'project-enabled', kind: 'boolean', parent: 'project', label: enable,
				description: localize({ bundle: 'ash.settings', key: 'lsp.projectDescription' }, 'Opening a matching file in {0} starts its server or prompts to install the language plugin.', this.folder?.name ?? project),
				value: !!inventory?.projectEnabled, enabled: editable, setValue: value => toggle(value)
			},
			{
				id: 'available', kind: 'table', parent: 'project', label: available, enabled: editable && !!inventory?.projectEnabled,
				columns: [available, localize({ bundle: 'ash.settings', key: 'lsp.state' }, 'Status'), localize({ bundle: 'ash.settings', key: 'lsp.enabledColumn' }, 'Enabled')],
				rows: candidates.map(entry => {
					const state = routes.get(entry.id)?.state;
					const status = !entry.projectEnabled || !inventory?.allowed || !inventory.projectEnabled
						? localize({ bundle: 'ash.settings', key: 'lsp.off' }, 'Off')
						: entry.marketplacePackage ? localize({ bundle: 'ash.settings', key: 'lsp.pluginNotInstalled' }, 'Plugin required')
							: !routes.has(entry.id) ? localize({ bundle: 'ash.settings', key: 'lsp.inactive' }, 'Unavailable')
								: !state && entry.source === 'onDemand' ? sourceLabel(entry.source) : languageServerStateLabel(state);
					return {
						id: entry.id, cells: [
							{ kind: 'text', text: entry.id, detail: entry.languageIds.join(', ') },
							{ kind: 'text', text: status },
							{
								kind: 'toggle', label: localize({ bundle: 'ash.settings', key: 'lsp.enableInProject' }, 'Enable {0} in this project', entry.id),
								value: entry.projectEnabled, setValue: value => toggle(value, entry.id)
							},
						]
					};
				})
			},
			{ id: 'project-empty', kind: 'status', parent: 'project', text: candidates.length ? '' : localize({ bundle: 'ash.settings', key: 'lsp.noAvailable' }, 'No language servers are available in this project.') },
			{ id: 'packages', kind: 'group', nodeId: 'languageServers.installed', label: installed, hidden: !inventory },
			{
				id: 'installed', kind: 'table', parent: 'packages', label: installed, enabled: true,
				columns: [installed, localize({ bundle: 'ash.settings', key: 'lsp.source' }, 'Source')],
				rows: installedServers.map(entry => ({
					id: entry.id, cells: [
						{ kind: 'text', text: entry.id, detail: entry.languageIds.join(', ') }, { kind: 'text', text: sourceLabel(entry.source) },
					]
				}))
			},
			{ id: 'installed-empty', kind: 'status', parent: 'packages', text: installedServers.length ? '' : localize({ bundle: 'ash.settings', key: 'lsp.noInstalled' }, 'No language servers are installed.') },
			{ id: 'catalog-status', kind: 'status', text: this.catalogMessage },
		];
	}

	setVisible(visible: boolean): void {
		if (this.visible === visible) { return; }
		this.visible = visible;
		this.reset();
	}

	private reset(): void {
		this.version++;
		this.catalog = undefined;
		this.catalogMessage = '';
		this.snapshot = undefined;
		this.saving = false;
		this.message = '';
		if (this.visible) { void this.refresh(); }
	}

	private async loadCatalog(version: number): Promise<void> {
		const generation = ++this.catalogGeneration;
		const current = () => this.isCurrent(version) && this.catalogGeneration === generation;
		let message = '';
		let catalog: LanguageServerSnapshot | undefined;
		if (this.folder) {
			try {
				catalog = await this.servers.read(this.dirId, 'project');
			} catch {
				message = localize({ bundle: 'ash.settings', key: 'lsp.projectFailed' }, 'Could not check language servers for this project. Check workspace trust and the connection.');
			}
		} else {
			message = localize({ bundle: 'ash.settings', key: 'lsp.openProject' }, 'Open a project to manage its language servers.');
		}
		if (!current()) return;
		if (!catalog) {
			try { catalog = await this.servers.read(undefined, 'profile'); }
			catch { message = localize({ bundle: 'ash.settings', key: 'lsp.inventoryFailed' }, 'Could not load language servers.'); }
		}
		if (!current()) return;
		this.loadingProject = false;
		this.catalog = catalog;
		this.catalogMessage = catalog && !catalog.inventory ? localize({ bundle: 'ash.settings', key: 'lsp.inventoryUnavailable' }, 'This App Server does not provide a language server inventory.') : message;
		this.changed.fire();
	}

	private async refresh(message = ''): Promise<void> {
		if (!this.visible) { return; }
		if (this.remote.connectionState !== 'connected') {
			this.message = localize({ bundle: 'ash.settings', key: 'lsp.enablement.disconnected' }, 'Connect to App Server to edit LSP settings.');
			this.changed.fire();
			return;
		}
		const version = ++this.version;
		if (!this.snapshot) {
			this.message = localize({ bundle: 'ash.settings', key: 'lsp.enablement.loading' }, 'Loading LSP settings…');
			this.changed.fire();
		}
		try {
			const snapshot = await this.servers.readEnablement();
			if (!this.isCurrent(version)) { return; }
			this.snapshot = snapshot;
			this.message = snapshot ? message : localize({ bundle: 'ash.settings', key: 'lsp.enablement.unavailable' }, 'LSP settings are unavailable on this App Server.');
		} catch {
			if (!this.isCurrent(version)) { return; }
			this.snapshot = undefined;
			this.message = localize({ bundle: 'ash.settings', key: 'lsp.enablement.readFailed' }, 'Could not read LSP settings.');
		}
		this.saving = false;
		this.loadingProject = !!this.snapshot;
		this.changed.fire();
		if (this.snapshot) await this.loadCatalog(version);
		else { this.catalog = undefined; this.catalogMessage = ''; this.changed.fire(); }
	}

	private async setEnabled(enabled: boolean, scope: LanguageServerEnablementScope): Promise<void> {
		const snapshot = this.snapshot;
		if (!this.visible || !snapshot || this.saving) { return; }
		const inventory = this.catalog?.inventory;
		const current = typeof scope === 'object'
			? scope.serverId ? inventory?.entries.find(entry => entry.id === scope.serverId)?.projectEnabled : inventory?.projectEnabled
			: scope === 'all' ? snapshot.enabled : snapshot.enabled ? snapshot.worktreesEnabled : undefined;
		if (current === undefined || current === enabled) { return; }
		const version = ++this.version;
		this.saving = true;
		this.message = '';
		this.changed.fire();
		let message = '';
		try {
			await this.servers.setEnabled(enabled, snapshot.revision, scope);
		} catch {
			message = localize({ bundle: 'ash.settings', key: 'lsp.enablement.saveFailed' }, 'Could not save LSP settings.');
		}
		if (!this.isCurrent(version)) { return; }
		// Keep the switch disabled until it shows the authoritative value, including after a conflict.
		await this.refresh(message);
	}

	private isCurrent(version: number): boolean {
		return !this.isDisposed && this.visible && this.version === version;
	}
}

function sourceLabel(source: LanguageServerInventory['entries'][number]['source']): string {
	switch (source) {
		case 'bundled': return localize({ bundle: 'ash.settings', key: 'lsp.bundled' }, 'Built in');
		case 'managed': return localize({ bundle: 'ash.settings', key: 'lsp.managed' }, 'Downloaded');
		case 'extension': return localize({ bundle: 'ash.settings', key: 'lsp.extension' }, 'Plugin');
		case 'local': return localize({ bundle: 'ash.settings', key: 'lsp.local' }, 'Local');
		case 'onDemand': return localize({ bundle: 'ash.settings', key: 'lsp.onDemand' }, 'On demand');
	}
}
