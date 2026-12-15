import { addDisposableListener, h, svg } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { appendIcon, getRegisteredIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { constObservable } from '../../../../base/common/observable.js';
import { isRecord } from '../../../../base/common/types.js';
import { getNLSLanguage, localize } from '../../../../nls.js';
import type { SkillDescriptor } from '../../../../platform/agentHost/common/appServerApi.js';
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
import { SessionsSearchBox } from '../../../browser/ui/sessionsSearchBox.js';
import { SHOW_ASH_CHAT_COMMAND } from '../../../common/chatWorkspace.js';
import './media/pluginWorkbench.css';

export interface WorkbenchOwner {
	readonly id: string;
	readonly title: string;
	readonly version: string;
	readonly digest: string;
	readonly local: boolean;
	readonly servers: readonly string[];
}

function text(value: unknown, max: number): string {
	if (typeof value !== 'string' || !value.trim() || value.length > max || /[\p{Cc}\p{Cf}]|\$\(/u.test(value)) throw new TypeError('Invalid workbench text');
	return value.trim();
}

function localized(value: unknown, max: number): string {
	if (!isRecord(value)) return text(value, max);
	const fallback = text(value.en, max);
	const language = getNLSLanguage().toLowerCase();
	const key = Object.keys(value).find(k => k.toLowerCase() === language);
	return key ? text(value[key], max) : fallback;
}

function records(items: unknown, max: number): Record<string, unknown>[] {
	if (!Array.isArray(items) || items.length > max || !items.every(isRecord)) throw new TypeError('Invalid workbench list');
	return items;
}

/** Only data is accepted. File names, commands, URLs, markup and scripts have no execution surface. */
export function parseWorkbench(content: string, id: string, owner: WorkbenchOwner, skill: SkillDescriptor) {
	if (content.length > 32768) throw new RangeError('Workbench is too large');
	const value: unknown = JSON.parse(content);
	if (!isRecord(value) || value.version !== 1) throw new TypeError('Unsupported workbench');
	text(owner.title, 48);
	const tasks = records(value.tasks, 12).map(task => {
		const prompt = localized(task.prompt, 500);
		if (/(^|\s)\$[a-z0-9]/u.test(prompt)) throw new TypeError('Unexpected skill selector');
		const drawing = task.drawing === undefined ? undefined : text(task.drawing, 1200);
		if (drawing && !/^M[0-9MmLlHhVvCcSsQqTtAaZz., +\-]+$/.test(drawing)) throw new TypeError('Invalid illustration');
		const picks = records(task.picks ?? [], 2).map(pick => {
			const label = localized(pick.label, 48);
			if (pick.kind === 'folder') return { label, extensions: undefined };
			const extensions = pick.extensions;
			if (pick.kind !== 'file' || !Array.isArray(extensions) || !extensions.length || extensions.length > 8
				|| !extensions.every((ext): ext is string => typeof ext === 'string' && /^[a-z0-9]{1,12}$/.test(ext))) throw new TypeError('Invalid file picker');
			return { label, extensions };
		});
		const query = task.query === undefined ? undefined : localized(task.query, 80);
		if (query && picks.length) throw new TypeError('Choose one type of input');
		return { label: localized(task.label, 42), prompt, drawing, picks, query, hint: localized(task.hint, 170) };
	});
	const services = records(value.services ?? [], 8).map(service => ({
		id: text(service.id, 64), label: localized(service.label, 48),
	}));
	const related = records(value.related ?? [], 6).map(item => {
		const packageId = text(item.id, 128);
		if (!/^[a-z0-9-]+\.[a-z0-9.-]+@[a-z0-9.-]+$/.test(packageId)) throw new TypeError('Expected a registry package ID');
		return { id: packageId, name: text(item.name, 48), description: localized(item.description, 140) };
	});
	return {
		id, owner, skill, tasks, services, related, icon: text(value.icon, 48),
		headline: localized(value.headline, 80), description: localized(value.description, 240),
		badge: value.badge === undefined ? undefined : localized(value.badge, 16),
	};
}

export type WorkbenchSpec = ReturnType<typeof parseWorkbench>;
type Task = WorkbenchSpec['tasks'][number];

export class PluginWorkbenchPage extends AbstractCustomView {
	readonly title;
	override readonly description;
	private start?: Button;
	private field?: SessionsSearchBox;
	private readonly query = this._register(new DisposableStore());
	private updateColumns?: (width: number) => void;
	private statusRevision = 0;

	constructor(
		private readonly spec: WorkbenchSpec,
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
		this.description = constObservable(spec.badge);
	}

	render(container: HTMLElement): void {
		const doc = container.ownerDocument;
		const body = h(doc, 'div', { className: 'ash-plugin-workbench' });
		container.append(body);
		const hero = h(doc, 'div', { className: 'workbench-intro' },
			h(doc, 'h2', { className: 'ash-sessions-page-title' }, this.spec.headline), h(doc, 'p', this.spec.description));
		body.append(hero);
		this.start = this._register(new Button(hero, {
			...defaultButtonStyles, label: localize('pluginWorkbench.start', 'Start chat'), presentation: 'primary',
			onClick: () => void this.createDraft(body),
		}));
		appendIcon(Lxicon.arrowRight, this.start.element);
		if (this.spec.tasks.length) this.renderTasks(body);
		this.renderPlugins(body);
	}

	private renderTasks(body: HTMLElement): void {
		const doc = body.ownerDocument;
		const grid = h(doc, 'div', { className: 'workbench-tasks', attributes: { role: 'group', 'aria-label': localize('pluginWorkbench.tasks', 'Tasks') } });
		const nav = h(doc, 'div', { className: 'workbench-pages' });
		const input = h(doc, 'div', { className: 'workbench-query' });
		body.append(grid, nav, input);
		const buttons = this.spec.tasks.map(task => {
			const button = this._register(new Button(grid, {
				...defaultButtonStyles, presentation: 'secondary', label: task.label, title: task.hint,
				onClick: () => {
					this.clearQuery(input);
					if (task.query) this.showQuery(body, input, task, button);
					else void this.createDraft(body, task);
				},
			}));
			button.element.setAttribute('aria-description', task.hint);
			const art = h(doc, 'span', { className: 'workbench-drawing', attributes: { 'aria-hidden': 'true' } });
			if (task.drawing) {
				art.append(svg(doc, 'svg', { attributes: { viewBox: '0 0 96 80', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' } },
					svg(doc, 'path', { attributes: { d: task.drawing } })));
			} else appendIcon(getRegisteredIcon(this.spec.icon, doc) ?? Lxicon.extensions, art);
			button.element.prepend(art);
			return button;
		});
		let first = 0;
		let count = 4;
		const label = h(doc, 'span', { attributes: { role: 'status' } });
		const update = () => {
			nav.hidden = buttons.length <= count;
			grid.style.setProperty('--workbench-columns', String(Math.min(count, buttons.length)));
			buttons.forEach((button, i) => { button.element.hidden = i < first || i >= first + count; });
			label.textContent = localize('pluginWorkbench.page', '{0} / {1}', 1 + Math.floor(first / count), Math.ceil(buttons.length / count));
		};
		const change = (delta: number) => {
			this.clearQuery(input);
			const pages = Math.ceil(buttons.length / count);
			first = ((first / count + delta + pages) % pages) * count;
			update();
		};
		this._register(new Button(nav, {
			...defaultButtonStyles, icon: Lxicon.chevronLeft, iconOnly: true, presentation: 'quiet',
			label: localize('pluginWorkbench.previous', 'Previous tasks'), onClick: () => change(-1)
		}));
		nav.append(label);
		this._register(new Button(nav, {
			...defaultButtonStyles, icon: Lxicon.chevronRight, iconOnly: true, presentation: 'quiet',
			label: localize('pluginWorkbench.next', 'Next tasks'), onClick: () => change(1)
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
		const submit = () => { if (query.value.trim()) void this.createDraft(body, task, query.value.trim()); };
		const confirm = this.query.add(new Button(field, {
			...defaultButtonStyles, presentation: 'secondary', label: localize('pluginWorkbench.draft', 'Create draft'), onClick: submit, enabled: false,
		}));
		const close = () => { this.clearQuery(container); trigger.element.focus(); };
		this.query.add(new Button(field, {
			...defaultButtonStyles, presentation: 'quiet', iconOnly: true, icon: Lxicon.close,
			label: localize('pluginWorkbench.close', 'Close'), onClick: close
		}));
		this.query.add(query.onDidChange(value => { confirm.enabled = !!value.trim(); }));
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

	private renderPlugins(body: HTMLElement): void {
		const doc = body.ownerDocument;
		const { owner, related, services } = this.spec;
		const heading = h(doc, 'div', { className: 'workbench-section' }, h(doc, 'h2', localize('pluginWorkbench.plugins', 'Plugins')));
		const list = h(doc, 'div', { className: 'workbench-plugins' });
		body.append(heading, list);
		const manage = (collection: 'yours' | 'discover', query: string) => {
			void this.commands.executeCommand('sessions.open.customize', { category: 'plugins', collection, query }).catch(error => this.notifications.error(String(error)));
		};
		const row = (name: string, detail: string, icon: string, open: () => void) => {
			const button = this._register(new Button(list, { ...defaultButtonStyles, label: name, ariaLabel: name, presentation: 'secondary', onClick: open }));
			const mark = h(doc, 'span', { className: 'workbench-mark' });
			appendIcon(getRegisteredIcon(icon, doc) ?? Lxicon.extensions, mark);
			button.element.prepend(mark);
			button.element.append(h(doc, 'span', { className: 'workbench-detail' }, detail));
			const status = h(doc, 'span', { className: 'workbench-status' });
			button.element.append(status);
			return status;
		};
		row(owner.title, owner.id + ' · ' + owner.version, this.spec.icon, () => manage('yours', owner.title)).textContent = localize('pluginWorkbench.on', 'Enabled');
		let installed = new Set<string>();
		const rows = related.map(item => row(item.name, item.description, 'extensions', () => manage(installed.has(item.id) ? 'yours' : 'discover', item.name)));
		const sources = services.filter(service => owner.servers.includes(service.id)).map(service => {
			const info = h(doc, 'span');
			body.append(h(doc, 'div', { className: 'workbench-service' }, h(doc, 'span', service.label), info));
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
			rows.forEach((row, i) => row.textContent = installed.has(related[i].id) ? localize('pluginWorkbench.installed', 'Installed') : localize('pluginWorkbench.browse', 'Discover'));
			for (const { info, id } of sources) {
				const server = status.status === 'fulfilled' && status.value?.servers.find(s => s.id === id);
				info.textContent = server ? describeMcpServerState(server.state) : localize('pluginWorkbench.noStatus', 'No status reported');
			}
		};
		if (related.length || sources.length) {
			this._register(new Button(heading, {
				...defaultButtonStyles, presentation: 'quiet', icon: Lxicon.refresh,
				label: localize('pluginWorkbench.refresh', 'Refresh status'), iconOnly: true, onClick: () => void refresh()
			}));
			this._register(this.extensions.onDidChangeInstalled(() => void refresh()));
			void refresh();
		}
	}

	layout(width: number): void { this.updateColumns?.(width); }
	override focus(): void { (this.field ?? this.start?.element)?.focus(); }
}
