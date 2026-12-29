import { RunOnceScheduler, TimeoutTimer } from '../../../../base/common/async.js';
import { addDisposableListener, getWindow, h, isHTMLElement, stopEvent, svg } from '../../../../base/browser/dom.js';
import { observeResize } from '../../../../base/browser/observer.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Event } from '../../../../base/common/event.js';
import type { Icon } from '../../../../base/common/icon.js';
import { DisposableStore, MutableDisposable, noneDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { getNLSLanguage, localize } from '../../../../nls.js';
import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import type { DailyModelUsage, ModelUsageTotal, SessionUsageReport } from '../../../../platform/agentHost/common/agent.js';
import { IAgentSessionService } from '../../../../platform/agentHost/common/agentService.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IHoverService, type IManagedHover } from '../../../../platform/hover/browser/hoverService.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IChatService } from '../../../services/chat/common/chatService.js';
import { ManagementSnapshot } from '../../../services/management/browser/managementSections.js';
import { IAppServerRemoteAgentService } from '../../../services/remote/common/appServerRemoteAgentService.js';
import { isUsageUnreported, profileActivity, referenceAmount, rollingBoundaries, yearBoundaries, type ActivityPeriod, type ActivityPoint } from '../common/profileActivity.js';
import type { SettingsSectionContribution } from '../../preferences/browser/settingsTreeModels.js';
import './media/profileUsage.css';

type Activity = ReturnType<typeof profileActivity> & {
	readonly year: number | undefined;
	readonly days: readonly DailyModelUsage[];
	readonly ledger?: SessionUsageReport | null;
};

function byPurposeTitle(): string {
	return localize({ bundle: 'ash.settings', key: 'profile.byPurpose' }, 'Usage by purpose');
}

function byModelTitle(): string {
	return localize({ bundle: 'ash.settings', key: 'profile.byModel' }, 'Usage by model');
}

function bySessionTitle(): string {
	return localize({ bundle: 'ash.settings', key: 'profile.bySession' }, 'Usage by session');
}

function clearUsageLabel(): string {
	return localize({ bundle: 'ash.settings', key: 'profile.clearUsage' }, 'Clear all usage records');
}

function activityTitle(): string {
	return localize({ bundle: 'ash.settings', key: 'profile.activity' }, 'Token activity');
}

export const profileUsageSection: SettingsSectionContribution = {
	id: 'profile.usage', categoryId: 'profile',
	accessibleViewProviderId: AccessibleViewProviderId.ChatUsage,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.ChatUsage,
	createModel: () => ({
		...noneDisposable,
		onDidChange: Event.None,
		getItems: () => [{
			kind: 'widget', id: 'profile.usage', title: activityTitle(),
			description: localize({ bundle: 'ash.settings', key: 'categories.profile.description' }, 'Review token usage and activity across chats and sessions.'),
			keywords: ['profile', 'usage', 'tokens', 'activity', 'cache', 'reasoning', 'background', byPurposeTitle(), byModelTitle(), bySessionTitle(), clearUsageLabel(), localize({ bundle: 'ash.settings', key: 'categories.profile.label' }, 'Profile')],
			help: localize({ bundle: 'ash.settings', key: 'profile.help' }, 'View daily, weekly, or cumulative token usage for the last 365 days or a previous calendar year. Totals include model calls for chats, activity titles, session titles and recaps. Background calls do not count toward the chat’s context usage. Striped cells indicate unreported token usage. Input includes cache reads and writes. Output includes reasoning tokens. Focus the chart and use the arrow keys to inspect dates. Home and End move to the first and last dates. Refresh reads the latest usage.'),
			create: (instantiation, element) => instantiation.createInstance(ProfileUsage, element),
		}],
	}),
};

class ProfileUsage extends ManagementSnapshot<Activity> {
	private year: number | undefined;
	private readonly live = this._register(new MutableDisposable<DisposableStore>());
	private readonly monthLayout = this._register(new MutableDisposable<IDisposable>());
	private readonly months: HTMLElement;
	private readonly month = new Intl.DateTimeFormat(getNLSLanguage(), { month: 'short' });
	private period: ActivityPeriod = 'daily';
	private readonly number = new Intl.NumberFormat(getNLSLanguage());
	private readonly percent = new Intl.NumberFormat(getNLSLanguage(), { style: 'percent', maximumFractionDigits: 1 });
	private readonly date = new Intl.DateTimeFormat(getNLSLanguage(), { month: 'short', day: 'numeric' });
	private readonly yearLabel: HTMLElement;
	private readonly previous: Button;
	private readonly next: Button;
	private readonly reload: Button;
	private readonly status: HTMLElement;
	private readonly content: HTMLElement;
	private readonly summary: HTMLElement;
	private readonly breakdown: HTMLElement;
	private readonly byPurpose: HTMLElement;
	private readonly byModel: HTMLElement;
	private readonly details: HTMLDetailsElement;
	private readonly bySession: HTMLElement;
	private readonly more: Button;
	private readonly clearUsage: Button;
	private sessionLimit = 20;
	private clearing = false;
	private readonly modes = new Map<ActivityPeriod, Button>();
	private readonly chart: HTMLElement;
	private readonly hover = this._register(new MutableDisposable<IManagedHover>());
	private inspectedDay: number | undefined;
	private cells: HTMLElement[] = [];

	constructor(
		readonly domNode: HTMLElement,
		@IHoverService private readonly hoverService: IHoverService,
		@IDialogService private readonly dialogs: IDialogService,
		@IAgentSessionService private readonly sessions: IAgentSessionService,
		@IChatService private readonly chat: IChatService,
		@IAppServerRemoteAgentService remote: IAppServerRemoteAgentService,
	) {
		super(() => this.readActivity(), remote);
		const doc = domNode.ownerDocument;
		domNode.classList.add('ash-profile-usage');
		const controls = h(doc, 'div', { className: 'ash-profile-controls' });
		const action = (label: string, icon: Icon, onClick: () => void) => this._register(new Button(controls, {
			...defaultButtonStyles, presentation: 'quiet', iconOnly: true, label, title: label, icon, onClick,
		}));
		this.previous = action(localize({ bundle: 'ash.settings', key: 'profile.previous' }, 'Previous year'), Lxicon.chevronLeft, () => this.changeYear(-1));
		this.yearLabel = h(doc, 'strong', { attributes: { 'aria-live': 'polite' } });
		controls.append(this.yearLabel);
		this.next = action(localize({ bundle: 'ash.settings', key: 'profile.next' }, 'Next year'), Lxicon.chevronRight, () => this.changeYear(1));
		this.reload = action(localize('chat.usage.refresh', 'Refresh'), Lxicon.refresh, () => void this.refresh());
		this.status = h(doc, 'div', { className: 'ash-profile-status', attributes: { role: 'status' } });
		this.summary = h(doc, 'dl', { className: 'ash-profile-summary' });
		this.breakdown = h(doc, 'dl', { className: 'ash-profile-breakdown' });
		this.byPurpose = h(doc, 'div', { className: 'ash-profile-purposes' });
		this.byModel = h(doc, 'div', { className: 'ash-profile-models' });
		this.bySession = h(doc, 'div', { className: 'ash-profile-sessions' });
		const actions = h(doc, 'div', { className: 'ash-profile-row' });
		this.more = this._register(new Button(actions, {
			...defaultButtonStyles, presentation: 'quiet',
			label: localize({ bundle: 'ash.settings', key: 'profile.moreSessions' }, 'Show more sessions'),
			onClick: () => {
				this.sessionLimit += 20;
				this.renderSessions(this.snapshot.value?.ledger);
			},
		}));
		this.clearUsage = this._register(new Button(actions, {
			...defaultButtonStyles, presentation: 'quiet',
			label: clearUsageLabel(), onClick: () => void this.confirmClear(),
		}));
		this.more.hidden = this.clearUsage.hidden = true;
		this.details = h(doc, 'details', h(doc, 'summary', bySessionTitle()), this.bySession, actions);
		this._register(addDisposableListener(this.details, 'toggle', () => {
			if (this.details.open) void this.refresh();
		}));
		const modes = h(doc, 'div', { className: 'ash-profile-modes', attributes: { role: 'group', 'aria-label': activityTitle() } });
		const labels: Record<ActivityPeriod, string> = {
			daily: localize({ bundle: 'ash.settings', key: 'profile.daily' }, 'Daily'),
			weekly: localize({ bundle: 'ash.settings', key: 'profile.weekly' }, 'Weekly'),
			cumulative: localize({ bundle: 'ash.settings', key: 'profile.cumulative' }, 'Cumulative'),
		};
		for (const period of ['daily', 'weekly', 'cumulative'] as const) {
			this.modes.set(period, this._register(new Button(modes, {
				...defaultButtonStyles, label: labels[period], presentation: 'quiet', checked: period === this.period,
				onClick: () => {
					if (period === this.period || !this.snapshot.value) return;
					this.inspectedDay = undefined;
					this.hover.clear();
					this.period = period;
					for (const [id, button] of this.modes) button.checked = id === period;
					this.draw(this.snapshot.value);
				},
			})));
		}
		this.chart = h(doc, 'div', {
			className: 'ash-profile-chart', attributes: {
				role: 'slider', tabindex: 0, 'aria-label': activityTitle(), 'aria-valuemin': 1,
				'aria-description': localize({ bundle: 'ash.settings', key: 'profile.keys' }, 'Use the arrow keys to inspect dates.'),
			}
		});
		this._register(addDisposableListener(this.chart, 'keydown', event => this.navigate(event)));
		this._register(addDisposableListener(this.chart, 'pointerover', event => {
			const target = event.target;
			if (!isHTMLElement(target) || target.dataset.index === undefined) return;
			this.inspect(Number(target.dataset.index), 'pointer');
		}));
		this._register(addDisposableListener(this.chart, 'blur', () => this.hover.clear()));
		this.months = h(doc, 'div', { className: 'ash-profile-months', attributes: { 'aria-hidden': 'true' } });
		this.content = h(doc, 'div', { className: 'ash-profile-content' },
			this.summary,
			h(doc, 'div', { className: 'ash-profile-activity' },
				h(doc, 'div', { className: 'ash-profile-row' }, h(doc, 'h4', activityTitle()), modes),
				this.chart, this.months),
			h(doc, 'div', h(doc, 'h4', localize({ bundle: 'ash.settings', key: 'profile.breakdown' }, 'Token breakdown')), this.breakdown),
			this.byPurpose, this.byModel, this.details);
		domNode.append(h(doc, 'div', { className: 'ash-profile-row' },
			h(doc, 'span', { className: 'ash-profile-scope' }, localize({ bundle: 'ash.settings', key: 'profile.scope' }, 'Usage on this server includes calls from archived and deleted sessions.')), controls),
			this.status, this.content);
		this._register(this.onDidChange(() => this.render()));
		this.render();
	}

	private async readActivity(previous?: Activity): Promise<Activity> {
		const year = this.year;
		const now = new Date();
		const boundaries = year === undefined ? rollingBoundaries(now) : yearBoundaries(year);
		// Live events can arrive just after midnight. Reuse earlier days only for the same local date range.
		const reuse = year === undefined && previous && previous.year === year
			&& previous.daily.every((day, index) => day.start === boundaries[index]);
		const start = reuse ? previous.days.length - 2 : 0;
		const [updated, ledger] = await Promise.all([
			this.sessions.readDailyUsage(boundaries.slice(start)),
			// Older hosts can still show the calendar when session reporting is unavailable.
			this.details.open ? this.sessions.readUsageBySession(boundaries).catch(() => null) : undefined,
		]);
		const days = reuse ? [...previous.days.slice(0, start), ...updated] : updated;
		return { year, days, ledger, ...profileActivity(boundaries, days, now.getTime()) };
	}

	override setVisible(visible: boolean): void {
		super.setVisible(visible);
		if (!visible) {
			this.live.clear();
			this.hover.clear();
			return;
		}
		if (this.live.value) return;

		const live = new DisposableStore();
		this.live.value = live;
		// A full invalidation wins over live events in the same batch.
		let full = false;
		const refresh = live.add(new RunOnceScheduler(() => {
			if (this.snapshot.kind === 'loading') {
				refresh.schedule();
				return;
			}
			if (full) {
				full = false;
				void this.refresh();
			} else if (this.year === undefined) {
				const previous = this.snapshot.value;
				void this.refresh(() => this.readActivity(previous));
			}
		}, 500));
		const invalidate = () => {
			full = true;
			refresh.schedule();
		};
		const usageChanged = () => {
			if (this.year === undefined && !refresh.isScheduled()) refresh.schedule();
		};
		live.add(addDisposableListener(getWindow(this.domNode), 'focus', invalidate));
		// Background sessions can send catalog changes without a subscribed thread.
		live.add(this.sessions.onDidChangeSession(event => {
			if (this.details.open) invalidate();
			else if (event.agentTreeChanged) usageChanged();
		}));
		live.add(this.sessions.onDidDeleteSession(() => {
			if (this.details.open) invalidate();
		}));
		live.add(this.chat.onDidUpdateThread(({ update }) => {
			if (update.type !== 'committed') return;
			switch (update.event.type) {
				case 'modelUsageRecorded':
				case 'modelInvocationRecorded':
				case 'threadTitleChanged':
				case 'threadRecapUpdated':
				case 'turnCompleted':
					usageChanged();
			}
		}));

		const midnight = live.add(new TimeoutTimer());
		const scheduleMidnight = () => {
			const now = new Date();
			const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
			midnight.cancelAndSet(() => {
				scheduleMidnight();
				if (this.year === undefined) invalidate();
			}, next.getTime() - now.getTime());
		};
		scheduleMidnight();
	}

	private changeYear(delta: number): void {
		this.sessionLimit = 20;
		this.inspectedDay = undefined;
		const current = new Date().getFullYear();
		const year = (this.year ?? current) + delta;
		this.year = year < current ? year : undefined;
		if (this.snapshot.kind === 'disconnected') {
			this.render();
		}
		void this.refresh();
		const target = delta > 0 ? this.next : this.previous;
		if (!target.enabled) (delta > 0 ? this.previous : this.next).element.focus();
	}

	private format(value: ModelUsageTotal): string {
		const count = this.number.format(value.reported);
		return value.complete ? count : value.reported ? localize('chat.usage.atLeast', 'At least {0}', count)
			: localize({ bundle: 'ash.settings', key: 'profile.unreported' }, 'Not reported');
	}

	private render(): void {
		const state = this.snapshot;
		this.yearLabel.textContent = this.year === undefined
			? localize({ bundle: 'ash.settings', key: 'profile.rolling' }, 'Last 365 days')
			: String(this.year);
		this.previous.enabled = this.year === undefined || new Date(this.year - 1, 0, 1).getTime() >= 0;
		this.next.enabled = this.year !== undefined;
		this.reload.enabled = state.kind !== 'disconnected' && state.kind !== 'loading';
		this.content.setAttribute('aria-busy', String(state.kind === 'loading'));
		const data = state.value;
		this.content.hidden = !data || data.year !== this.year;
		if (this.content.hidden) this.hover.clear();
		this.status.textContent = state.kind === 'disconnected' ? localize({ bundle: 'ash.settings', key: 'profile.offline' }, 'Reconnect to view usage.')
			: state.kind === 'error' ? localize({ bundle: 'ash.settings', key: 'profile.failed' }, 'Could not load usage. Refresh to try again.')
				: state.kind === 'loading' && this.content.hidden ? localize('chat.usage.loading', 'Loading usage…') : '';
		if (!data || this.content.hidden || state.kind !== 'ready') return;
		const doc = this.domNode.ownerDocument;
		const metric = (name: string, value: string, subset = false) =>
			h(doc, 'div', { className: [subset && 'ash-profile-subset'] }, h(doc, 'dt', name), h(doc, 'dd', value));
		this.summary.replaceChildren(
			metric(localize({ bundle: 'ash.settings', key: 'profile.total' }, 'Total tokens'), this.format(data.total.tokens)),
			metric(localize({ bundle: 'ash.settings', key: 'profile.calls' }, 'Model calls'), this.number.format(data.total.invocations)),
			metric(localize({ bundle: 'ash.settings', key: 'profile.days' }, 'Active days'), this.number.format(data.active)),
			metric(localize({ bundle: 'ash.settings', key: 'profile.streak' }, 'Longest streak (days)'), this.number.format(data.longest)),
		);
		this.breakdown.replaceChildren(
			metric(localize({ bundle: 'ash.settings', key: 'profile.input' }, 'Input'), this.format(data.input)),
			metric(localize({ bundle: 'ash.settings', key: 'profile.cached' }, 'Cached input'), this.format(data.cached), true),
			metric(localize({ bundle: 'ash.settings', key: 'profile.write' }, 'Cache writes'), this.format(data.cacheWrite), true),
			metric(localize({ bundle: 'ash.settings', key: 'profile.output' }, 'Output'), this.format(data.output)),
			metric(localize({ bundle: 'ash.settings', key: 'profile.reasoning' }, 'Reasoning output'), this.format(data.reasoning), true),
		);
		this.renderPurposes(data);
		this.renderModels(data);
		this.renderSessions(data.ledger);
		this.draw(data);
	}

	private renderPurposes(data: Activity): void {
		this.byPurpose.hidden = !data.purposes.length;
		if (this.byPurpose.hidden) {
			this.byPurpose.replaceChildren();
			return;
		}
		const doc = this.byPurpose.ownerDocument;
		const title = byPurposeTitle();
		const names = {
			conversation: localize({ bundle: 'ash.settings', key: 'profile.conversation' }, 'Chat'),
			activityTitle: localize({ bundle: 'ash.settings', key: 'profile.activityTitle' }, 'Activity titles'),
			threadTitle: localize({ bundle: 'ash.settings', key: 'profile.threadTitle' }, 'Session titles'),
			dreaming: localize({ bundle: 'ash.settings', key: 'profile.dreaming' }, 'Dreaming'),
			threadRecap: localize({ bundle: 'ash.settings', key: 'profile.threadRecap' }, 'Session recaps'),
		};
		const columns = [
			localize({ bundle: 'ash.settings', key: 'profile.purpose' }, 'Purpose'),
			localize({ bundle: 'ash.settings', key: 'profile.calls' }, 'Model calls'),
			localize({ bundle: 'ash.settings', key: 'profile.total' }, 'Total tokens'),
			localize({ bundle: 'ash.settings', key: 'profile.share' }, 'Token share'),
		];
		const rows = data.purposes.map(row => h(doc, 'tr',
			h(doc, 'th', { attributes: { scope: 'row' } }, names[row.purpose]),
			h(doc, 'td', this.number.format(row.invocations)),
			h(doc, 'td', this.format(row.tokens)),
			h(doc, 'td', row.share === undefined ? '—' : this.percent.format(row.share))));
		this.byPurpose.replaceChildren(h(doc, 'h4', title), this.usageTable(title, columns, rows));
		if (!data.total.tokens.complete) {
			this.byPurpose.append(h(doc, 'p', localize({ bundle: 'ash.settings', key: 'profile.reportedShare' }, 'Percentages use only reported tokens.')));
		}
	}

	private usageTable(title: string, columns: string[], rows: HTMLTableRowElement[]): HTMLTableElement {
		const doc = this.domNode.ownerDocument;
		return h(doc, 'table', { attributes: { 'aria-label': title } },
			h(doc, 'thead', h(doc, 'tr', columns.map(label => h(doc, 'th', { attributes: { scope: 'col' } }, label)))),
			h(doc, 'tbody', rows));
	}

	private renderModels(data: Activity): void {
		const doc = this.byModel.ownerDocument;
		const title = byModelTitle();
		const heading = h(doc, 'h4', title);
		if (!data.models.length) {
			this.byModel.replaceChildren(heading, h(doc, 'p', localize({ bundle: 'ash.settings', key: 'profile.empty' }, 'No model calls recorded in this period.')));
			return;
		}
		const columns = [
			localize({ bundle: 'ash.settings', key: 'profile.model' }, 'Model'),
			localize({ bundle: 'ash.settings', key: 'profile.calls' }, 'Model calls'),
			localize({ bundle: 'ash.settings', key: 'profile.input' }, 'Input'),
			localize({ bundle: 'ash.settings', key: 'profile.output' }, 'Output'),
			localize({ bundle: 'ash.settings', key: 'profile.total' }, 'Total tokens'),
		];
		const rows = data.models.map(row => h(doc, 'tr',
			h(doc, 'th', { attributes: { scope: 'row' } },
				row.model ?? localize({ bundle: 'ash.settings', key: 'profile.unknownModel' }, 'Unknown model'),
				row.provider && h(doc, 'span', row.provider)),
			h(doc, 'td', this.number.format(row.invocations)),
			h(doc, 'td', this.format(row.input)),
			h(doc, 'td', this.format(row.output)),
			h(doc, 'td', this.format(row.tokens))));
		this.byModel.replaceChildren(heading, this.usageTable(title, columns, rows));
	}

	private renderSessions(report: Activity['ledger']): void {
		this.more.hidden = !report || report.sessions.length <= this.sessionLimit;
		this.clearUsage.hidden = !report?.canClear;
		this.bySession.replaceChildren();
		const doc = this.bySession.ownerDocument;
		if (report === null) {
			this.bySession.append(h(doc, 'p', localize({ bundle: 'ash.settings', key: 'profile.sessionsFailed' }, 'Session usage is unavailable. Refresh to try again.')));
		}
		if (!report) return;
		if (!report.sessions.length) {
			this.bySession.append(h(doc, 'p', localize({ bundle: 'ash.settings', key: 'profile.empty' }, 'No model calls recorded in this period.')));
			return;
		}
		const columns = [
			localize({ bundle: 'ash.settings', key: 'profile.session' }, 'Session'),
			localize({ bundle: 'ash.settings', key: 'profile.calls' }, 'Model calls'),
			localize({ bundle: 'ash.settings', key: 'profile.total' }, 'Total tokens'),
			localize({ bundle: 'ash.settings', key: 'profile.cost' }, 'Reference cost'),
		];
		const statuses = {
			active: localize({ bundle: 'ash.settings', key: 'profile.active' }, 'Active'),
			archived: localize({ bundle: 'ash.settings', key: 'profile.archived' }, 'Archived'),
			deleted: localize({ bundle: 'ash.settings', key: 'profile.deleted' }, 'Deleted'),
		};
		const date = new Intl.DateTimeFormat(getNLSLanguage(), { dateStyle: 'medium' });
		const rows = report.sessions.slice(0, this.sessionLimit).map(({ label, usage, referenceCost }) => {
			const name = label ? '#' + label.id.slice(-8) : localize({ bundle: 'ash.settings', key: 'profile.unassigned' }, 'Unassigned');
			const tokens = {
				reported: usage.inputTokens.reported + usage.outputTokens.reported,
				complete: usage.inputTokens.complete && usage.outputTokens.complete,
			};
			const amount = referenceCost.knownAmounts.map(a => referenceAmount(a.currency, a.picoUnits)).join(' + ');
			const cost = !amount ? localize({ bundle: 'ash.settings', key: 'profile.unpriced' }, 'Unpriced')
				: referenceCost.complete ? amount : localize('chat.usage.atLeast', 'At least {0}', amount);
			return h(doc, 'tr',
				h(doc, 'th', { attributes: { scope: 'row' } }, name,
					label && h(doc, 'span', statuses[label.status] + ' · ' + date.format(label.deletedAtUnixMs ?? label.createdAtUnixMs))),
				h(doc, 'td', this.number.format(usage.modelInvocations)),
				h(doc, 'td', this.format(tokens)),
				h(doc, 'td', cost));
		});
		this.bySession.append(this.usageTable(bySessionTitle(), columns, rows),
			h(doc, 'p', localize({ bundle: 'ash.settings', key: 'profile.costHint' }, 'Reference costs use prices recorded at the time of each call. Actual charges may differ.')));
	}

	private async confirmClear(): Promise<void> {
		const report = this.snapshot.value?.ledger;
		if (!report?.canClear || this.clearing || this.snapshot.kind !== 'ready') return;
		this.clearing = true;
		this.clearUsage.enabled = false;
		try {
			const result = await this.dialogs.confirm({
				message: localize({ bundle: 'ash.settings', key: 'profile.clearQuestion' }, 'Clear all usage records on this server?'),
				detail: localize({ bundle: 'ash.settings', key: 'profile.clearDetail' }, 'This permanently removes Profile usage and reference costs for all dates, including archived and deleted sessions. Chat history and context usage are kept.'),
				primaryButton: clearUsageLabel(), destructive: true,
			});
			if (!result.confirmed || this.isDisposed || !this.live.value || report !== this.snapshot.value?.ledger) return;
			await this.sessions.clearProfileUsage(report);
			await this.refresh();
		} catch {
			if (report === this.snapshot.value?.ledger) {
				this.status.textContent = localize({ bundle: 'ash.settings', key: 'profile.clearFailed' }, 'Could not clear usage records. Refresh to check the current totals.');
			}
		} finally {
			this.clearing = false;
			this.clearUsage.enabled = true;
		}
	}

	private renderMonths(data: Activity): void {
		const doc = this.months.ownerDocument;
		const labels = data.months.map(month => {
			const column = this.period === 'cumulative' ? month.day : month.week;
			return h(doc, 'span', { style: { gridColumnStart: String(column + 1) } }, this.month.format(month.start));
		});
		this.months.replaceChildren(...labels);
		const partial = new Date(data.total.start).getDate() !== 1;
		// Keep hidden labels measurable so resizing or a font change can bring them back.
		this.monthLayout.value = observeResize([this.months, ...labels], () => {
			const width = this.months.clientWidth;
			const bounds = labels.map(label => ({ start: label.offsetLeft, end: label.offsetLeft + label.offsetWidth }));
			const gap = parseFloat(getWindow(this.months).getComputedStyle(this.months).fontSize);
			// A partial leading month must not displace the first full month.
			let next = 0;
			for (const [index, { start, end }] of bounds.entries()) {
				const overlapsFirstMonth = index === 0 && partial && bounds[1] && end + gap > bounds[1].start;
				const fits = !overlapsFirstMonth && start >= next && end <= width;
				labels[index].style.visibility = fits ? '' : 'hidden';
				if (fits) next = end + gap;
			}
		});
	}

	private draw(data: Activity): void {
		const points = data[this.period];
		const doc = this.domNode.ownerDocument;
		const peak = Math.max(1, ...points.map(point => point.tokens.reported));
		const weeks = data.weekly.length;
		const weekly = this.period === 'weekly';
		const daily = this.period === 'daily';
		const count = points.length;
		const columns = this.period === 'cumulative' ? count : weeks;
		// Retain the hover target and keyboard focus across same-range refreshes.
		if (!this.chart.classList.contains(this.period) || this.cells.length !== count || this.chart.dataset.start !== String(data.total.start)) {
			this.hover.clear();
			this.chart.dataset.start = String(data.total.start);
			this.chart.className = 'ash-profile-chart ' + this.period;
			this.chart.style.gridTemplateColumns = 'repeat(' + columns + ', minmax(0, 1fr))';
			this.months.style.gridTemplateColumns = this.chart.style.gridTemplateColumns;
			this.renderMonths(data);
			this.cells = points.map((_, index) => {
				const dataset = { index: String(index) };
				const cell = h(doc, 'span', {
					dataset: weekly ? undefined : dataset,
					style: { gridRowStart: daily && !index ? String(data.offset + 1) : undefined },
				});
				// Keep the entire week interactive even when its bar is only a few pixels tall.
				return weekly ? h(doc, 'span', { className: 'ash-profile-week', dataset }, cell) : cell;
			});
			this.chart.replaceChildren(...this.cells);
		}
		for (const [index, point] of points.entries()) {
			const target = this.cells[index];
			const cell = weekly ? target.firstElementChild as HTMLElement : target;
			const ratio = point.tokens.reported / peak;
			// A square-root scale keeps low-volume days visible alongside occasional large runs.
			const level = Math.ceil(4 * Math.sqrt(ratio));
			const className = 'ash-profile-cell level-' + level + (isUsageUnreported(point.tokens) ? ' unreported' : '');
			if (cell.className !== className) cell.className = className;
			if (weekly) cell.style.height = ratio ? ratio * 100 + '%' : '';
		}
		if (this.period === 'cumulative') {
			this.chart.querySelector('svg')?.remove();
			const line = points.map((point, index) => `${index + 0.5},${100 - point.tokens.reported / peak * 100}`).join(' ');
			this.chart.prepend(svg(doc, 'svg', { attributes: { viewBox: `0 0 ${count} 100`, preserveAspectRatio: 'none', 'aria-hidden': 'true' } },
				svg(doc, 'polygon', { attributes: { points: `0,100 ${line} ${points.length - 0.5},100` } }),
				svg(doc, 'polyline', { attributes: { points: `0,100 ${line}`, 'vector-effect': 'non-scaling-stroke' } })));
		}
		this.chart.setAttribute('aria-valuemax', String(points.length));
		this.inspect(this.inspectedIndex(points), 'initial');
	}

	private inspectedIndex(points: readonly ActivityPoint[]): number {
		const day = this.inspectedDay;
		if (day === undefined) return points.length - 1;
		const index = points.findIndex(point => point.end >= day);
		return index < 0 ? points.length - 1 : index;
	}

	private formatDate(point: ActivityPoint): string {
		return point.start === point.end ? this.date.format(point.start) : this.date.formatRange(point.start, point.end);
	}

	private describe(point: ActivityPoint): string {
		const date = this.formatDate(point);
		if (isUsageUnreported(point.tokens)) {
			return localize({ bundle: 'ash.settings', key: 'profile.noTokens' }, '{0} · Token usage not reported · {1} model calls', date, this.number.format(point.invocations));
		}
		return localize({ bundle: 'ash.settings', key: 'profile.detail' }, '{0} · {1} tokens · {2} model calls', date, this.format(point.tokens), this.number.format(point.invocations));
	}

	private inspect(index: number, source: 'initial' | 'pointer' | 'keyboard'): void {
		const data = this.snapshot.value;
		const point = data?.[this.period][index];
		if (!point) return;
		this.chart.querySelector('.selected')?.classList.remove('selected');
		this.cells[index].classList.add('selected');
		if (source !== 'initial') this.inspectedDay = point.end;
		this.chart.setAttribute('aria-valuenow', String(index + 1));
		this.chart.setAttribute('aria-valuetext', this.describe(point));
		if (source === 'initial' && !this.hover.value) return;

		const doc = this.chart.ownerDocument;
		const count = this.format(point.tokens);
		const usage = isUsageUnreported(point.tokens) ? count : localize('chat.usage.tokens', '{0} tokens', count);
		const content = h(doc, 'div', h(doc, 'div', this.formatDate(point)), h(doc, 'strong', usage));
		if (source === 'initial') {
			this.hover.value?.update(content);
			return;
		}
		// Pointer entry opens the managed hover. Arrow keys leave focus on the chart.
		this.hover.value = this.hoverService.setupHover({
			target: this.cells[index], delay: 'instant', content,
		});
		if (source === 'keyboard') this.hover.value.show();
	}

	private navigate(event: KeyboardEvent): void {
		const points = this.snapshot.value?.[this.period];
		if (!points) return;
		const last = points.length - 1;
		const horizontal = this.period === 'daily' ? 7 : 1;
		let index = this.inspectedIndex(points);
		switch (event.key) {
			case 'ArrowLeft': index -= horizontal; break;
			case 'ArrowRight': index += horizontal; break;
			case 'ArrowUp': index += this.period === 'daily' ? -1 : 1; break;
			case 'ArrowDown': index += this.period === 'daily' ? 1 : -1; break;
			case 'Home': index = 0; break;
			case 'End': index = last; break;
			default: return;
		}
		stopEvent(event);
		this.inspect(Math.max(0, Math.min(last, index)), 'keyboard');
	}

	getAccessibleContent(): string {
		const data = this.snapshot.value;
		if (!data || this.content.hidden) return this.status.textContent ?? '';
		return [
			this.yearLabel.textContent, this.summary.innerText, this.breakdown.innerText,
			this.byPurpose.innerText, this.byModel.innerText, this.details.open ? this.bySession.innerText : '',
			this.chart.getAttribute('aria-valuetext'),
			...data[this.period].filter(point => point.invocations).map(point => this.describe(point)),
		].join('\n');
	}
}
