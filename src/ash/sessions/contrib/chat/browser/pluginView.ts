import { addDisposableListener, h, svg } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Badge } from '../../../../base/browser/ui/countBadge/countBadge.js';
import { appendIcon, getRegisteredIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { constObservable } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IExtensionManagementService } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { IMcpServerStatusService } from '../../../../platform/mcp/common/mcpServerStatusService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { describeMcpServerState, getMarketplaceMcpServerId } from '../../../../workbench/contrib/extensions/browser/extensionsActions.js';
import { AbstractCustomView, ICustomViewService } from '../../../../workbench/contrib/sessions/browser/customView.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { writeNewChatDraftState } from '../../../../workbench/contrib/sessions/common/newChatDraftState.js';
import { SessionsSearchBox } from '../../../../workbench/contrib/sessions/browser/ui/sessionsSearchBox.js';
import { SHOW_ASH_CHAT_COMMAND } from '../../../../workbench/services/sessions/common/chatWorkspace.js';
import type { PluginSection, Task, PluginViewSpec } from './pluginViewModel.js';
import './media/pluginView.css';

export class PluginView extends AbstractCustomView {
	readonly title;
	private first?: HTMLElement;
	private field?: SessionsSearchBox;
	private readonly query = this._register(new DisposableStore());
	private updateColumns?: (width: number) => void;
	private statusRevision = 0;

	constructor(
		private readonly spec: PluginViewSpec,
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
		this.title = constObservable(spec.owner.title);
	}

	render(container: HTMLElement, catalogToolbar?: HTMLElement): void {
		if (catalogToolbar && this.spec.badge) this._register(new Badge(catalogToolbar, this.spec.badge, { presentation: 'outlined' }));
		const doc = container.ownerDocument;
		const body = h(doc, 'div', { className: 'ash-plugin-view' });
		container.append(body);
		for (const section of this.spec.sections) {
			switch (section.type) {
				case 'heading':
					body.append(h(doc, 'h2', section.text));
					break;
				case 'text':
					body.append(h(doc, 'p', section.text));
					break;
				case 'button': {
					const start = this._register(new Button(body, {
						...defaultButtonStyles, label: section.label ?? localize('pluginView.start', 'Start chat'), presentation: 'primary',
						onClick: () => void this.createDraft(body),
					}));
					appendIcon(Lxicon.arrowRight, start.element);
					break;
				}
				case 'taskGrid':
					if (section.tasks.length) this.renderTasks(body, section.tasks);
					break;
				case 'plugins':
					this.renderPlugins(body, section);
					break;
			}
		}
		this.first = body.querySelector<HTMLElement>('.ash-button') ?? undefined;
	}

	private renderTasks(body: HTMLElement, tasks: readonly Task[]): void {
		const doc = body.ownerDocument;
		const grid = h(doc, 'div', { className: 'plugin-view-tasks', attributes: { role: 'group', 'aria-label': localize('pluginView.tasks', 'Tasks') } });
		const nav = h(doc, 'div', { className: 'plugin-view-pages' });
		const input = h(doc, 'div', { className: 'plugin-view-query' });
		body.append(grid, nav, input);
		const buttons = tasks.map(task => {
			const button = this._register(new Button(grid, {
				...defaultButtonStyles, presentation: 'secondary', label: task.label, title: task.hint,
				onClick: () => {
					this.clearQuery(input);
					if (task.query) this.showQuery(body, input, task, button);
					else void this.createDraft(body, task);
				},
			}));
			button.element.setAttribute('aria-description', task.hint);
			const art = h(doc, 'span', { className: 'plugin-view-drawing', attributes: { 'aria-hidden': 'true' } });
			if (task.drawing) {
				art.append(svg(doc, 'svg', { attributes: { viewBox: '0 0 96 80', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' } },
					svg(doc, 'path', { attributes: { d: task.drawing } })));
			} else appendIcon(getRegisteredIcon(this.spec.icon, doc) ?? Lxicon.extensionsLarge, art);
			button.element.prepend(art);
			return button;
		});
		let first = 0;
		let count = 4;
		const label = h(doc, 'span', { attributes: { role: 'status' } });
		const update = () => {
			nav.hidden = buttons.length <= count;
			grid.style.setProperty('--plugin-task-columns', String(Math.min(count, buttons.length)));
			buttons.forEach((button, i) => { button.element.hidden = i < first || i >= first + count; });
			label.textContent = localize('pluginView.page', '{0} / {1}', 1 + Math.floor(first / count), Math.ceil(buttons.length / count));
		};
		const change = (delta: number) => {
			this.clearQuery(input);
			const pages = Math.ceil(buttons.length / count);
			first = ((first / count + delta + pages) % pages) * count;
			update();
		};
		this._register(new Button(nav, {
			...defaultButtonStyles, icon: Lxicon.chevronLeftLarge, iconOnly: true, presentation: 'quiet',
			label: localize('pluginView.previous', 'Previous tasks'), onClick: () => change(-1)
		}));
		nav.append(label);
		this._register(new Button(nav, {
			...defaultButtonStyles, icon: Lxicon.chevronRightLarge, iconOnly: true, presentation: 'quiet',
			label: localize('pluginView.next', 'Next tasks'), onClick: () => change(1)
		}));
		this.updateColumns = width => {
			const next = Math.min(4, Math.max(1, Math.floor(width / 142)));
			if (next === count) return;
			const focused = buttons.findIndex(b => b.element === doc.activeElement);
			count = next;
			first = Math.floor((focused < 0 ? first : focused) / count) * count;
			update();
		};
		update();
	}

	private clearQuery(input: HTMLElement): void {
		this.field = undefined;
		this.query.clear();
		input.replaceChildren();
	}

	private showQuery(body: HTMLElement, container: HTMLElement, task: Task, trigger: Button): void {
		const doc = body.ownerDocument;
		const field = h(doc, 'div');
		container.append(field, h(doc, 'p', task.hint));
		const query = this.field = this.query.add(new SessionsSearchBox(field, task.query!));
		query.inputElement.maxLength = 300;
		const canSubmit = () => !!query.value.trim() && !/(^|\s)\$[a-z0-9]/u.test(query.value);
		const submit = () => { if (canSubmit()) void this.createDraft(body, task, query.value.trim()); };
		const confirm = this.query.add(new Button(field, {
			...defaultButtonStyles, presentation: 'secondary', label: localize('pluginView.draft', 'Create draft'), onClick: submit, enabled: false,
		}));
		const close = () => { this.clearQuery(container); trigger.element.focus(); };
		this.query.add(new Button(field, {
			...defaultButtonStyles, presentation: 'quiet', iconOnly: true, icon: Lxicon.closeLarge,
			label: localize('pluginView.close', 'Close'), onClick: close
		}));
		this.query.add(query.onDidChange(() => { confirm.enabled = canSubmit(); }));
		this.query.add(addDisposableListener(field, 'keydown', event => {
			if (event.isComposing) return;
			if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
			else if (event.key === 'Enter' && event.target === query.inputElement) { event.preventDefault(); submit(); }
		}));
		query.focus();
	}

	private async createDraft(body: HTMLElement, task?: Task, query?: string): Promise<void> {
		const opening = this.views.activeCustomViewOpen.get();
		const current = () => !this.isDisposed && opening?.descriptor.id === this.spec.id && opening === this.views.activeCustomViewOpen.get();
		if (!current() || body.hasAttribute('aria-busy')) return;
		body.setAttribute('aria-busy', 'true');
		try {
			const lines = ['$' + this.spec.skill.id.name, '', task?.prompt ?? ''];
			if (query) lines.push(JSON.stringify(query));
			for (const { label, extensions } of task?.picks ?? []) {
				const [resource] = await this.dialogs.showOpenDialog({
					title: label, availableFileSystems: ['file'], canSelectMany: false, canSelectFiles: !!extensions, canSelectFolders: !extensions,
					filters: extensions && [{ name: label, extensions }],
				}) ?? [];
				if (!resource || resource.scheme !== 'file' || !current()) return;
				lines.push(label + ' ' + JSON.stringify(resource.fsPath));
			}
			this.sessions.openChatDraft(undefined, id => writeNewChatDraftState(this.storage, { text: lines.join('\n'), contexts: [] }, `ash-chat:untitled:${id}`));
			await this.commands.executeCommand(SHOW_ASH_CHAT_COMMAND);
		} catch (error) {
			if (!this.isDisposed) this.notifications.error(String(error));
		} finally {
			body.removeAttribute('aria-busy');
		}
	}

	private renderPlugins(body: HTMLElement, { services, related }: PluginSection): void {
		const doc = body.ownerDocument;
		const { owner } = this.spec;
		const heading = h(doc, 'div', { className: 'plugin-view-section' }, h(doc, 'h2', localize('pluginView.plugins', 'Plugins')));
		const list = h(doc, 'div', { className: 'plugin-view-plugins' });
		body.append(heading, list);
		const manage = (collection: 'yours' | 'discover', query: string) => {
			void this.commands.executeCommand('sessions.open.customize', { category: 'plugins', collection, query }).catch(error => this.notifications.error(String(error)));
		};
		const row = (name: string, detail: string, icon: string, open: () => void) => {
			const button = this._register(new Button(list, { ...defaultButtonStyles, label: name, ariaLabel: name, presentation: 'secondary', onClick: open }));
			const mark = h(doc, 'span', { className: 'plugin-view-mark' });
			appendIcon(getRegisteredIcon(icon, doc) ?? Lxicon.extensionsLarge, mark);
			button.element.prepend(mark);
			button.element.append(h(doc, 'span', { className: 'plugin-view-detail' }, detail));
			const status = h(doc, 'span', { className: 'plugin-view-status' });
			button.element.append(status);
			return status;
		};
		row(owner.title, owner.id + ' · ' + owner.version, this.spec.icon, () => manage('yours', owner.title)).textContent = localize('pluginView.on', 'Enabled');
		let installed = new Set<string>();
		const rows = related.map(item => row(item.name, item.description, 'extensions', () => manage(installed.has(item.id) ? 'yours' : 'discover', item.name)));
		const sources = services.map(service => {
			const info = h(doc, 'span');
			body.append(h(doc, 'div', { className: 'plugin-view-service' }, h(doc, 'span', service.label), info));
			return { info, id: owner.local ? `plugin:${owner.id}:mcp:${service.id}` : getMarketplaceMcpServerId(owner.id, service.id) };
		});
		const refresh = async () => {
			const revision = ++this.statusRevision;
			const [packages, status] = await Promise.allSettled([
				related.length ? this.extensions.listInstalled() : [],
				sources.length && this.runtime.isAvailable ? this.runtime.read() : undefined,
			]);
			if (this.isDisposed || revision !== this.statusRevision) return;
			installed = new Set(packages.status === 'fulfilled' ? packages.value.filter(p => p.state === 'installed').map(p => p.package.id) : []);
			rows.forEach((row, i) => row.textContent = installed.has(related[i].id) ? localize('pluginView.installed', 'Installed') : localize('pluginView.browse', 'Discover'));
			for (const { info, id } of sources) {
				const server = status.status === 'fulfilled' && status.value?.servers.find(s => s.id === id);
				info.textContent = server ? describeMcpServerState(server.state) : localize('pluginView.noStatus', 'No status reported');
			}
		};
		if (related.length || sources.length) {
			this._register(new Button(heading, {
				...defaultButtonStyles, presentation: 'quiet', icon: Lxicon.refresh,
				label: localize('pluginView.refresh', 'Refresh status'), iconOnly: true, onClick: () => void refresh()
			}));
			this._register(this.extensions.onDidChangeInstalled(() => void refresh()));
			void refresh();
		}
	}

	layout(width: number): void { this.updateColumns?.(width); }
	override focus(): void { (this.field ?? this.first)?.focus(); }
}
