import type { ISession } from '../../../../workbench/services/sessions/common/session.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { getNLSLanguage, localize } from '../../../../nls.js';
import { SessionsFlatList } from '../../../../workbench/contrib/sessions/browser/views/sessionsFlatList.js';
import { isTerminalAutomationRun, type IAutomationRun } from '../../../../workbench/services/automation/common/automation.js';
import type { AutomationCatalogueState } from '../../../../workbench/services/automation/common/automationService.js';
import { automationRunStatusLabel } from '../../sessions/browser/views/automationsAccessibility.js';
import './media/automationRunHistory.css';

interface HistoryNotice {
	readonly element: HTMLElement;
	update(message: string, retryable: boolean): void;
}

interface HistoryGroup {
	readonly element: HTMLElement;
	readonly list: SessionsFlatList<IAutomationRun>;
}

function runTime(run: IAutomationRun): number {
	return run.startedAt ?? run.scheduledAt;
}

function groupRunsByDate(runs: readonly IAutomationRun[]) {
	const now = new Date();
	const midnight = (daysAgo: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo).getTime();
	const today = midnight(0), yesterday = midnight(1), week = midnight(7);
	const groups = new Map<string, IAutomationRun[]>();
	const month = new Intl.DateTimeFormat(getNLSLanguage(), { month: 'long', year: 'numeric' });
	for (const run of runs) {
		const time = runTime(run);
		const label = time >= today ? localize('automations.today', 'Today')
			: time >= yesterday ? localize('automations.yesterday', 'Yesterday')
				: time >= week ? localize('automations.lastWeek', 'Last week') : month.format(time);
		const group = groups.get(label);
		if (group) group.push(run);
		else groups.set(label, [run]);
	}
	return groups;
}

export class AutomationHistorySection extends Disposable {
	readonly element: HTMLElement;
	private readonly history: HTMLElement;
	private readonly showMore: Button;
	private runs: readonly IAutomationRun[] = [];
	private pageEnd = 10;
	private readonly empty: HTMLElement;
	private approvals: ReadonlyMap<string, { session: ISession; threadId: string; }> = new Map();
	private titles: ReadonlyMap<string, string> = new Map();
	private readonly groups = new Map<string, HistoryGroup>();
	private readonly rows: { run: IAutomationRun; list: SessionsFlatList<IAutomationRun>; }[] = [];

	constructor(document: Document, private readonly instantiation: IInstantiationService, private readonly notice: HistoryNotice, private readonly onOpen: (run: IAutomationRun, alt: boolean) => void) {
		super();
		const title = localize('automations.history', 'Run history');
		this.history = h(document, 'div', { className: 'ash-automation-detail-history' });
		this.empty = h(document, 'p', { className: 'ash-automation-empty-history' },
			localize('scheduled.emptyHistory', 'No runs yet. Run a task now or wait for its next scheduled time.'));
		this.element = h(document, 'section', { properties: { tabIndex: -1 }, attributes: { 'aria-label': title } },
			h(document, 'h3', {}, title), notice.element, this.history, this.empty);
		this.showMore = this._register(new Button(this.element, {
			...defaultButtonStyles,
			presentation: 'secondary',
			label: localize('automations.showMoreHistory', 'Show More'),
			onClick: () => this.render(20),
		}));
		this._register(addDisposableListener(this.history, 'keydown', (event: KeyboardEvent) => {
			if (event.isComposing || event.defaultPrevented || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
			const list = [...this.groups.values()].find(group => group.list.element === event.target)?.list;
			const focused = list?.getFocusedSession();
			if (!focused) return;
			const index = this.rows.findIndex(row => row.run === focused);
			const next = this.rows[index + (event.key === 'ArrowDown' ? 1 : -1)];
			if (!next || next.list === list) return;
			event.preventDefault();
			event.stopPropagation();
			next.list.focusSession(next.run, true);
		}, true));
	}

	update(runs: readonly IAutomationRun[], state: AutomationCatalogueState, titles: ReadonlyMap<string, string>, approvals: ReadonlyMap<string, { session: ISession; threadId: string; }>): void {
		this.approvals = approvals;
		this.titles = titles;
		const message = state === 'error'
			? localize('automations.historyRefreshFailed', 'Could not load run history. Showing the last available history.')
			: state === 'loading' ? localize('sessions.loadingHistory', 'Loading history…') : '';
		this.notice.update(message, state === 'error');
		this.history.setAttribute('aria-busy', String(state === 'loading'));
		this.empty.hidden = state !== 'ready' || runs.length > 0;
		this.history.hidden = !runs.length;

		this.runs = [...runs].sort((a, b) => runTime(b) - runTime(a));
		this.render();
	}

	private render(additionalRuns = 0): void {
		const focused = [...this.groups.values()].find(group => group.list.element === this.element.ownerDocument.activeElement)?.list.getFocusedSession();
		const displayed: IAutomationRun[] = [];
		let firstAdded: IAutomationRun | undefined;
		// Active and focused runs stay visible without expanding the intervening history.
		for (const [index, run] of this.runs.entries()) {
			if (index >= this.pageEnd && isTerminalAutomationRun(run) && run.id !== focused?.id) {
				if (!additionalRuns) continue;
				firstAdded ??= run;
				this.pageEnd = index + 1;
				additionalRuns--;
			}
			displayed.push(run);
		}
		const remaining = this.runs.length - displayed.length;
		if (!remaining && this.showMore.element === this.element.ownerDocument.activeElement) this.element.focus();
		this.showMore.element.hidden = !remaining;
		this.showMore.element.ariaLabel = localize('automations.showMoreHistoryLabel', 'Show more run history, {0} remaining', remaining);
		const buckets = groupRunsByDate(displayed);
		const previousIndex = this.rows.findIndex(row => row.run === focused);
		this.rows.length = 0;
		for (const [label, group] of this.groups) {
			if (buckets.has(label)) continue;
			group.list.dispose();
			group.element.remove();
			this.groups.delete(label);
		}
		let index = 0;
		for (const [label, items] of buckets) {
			let group = this.groups.get(label);
			if (!group) {
				group = this.createGroup(label);
				this.groups.set(label, group);
			}
			for (const item of items) this.rows.push({ run: item, list: group.list });
			const position = this.history.children.item(index++);
			if (position !== group.element) this.history.insertBefore(group.element, position);
			group.list.setSessions(items);
		}
		if (firstAdded) {
			const target = this.rows.find(row => row.run === firstAdded);
			target?.list.focusSession(firstAdded, true);
		} else if (focused && previousIndex >= 0) {
			const target = this.rows.find(row => row.run.id === focused.id) ?? this.rows[Math.min(previousIndex, this.rows.length - 1)];
			if (target) target.list.focusSession(target.run);
			else this.element.focus();
		}
	}

	private createGroup(label: string): HistoryGroup {
		const document = this.history.ownerDocument;
		const element = h(document, 'div', {}, h(document, 'h4', {}, label));
		const list = new SessionsFlatList<IAutomationRun>(element, {
			ariaLabel: label,
			revealKeyboardFocusInParent: true,
			details: {
				instantiation: this.instantiation,
				target: run => {
					const target = this.approvals.get(run.id);
					return target && run.turnId ? { ...target, turnId: run.turnId, needsInput: true } : undefined;
				},
			},
			getId: run => run.id,
			createRow: document => h(document, 'button', { className: 'ash-automation-run', properties: { type: 'button', tabIndex: -1 } },
				h(document, 'span', { className: 'ash-automation-run-title' }), h(document, 'time'), h(document, 'span', { className: 'ash-automation-run-status', attributes: { 'aria-hidden': 'true' } })),
			updateRow: (button, run) => {
				const status = automationRunStatusLabel(run.status, !!run.workflowTarget);
				const title = run.definition.target.session.type === 'workflow' ? status : this.titles.get(run.id);
				const name = button.querySelector<HTMLElement>('.ash-automation-run-title')!;
				name.hidden = !title;
				if (name.textContent !== (title ?? '')) name.textContent = title ?? '';
				const date = new Date(runTime(run));
				const time = button.querySelector('time')!;

				if (time.dateTime !== date.toISOString()) {
					time.dateTime = date.toISOString();
					time.textContent = date.toLocaleString(getNLSLanguage());
				}
				button.dataset.runId = run.id;
				button.dataset.status = run.status;
				button.ariaLabel = localize('automations.runLink', '{0} · {1}', title && title !== status ? title + ' · ' + time.textContent : time.textContent, status);
				button.title = status;
			},
			onOpen: this.onOpen,
		});
		return { element, list };
	}

	override dispose(): void {
		for (const group of this.groups.values()) group.list.dispose();
		this.groups.clear();
		super.dispose();
	}
}
