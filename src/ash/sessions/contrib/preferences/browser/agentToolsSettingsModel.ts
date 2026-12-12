import { Emitter } from '../../../../base/common/event.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import type { AgentTool, AgentToolOperation } from '../../../../platform/agentHost/common/appServerApi.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { registerSettingsSection } from '../../../../workbench/contrib/preferences/browser/settingsTreeModels.js';
import { ISessionProviderScopeService, type ISessionProviderScope } from '../../../../workbench/contrib/sessions/providers/agentHost/browser/sessionProviderScopeService.js';
import type { ManagementFormField, ManagementFormListRow, ManagementFormModel } from '../../../../workbench/services/management/common/managementForms.js';

const states: Record<AgentTool['state'], string> = {
	bundled: localize({ bundle: 'ash.settings', key: 'agentTools.bundled' }, 'Included with Ash'),
	missing: localize({ bundle: 'ash.settings', key: 'agentTools.missing' }, 'Not installed'),
	ready: localize({ bundle: 'ash.settings', key: 'agentTools.ready' }, 'Ready'),
	disabled: localize({ bundle: 'ash.settings', key: 'agentTools.disabled' }, 'Disabled'),
	damaged: localize({ bundle: 'ash.settings', key: 'agentTools.damaged' }, 'Verification failed'),
	updateAvailable: localize({ bundle: 'ash.settings', key: 'agentTools.updateAvailable' }, 'Update required'),
	unsupported: localize({ bundle: 'ash.settings', key: 'agentTools.unsupported' }, 'Unavailable on this platform'),
};

const operations: Record<AgentToolOperation, string> = {
	check: localize({ bundle: 'ash.settings', key: 'agentTools.check' }, 'Check'),
	repair: localize({ bundle: 'ash.settings', key: 'agentTools.repair' }, 'Reinstall'),
	enable: localize({ bundle: 'ash.settings', key: 'agentTools.enable' }, 'Enable'),
	disable: localize({ bundle: 'ash.settings', key: 'agentTools.disable' }, 'Disable'),
};

function actionsFor(state: AgentTool['state']): AgentToolOperation[] {
	switch (state) {
		case 'unsupported': return [];
		case 'missing': case 'damaged': case 'updateAvailable': return ['repair'];
		case 'bundled': case 'ready': case 'disabled': return ['check', state === 'disabled' ? 'enable' : 'disable', 'repair'];
	}
}

function nameOf(tool: AgentTool): string { return tool.runtime === 'node' ? 'Node.js' : 'Python'; }

export class AgentToolsSettingsModel extends Disposable implements ManagementFormModel {
	readonly categoryId = 'agent-tools';
	readonly groupId = null;
	readonly title = localize({ bundle: 'ash.settings', key: 'agentTools.title' }, 'Agent tools');
	readonly description = localize({ bundle: 'ash.settings', key: 'agentTools.description' }, 'Ash desktop includes tools for documents, spreadsheets, presentations, PDFs and data analysis. Project scripts keep using the project toolchain.');
	readonly showDescription = true;
	readonly help = localize({ bundle: 'ash.settings', key: 'agentTools.help' }, 'Ash prepares bundled tools locally on first use. Reinstall downloads a verified copy on the selected host. Disabling a tool keeps its files.');
	readonly keywords = ['Node.js', 'Python', 'ash:node', 'ash:python', 'ash:office', 'PDF', 'Excel', 'Word', 'PowerPoint', 'pandas'];
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly connection = this._register(new MutableDisposable());
	private scope: ISessionProviderScope | undefined;
	private revision = 0;
	private visible = false;
	private tools: readonly AgentTool[] = [];
	private busy = false;
	private message = '';
	private error = false;

	constructor(
		@ISessionProviderScopeService private readonly scopes: ISessionProviderScopeService,
		@IDialogService private readonly dialogs: IDialogService,
	) {
		super();
		this._register(scopes.onDidChange(() => this.bind()));
		this._register(scopes.onDidChangeScopes(() => this.bind()));
	}

	setVisible(visible: boolean): void {
		if (this.visible === visible) return;
		this.visible = visible;
		this.bind();
	}

	private bind(): void {
		let scope: ISessionProviderScope | undefined;
		if (this.visible) {
			try { scope = this.scopes.getScope(); scope.assertCurrent(); } catch { scope = undefined; }
		}
		if (scope === this.scope) return;
		this.scope = scope;
		this.connection.clear();
		this.reset();
		if (!scope) return;
		const api = scope.services.host.appServer;
		const listener = api.onConnectionState(state => {
			if (scope !== this.scope) return;
			this.reset();
			if (state === 'ready') void this.load();
		});
		this.connection.value = toDisposable(() => listener.dispose());
		if (!this.busy) void this.load();
	}

	private reset(): void {
		this.revision++;
		this.tools = [];
		this.busy = this.error = false;
		this.message = '';
		this.changed.fire();
	}

	get ariaBusy(): boolean { return this.busy; }

	get fields(): readonly ManagementFormField[] {
		const available = !!this.scope?.services.host.appServer.agentTools;
		return [
			{ kind: 'action', id: 'refresh', presentation: 'heading', label: localize({ bundle: 'ash.settings', key: 'agentTools.refresh' }, 'Refresh'), enabled: available && !this.busy, run: () => this.load() },
			{ kind: 'list', id: 'runtimes', label: this.title, projectRows: true, showTitle: false, actionsEnabled: !this.busy, rows: this.tools.map(tool => this.row(tool)) },
			{ kind: 'status', id: 'status', text: this.busy && this.scope ? localize({ bundle: 'ash.settings', key: 'agentTools.working' }, 'Working on {0}…', this.scope.providerId) : available ? this.message : localize({ bundle: 'ash.settings', key: 'agentTools.unavailable' }, 'Connect to an Ash host to manage tools.'), error: this.error },
		];
	}

	private row(tool: AgentTool): ManagementFormListRow {
		const name = nameOf(tool);
		const details = [states[tool.state], tool.runtime === 'node'
			? localize({ bundle: 'ash.settings', key: 'agentTools.node' }, 'JavaScript and Office to PDF conversion')
			: localize({ bundle: 'ash.settings', key: 'agentTools.python' }, 'Office files, PDFs and data analysis')];
		if (tool.installedVersion) details.push(localize({ bundle: 'ash.settings', key: 'agentTools.installed' }, '{0} installed · {1} MiB', tool.installedVersion, Math.ceil(tool.installedBytes / 1048576)));
		if (!tool.installedVersion && (tool.state === 'bundled' || tool.state === 'disabled')) details.push(tool.version);
		else if (tool.version && tool.version !== tool.installedVersion) details.push(localize({ bundle: 'ash.settings', key: 'agentTools.download' }, '{0} · {1} MiB download', tool.version, Math.ceil(tool.downloadBytes / 1048576)));
		return {
			id: tool.runtime, nodeId: 'sessions.agentTools.' + tool.runtime, label: name, description: details.join(' · '),
			actions: actionsFor(tool.state).map(operation => ({
				label: operations[operation], ariaLabel: localize({ bundle: 'ash.settings', key: 'agentTools.action' }, '{0} {1}', operations[operation], name),
				run: () => this.load({ tool, operation }),
			})),
		};
	}

	private async load(change?: { tool: AgentTool; operation: AgentToolOperation; }): Promise<void> {
		const scope = this.scope;
		const api = scope?.services.host.appServer;
		if (!scope || !api?.agentTools || this.busy || (change && !this.tools.includes(change.tool))) return;
		const generation = api.connectionGeneration;
		const revision = ++this.revision;
		const current = () => !this.isDisposed && revision === this.revision && generation === api.connectionGeneration;
		this.busy = true;
		this.error = false;
		this.message = '';
		this.changed.fire();
		try {
			if (change?.operation === 'repair') {
				const { tool, operation } = change;
				const detail = localize({ bundle: 'ash.settings', key: 'agentTools.source' }, 'Ash will download and verify version {0} and its libraries ({1} MiB).\n\n{2}', tool.version, Math.ceil(tool.downloadBytes / 1048576), tool.sources.join('\n'));
				const answer = await this.dialogs.confirm({
					message: localize({ bundle: 'ash.settings', key: 'agentTools.confirm' }, '{0} {1} on {2}?', operations[operation], nameOf(tool), scope.providerId),
					detail, primaryButton: operations[operation],
				});
				if (!answer.confirmed || !current()) return;
			}
			scope.assertCurrent();
			const tools = change ? await api.agentTools.update(change.tool.runtime, change.operation) : await api.agentTools.list();
			if (!current()) return;
			this.tools = tools;
			if (change?.operation === 'check' && tools.some(t => t.runtime === change.tool.runtime && (t.state === 'bundled' || t.state === 'ready' || t.state === 'disabled'))) {
				this.message = localize({ bundle: 'ash.settings', key: 'agentTools.verified' }, '{0} passed the integrity check.', nameOf(change.tool));
				return;
			}
		} catch (error) {
			if (!current()) return;
			this.error = true;
			this.message = localize({ bundle: 'ash.settings', key: 'agentTools.failed' }, 'Could not manage tools on {0}. {1}', scope.providerId, String(error));
		} finally {
			if (current()) {
				this.busy = false;
				this.changed.fire();
			}
		}
	}
}

registerSettingsSection({
	id: 'agent-tools', categoryId: 'environment', host: 'sessions', model: new SyncDescriptor(AgentToolsSettingsModel),
	accessibleViewProviderId: AccessibleViewProviderId.SessionsSettings,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.SessionsSettings,
});
