import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { cancelOnDispose } from '../../../../base/common/cancellation.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { ICallService, MeetingAction, MeetingInfo, MeetingPermissions, MeetingSegment } from '../../../../platform/call/common/callService.js';
import type { ChannelReference } from '../../../../platform/collab/common/channelService.js';
import type { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { MeetingPermissionsEditor } from './meetingPermissions.js';

function transcript(document: Document, segments: readonly MeetingSegment[]): HTMLElement {
	const list = h(document, 'ol', { className: 'meeting-transcript' });
	for (const segment of [...segments].sort((a, b) => a.startMs - b.startMs || a.sequence - b.sequence)) {
		const seconds = Math.floor(segment.startMs / 1000);
		const time = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
		list.append(h(document, 'li', { attributes: { 'data-sequence': String(segment.sequence) } }, h(document, 'strong', {}, segment.speaker), h(document, 'time', {}, time), h(document, 'div', {}, segment.text)));
	}
	return list;
}

function followsLatest(list: HTMLElement | null): boolean {
	return !list || list.scrollHeight - list.clientHeight - list.scrollTop < 20;
}

/** A delayed microphone segment may sort above the statement currently being read. */
export function transcriptScroll(list: HTMLElement | null, live: boolean): (next: HTMLElement) => void {
	if (live && followsLatest(list)) return next => { next.scrollTop = next.scrollHeight; };
	const previous = list?.scrollTop ?? 0;
	const top = list?.getBoundingClientRect().top ?? 0;
	const anchor = list && previous > 0 ? Array.from(list.querySelectorAll<HTMLElement>('[data-sequence]')).find(row => row.getBoundingClientRect().bottom > top) : undefined;
	const offset = anchor ? anchor.getBoundingClientRect().top - top : 0;
	const sequence = anchor?.dataset.sequence;
	return next => {
		next.scrollTop = previous;
		if (!sequence) return;
		const row = next.querySelector('[data-sequence="' + sequence + '"]');
		if (row) next.scrollTop += row.getBoundingClientRect().top - next.getBoundingClientRect().top - offset;
	};
}

export function meetingStateLabel(meeting: MeetingInfo): string {
	switch (meeting.state) {
		case 'waiting': return localize('meeting.waiting', 'Waiting for confirmation ({0})', meeting.pending);
		case 'starting': return localize('meeting.starting', 'Connecting assistant…');
		case 'recording': return localize('meeting.recording', 'Transcribing');
		case 'ended': return localize('meeting.ended', 'Ended');
		case 'paused': return meeting.failure ? localize('meeting.interrupted', 'Transcription interrupted. Resume to retry.') : localize('meeting.paused', 'Paused');
	}
}

abstract class Panel extends Disposable {
	readonly element: HTMLElement;
	protected readonly controls = this._register(new DisposableStore());
	protected version = 0;

	constructor(protected readonly document: Document, protected readonly calls: ICallService) {
		super();
		this.element = h(document, 'section', { className: 'ash-meeting' });
		this.element.hidden = true;
	}

	clear(): void {
		this.version++;
		this.controls.clear();
		this.element.replaceChildren();
		this.element.hidden = true;
	}

	protected button(label: string, run: () => void): HTMLButtonElement {
		const button = h(this.document, 'button', { attributes: { type: 'button' } }, label);
		this.controls.add(addDisposableListener(button, 'click', run));
		return button;
	}
}

export class MeetingWidget extends Panel {
	readonly roomSettings: MeetingPermissionsEditor;
	private permissions?: MeetingPermissions;
	private settingsError = '';
	private readonly poll = this._register(new RunOnceScheduler(() => void this.read(), 1400));
	private channel: string | undefined;
	private meeting: MeetingInfo | undefined;
	private segments: MeetingSegment[] = [];
	private cursor = 0;
	private error = '';
	private editing = false;
	private draft = '';
	private unavailable = false;
	private busy = false;
	private previous = '';

	constructor(document: Document, calls: ICallService, private readonly quickInput: IQuickInputService) {
		super(document, calls);
		this.roomSettings = this._register(new MeetingPermissionsEditor(document, (permission, enabled) => {
			if (!this.calls.state?.canManage || !this.permissions || this.busy) return;
			void this.request({ type: 'setPermission', permission, enabled, expectedRevision: this.permissions.revision });
		}));
		this._register(calls.onDidChange(() => this.sync()));
		this.sync();
	}

	private sync(): void {
		const channel = this.calls.meeting && this.calls.state?.connection === 'connected' ? this.calls.state.channelId : undefined;
		if (channel === this.channel) {
			if (channel && this.previous) this.render();
			return;
		}
		this.clear();
		this.poll.cancel();
		this.channel = channel;
		this.permissions = undefined;
		this.settingsError = '';
		this.roomSettings.update(undefined, false, localize('meeting.loadingPermissions', 'Loading meeting permissions…'));
		this.meeting = undefined;
		this.cursor = 0;
		this.segments = [];
		this.previous = this.error = this.draft = '';
		this.unavailable = false;
		this.busy = this.editing = false;
		if (channel) this.poll.schedule(0);
	}

	private read(): Promise<void> {
		return this.request({ type: 'read', meetingId: this.meeting?.id ?? null, after: this.cursor });
	}

	private async request(action: MeetingAction): Promise<void> {
		if (!this.channel || !this.calls.meeting || this.busy) return;
		this.poll.cancel();
		const version = ++this.version;
		const change = action.type !== 'read';
		const focused = action.type === 'setPermission' ? this.document.activeElement : undefined;
		if (change) {
			if (action.type === 'setPermission') this.settingsError = '';
			this.busy = true;
			this.error = '';
			this.render();
		}
		let more = false;
		try {
			let page = await this.calls.meeting(action);
			if (this.isDisposed || version !== this.version) return;
			if (action.type === 'hostCandidates') {
				const info = page.meetings[0];
				if (info?.id !== action.meetingId || !info.canManage || info.hostRevision === undefined) return;
				if (!page.hostCandidates?.length) {
					this.error = localize('meeting.noCandidates', 'No other participant in the room has agreed to transcription.');
					return;
				}
				const candidates = page.hostCandidates;
				const picked = await this.quickInput.pick(candidates.map(member => ({
					label: member.name, memberId: member.id,
					description: member.name === info.host || candidates.some(other => other.id !== member.id && other.name === member.name) ? member.id : undefined,
				})), {
					title: localize('meeting.transferHost', 'Transfer host'),
					placeHolder: localize('meeting.chooseHost', 'The new host can resume transcription and generate shared minutes if the room allows it.'),
				}, cancelOnDispose(this.controls));
				if (!picked || this.isDisposed || version !== this.version) return;
				page = await this.calls.meeting({ type: 'transferHost', meetingId: info.id, memberId: picked.memberId, hostRevision: info.hostRevision });
				if (this.isDisposed || version !== this.version) return;
			}
			const meeting = page.meetings[0]?.state === 'ended' ? undefined : page.meetings[0];
			if (meeting?.id !== this.meeting?.id || !meeting?.canRead) {
				this.cursor = 0;
				this.segments = [];
			}
			this.meeting = meeting;
			this.permissions = page.permissions;
			this.unavailable = false;
			if (meeting || this.permissions?.transcription === false || (change && action.type !== 'setPermission')) { this.editing = false; this.draft = ''; }
			// Keep polling for consent and access changes while the user reads older speech.
			// Do not evict the visible rows from the bounded live preview until they return.
			const reading = this.segments.length + page.segments.length > 80 && !followsLatest(this.element.querySelector('.meeting-transcript'));
			if (page.segments.length && !reading && meeting?.canRead) {
				this.cursor = page.segments[page.segments.length - 1].sequence;
				this.segments = this.segments.concat(page.segments).slice(-80);
			}
			more = (!reading && page.hasMore) || !!(meeting?.canRead && action.type === 'read' && action.meetingId !== meeting.id);
		} catch (error) {
			if (this.isDisposed || version !== this.version) return;
			if (action.type === 'setPermission') {
				this.settingsError = localize('meeting.permissionFailed', 'Could not save the change. Check the current permissions and try again.');
				more = true;
			} else if (change) this.error = error instanceof Error ? error.message : localize('meeting.failed', 'Meeting unavailable.');
			else {
				this.unavailable = true;
				this.permissions = undefined;
				this.meeting = undefined;
				this.segments = [];
				this.cursor = 0;
			}
		} finally {
			if (!this.isDisposed && version === this.version) {
				this.busy = false;
				this.render();
				if (focused instanceof HTMLElement && this.roomSettings.element.contains(focused) && this.document.activeElement === this.document.body) focused.focus();
				this.poll.schedule(more ? 0 : this.unavailable ? 8000 : this.meeting ? 1200 : 3000);
			}
		}
	}

	private render(): void {
		const m = this.meeting;
		this.roomSettings.update(this.calls.state?.canManage ? this.permissions : undefined, this.busy, this.settingsError);
		const transcription = this.permissions?.transcription !== false;
		const key = JSON.stringify([m, transcription, this.cursor, this.busy, this.error, this.editing, this.unavailable, this.calls.state?.canManage]);
		if (key === this.previous) return;
		this.previous = key;
		const restore = transcriptScroll(this.element.querySelector('.meeting-transcript'), true);
		this.controls.clear();
		const doc = this.document;
		const actions = h(doc, 'div', { className: 'call-actions' });
		const notice = localize('meeting.notice', 'The host’s device transcribes microphone audio locally. Ash Cloud saves text for confirmed participants with channel access. If allowed, the host can send text to their configured model for minutes. No audio is saved.');
		const button = (label: string, action: MeetingAction) => actions.append(this.button(label, () => void this.request(action)));
		this.element.hidden = !m && !this.calls.state?.canManage && !this.unavailable && transcription;
		this.element.replaceChildren();
		if (this.unavailable) {
			this.element.append(h(doc, 'small', {}, localize('meeting.failed', 'Meeting unavailable.')));
			return;
		}
		if (!transcription) this.element.append(h(doc, 'small', {}, localize('meeting.transcriptionDisabled', 'The room owner has disabled transcription.')));
		if (m) {
			const meetingId = m.id;
			this.element.append(h(doc, 'strong', {}, m.title), h(doc, 'div', { attributes: { role: 'status' } }, meetingStateLabel(m)),
				h(doc, 'small', {}, localize('meeting.host', 'Host · {0}', m.host)));
			if (!m.confirmed) {
				this.element.append(h(doc, 'p', {}, notice));
				button(localize('meeting.agree', 'Agree'), { type: 'consent', meetingId, accept: true });
				button(localize('meeting.decline', 'Decline'), { type: 'consent', meetingId, accept: false });
			} else {
				button(localize('meeting.withdraw', 'Withdraw consent'), { type: 'consent', meetingId, accept: false });
			}
			if (m.canManage) {
				if (transcription && m.state === 'paused' && m.confirmed) button(localize('meeting.resume', 'Resume'), { type: 'resume', meetingId });
				else if (transcription && m.state !== 'paused') button(localize('meeting.pause', 'Pause'), { type: 'pause', meetingId });
				button(localize('meeting.stop', 'Stop transcription'), { type: 'stop', meetingId });
				if (m.hostRevision !== undefined) button(localize('meeting.transferHost', 'Transfer host'), { type: 'hostCandidates', meetingId });
			} else if (this.calls.state?.canManage && m.confirmed && m.hostRevision !== undefined) {
				button(localize('meeting.takeOver', 'Take over as host'), { type: 'takeOver', meetingId, hostRevision: m.hostRevision });
			}
			if (m.hostRevision !== undefined && (m.canManage || (this.calls.state?.canManage && m.confirmed))) {
				this.element.append(h(doc, 'small', {}, localize('meeting.changeHost', 'Changing hosts pauses transcription. The new host resumes it on their device.')));
			}
		} else if (transcription && this.editing) {
			const title = localize('meeting.title', 'Meeting title');
			const input = h(doc, 'input', { attributes: { placeholder: title, 'aria-label': title, maxlength: '120' } });
			input.value = this.draft;
			input.disabled = this.busy;
			this.controls.add(addDisposableListener(input, 'input', () => { this.draft = input.value; }));
			this.element.append(input, h(doc, 'p', {}, notice), h(doc, 'small', {}, localize('meeting.model', 'Install a local model in Settings → Dictation models before starting.')));
			actions.append(this.button(localize('meeting.confirm', 'Agree and start'), () => void this.request({
				type: 'start', operationId: generateUuid(), title: input.value.trim() || localize('meeting.default', 'Channel meeting'),
			})), this.button(localize('meeting.cancel', 'Cancel'), () => { this.editing = false; this.render(); }));
		} else if (transcription) {
			actions.append(this.button(localize('meeting.start', 'Start meeting transcription'), () => {
				this.editing = true;
				this.render();
				this.element.querySelector('input')?.focus();
			}));
		}
		for (const button of actions.querySelectorAll('button')) button.disabled = this.busy;
		this.element.append(actions);
		if (this.error) this.element.append(h(doc, 'div', { attributes: { role: 'alert' } }, this.error));
		if (this.segments.length) {
			const list = transcript(doc, this.segments);
			this.element.append(list);
			restore(list);
		}
	}
}

export class MeetingHistory extends Panel {
	constructor(document: Document, calls: ICallService, private readonly openEditor?: (ref: ChannelReference, entry: MeetingInfo) => void) {
		super(document, calls);
	}

	private entries: MeetingInfo[] = [];
	private segments: MeetingSegment[] = [];

	override clear(): void {
		super.clear();
		this.entries = [];
		this.segments = [];
	}

	async open(ref: ChannelReference, channelName: string, meetingId: string | null = null, more = false): Promise<void> {
		if (!this.calls.meetingHistory) return;
		if (more) super.clear(); else this.clear();
		const version = this.version;
		const doc = this.document;
		const heading = localize('meeting.historyTitle', '{0} · Meeting history', channelName);
		const close = this.button(localize('meeting.close', 'Close'), () => this.clear());
		this.element.hidden = false;
		this.element.append(h(doc, 'strong', {}, heading), close);
		try {
			const page = await this.calls.meetingHistory({ ...ref, meetingId, before: this.entries.at(-1)?.ordinal ?? 0, after: this.segments.at(-1)?.sequence ?? 0 });
			if (this.isDisposed || version !== this.version) return;
			if (meetingId) {
				this.segments.push(...page.segments);
				this.element.append(this.button(localize('meeting.back', 'All meetings'), () => void this.open(ref, channelName)),
					h(doc, 'strong', {}, page.meetings[0].title), transcript(doc, this.segments));
				if (!this.segments.length) this.element.append(localize('meeting.emptyText', 'No transcript yet.'));
			} else {
				this.entries.push(...page.meetings);
				for (const entry of this.entries) {
					const label = [entry.title, new Date(entry.startedAt).toLocaleString(), entry.host, meetingStateLabel(entry)].join(' · ');
					this.element.append(this.button(label, () => {
						if (this.openEditor) this.openEditor(ref, entry);
						else void this.open(ref, channelName, entry.id);
					}));
				}
				if (!this.entries.length) this.element.append(localize('meeting.empty', 'No meetings available.'));
			}
			if (page.hasMore) this.element.append(this.button(localize('meeting.more', 'Load more'), () => void this.open(ref, channelName, meetingId, true)));
		} catch {
			if (!this.isDisposed && version === this.version) this.element.append(localize('meeting.failed', 'Meeting unavailable.'));
		}
	}
}
