import type { WorkbenchEvent, WorkbenchPick, WorkbenchRequest } from '../../../../../../sdk/browser/agentWorkbench.js';
import { getWindow } from '../../../../base/browser/dom.js';
import { constObservable } from '../../../../base/common/observable.js';
import { isRecord } from '../../../../base/common/types.js';
import { getNLSLanguage } from '../../../../nls.js';
import type { SkillDescriptor } from '../../../../platform/agentHost/common/appServerApi.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IExtensionManagementService } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { IExtensionApi } from '../../../../platform/extensions/common/extensionApi.js';
import { IMcpServerStatusService } from '../../../../platform/mcp/common/mcpServerStatusService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { describeMcpServerState } from '../../../../workbench/contrib/extensions/browser/extensionsActions.js';
import { AbstractCustomView, ICustomViewService } from '../../../../workbench/contrib/sessions/browser/customView.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { writeNewChatDraftState } from '../../../../workbench/contrib/sessions/common/newChatDraftState.js';
import { IWebviewService, type IWebviewElement } from '../../../../workbench/contrib/webview/browser/webview.js';
import { SHOW_ASH_CHAT_COMMAND } from '../../../common/chatWorkspace.js';

export interface WorkbenchSpec {
	readonly id: string;
	readonly extensionId: string;
	readonly generation: number;
	readonly title: string;
	readonly version: string;
	readonly icon: string;
	readonly script: string;
	readonly style: string;
	readonly skill: SkillDescriptor;
	readonly servers: readonly string[];
	readonly related: readonly string[];
}

function plain(value: unknown, max: number): value is string {
	return typeof value === 'string' && value.length <= max && !/[\p{Cc}\p{Cf}]|\$\(/u.test(value);
}

function isPick(pick: unknown): pick is WorkbenchPick {
	return isRecord(pick) && plain(pick.label, 48) && !!pick.label.trim() && !pick.label.includes('$') && (pick.kind === 'folder'
		|| (pick.kind === 'file' && Array.isArray(pick.extensions) && pick.extensions.length > 0 && pick.extensions.length <= 8
			&& pick.extensions.every(ext => typeof ext === 'string' && /^[a-z0-9]{1,12}$/.test(ext))));
}

/** The page can request a draft, never send a message or select a different skill. */
export function isWorkbenchRequest(value: unknown, spec: Pick<WorkbenchSpec, 'extensionId' | 'related'>): value is WorkbenchRequest {
	if (!isRecord(value)) return false;
	switch (value.type) {
		case 'refresh': return true;
		case 'manage': return typeof value.id === 'string' && (value.id === spec.extensionId || spec.related.includes(value.id))
			&& plain(value.name, 48) && !!value.name.trim();
		case 'draft': {
			const { prompt, picks, query } = value;
			return plain(prompt, 500) && !/(^|\s)\$[a-z0-9]/u.test(prompt)
				&& (query === undefined || (plain(query, 300) && !!query.trim() && !picks && !/(^|\s)\$[a-z0-9]/u.test(query)))
				&& (picks === undefined || (Array.isArray(picks) && picks.length <= 2 && picks.every(isPick)));
		}
		default: return false;
	}
}

function appearance(container: HTMLElement): WorkbenchEvent {
	const style = getWindow(container).getComputedStyle(container);
	const token = (key: string) => style.getPropertyValue('--ash-' + key).trim();
	const window = container.closest('.ash-sessions-window');
	return {
		type: 'theme', highContrast: !!container.closest('.hc-black, .hc-light'),
		tokens: {
			font: style.fontFamily, titleFont: window?.getAttribute('data-page-title-font') === 'ash-serif' ? '"Ash Serif", "Ash Serif SC", serif' : style.fontFamily,
			foreground: token('sessions-page-foreground') || token('foreground'), background: token('sessions-conversation-background') || token('editor-background'),
			muted: token('description-foreground'), border: token('contrastBorder') || token('widget-border'), contrast: token('contrastBorder') || token('foreground'),
			focus: token('focusBorder'), hover: token('toolbar-hoverBackground'), secondary: token('button-secondaryBackground'),
			blue: token('charts-blue'), green: token('charts-green'), purple: token('charts-purple'), orange: token('charts-orange'),
			title: token('fontSize-catalogTitle'), heading: token('fontSize-heading1'), body: token('fontSize-body1'), label: token('fontSize-label1'),
			radius: token('cornerRadius-large'), gutter: token('sessions-catalog-gutter'),
		},
	};
}

export class PluginWorkbenchPage extends AbstractCustomView {
	readonly title;
	private view?: IWebviewElement;
	private focusRequested = false;
	private busy = false;
	private revision = 0;
	private installed = new Set<string>();

	constructor(
		private readonly spec: WorkbenchSpec,
		@IExtensionApi private readonly catalog: IExtensionApi,
		@IWebviewService private readonly webviews: IWebviewService,
		@IThemeService private readonly theme: IThemeService,
		@IFileDialogService private readonly dialogs: IFileDialogService,
		@ISessionsService private readonly sessions: ISessionsService,
		@IStorageService private readonly storage: IStorageService,
		@ICommandService private readonly commands: ICommandService,
		@ICustomViewService private readonly views: ICustomViewService,
		@INotificationService private readonly notifications: INotificationService,
		@IMcpServerStatusService private readonly runtime: IMcpServerStatusService,
		@IExtensionManagementService private readonly extensions: IExtensionManagementService,
	) {
		super();
		this.title = constObservable(spec.title);
	}

	render(container: HTMLElement): void {
		void this.mount(container).catch(error => { if (!this.isDisposed) this.notifications.error(String(error)); });
	}

	private async mount(container: HTMLElement): Promise<void> {
		const { extensionId, generation, style, script, title, version } = this.spec;
		const read = async (path: string) => new TextDecoder().decode(await this.catalog.resources.readExtensionResourceBytes({ extensionId, generation, path }));
		const [css, js] = await Promise.all([read(style), read(script)]);
		if (this.isDisposed) return;
		const view = this.view = this._register(this.webviews.createWebviewElement({
			title, options: {}, contentOptions: { allowScripts: true, localResourceRoots: [] },
		}));
		this._register(view.onMessage(({ message }) => {
			if (this.views.activeCustomView.get()?.id !== this.spec.id || !isWorkbenchRequest(message, this.spec)) return;
			void this.handle(message).catch(error => { if (!this.isDisposed) this.notifications.error(String(error)); });
		}));
		view.setHtml(`<style>${css.replace(/<\/style/gi, '<\\/style')}</style><script>${js.replace(/<\/script/gi, '<\\/script')}</script>`);
		view.mountTo(container, getWindow(container));
		const update = () => this.send(appearance(container));
		this._register(this.theme.onDidColorThemeChange(update));
		this._register(this.extensions.onDidChangeInstalled(() => void this.refresh()));
		update();
		this.send({ type: 'initialize', language: getNLSLanguage(), id: extensionId, title, version });
		if (this.focusRequested) this.focus();
		await this.refresh();
	}

	private send(event: WorkbenchEvent): void { void this.view?.postMessage(event); }

	private async refresh(): Promise<void> {
		const revision = ++this.revision;
		const [plugins, status] = await Promise.allSettled([
			this.spec.related.length ? this.extensions.listInstalled() : [],
			this.runtime.isAvailable && this.spec.servers.length ? this.runtime.read() : undefined,
		]);
		if (this.isDisposed || this.revision !== revision) return;
		this.installed = new Set(plugins.status === 'fulfilled' ? plugins.value.filter(p => p.state === 'installed').map(p => p.package.id) : []);
		const servers: Record<string, string> = {};
		for (const name of this.spec.servers) {
			const server = status.status === 'fulfilled' && status.value?.servers.find(item => item.id === `builtin:${this.spec.extensionId}:mcp:${name}`);
			if (server) servers[name] = describeMcpServerState(server.state);
		}
		this.send({ type: 'status', servers, installed: this.spec.related.filter(id => this.installed.has(id)) });
	}

	private async handle(request: WorkbenchRequest): Promise<void> {
		if (request.type === 'refresh') return this.refresh();
		if (request.type === 'manage') {
			const own = request.id === this.spec.extensionId;
			await this.commands.executeCommand('sessions.open.customize', {
				category: 'plugins', collection: own || this.installed.has(request.id) ? 'yours' : 'discover',
				query: own ? this.spec.title : request.name,
			});
			return;
		}
		if (this.busy || this.isDisposed) return;
		this.busy = true;
		const opening = this.views.activeCustomViewOpen.get();
		try {
			const lines = ['$' + this.spec.skill.id.name, '', request.prompt];
			if (request.query) lines.push(JSON.stringify(request.query));
			for (const pick of request.picks ?? []) {
				const [resource] = await this.dialogs.showOpenDialog({
					title: pick.label, availableFileSystems: ['file'], canSelectMany: false, canSelectFiles: pick.kind === 'file', canSelectFolders: pick.kind === 'folder',
					filters: pick.kind === 'file' ? [{ name: pick.label, extensions: pick.extensions }] : undefined,
				}) ?? [];
				if (!resource || resource.scheme !== 'file' || this.isDisposed || this.views.activeCustomViewOpen.get() !== opening) return;
				lines.push(pick.label + ' ' + JSON.stringify(resource.fsPath));
			}
			this.sessions.openChatDraft(undefined, id => writeNewChatDraftState(this.storage, { text: lines.join('\n'), contexts: [] }, `ash-chat:untitled:${id}`));
			await this.commands.executeCommand(SHOW_ASH_CHAT_COMMAND);
		} finally {
			this.busy = false;
		}
	}

	layout(): void { /* The Webview fills its host and owns responsive layout. */ }
	override focus(): void {
		this.focusRequested = true;
		this.view?.focus();
		this.send({ type: 'focus' });
	}
}
