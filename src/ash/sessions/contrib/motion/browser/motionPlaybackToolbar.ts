import './motionPlaybackToolbar.css';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { Action, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { artifactDropdownProvider } from '../../artifact/browser/widget/artifactContextMenu.js';

interface PlaybackActions {
	togglePlay(): void;
	restart(): void;
	updateVolume(): void;
	present(): void;
	tweaks(): void;
	comment(anchor: HTMLElement): void;
	chat(): void;
	addActions(): readonly IAction[];
	exportActions(): readonly IAction[];
}

export function motionClock(ms: number): string {
	const seconds = Math.floor(ms / 1000);
	return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** Keep the playback clock and volume input mounted when the action bar overflows. */
export class MotionPlaybackToolbar extends Disposable {
	readonly element: HTMLElement;
	private readonly tools: WorkbenchToolBar;
	private readonly elapsed: HTMLElement;
	private readonly total: HTMLElement;
	private readonly slider: HTMLInputElement;
	private readonly play: Action;
	private readonly restart: Action;
	private readonly repeat: Action;
	private readonly audio: Action;
	private readonly download: Action;
	private readonly present: Action;
	private readonly tweaks: Action;
	private readonly comment: Action;
	private readonly chat: Action;
	private readonly add: Action;
	private lastVolume = 0.7;
	private presenting = false;

	constructor(owner: Document, actions: PlaybackActions, @IContextMenuService menus: IContextMenuService) {
		super();
		const controls = h(owner, 'div');
		this.elapsed = h(owner, 'span', {}, '0:00');
		this.total = h(owner, 'span', {}, ' / 0:00');
		const time = h(owner, 'span', { className: 'ash-motion-time' }, this.elapsed, this.total);
		this.slider = h(owner, 'input', {
			className: 'ash-motion-volume', properties: { type: 'range', min: '0', max: '1', step: '0.01', value: '0' },
			attributes: { 'aria-label': localize('sessions.motion.volume', 'Video volume') }
		});
		const tools = h(owner, 'div', { className: 'ash-motion-tools' }, this.slider);
		this.element = h(owner, 'div', { className: 'ash-motion-transport' }, controls, time, tools);

		const action = (id: string, label: string, icon: Icon, run?: () => void, iconOnly = true) => {
			const item = this._register(new Action('sessions.motion.' + id, label, '', true, run));
			item.icon = icon;
			item.tooltip = label;
			return Object.assign(item, { iconOnly });
		};
		this.play = action('play', localize('sessions.design.playMotion', 'Play'), Lxicon.play, actions.togglePlay);
		this.restart = action('restart', localize('sessions.motion.restart', 'Restart'), Lxicon.history, actions.restart);
		this.repeat = action('loop', localize('sessions.motion.loop', 'Loop film'), Lxicon.sync, () => this.repeat.checked = !this.repeat.checked);
		this.repeat.checked = false;
		const provider = artifactDropdownProvider(menus);
		const playback = this._register(new WorkbenchToolBar(controls, provider, {
			ariaLabel: localize('sessions.motion.transport', 'Playback controls'), highlightToggledItems: true,
		}));
		playback.setActions([this.play, this.restart, this.repeat]);

		const updateVolume = () => {
			if (this.volume) this.lastVolume = this.volume;
			this.audio.icon = this.volume ? Lxicon.unmute : Lxicon.mute;
			this.audio.tooltip = this.audio.label = this.volume ? localize('sessions.motion.mute', 'Mute video') : localize('sessions.motion.unmute', 'Unmute video');
			actions.updateVolume();
		};
		this.audio = action('audio', localize('sessions.motion.unmute', 'Unmute video'), Lxicon.mute, () => {
			this.slider.valueAsNumber = this.volume ? 0 : this.lastVolume;
			updateVolume();
		});
		this._register(addDisposableListener(this.slider, 'input', updateVolume));
		this.download = action('export', localize('sessions.motion.export', 'Export motion'), Lxicon.download);
		this.present = action('present', localize('sessions.motion.present', 'Present'), Lxicon.screenFull, actions.present);
		this.tweaks = action('tweaks', localize('sessions.motion.tweaks', 'Tweaks'), Lxicon.settings, actions.tweaks, false);
		this.comment = action('comment', localize('sessions.motion.comment', 'Comment on scene'), Lxicon.comment, () => actions.comment(this.commentAnchor));
		this.chat = action('chat', localize('sessions.motion.chat', 'Chat'), Lxicon.chat, actions.chat, false);
		this.add = action('add', localize('sessions.motion.add', 'Add to film'), Lxicon.addLarge);

		// Resolve the current scene and export time only when the menu opens.
		const children = (item: IAction) => item === this.download ? actions.exportActions : item === this.add ? actions.addActions : undefined;
		this.tools = this._register(new WorkbenchToolBar(tools, provider, {
			ariaLabel: localize('sessions.motion.editor', 'Motion editor'), highlightToggledItems: true,
			actionViewItemProvider: (item, options) => {
				const getActions = children(item);
				return getActions && new DropdownMenuActionViewItem(item, getActions, provider, { ...options, iconOnly: true });
			},
			responsiveBehavior: {
				enabled: true,
				getAvailableWidth: () => tools.clientWidth - this.slider.offsetWidth,
				overflowsLast: item => item === this.tweaks || item === this.present || item === this.download,
				getOverflowAction: item => {
					const getActions = children(item);
					return getActions ? new SubmenuAction(item.id, item.label, [], item.icon, async () => getActions(), item.enabled) : item;
				},
			},
		}));
		this.renderTools();
	}

	private renderTools(): void {
		const tools = [this.audio, this.download, this.present];
		if (!this.presenting) tools.push(this.tweaks, this.comment, this.chat);
		this.tools.setActions([...tools, this.add]);
	}

	get volume(): number { return this.slider.valueAsNumber; }
	get looping(): boolean { return !!this.repeat.checked; }
	get canPlay(): boolean { return this.play.enabled; }
	get commentAnchor(): HTMLElement { return this.tools.getActionAnchor(this.comment.id) ?? this.element; }
	focusTweaks(): void { this.tools.getActionAnchor(this.tweaks.id)?.focus(); }
	hideDropdown(): void { this.tools.hideDropdown(); }
	set tweaksVisible(value: boolean) { this.tweaks.checked = value; }
	set duration(ms: number) { this.total.textContent = ' / ' + motionClock(ms); }

	set position(ms: number) {
		const time = motionClock(ms);
		if (this.elapsed.textContent !== time) this.elapsed.textContent = time;
	}

	set playing(running: boolean) {
		this.play.tooltip = this.play.label = running ? localize('sessions.design.pauseMotion', 'Pause') : localize('sessions.design.playMotion', 'Play');
		this.play.icon = running ? Lxicon.pause : Lxicon.play;
	}

	setPresenting(value: boolean): void {
		this.presenting = value;
		this.present.tooltip = this.present.label = value ? localize('sessions.motion.exit', 'Exit presentation') : localize('sessions.motion.present', 'Present');
		this.present.icon = value ? Lxicon.screenNormal : Lxicon.screenFull;
		this.renderTools();
	}

	update(busy: boolean, hasFilm: boolean, hasVideo: boolean): void {
		const enabled = !busy && hasFilm;
		const refresh = this.tools.hasOverflow() && (this.download.enabled !== enabled || this.add.enabled !== !busy);
		for (const item of [this.play, this.restart, this.repeat, this.tweaks, this.comment, this.download, this.present, this.chat]) item.enabled = enabled;
		this.add.enabled = !busy;
		this.audio.enabled = !busy && hasVideo;
		this.slider.disabled = !this.audio.enabled;
		if (refresh) this.renderTools();
	}
}
