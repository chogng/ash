import { addDisposableListener, h, isHTMLElement, stopEvent, svg } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Event } from '../../../../base/common/event.js';
import type { Icon } from '../../../../base/common/icon.js';
import { noneDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { getNLSLanguage, localize } from '../../../../nls.js';
import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import type { ModelUsageTotal } from '../../../../platform/agentHost/common/agent.js';
import { IAgentSessionService } from '../../../../platform/agentHost/common/agentService.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { ManagementSnapshot } from '../../../services/management/browser/managementSections.js';
import { IAppServerRemoteAgentService } from '../../../services/remote/common/appServerRemoteAgentService.js';
import { profileActivity, yearBoundaries, type ActivityPeriod, type ActivityPoint } from './profileActivity.js';
import type { SettingsSectionContribution } from './settingsTreeModels.js';
import './media/profileUsage.css';

type Activity = ReturnType<typeof profileActivity>;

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
			keywords: ['profile', 'usage', 'tokens', 'activity', 'cache', 'reasoning', localize({ bundle: 'ash.settings', key: 'categories.profile.label' }, 'Profile')],
			help: localize({ bundle: 'ash.settings', key: 'profile.help' }, 'Choose a year and view daily, weekly, or cumulative token usage. Input includes cache reads and writes. Output includes reasoning tokens. Focus the chart and use the arrow keys to inspect dates. Home and End move to the first and last dates. Refresh reads the latest usage.'),
			create: (instantiation, element) => instantiation.createInstance(ProfileUsage, element),
		}],
	}),
};

class ProfileUsage extends ManagementSnapshot<Activity> {
	private year = new Date().getFullYear();
	private period: ActivityPeriod = 'daily';
	private readonly number = new Intl.NumberFormat(getNLSLanguage());
	private readonly date = new Intl.DateTimeFormat(getNLSLanguage(), { month: 'short', day: 'numeric' });
	private readonly yearLabel: HTMLElement;
	private readonly previous: Button;
	private readonly next: Button;
	private readonly reload: Button;
	private readonly status: HTMLElement;
	private readonly content: HTMLElement;
	private readonly summary: HTMLElement;
	private readonly breakdown: HTMLElement;
	private readonly modes = new Map<ActivityPeriod, Button>();
	private readonly chart: HTMLElement;
	private readonly legend: HTMLElement;
	private readonly detail: HTMLElement;
	private selected = 0;
	private cells: HTMLElement[] = [];

	constructor(
		readonly domNode: HTMLElement,
		@IAgentSessionService sessions: IAgentSessionService,
		@IAppServerRemoteAgentService remote: IAppServerRemoteAgentService,
	) {
		super(async () => {
			const boundaries = yearBoundaries(this.year);
			return profileActivity(boundaries, await sessions.readDailyUsage(boundaries), Date.now());
		}, remote);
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
			if (isHTMLElement(event.target) && event.target.dataset.index !== undefined) this.inspect(Number(event.target.dataset.index));
		}));
		const month = new Intl.DateTimeFormat(getNLSLanguage(), { month: 'short' });
		const months = h(doc, 'div', { className: 'ash-profile-months', attributes: { 'aria-hidden': 'true' } },
			Array.from({ length: 12 }, (_, index) => h(doc, 'span', month.format(new Date(this.year, index, 1)))));
		this.detail = h(doc, 'span');
		this.legend = h(doc, 'div', { className: 'ash-profile-legend', attributes: { 'aria-hidden': 'true' } },
			localize({ bundle: 'ash.settings', key: 'profile.less' }, 'Less'),
			[0, 1, 2, 3, 4].map(level => h(doc, 'span', { className: 'ash-profile-cell level-' + level })),
			localize({ bundle: 'ash.settings', key: 'profile.more' }, 'More'));
		this.content = h(doc, 'div', { className: 'ash-profile-content' },
			this.summary,
			h(doc, 'div', { className: 'ash-profile-activity' },
				h(doc, 'div', { className: 'ash-profile-row' }, h(doc, 'h4', activityTitle()), modes),
				this.chart, months, h(doc, 'div', { className: 'ash-profile-row ash-profile-detail' }, this.detail, this.legend)),
			h(doc, 'div', h(doc, 'h4', localize({ bundle: 'ash.settings', key: 'profile.breakdown' }, 'Token breakdown')), this.breakdown));
		domNode.append(h(doc, 'div', { className: 'ash-profile-row' },
			h(doc, 'span', { className: 'ash-profile-scope' }, localize({ bundle: 'ash.settings', key: 'profile.scope' }, 'Includes saved and archived chats and sessions on this server.')), controls),
			this.status, this.content);
		this._register(this.onDidChange(() => this.render()));
		this.render();
	}

	private changeYear(delta: number): void {
		this.year += delta;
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
		this.yearLabel.textContent = String(this.year);
		this.previous.enabled = new Date(this.year - 1, 0, 1).getTime() >= 0;
		this.next.enabled = this.year < new Date().getFullYear();
		this.reload.enabled = state.kind !== 'disconnected' && state.kind !== 'loading';
		this.content.setAttribute('aria-busy', String(state.kind === 'loading'));
		this.status.textContent = state.kind === 'disconnected' ? localize({ bundle: 'ash.settings', key: 'profile.offline' }, 'Reconnect to view usage.')
			: state.kind === 'error' ? localize({ bundle: 'ash.settings', key: 'profile.failed' }, 'Could not load usage. Refresh to try again.')
				: state.kind === 'loading' ? localize('chat.usage.loading', 'Loading usage…') : '';
		const data = state.value;
		this.content.hidden = !data || data.year !== this.year;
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
		this.draw(data);
	}

	private draw(data: Activity): void {
		const points = data[this.period];
		const doc = this.domNode.ownerDocument;
		const peak = Math.max(1, ...points.map(point => point.tokens.reported));
		const weeks = Math.ceil((data.offset + data.length) / 7);
		const weekly = this.period === 'weekly';
		const daily = this.period === 'daily';
		const count = weekly ? weeks : data.length;
		this.legend.hidden = !daily;
		this.chart.className = 'ash-profile-chart ' + this.period;
		this.chart.style.gridTemplateColumns = 'repeat(' + (this.period === 'cumulative' ? count : weeks) + ', minmax(0, 1fr))';
		this.cells = Array.from({ length: count }, (_, index) => {
			const point = points[index];
			const ratio = (point?.tokens.reported ?? 0) / peak;
			// A square-root scale keeps low-volume days visible alongside occasional large runs.
			const level = Math.ceil(4 * Math.sqrt(ratio));
			const dataset = { index: point ? String(index) : undefined };
			const cell = h(doc, 'span', {
				className: ['ash-profile-cell', 'level-' + level, !point && 'future'],
				dataset: weekly ? undefined : dataset,
				style: {
					gridRowStart: daily && !index ? String(data.offset + 1) : undefined,
					height: weekly && ratio ? ratio * 100 + '%' : undefined,
				},
			});
			// Keep the entire week interactive even when its bar is only a few pixels tall.
			return weekly ? h(doc, 'span', { className: 'ash-profile-week', dataset }, cell) : cell;
		});
		this.chart.replaceChildren(...this.cells);
		if (this.period === 'cumulative') {
			const line = points.map((point, index) => `${index + 0.5},${100 - point.tokens.reported / peak * 100}`).join(' ');
			this.chart.prepend(svg(doc, 'svg', { attributes: { viewBox: `0 0 ${count} 100`, preserveAspectRatio: 'none', 'aria-hidden': 'true' } },
				svg(doc, 'polygon', { attributes: { points: `0,100 ${line} ${points.length - 0.5},100` } }),
				svg(doc, 'polyline', { attributes: { points: `0,100 ${line}`, 'vector-effect': 'non-scaling-stroke' } })));
		}
		this.chart.setAttribute('aria-valuemax', String(points.length));
		this.inspect(points.length - 1);
	}

	private describe(point: ActivityPoint): string {
		const date = point.start === point.end ? this.date.format(point.start) : this.date.formatRange(point.start, point.end);
		if (!point.tokens.complete && !point.tokens.reported) {
			return localize({ bundle: 'ash.settings', key: 'profile.noTokens' }, '{0} · Token usage not reported · {1} model calls', date, this.number.format(point.invocations));
		}
		return localize({ bundle: 'ash.settings', key: 'profile.detail' }, '{0} · {1} tokens · {2} model calls', date, this.format(point.tokens), this.number.format(point.invocations));
	}

	private inspect(index: number): void {
		const data = this.snapshot.value;
		const point = data?.[this.period][index];
		if (!point) return;
		this.cells[this.selected]?.classList.remove('selected');
		this.cells[index].classList.add('selected');
		this.selected = index;
		const description = this.describe(point);
		this.chart.setAttribute('aria-valuenow', String(index + 1));
		this.chart.setAttribute('aria-valuetext', description);
		this.detail.textContent = data.active ? description : localize({ bundle: 'ash.settings', key: 'profile.empty' }, 'No model calls recorded this year.');
	}

	private navigate(event: KeyboardEvent): void {
		const points = this.snapshot.value?.[this.period];
		if (!points) return;
		const last = points.length - 1;
		const horizontal = this.period === 'daily' ? 7 : 1;
		let index = this.selected;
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
		this.inspect(Math.max(0, Math.min(last, index)));
	}

	getAccessibleContent(): string {
		const data = this.snapshot.value;
		if (!data || this.content.hidden) return this.status.textContent ?? '';
		return [this.yearLabel.textContent, this.summary.innerText, this.breakdown.innerText, this.detail.textContent,
		...data[this.period].filter(point => point.invocations).map(point => this.describe(point))].join('\n');
	}
}
