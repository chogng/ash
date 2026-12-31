import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { ICallService, MeetingAction, MeetingInfo, MeetingSegment } from '../../../../platform/call/common/callService.js';
import type { ChannelReference } from '../../../../platform/collab/common/channelService.js';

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

	constructor(document: Document, calls: ICallService) {
		super(document, calls);
		this._register(calls.onDidChange(() => this.sync()));
		this.sync();
	}

	private sync(): void {
		const channel = this.calls.meeting && this.calls.state?.connection === 'connected' ? this.calls.state.channelId : undefined;
		if (channel === this.channel) return;
		this.clear();
		this.poll.cancel();
		this.channel = channel;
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
		if (change) {
			this.busy = true;
			this.error = '';
			this.render();
		}
		let more = false;
		try {
			const page = await this.calls.meeting(action);
			if (this.isDisposed || version !== this.version) return;
			const meeting = page.meetings[0]?.state === 'ended' ? undefined : page.meetings[0];
			if (meeting?.id !== this.meeting?.id || !meeting?.canRead) {
				this.cursor = 0;
				this.segments = [];
			}
			this.meeting = meeting;
			this.unavailable = false;
			if (meeting || change) { this.editing = false; this.draft = ''; }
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
			if (change) this.error = error instanceof Error ? error.message : localize('meeting.failed', 'Meeting unavailable.');
			else {
				this.unavailable = true;
				this.meeting = undefined;
				this.segments = [];
				this.cursor = 0;
			}
		} finally {
			if (!this.isDisposed && version === this.version) {
				this.busy = false;
				this.render();
				this.poll.schedule(more ? 0 : this.unavailable ? 8000 : this.meeting ? 1200 : 3000);
			}
		}
	}

	private render(): void {
		const m = this.meeting;
		const key = JSON.stringify([m, this.cursor, this.busy, this.error, this.editing, this.unavailable, this.calls.state?.canManage]);
		if (key === this.previous) return;
		this.previous = key;
		const restore = transcriptScroll(this.element.querySelector('.meeting-transcript'), true);
		this.controls.clear();
		const doc = this.document;
		const actions = h(doc, 'div', { className: 'call-actions' });
		const notice = localize('meeting.notice', 'The host’s device transcribes microphone audio locally. Ash Cloud saves text for confirmed participants with channel access. The host can send text to their configured model for minutes. No audio is saved.');
		const button = (label: string, action: MeetingAction) => actions.append(this.button(label, () => void this.request(action)));
		this.element.hidden = !m && !this.calls.state?.canManage && !this.unavailable;
		this.element.replaceChildren();
		if (this.unavailable) {
			this.element.append(h(doc, 'small', {}, localize('meeting.failed', 'Meeting unavailable.')));
			return;
		}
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
				if (m.state === 'paused' && m.confirmed) button(localize('meeting.resume', 'Resume'), { type: 'resume', meetingId });
				else if (m.state !== 'paused') button(localize('meeting.pause', 'Pause'), { type: 'pause', meetingId });
				button(localize('meeting.stop', 'Stop transcription'), { type: 'stop', meetingId });
			}
		} else if (this.editing) {
			const title = localize('meeting.title', 'Meeting title');
			const input = h(doc, 'input', { attributes: { placeholder: title, 'aria-label': title, maxlength: '120' } });
			input.value = this.draft;
			input.disabled = this.busy;
			this.controls.add(addDisposableListener(input, 'input', () => { this.draft = input.value; }));
			this.element.append(input, h(doc, 'p', {}, notice), h(doc, 'small', {}, localize('meeting.model', 'Install a local model in Settings → Dictation models before starting.')));
			actions.append(this.button(localize('meeting.confirm', 'Agree and start'), () => void this.request({
				type: 'start', operationId: generateUuid(), title: input.value.trim() || localize('meeting.default', 'Channel meeting'),
			})), this.button(localize('meeting.cancel', 'Cancel'), () => { this.editing = false; this.render(); }));
		} else {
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
