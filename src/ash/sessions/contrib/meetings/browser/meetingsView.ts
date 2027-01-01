import { addDisposableListener, getWindow, h } from '../../../../base/browser/dom.js';
import { status as announceStatus } from '../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import type { IAction } from '../../../../base/common/actions.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, constObservable, observableValue } from '../../../../base/common/observable.js';
import { getNLSLanguage, localize } from '../../../../nls.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { meetingStateLabel } from '../../../../workbench/contrib/call/browser/meetingWidget.js';
import { AbstractCustomView, type ICustomViewElements } from '../../../../workbench/contrib/sessions/browser/customView.js';
import {
	formatMeetingDuration,
	formatMeetingTime,
	ILocalMeetingsService,
	IMeetingsService,
	type ActiveMeetingSummary,
	type MeetingEntry,
} from './meetings.js';
import { MeetingRoomActions } from './meetingRoomActions.js';
import './media/meetingsView.css';

type ScopeFilter = 'all' | 'local' | 'channels';

export const meetingsFocusedContext = 'sessionsMeetingsFocused';

function isToday(timestamp: number): boolean {
	const date = new Date(timestamp);
	const now = new Date();
	return date.getFullYear() === now.getFullYear()
		&& date.getMonth() === now.getMonth()
		&& date.getDate() === now.getDate();
}

export class MeetingsView extends AbstractCustomView {
	readonly title = constObservable(localize('meetings.title', 'Meetings'));
	private readonly listDisposables = this._register(new DisposableStore());
	private readonly liveDisposables = this._register(new DisposableStore());
	private readonly filterDisposables = this._register(new DisposableStore());
	private readonly query = observableValue(this, '');
	private readonly scope = observableValue<ScopeFilter>(this, 'all');
	private readonly shortDate = new Intl.DateTimeFormat(getNLSLanguage(), { month: 'short', day: 'numeric' });
	private readonly timeFormat = new Intl.DateTimeFormat(getNLSLanguage(), { hour: '2-digit', minute: '2-digit' });
	private readonly roomActions: MeetingRoomActions;

	private root!: HTMLElement;
	private search!: InputBox;
	private filterBar!: HTMLElement;
	private liveBanner!: HTMLElement;
	private statusLine!: HTMLElement;
	private listHost!: HTMLElement;
	private emptyState!: HTMLElement;
	private lastOpenedKey: string | undefined;
	private liveTimer: ReturnType<typeof setInterval> | undefined;

	constructor(
		@IMeetingsService private readonly meetings: IMeetingsService,
		@ILocalMeetingsService private readonly localMeetings: ILocalMeetingsService,
		@IContextKeyService private readonly contexts: IContextKeyService,
		@IContextMenuService private readonly contextMenus: IContextMenuService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@IDialogService private readonly dialogs: IDialogService,
		@INotificationService private readonly notifications: INotificationService,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		this.roomActions = instantiation.createInstance(MeetingRoomActions);
	}

	render(column: HTMLElement, { root, toolbar }: ICustomViewElements): void {
		const document = root.ownerDocument;
		this.root = root;
		this.root.classList.add('ash-meetings', 'ash-meetings-view');
		this.root.tabIndex = -1;

		const scoped = this._register(this.contexts.createScoped(root));
		scoped.createKey(meetingsFocusedContext, true);

		this.buildToolbar(document, toolbar);

		this.liveBanner = h(document, 'section', {
			className: 'ash-meetings-live',
			attributes: { 'aria-label': localize('meetings.activeSection', 'Active meeting') },
		});
		this.liveBanner.hidden = true;

		this.filterBar = h(document, 'div', {
			className: 'ash-meetings-filters',
			attributes: { role: 'group', 'aria-label': localize('meetings.filterScope', 'Filter meetings') },
		});

		this.statusLine = h(document, 'div', {
			className: 'ash-meetings-status',
			attributes: { role: 'status', 'aria-live': 'polite' },
		});

		this.listHost = h(document, 'div', { className: 'ash-meetings-groups' });
		this._register(addDisposableListener(this.listHost, 'keydown', event => this.handleListKeydown(event)));

		this.emptyState = this.buildEmptyState(document);

		column.append(this.liveBanner, this.filterBar, this.statusLine, this.listHost, this.emptyState);

		this._register(autorun(reader => {
			const active = this.meetings.activeMeeting.read(reader);
			this.renderLiveBanner(active);
		}));

		this._register(autorun(reader => {
			const entries = this.meetings.entries.read(reader);
			const loading = this.meetings.loadingChannels.read(reader);
			const error = this.meetings.channelError.read(reader);
			const filter = this.query.read(reader);
			const scope = this.scope.read(reader);
			this.renderFilters(scope);
			this.renderEntries(entries, filter, scope, loading, error);
		}));

		if (this.meetings.hasSpace) {
			void this.meetings.refreshChannelMeetings();
		}
	}

	private buildToolbar(document: Document, toolbar: HTMLElement): void {
		const controls = h(document, 'div', { className: 'ash-meetings-toolbar-controls' });
		toolbar.append(controls);

		const searchLabel = localize('meetings.search', 'Search meetings, speakers, notes…');
		this.search = this._register(new InputBox(controls, {
			type: 'search',
			presentation: 'search',
			placeholder: searchLabel,
			ariaLabel: searchLabel,
		}));
		this.search.element.classList.add('ash-meetings-search');
		this._register(addDisposableListener(this.search.inputElement, 'input', () => {
			this.query.set(this.search.value.trim().toLocaleLowerCase(), undefined);
		}));
		this._register(addDisposableListener(this.search.inputElement, 'keydown', event => {
			if (event.key === 'Escape' && this.search.value) {
				event.preventDefault();
				event.stopPropagation();
				this.search.value = '';
				this.query.set('', undefined);
			} else if (event.key === 'ArrowDown') {
				const first = this.listHost.querySelector<HTMLButtonElement>('.ash-meeting-row-open');
				if (first) {
					event.preventDefault();
					first.focus();
				}
			}
		}));

		const actions = h(document, 'div', { className: 'ash-meetings-toolbar-actions' });
		controls.append(actions);

		if (this.meetings.canCall) {
			const join = this._register(new Button(actions, {
				...defaultButtonStyles,
				presentation: 'secondary',
				label: localize('meetings.joinCall', 'Join Call'),
				icon: Lxicon.voiceMode,
			}));
			this._register(join.onDidClick(() => void this.runAction(() => this.roomActions.promptJoinCall())));
		}

		const create = this._register(new Button(actions, {
			...defaultButtonStyles,
			presentation: 'primary',
			label: localize('meetings.new', 'New Meeting'),
			icon: Lxicon.addLarge,
		}));
		this._register(create.onDidClick(() => void this.runAction(async () => {
			await this.meetings.startLocalMeeting(undefined, getWindow(this.root), this.localMeetings.canRecordAudio);
		})));

		const more = this._register(new Button(actions, {
			...defaultButtonStyles,
			presentation: 'quiet',
			iconOnly: true,
			icon: Lxicon.ellipsis,
			label: localize('meetings.moreActions', 'More meeting options'),
			title: localize('meetings.moreActions', 'More meeting options'),
		}));
		more.element.setAttribute('aria-haspopup', 'menu');
		more.element.setAttribute('aria-expanded', 'false');
		this._register(more.onDidClick(() => this.showMoreMenu(more)));
	}

	private showMoreMenu(trigger: Button): void {
		trigger.element.setAttribute('aria-expanded', 'true');
		const actions: IAction[] = [
			{
				id: 'meetings.menu.space',
				label: this.meetings.hasSpace
					? localize('meetings.menu.manageSpace', 'Team Space…')
					: localize('meetings.menu.connectSpace', 'Create or Join Team Space…'),
				tooltip: '',
				icon: Lxicon.collab,
				menuHint: this.meetings.hasSpace ? this.meetings.spaceName : undefined,
				enabled: true,
				run: () => this.runAction(() => this.roomActions.promptSpaceMenu()),
			},
			{
				id: 'meetings.menu.dictation',
				label: localize('meetings.menu.dictationSettings', 'Dictation Settings…'),
				tooltip: '',
				icon: Lxicon.mic,
				enabled: true,
				run: () => this.runAction(() => this.meetings.openDictationSettings()),
			},
		];
		this.contextMenus.showContextMenu({
			getAnchor: () => trigger.element,
			getActions: () => actions,
			autoSelectItem: true,
			menuTarget: { element: trigger.element },
			onHide: wasCancelled => {
				trigger.element.setAttribute('aria-expanded', 'false');
				if (wasCancelled) trigger.focus();
			},
		});
	}

	private buildEmptyState(document: Document): HTMLElement {
		const container = h(document, 'div', { className: 'ash-meetings-empty' });
		const iconWrap = h(document, 'div', { className: 'ash-meetings-empty-icon', attributes: { 'aria-hidden': 'true' } });
		appendIcon(Lxicon.calendarLarge, iconWrap);
		const heading = h(document, 'h2', {}, localize('meetings.emptyTitle', 'No meetings yet'));
		const description = h(document, 'p', {}, localize('meetings.emptyDescription', 'Start a local meeting to capture live transcription, AI minutes, and follow-up Ash tasks.'));
		const buttons = h(document, 'div', { className: 'ash-meetings-empty-actions' });
		const start = this._register(new Button(buttons, {
			...defaultButtonStyles,
			presentation: 'primary',
			label: localize('meetings.startLocal', 'Start Local Meeting'),
			icon: Lxicon.mic,
		}));
		this._register(start.onDidClick(() => void this.runAction(async () => {
			await this.meetings.startLocalMeeting(undefined, getWindow(this.root), this.localMeetings.canRecordAudio);
		})));
		if (this.meetings.canCall) {
			const join = this._register(new Button(buttons, {
				...defaultButtonStyles,
				presentation: 'secondary',
				label: localize('meetings.joinCall', 'Join Call'),
				icon: Lxicon.voiceMode,
			}));
			this._register(join.onDidClick(() => void this.runAction(() => this.roomActions.promptJoinCall())));
		}
		container.append(iconWrap, heading, description, buttons);
		container.hidden = true;
		return container;
	}

	private renderFilters(current: ScopeFilter): void {
		this.filterDisposables.clear();
		this.filterBar.replaceChildren();
		const hasSpace = this.meetings.hasSpace;
		this.filterBar.hidden = !hasSpace;
		if (!hasSpace) {
			if (current !== 'all') this.scope.set('all', undefined);
			return;
		}
		const options: readonly [ScopeFilter, string][] = [
			['all', localize('meetings.scope.all', 'All')],
			['local', localize('meetings.scope.local', 'Local')],
			['channels', localize('meetings.scope.channels', 'Space channels')],
		];
		for (const [value, label] of options) {
			const button = this.filterDisposables.add(new Button(this.filterBar, {
				...defaultButtonStyles,
				presentation: current === value ? 'secondary' : 'quiet',
				label,
			}));
			button.element.setAttribute('aria-pressed', String(current === value));
			button.element.classList.toggle('active', current === value);
			this.filterDisposables.add(button.onDidClick(() => this.scope.set(value, undefined)));
		}
	}

	private renderLiveBanner(active: ActiveMeetingSummary | undefined): void {
		this.liveDisposables.clear();
		if (this.liveTimer) {
			clearInterval(this.liveTimer);
			this.liveTimer = undefined;
		}
		this.liveBanner.replaceChildren();
		this.liveBanner.hidden = !active;
		if (!active) return;

		const document = this.root.ownerDocument;
		const dot = h(document, 'span', {
			className: active.kind === 'local' && active.state === 'paused' ? 'ash-meetings-live-dot paused' : 'ash-meetings-live-dot',
			attributes: { 'aria-hidden': 'true' },
		});
		const info = h(document, 'div', { className: 'ash-meetings-live-info' });
		const title = h(document, 'strong', { className: 'ash-meetings-live-title' }, active.title);
		const meta = h(document, 'span', { className: 'ash-meetings-live-meta' });

		const updateMeta = () => {
			if (active.kind === 'local') {
				const elapsed = formatMeetingTime(Math.max(0, Date.now() - active.startedAt));
				meta.textContent = active.state === 'recording'
					? localize('meetings.live.recording', 'Recording · {0}', elapsed)
					: localize('meetings.live.paused', 'Paused · {0}', elapsed);
			} else {
				const stateText = active.state === 'connected'
					? localize('meetings.live.connected', 'In call · {0} participants', active.participants)
					: active.state === 'reconnecting'
						? localize('meetings.live.reconnecting', 'Reconnecting…')
						: localize('meetings.live.connecting', 'Connecting…');
				meta.textContent = active.muted ? `${stateText} · ${localize('meetings.live.muted', 'Muted')}` : stateText;
			}
		};
		updateMeta();
		if (active.kind === 'local' && active.state === 'recording') {
			this.liveTimer = setInterval(updateMeta, 1000);
		}
		info.append(title, meta);

		const actions = h(document, 'div', { className: 'ash-meetings-live-actions' });
		const toggleLabel = active.kind === 'local'
			? (active.state === 'recording' ? localize('meetings.pause', 'Pause') : localize('meetings.resume', 'Resume'))
			: (active.muted ? localize('meetings.unmute', 'Unmute') : localize('meetings.mute', 'Mute'));
		const toggle = this.liveDisposables.add(new Button(actions, {
			...defaultButtonStyles,
			presentation: 'secondary',
			label: toggleLabel,
		}));
		this.liveDisposables.add(toggle.onDidClick(() => void this.runAction(() => this.meetings.toggleActivePauseOrMute(getWindow(this.root)))));

		const stop = this.liveDisposables.add(new Button(actions, {
			...defaultButtonStyles,
			presentation: 'quiet',
			label: active.kind === 'local' ? localize('meetings.end', 'End') : localize('meetings.leave', 'Leave'),
		}));
		this.liveDisposables.add(stop.onDidClick(() => void this.runAction(() => this.meetings.stopOrLeaveActive())));

		const open = this.liveDisposables.add(new Button(actions, {
			...defaultButtonStyles,
			presentation: 'primary',
			label: localize('meetings.openMeeting', 'Open Meeting'),
		}));
		this.liveDisposables.add(open.onDidClick(() => void this.runAction(() => this.meetings.openActiveMeeting())));

		this.liveBanner.append(dot, info, actions);
	}

	private renderEntries(
		entries: readonly MeetingEntry[],
		query: string,
		scope: ScopeFilter,
		loading: boolean,
		error: string | undefined,
	): void {
		this.listDisposables.clear();
		this.listHost.replaceChildren();

		const filtered = entries.filter(entry => {
			if (scope === 'local' && entry.kind !== 'local') return false;
			if (scope === 'channels' && entry.kind !== 'channel') return false;
			if (query && !entry.searchableText.includes(query)) return false;
			return true;
		});

		const statusParts: string[] = [];
		if (loading) statusParts.push(localize('meetings.loadingChannels', 'Loading space meetings…'));
		if (error) statusParts.push(error);
		if (query && filtered.length) statusParts.push(localize('meetings.resultCount', '{0} matching meetings', filtered.length));
		this.statusLine.textContent = statusParts.join(' · ');
		this.statusLine.hidden = !this.statusLine.textContent;

		const hasEntries = entries.length > 0;
		if (!filtered.length) {
			this.listHost.hidden = true;
			this.emptyState.hidden = hasEntries;
			if (hasEntries) {
				this.statusLine.hidden = false;
				this.statusLine.textContent = query
					? localize('meetings.noResults', 'No meetings match “{0}”.', this.search.value.trim())
					: localize('meetings.noScopeResults', 'No meetings in this view yet.');
			}
			return;
		}

		this.emptyState.hidden = true;
		this.listHost.hidden = false;

		const today: MeetingEntry[] = [];
		const earlier: MeetingEntry[] = [];
		for (const entry of filtered) {
			const startedAt = entry.kind === 'local' ? entry.startedAt : entry.info.startedAt;
			const live = entry.kind === 'local' ? entry.state !== 'ended' : entry.info.state !== 'ended';
			if (live || isToday(startedAt)) today.push(entry);
			else earlier.push(entry);
		}

		const document = this.root.ownerDocument;
		const appendGroup = (heading: string, rows: readonly MeetingEntry[]) => {
			if (!rows.length) return;
			const section = h(document, 'section', { className: 'ash-meetings-group' });
			section.append(h(document, 'h2', { className: 'ash-meetings-group-heading' }, heading));
			const list = h(document, 'ul', { className: 'ash-meetings-list', attributes: { role: 'list' } });
			for (const entry of rows) {
				list.append(this.renderRow(document, entry));
			}
			section.append(list);
			this.listHost.append(section);
		};

		appendGroup(localize('meetings.group.today', 'Today'), today);
		appendGroup(localize('meetings.group.earlier', 'Earlier'), earlier);
	}

	private renderRow(document: Document, entry: MeetingEntry): HTMLLIElement {
		const row = h(document, 'li', { className: 'ash-meeting-row' });
		row.dataset.meetingKey = entry.key;

		const openButton = h(document, 'button', {
			className: 'ash-meeting-row-open',
			attributes: { type: 'button' },
		});

		const iconTile = h(document, 'span', { className: 'ash-meeting-row-icon', attributes: { 'aria-hidden': 'true' } });
		appendIcon(entry.kind === 'local' ? Lxicon.mic : Lxicon.voiceMode, iconTile);

		const textWrap = h(document, 'span', { className: 'ash-meeting-row-text' });
		const title = entry.kind === 'local' ? entry.title : entry.info.title;
		const titleEl = h(document, 'span', { className: 'ash-meeting-row-title' }, title);

		const startedAt = entry.kind === 'local' ? entry.startedAt : entry.info.startedAt;
		const endedAt = entry.kind === 'local' ? entry.endedAt : entry.info.endedAt;
		const dateText = isToday(startedAt) ? this.timeFormat.format(new Date(startedAt)) : `${this.shortDate.format(new Date(startedAt))} · ${this.timeFormat.format(new Date(startedAt))}`;
		const durationText = endedAt > startedAt ? formatMeetingDuration(startedAt, endedAt) : undefined;
		const sourceText = entry.kind === 'local'
			? localize('meetings.source.local', 'Local')
			: `#${entry.channelName}`;
		const hostText = entry.kind === 'local' ? entry.host : entry.info.host;
		const metaText = [sourceText, dateText, durationText, hostText].filter(Boolean).join(' · ');
		const metaEl = h(document, 'span', { className: 'ash-meeting-row-meta' }, metaText);
		textWrap.append(titleEl, metaEl);

		const badges = h(document, 'span', { className: 'ash-meeting-row-badges' });
		if (entry.kind === 'local') {
			if (entry.state === 'recording') {
				badges.append(h(document, 'span', { className: 'ash-meeting-pill live' }, localize('meetings.badge.recording', 'Recording')));
			} else if (entry.state === 'paused') {
				badges.append(h(document, 'span', { className: 'ash-meeting-pill' }, localize('meetings.badge.paused', 'Paused')));
			}
			if (entry.hasMinutes) {
				badges.append(h(document, 'span', { className: 'ash-meeting-pill accent' }, localize('meetings.badge.minutes', 'Minutes')));
			} else if (entry.segmentCount > 0) {
				badges.append(h(document, 'span', { className: 'ash-meeting-pill' }, localize('meetings.badge.segments', '{0} lines', entry.segmentCount)));
			}
			if (entry.actionCount > 0) {
				badges.append(h(document, 'span', { className: 'ash-meeting-pill' }, localize('meetings.badge.actions', '{0} actions', entry.actionCount)));
			}
		} else {
			const state = entry.info.state;
			const pillClass = state === 'recording' ? 'ash-meeting-pill live' : 'ash-meeting-pill';
			badges.append(h(document, 'span', { className: pillClass }, meetingStateLabel(entry.info)));
		}

		openButton.append(iconTile, textWrap, badges);
		this.listDisposables.add(addDisposableListener(openButton, 'click', () => {
			this.lastOpenedKey = entry.key;
			if (entry.kind === 'local') {
				void this.runAction(() => this.meetings.openLocalMeeting(entry.id));
			} else {
				void this.runAction(() => this.meetings.openChannelMeeting(entry.ref, entry.info.title, entry.channelName));
			}
		}));
		row.append(openButton);

		if (entry.kind === 'local') {
			const actions = h(document, 'div', { className: 'ash-meeting-row-actions' });
			const renameBtn = this.listDisposables.add(new Button(actions, {
				...defaultButtonStyles,
				presentation: 'quiet',
				iconOnly: true,
				icon: Lxicon.edit,
				label: localize('meetings.rename', 'Rename Meeting'),
				title: localize('meetings.rename', 'Rename Meeting'),
			}));
			this.listDisposables.add(renameBtn.onDidClick(() => void this.runAction(() => this.renameLocalMeeting(entry.id, entry.title))));

			const deleteBtn = this.listDisposables.add(new Button(actions, {
				...defaultButtonStyles,
				presentation: 'quiet',
				iconOnly: true,
				icon: Lxicon.trash,
				label: localize('meetings.delete', 'Delete Meeting'),
				title: localize('meetings.delete', 'Delete Meeting'),
			}));
			this.listDisposables.add(deleteBtn.onDidClick(() => void this.runAction(() => this.deleteLocalMeeting(entry.id, entry.title))));
			row.append(actions);
		}

		return row;
	}

	private async renameLocalMeeting(id: string, currentTitle: string): Promise<void> {
		const next = await this.quickInput.input({
			title: localize('meetings.renameTitle', 'Rename meeting'),
			value: currentTitle,
			validateInput: async value => !value.trim() || value.trim().length > 120
				? localize('meetings.titleValidation', 'Enter a meeting title of 1–120 characters.')
				: undefined,
		});
		if (!next?.trim() || this.isDisposed) return;
		this.localMeetings.rename(id, next.trim());
		announceStatus(localize('meetings.renamed', 'Meeting renamed to {0}.', next.trim()));
	}

	private async deleteLocalMeeting(id: string, title: string): Promise<void> {
		const { confirmed } = await this.dialogs.confirm({
			custom: true,
			destructive: true,
			message: localize('meetings.confirmDelete', 'Delete “{0}”?', title),
			detail: localize('meetings.deleteDetail', 'Its local transcript, notes, and saved minutes will be removed from this device.'),
			primaryButton: localize('meetings.delete', 'Delete Meeting'),
		});
		if (!confirmed || this.isDisposed) return;
		await this.localMeetings.delete(id);
		announceStatus(localize('meetings.deleted', 'Deleted meeting “{0}”.', title));
	}

	private handleListKeydown(event: KeyboardEvent): void {
		const buttons = Array.from(this.listHost.querySelectorAll<HTMLButtonElement>('.ash-meeting-row-open'));
		if (!buttons.length) return;
		const active = this.root.ownerDocument.activeElement as HTMLElement | null;
		const currentRow = active?.closest<HTMLElement>('.ash-meeting-row');
		const currentButton = currentRow?.querySelector<HTMLButtonElement>('.ash-meeting-row-open');
		const index = currentButton ? buttons.indexOf(currentButton) : -1;
		if (event.key === 'ArrowDown') {
			event.preventDefault();
			buttons[Math.min(buttons.length - 1, index + 1)]?.focus();
		} else if (event.key === 'ArrowUp') {
			event.preventDefault();
			if (index <= 0) this.search.focus();
			else buttons[index - 1]?.focus();
		} else if (event.key === 'F2' && currentRow?.dataset.meetingKey?.startsWith('local:')) {
			event.preventDefault();
			const id = currentRow.dataset.meetingKey.slice('local:'.length);
			const local = this.localMeetings.get(id);
			if (local) void this.runAction(() => this.renameLocalMeeting(local.id, local.title));
		}
	}

	private async runAction(action: () => Promise<void>): Promise<void> {
		try {
			await action();
		} catch (error) {
			if (!this.isDisposed && !isCancellationError(error)) {
				this.notifications.error(toErrorMessage(error));
			}
		}
	}

	override focus(): void {
		if (this.lastOpenedKey) {
			const row = this.listHost.querySelector<HTMLButtonElement>(`[data-meeting-key="${CSS.escape(this.lastOpenedKey)}"] .ash-meeting-row-open`);
			this.lastOpenedKey = undefined;
			if (row) {
				row.focus();
				return;
			}
		}
		if (this.search) this.search.focus();
		else this.root?.focus();
	}

	layout(width: number, _height: number): void {
		this.root?.classList.toggle('narrow', width < 680);
	}

	getAccessibleContent(): string {
		const entries = this.meetings.entries.get();
		if (!entries.length) return localize('meetings.emptyTitle', 'No meetings yet');
		return [
			localize('meetings.title', 'Meetings'),
			...entries.map(entry => entry.kind === 'local'
				? `${entry.title} · ${localize('meetings.source.local', 'Local')} · ${entry.state}`
				: `${entry.info.title} · #${entry.channelName} · ${meetingStateLabel(entry.info)}`),
		].join('\n');
	}

	override dispose(): void {
		if (this.liveTimer) clearInterval(this.liveTimer);
		super.dispose();
	}
}
