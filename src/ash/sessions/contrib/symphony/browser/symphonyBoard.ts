import { addDisposableListener, getWindow, h } from '../../../../base/browser/dom.js';
import { getHoverDelegate, setupLabelHover } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { ScrollableElement } from '../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { safeIntl } from '../../../../base/common/date.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Disposable, DisposableMap, DisposableStore, type IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { observableValue } from '../../../../base/common/observable.js';
import { getNLSLanguage, localize } from '../../../../nls.js';
import type { SymphonyConversation, SymphonyDisplayOptions, SymphonyDisplayProperty, SymphonyStatus } from '../../../../platform/symphony/common/symphonyService.js';
import { getPullRequestLabel, type IResolvedSessionPullRequest } from '../../../../workbench/contrib/sessions/browser/github/pullRequestIconStatus.js';
import { displayPropertyLabels, symphonyIcon } from './symphonyDisplay.js';
import { issueBlocks, issueIcon, type SymphonyIssueLayout } from './symphonyIssueLayout.js';

export function boardStatus(item: SymphonyConversation): string {
	if (item.pendingPlanTurnId) return localize('symphony.planReview', 'Awaiting plan approval');
	if (item.stage === 'todo' && item.status === 'paused') return localize('symphony.awaitingDispatch', 'Not dispatched');
	if (item.stage === 'attention' && item.status === 'completed') return localize('symphony.stopped', 'Stopped');
	if (item.stage === 'inReview' && item.status === 'completed') return localize('symphony.runFinished', 'Run finished');
	return statusLabel(item.status);
}
function statusLabel(value: SymphonyStatus): string {
	switch (value) {
		case 'pending': return localize('symphony.pending', 'Queued');
		case 'starting': return localize('symphony.starting', 'Starting');
		case 'running': return localize('symphony.running', 'Running');
		case 'blocked': return localize('symphony.blocked', 'Needs response');
		case 'retrying': return localize('symphony.retrying', 'Retrying');
		case 'stopping': return localize('symphony.stopping', 'Stopping');
		case 'paused': return localize('symphony.paused', 'Paused');
		case 'completed': return localize('symphony.completed', 'Completed');
	}
}

const date = safeIntl.DateTimeFormat(getNLSLanguage(), { dateStyle: 'medium' });
const propertyIcons: Partial<Record<SymphonyDisplayProperty, Icon>> = {
	assignee: Lxicon.account, creator: Lxicon.editWrite, project: symphonyIcon, dueDate: Lxicon.calendarLarge,
	milestone: Lxicon.target, labels: Lxicon.tag, links: Lxicon.link, timeInStatus: Lxicon.clockface,
	pullRequests: Lxicon.gitPullRequest,
};

function timeInStatus(since: number): string {
	const minutes = Math.max(0, Math.floor((Date.now() - since) / 60000));
	if (minutes < 1) return localize('symphony.display.underMinute', 'Less than a minute');
	if (minutes < 60) return localize('symphony.display.minutes', '{0} min', minutes);
	if (minutes < 1440) return localize('symphony.display.hours', '{0} h', Math.floor(minutes / 60));
	return localize('symphony.display.days', '{0} d', Math.floor(minutes / 1440));
}

type RequestsFor = (item: SymphonyConversation) => readonly IResolvedSessionPullRequest[];

function propertyValue(key: SymphonyDisplayProperty, item: SymphonyConversation, projectName: string, requestsFor: RequestsFor): string | undefined {
	switch (key) {
		case 'id': return item.identifier;
		case 'status': return [item.issueState, boardStatus(item)].filter(Boolean).join(' · ');
		case 'assignee': return item.assignees?.join(', ');
		case 'creator': return item.creator;
		case 'priority': return item.priority === undefined ? undefined : localize('symphony.priority', 'P{0}', item.priority);
		case 'project': return projectName;
		case 'milestone': return item.milestone;
		case 'labels': return item.labels.join(', ');
		case 'links': return item.issueUrl?.toString();
		case 'dueDate': return item.dueAtMs === undefined ? undefined : date.value.format(item.dueAtMs);
		case 'timeInStatus': return item.statusChangedAtMs === undefined ? undefined : timeInStatus(item.statusChangedAtMs);
		case 'created': return item.createdAtMs === undefined ? undefined : date.value.format(item.createdAtMs);
		case 'updated': return item.updatedAtMs === undefined ? undefined : date.value.format(item.updatedAtMs);
		case 'pullRequests': return requestsFor(item).map(getPullRequestLabel).join('\n');
	}
}

const keys = Object.keys(displayPropertyLabels) as SymphonyDisplayProperty[];

function issueProperties(display: SymphonyDisplayOptions, item: SymphonyConversation, project: string, requestsFor: RequestsFor) {
	return keys.flatMap(key => {
		if (!display.properties.includes(key)) return [];
		const value = propertyValue(key, item, project, requestsFor);
		if (!value) return [];
		const label = localize('symphony.display.value', '{0}: {1}', displayPropertyLabels[key].value, value);
		const lines = key === 'pullRequests' ? value.split('\n') : [];
		const text = lines.length > 1 ? localize('symphony.morePullRequests', '{0} (+{1})', lines[0], lines.length - 1) : value;
		return [{ key, label, text: key === 'created' || key === 'updated' ? label : text }];
	});
}

export function accessibleIssues(layout: SymphonyIssueLayout, display: SymphonyDisplayOptions, project: string, requestsFor: RequestsFor): string[] {
	const lines = issueBlocks(layout, display).flatMap(block => {
		if (block.type !== 'cell') return display.layout === 'board' && block.type === 'heading' ? [] : [block.group.label];
		const entries = block.items.map(item => [item.title, ...issueProperties(display, item, project, requestsFor).map(field => field.label)].join(' · '));
		return [display.layout === 'board' ? [block.label, ...entries].join('\n') : entries.join('\n')];
	});
	if (layout.hiddenColumns.length) {
		lines.push(hiddenLabel, ...layout.hiddenColumns.map(group => restoreLabel(group.label, group.count)));
	}
	return lines;
}

const hiddenLabel = localize('symphony.board.hidden', 'Hidden columns');
function restoreLabel(label: string, count: number): string {
	return localize('symphony.board.restore', 'Show {0} ({1})', label, count);
}

interface BoardActions {
	select(id: string): void;
	create(column?: string): void;
	issueMenu(trigger: HTMLButtonElement, id: string): boolean;
	columnMenu(trigger: HTMLButtonElement, id: string): IDisposable;
	restore(id: string): void;
}

interface Card {
	readonly hovers: DisposableStore;
	readonly row: HTMLLIElement;
	readonly button: HTMLButtonElement;
	content: string;
}

function renderCard(card: Card, item: SymphonyConversation, selected: boolean, fields: ReturnType<typeof issueProperties>): void {
	if (card.button.classList.contains('selected') !== selected || !card.button.hasAttribute('aria-pressed')) {
		card.button.classList.toggle('selected', selected);
		card.button.setAttribute('aria-pressed', String(selected));
	}
	const stageIcon = issueIcon(item);
	const content = JSON.stringify([item.title, stageIcon.id, fields]);
	if (content === card.content) return;
	card.content = content;
	card.hovers.clear();
	const document = card.button.ownerDocument;
	const header = h(document, 'span', { className: 'ash-symphony-card-header' });
	const title = h(document, 'span', { className: 'ash-symphony-card-title' });
	if (fields.some(field => field.key === 'status')) appendIcon(stageIcon, title);
	title.append(h(document, 'span', {}, item.title));
	const properties = h(document, 'span', { className: 'ash-symphony-card-properties' });
	const dates = h(document, 'span', { className: 'ash-symphony-card-dates' });
	card.button.replaceChildren(header, title);
	for (const { key, text, label } of fields) {
		const field = h(document, 'span', { className: 'ash-symphony-property', attributes: { 'data-property': key } });
		const icon = propertyIcons[key];
		if (icon) appendIcon(icon, field);
		field.append(h(document, 'span', {}, text));
		card.hovers.add(getHoverDelegate().setupDelayedHover(field, { content: label }));
		if (key === 'id' || key === 'assignee') header.append(field);
		else if (key === 'created' || key === 'updated') dates.append(field);
		else properties.append(field);
	}
	if (!header.childElementCount) header.remove();
	if (properties.childElementCount) card.button.append(properties);
	if (dates.childElementCount) card.button.append(dates);
	card.button.setAttribute('aria-label', [item.title, ...fields.map(field => field.label)].join(' · '));
}

function columnButton(document: Document, className: string, icon: Icon, label: string): HTMLButtonElement {
	const button = h(document, 'button', { className, attributes: { type: 'button', 'aria-label': label, title: label } });
	appendIcon(icon, button);
	return button;
}

function createButton(document: Document, column: string): HTMLButtonElement {
	const button = columnButton(document, 'ash-symphony-create', Lxicon.addLarge, localize('symphony.board.create', 'Create issue'));
	button.dataset.column = column;
	button.setAttribute('aria-haspopup', 'dialog');
	return button;
}

export class SymphonyBoard extends Disposable {
	private readonly scrollable: ScrollableElement;
	private readonly intersection: IntersectionObserver | undefined;
	private readonly intersecting = new Set<HTMLButtonElement>();
	private readonly visible = observableValue<ReadonlySet<string>>(this, new Set());
	readonly visibleCards = this.visible;
	private cards = new Map<string, Card[]>();

	private readonly headingResources = this._register(new DisposableMap<number, DisposableStore>());
	private readonly grid: HTMLElement;
	private readonly hiddenColumns: HTMLDetailsElement;

	constructor(parent: HTMLElement, private readonly actions: BoardActions) {
		super();
		this._register(toDisposable(() => {
			for (const copies of this.cards.values()) for (const card of copies) card.hovers.dispose();
		}));
		this.scrollable = this._register(new ScrollableElement(parent, {
			ariaLabel: localize('symphony.issueBoard', 'Issue board'), scrollbarTabStop: false, wheel: { scrollYToX: false },
		}));
		const board = this.scrollable.element;
		board.classList.add('ash-symphony-board');
		const document = board.ownerDocument;
		const canvas = this.scrollable.contentElement;
		canvas.classList.add('ash-symphony-canvas');
		this.grid = h(document, 'div', { className: 'ash-symphony-columns' });
		this.hiddenColumns = h(document, 'details', { className: 'ash-symphony-hidden-columns', properties: { open: true } },
			h(document, 'summary', {}, hiddenLabel));
		canvas.append(this.grid, this.hiddenColumns);
		this._register(addDisposableListener(this.hiddenColumns, 'toggle', () => this.scrollable.layout()));
		const BrowserObserver = getWindow(board).IntersectionObserver;
		if (BrowserObserver) {
			const intersection = this.intersection = new BrowserObserver(entries => {
				for (const entry of entries) {
					const button = entry.target as HTMLButtonElement;
					if (entry.isIntersecting && board.contains(button)) this.intersecting.add(button);
					else this.intersecting.delete(button);
				}
				this.updateVisibleCards();
			}, { root: board });
			this._register(toDisposable(() => intersection.disconnect()));
		}
		this._register(addDisposableListener(board, 'click', event => {
			const button = (event.target as HTMLElement).closest('button');
			if (!button) return;
			if (button.dataset.conversation) actions.select(button.dataset.conversation);
			else if (button.dataset.restore) actions.restore(button.dataset.restore);
			else if (button.classList.contains('ash-symphony-create')) actions.create(button.dataset.column);
		}));
		this._register(addDisposableListener(board, 'contextmenu', event => {
			const card = (event.target as HTMLElement).closest<HTMLButtonElement>('.ash-symphony-card');
			if (card?.dataset.conversation && actions.issueMenu(card, card.dataset.conversation)) {
				event.preventDefault();
				event.stopPropagation();
			}
		}));
		this._register(addDisposableListener(board, 'keydown', event => {
			const card = (event.target as HTMLElement).closest<HTMLButtonElement>('.ash-symphony-card');
			const list = card?.closest('ul');
			if (!card || !list || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
			const horizontal = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
			const siblings = [...board.querySelectorAll<HTMLButtonElement>('.ash-symphony-card')].filter(button => {
				const group = button.closest('ul')!;
				return horizontal ? group.dataset.row === list.dataset.row : group.dataset.column === list.dataset.column;
			});
			const index = siblings.indexOf(card);
			let next: HTMLButtonElement | undefined;
			switch (event.key) {
				case 'ArrowUp': next = siblings[index - 1]; break;
				case 'ArrowDown': next = siblings[index + 1]; break;
				case 'Home': next = siblings[0]; break;
				case 'End': next = siblings.at(-1); break;
				case 'ArrowLeft': next = siblings.slice(0, index).reverse().find(button => button.closest('ul') !== list); break;
				case 'ArrowRight': next = siblings.slice(index + 1).find(button => button.closest('ul') !== list); break;
			}
			if (next) { event.preventDefault(); next.focus(); }
		}));
	}

	private updateVisibleCards(): void {
		// One visible copy is enough to keep a multi-label issue's PR subscription alive.
		const ids = new Set([...this.intersecting].map(button => button.dataset.conversation!));
		const previous = this.visible.get();
		if (ids.size !== previous.size || [...ids].some(id => !previous.has(id))) this.visible.set(ids);
	}

	public focusCard(id: string | undefined): void { if (id) this.cards.get(id)?.[0]?.button.focus(); }

	public focusColumn(id: string, visible: boolean): void {
		const root = visible ? this.grid : this.hiddenColumns;
		if (!visible) this.hiddenColumns.open = true;
		for (const button of root.querySelectorAll('button')) {
			if ((visible ? button.dataset.menu : button.dataset.restore) === id) {
				button.focus();
				return;
			}
		}
	}

	private updateHiddenColumns(groups: SymphonyIssueLayout['hiddenColumns']): void {
		const panel = this.hiddenColumns;
		const document = panel.ownerDocument;
		panel.hidden = !groups.length;
		groups.forEach(({ id, icon, label, count }, index) => {
			let row = panel.children.item(index + 1) as HTMLButtonElement | null;
			if (row?.dataset.restore !== id) {
				const button = h(document, 'button', { className: 'ash-symphony-column-heading', attributes: { type: 'button', 'data-restore': id } });
				if (icon) appendIcon(icon, button);
				button.append(h(document, 'span', { className: 'ash-symphony-group-label' }, label),
					h(document, 'span', { className: 'ash-symphony-column-count' }));
				if (row) row.replaceWith(button);
				else panel.append(button);
				row = button;
			}
			if (row.lastElementChild!.textContent !== String(count)) {
				row.lastElementChild!.textContent = String(count);
				row.setAttribute('aria-label', restoreLabel(label, count));
			}
		});
		while (panel.childElementCount > groups.length + 1) panel.lastElementChild!.remove();
	}

	public update(layout: SymphonyIssueLayout, display: SymphonyDisplayOptions, project: string, selected: string | undefined, requestsFor: RequestsFor): void {
		const board = this.scrollable.element;
		const grid = this.grid;
		const document = board.ownerDocument;
		const focused = document.activeElement;
		const focusedCard = focused && board.contains(focused) ? focused.closest<HTMLButtonElement>('.ash-symphony-card') : undefined;
		const listMode = display.layout === 'list';
		board.hidden = !layout.visible;
		board.setAttribute('aria-label', listMode ? localize('symphony.display.issueList', 'Issue list') : localize('symphony.issueBoard', 'Issue board'));
		grid.classList.toggle('list', listMode);
		grid.classList.toggle('grouped-rows', display.rows !== 'none');
		const statusBoard = !listMode && display.columns === 'status';
		grid.style.gridTemplateColumns = listMode || !layout.columns.length ? '' : `repeat(${layout.columns.length}, minmax(316px, 340px))`;
		this.updateHiddenColumns(layout.hiddenColumns);
		const cards = new Map<string, Card[]>();
		const blocks = issueBlocks(layout, display);
		// The scheduler refreshes once a second. Keep scroll containers, buttons and focus stable.
		blocks.forEach((block, index) => {
			let element = grid.children.item(index) as HTMLElement | null;
			if (block.type !== 'cell') {
				const { label, icon, count } = block.group;
				const tag = block.type === 'heading' ? 'h2' : 'h3';
				const controls = statusBoard && block.type === 'heading';
				if (element?.localName !== tag || element.dataset.label !== label || element.dataset.icon !== icon?.id
					|| element.classList.contains('has-actions') !== controls) {
					const summary = h(document, 'span', { className: 'ash-symphony-column-heading' });
					const heading = h(document, tag, { attributes: { 'data-label': label } }, summary);
					if (icon) {
						heading.dataset.icon = icon.id;
						appendIcon(icon, summary);
					}
					const name = h(document, 'span', { className: 'ash-symphony-group-label' }, label);
					const resources = this.headingResources.set(index, new DisposableStore());
					resources.add(setupLabelHover(name));
					summary.append(name, h(document, 'span', { className: 'ash-symphony-column-count' }));
					if (controls) {
						heading.classList.add('has-actions');
						const menu = columnButton(document, 'ash-symphony-column-menu', Lxicon.ellipsisLarge, localize('symphony.board.actions', '{0} column actions', label));
						menu.dataset.menu = block.group.id;
						resources.add(this.actions.columnMenu(menu, block.group.id));
						heading.append(menu, createButton(document, block.group.id));
					}
					if (element) element.replaceWith(heading);
					else grid.append(heading);
					element = heading;
				}
				const total = element.firstElementChild!.lastElementChild!;
				if (total.textContent !== String(count)) {
					total.textContent = String(count);
					if (controls) element.setAttribute('aria-label', localize('symphony.board.column', '{0} ({1})', label, count));
				}
				return;
			}
			const add = statusBoard && display.rows === 'none';
			if (element?.localName !== 'div' || (element.childElementCount > 1) !== add) {
				const cell = h(document, 'div', { className: 'ash-symphony-cell' }, h(document, 'ul', { className: 'ash-symphony-column-list' }));
				if (add) cell.append(createButton(document, layout.columns[block.column].id));
				this.headingResources.deleteAndDispose(index);
				if (element) element.replaceWith(cell);
				else grid.append(cell);
				element = cell;
			}
			if (add) (element.lastElementChild as HTMLElement).dataset.column = layout.columns[block.column].id;
			element.style.gridColumn = listMode ? '' : String(block.column + 1);
			const list = element.firstElementChild as HTMLUListElement;
			list.setAttribute('aria-label', block.label);
			list.dataset.column = String(block.column);
			list.dataset.row = String(block.row);
			block.items.forEach((item, offset) => {
				let copies = cards.get(item.id);
				if (!copies) cards.set(item.id, copies = []);
				let card = this.cards.get(item.id)?.[copies.length];
				if (!card) {
					const button = h(document, 'button', { className: 'ash-symphony-card', attributes: { type: 'button', 'data-conversation': item.id } });
					card = { row: h(document, 'li', {}, button), button, content: '', hovers: new DisposableStore() };
					this.intersection?.observe(button);
				}
				copies.push(card);
				renderCard(card, item, item.id === selected, issueProperties(display, item, project, requestsFor));
				const current = list.children.item(offset);
				if (current !== card.row) list.insertBefore(card.row, current);
			});
		});
		while (grid.childElementCount > blocks.length) {
			this.headingResources.deleteAndDispose(grid.childElementCount - 1);
			grid.lastElementChild!.remove();
		}
		for (const [id, previous] of this.cards) {
			for (const card of previous.slice(cards.get(id)?.length ?? 0)) {
				this.intersection?.unobserve(card.button);
				this.intersecting.delete(card.button);
				card.hovers.dispose();
				card.row.remove();
			}
		}
		this.cards = cards;
		this.updateVisibleCards();
		this.scrollable.layout();
		if (focusedCard && document.activeElement !== focusedCard) {
			if (focusedCard.isConnected) focusedCard.focus();
			else this.focusCard(focusedCard.dataset.conversation);
		}
	}
}
