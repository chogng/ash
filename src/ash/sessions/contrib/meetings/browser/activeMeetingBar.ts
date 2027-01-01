import { addDisposableListener, getWindow, h } from '../../../../base/browser/dom.js';
import { ActionViewItem, type ActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import type { IAction } from '../../../../base/common/actions.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { formatMeetingTime, IMeetingsService, type ActiveMeetingSummary } from './meetings.js';
import './media/activeMeetingBar.css';

export class ActiveMeetingActionViewItem extends ActionViewItem {
	private readonly controls = this._register(new DisposableStore());
	private openButton!: HTMLButtonElement;
	private containerEl!: HTMLElement;
	private timer: ReturnType<typeof setInterval> | undefined;

	constructor(
		action: IAction,
		options: ActionViewItemOptions,
		@IMeetingsService private readonly meetings: IMeetingsService,
	) {
		super(action, options);
	}

	override render(container: HTMLElement): void {
		this.containerEl = container;
		container.classList.add('ash-active-meeting-footer-item');
		this._register(autorun(reader => {
			const active = this.meetings.activeMeeting.read(reader);
			this.renderBar(active);
		}));
	}

	private renderBar(active: ActiveMeetingSummary | undefined): void {
		this.controls.clear();
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = undefined;
		}
		const doc = this.containerEl.ownerDocument;
		this.containerEl.replaceChildren();
		if (!active) return;

		const bar = h(doc, 'div', {
			className: 'ash-active-meeting-bar',
			attributes: { role: 'region', 'aria-label': localize('meetings.activeBar', 'Active meeting') },
		});

		const open = this.openButton = h(doc, 'button', {
			className: 'ash-active-meeting-open',
			attributes: { type: 'button' },
		});
		const dot = h(doc, 'span', {
			className: active.kind === 'local' && active.state === 'paused' ? 'ash-active-meeting-dot paused' : 'ash-active-meeting-dot',
			attributes: { 'aria-hidden': 'true' },
		});
		const textWrap = h(doc, 'span', { className: 'ash-active-meeting-text' });
		const title = h(doc, 'span', { className: 'ash-active-meeting-title' }, active.title);
		const meta = h(doc, 'span', { className: 'ash-active-meeting-meta' });

		const updateMeta = () => {
			if (active.kind === 'local') {
				const elapsed = formatMeetingTime(Math.max(0, Date.now() - active.startedAt));
				meta.textContent = active.state === 'recording'
					? localize('meetings.live.recording', 'Recording · {0}', elapsed)
					: localize('meetings.live.paused', 'Paused · {0}', elapsed);
			} else {
				meta.textContent = active.muted
					? localize('meetings.live.mutedCount', 'Muted · {0}', active.participants)
					: localize('meetings.live.inCallCount', 'In call · {0}', active.participants);
			}
		};
		updateMeta();
		if (active.kind === 'local' && active.state === 'recording') {
			this.timer = setInterval(updateMeta, 1000);
		}
		textWrap.append(title, meta);
		open.append(dot, textWrap);
		this.controls.add(addDisposableListener(open, 'click', () => {
			void this.meetings.openActiveMeeting();
		}));

		const actions = h(doc, 'div', { className: 'ash-active-meeting-actions' });
		const toggleLabel = active.kind === 'local'
			? (active.state === 'recording' ? localize('meetings.pause', 'Pause') : localize('meetings.resume', 'Resume'))
			: (active.muted ? localize('meetings.unmute', 'Unmute') : localize('meetings.mute', 'Mute'));
		const toggleIcon = active.kind === 'local'
			? (active.state === 'recording' ? Lxicon.clockPause : Lxicon.mic)
			: Lxicon.mic;
		const toggle = this.controls.add(new Button(actions, {
			...defaultButtonStyles,
			presentation: 'quiet',
			iconOnly: true,
			icon: toggleIcon,
			label: toggleLabel,
			title: toggleLabel,
		}));
		this.controls.add(toggle.onDidClick(() => {
			void this.meetings.toggleActivePauseOrMute(getWindow(this.containerEl));
		}));

		const stopLabel = active.kind === 'local'
			? localize('meetings.endMeeting', 'End Meeting')
			: localize('meetings.leaveCall', 'Leave Call');
		const stop = this.controls.add(new Button(actions, {
			...defaultButtonStyles,
			presentation: 'quiet',
			iconOnly: true,
			icon: Lxicon.close,
			label: stopLabel,
			title: stopLabel,
		}));
		this.controls.add(stop.onDidClick(() => {
			void this.meetings.stopOrLeaveActive();
		}));

		bar.append(open, actions);
		this.containerEl.append(bar);
	}

	override focus(): void {
		this.openButton?.focus();
	}

	override setTabbable(tabbable: boolean): void {
		if (this.openButton) this.openButton.tabIndex = tabbable ? 0 : -1;
	}

	override dispose(): void {
		if (this.timer) clearInterval(this.timer);
		super.dispose();
	}
}
