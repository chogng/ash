import { addDisposableListener, getActiveElement, h, isHTMLElement } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { SelectBox } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { defaultButtonStyles, defaultSelectBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { FilterViewPane, type IViewPaneOptions } from '../../../browser/parts/views/viewPane.js';
import { ICommentService, threadKey, type WorkspaceComment } from '../common/commentService.js';
import { bindCommentMenus } from './commentMenus.js';
import { commentTime } from './timestamp.js';
import './media/panel.css';

export function commentLocation(thread: WorkspaceComment): string {
	const range = thread.range;
	const path = thread.label ?? thread.resource.fsPath;
	if (!range) return path;
	return path + ' ' + (range.startLineNumber === range.endLineNumber
		? localize('comments.line', 'Line {0}', range.startLineNumber)
		: localize('comments.lines', 'Lines {0}–{1}', range.startLineNumber, range.endLineNumber));
}

function updated(thread: WorkspaceComment): number { return thread.messages.at(-1)?.createdAt ?? 0; }

export function filterComments(threads: WorkspaceComment[], text: string, state: string, newest: boolean): WorkspaceComment[] {
	const query = text.trim().toLowerCase();
	const negative = query.startsWith('!');
	const term = negative ? query.slice(1) : query;
	const filtered = threads.filter(thread => {
		if (state === 'open' && thread.resolved || state === 'resolved' && !thread.resolved) return false;
		const values = [commentLocation(thread), thread.controller.label, ...thread.messages.flatMap(m => [m.body, m.authorName])];
		return !term || values.some(value => value?.toLowerCase().includes(term)) !== negative;
	});
	return filtered.sort((a, b) => newest ? updated(b) - updated(a)
		: (a.label ?? a.resource.path).localeCompare(b.label ?? b.resource.path) || (a.range?.startLineNumber ?? 0) - (b.range?.startLineNumber ?? 0));
}

export class CommentsPanel extends FilterViewPane {
	private readonly rows = this._register(new DisposableStore());
	private readonly list: HTMLElement;
	private readonly collapsedGroups = new Set<string>();
	private readonly state: SelectBox;
	private readonly sort: SelectBox;
	private visibleThreads: WorkspaceComment[] = [];

	constructor(container: HTMLElement, options: IViewPaneOptions,
		@IInstantiationService private readonly menuServices: IInstantiationService,
		@ICommentService private readonly comments: ICommentService,
		@IConfigurationService private readonly config: IConfigurationService,
		@IStorageService storage: IStorageService,
	) {
		const search = localize('comments.filter', 'Filter comments by file, author or text');
		super(container, { ...options, filterOptions: { ariaLabel: search, placeholder: search } }, menuServices);
		const document = container.ownerDocument;
		this.contentElement.classList.add('ash-comments-panel');
		const toolbar = h(document, 'div', { className: 'ash-comments-filter' });
		this.list = h(document, 'div', { className: 'ash-comments-list' });
		this.contentElement.append(toolbar, this.list);
		const select = (key: string, ariaLabel: string, items: { value: string; label: string; }[]) => {
			const control = this._register(new SelectBox(toolbar, {
				ariaLabel, options: items, presentation: 'field', selectedValue: storage.get(key, StorageScope.WORKSPACE, items[0].value),
			}, defaultSelectBoxStyles));
			this._register(control.onDidSelect(({ value }) => {
				storage.store(key, value, StorageScope.WORKSPACE, StorageTarget.USER);
				this.render();
			}));
			return control;
		};
		this.state = select('comments.filterState', localize('comments.filterState', 'Discussion state'), [
			{ value: 'all', label: localize('comments.all', 'All comments') },
			{ value: 'open', label: localize('comments.open', 'Unresolved') },
			{ value: 'resolved', label: localize('comments.resolved', 'Resolved') },
		]);
		this.sort = select('comments.sort', localize('comments.sort', 'Sort comments'), [
			{ value: 'file', label: localize('comments.file', 'File') },
			{ value: 'updated', label: localize('comments.updated', 'Last updated') },
		]);
		for (const collapse of [true, false]) this._register(new Button(toolbar, {
			...defaultButtonStyles, size: 'small', presentation: 'secondary',
			label: collapse ? localize('comments.collapseAll', 'Collapse all') : localize('comments.expandAll', 'Expand all'),
			onClick: () => this.collapseAll(collapse),
		}));
		this._register(this.filterWidget.onDidChangeFilterText(() => this.render()));
		this._register(comments.onDidChange(() => this.render()));
		this._register(config.onDidChangeConfiguration(event => { if (event.affectsConfiguration('comments.useRelativeTime')) this.render(); }));
		this.render();
	}

	override focus(): void { (this.list.querySelector('summary') ?? this.filterWidget).focus(); }
	protected override layoutBodyContent(): void { /* The list uses the available flex height. */ }

	collapseAll(collapse: boolean): void {
		for (const group of this.list.querySelectorAll('details')) {
			group.open = !collapse;
			if (collapse) this.collapsedGroups.add(group.dataset.key!);
			else this.collapsedGroups.delete(group.dataset.key!);
		}
	}

	accessibleContent(): string {
		return this.visibleThreads.map(thread => [commentLocation(thread), ...thread.messages.map(m => [m.authorName, m.body].filter(Boolean).join(' '))].join('\n')).join('\n\n')
			|| localize('comments.empty', 'No comments.');
	}

	private render(): void {
		const document = this.list.ownerDocument;
		const focused = getActiveElement(document);
		const key = isHTMLElement(focused) && this.list.contains(focused) ? focused.dataset.key : undefined;
		const scroll = this.list.scrollTop;
		this.rows.clear();
		this.list.replaceChildren();
		const all = this.comments.threads;
		this.visibleThreads = filterComments(all, this.filterWidget.getFilterText(), this.state.value ?? 'all', this.sort.value === 'updated');
		this.filterWidget.updateBadge(this.visibleThreads.length === all.length ? undefined : localize('comments.showCount', '{0} of {1}', this.visibleThreads.length, all.length));
		const groups = new Map<string, HTMLDetailsElement>();
		for (const thread of this.visibleThreads) {
			const id = thread.resource.toString();
			let group = groups.get(id);
			if (!group) {
				const summary = h(document, 'summary', thread.label ?? thread.resource.fsPath);
				summary.dataset.key = id;
				group = h(document, 'details', {}, summary);
				group.dataset.key = id;
				group.open = !this.collapsedGroups.has(id);
				const current = group;
				this.rows.add(addDisposableListener(group, 'toggle', () => {
					if (current.open) this.collapsedGroups.delete(id);
					else this.collapsedGroups.add(id);
				}));
				groups.set(id, group);
				this.list.append(group);
			}
			const latest = thread.messages.at(-1);
			const details = [thread.controller.label, thread.resolved ? localize('comments.resolved', 'Resolved') : localize('comments.open', 'Unresolved'),
			latest?.authorName, latest?.createdAt ? commentTime(latest.createdAt, this.config) : undefined].filter(Boolean);
			const row = h(document, 'button', { className: 'ash-comments-row', properties: { type: 'button' } },
				h(document, 'strong', commentLocation(thread)), h(document, 'span', latest?.body ?? ''), h(document, 'small', details.join(' · ')));
			row.dataset.key = threadKey(thread);
			this.rows.add(addDisposableListener(row, 'click', () => this.comments.reveal(thread)));
			group.append(row);
			bindCommentMenus(this.menuServices, this.rows, row, thread, 'view');
			if (thread.canReply !== false && (thread.controller.submit || thread.canReply)) {
				const reply = this.rows.add(new Button(group, {
					...defaultButtonStyles, presentation: 'secondary', size: 'small',
					label: localize('comments.reply', 'Reply'), onClick: () => this.comments.reveal(thread, true)
				}));
				reply.element.dataset.key = 'reply:' + threadKey(thread);
			}
		}
		if (!groups.size) this.list.textContent = all.length ? localize('comments.noMatch', 'No matching comments.') : localize('comments.empty', 'No comments.');
		if (key) (Array.from(this.list.querySelectorAll<HTMLElement>('[data-key]')).find(row => row.dataset.key === key && row.tagName !== 'DETAILS') ?? this.filterWidget).focus();
		this.list.scrollTop = scroll;
	}
}
