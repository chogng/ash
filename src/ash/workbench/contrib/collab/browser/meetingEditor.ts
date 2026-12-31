import { addDisposableListener, h, type IDimension } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { ICallService, type MeetingGap, type MeetingInfo, type MeetingMinutes, type MeetingNote, type MeetingSegment } from '../../../../platform/call/common/callService.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { IChannelService, type ChannelReference } from '../../../../platform/collab/common/channelService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { MeetingActions } from './meetingActions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import type { IResourceEditorInput } from '../../../common/editor.js';
import { meetingStateLabel, transcriptScroll } from '../../call/browser/meetingWidget.js';
import { MEETING_EDITOR_ID, MEETING_SCHEME } from '../common/collab.js';
import './media/meeting.css';

interface Reference extends ChannelReference {
	readonly memberId: string;
	readonly meetingId: string;
}

function isSegment(entry: MeetingSegment | MeetingGap): entry is MeetingSegment {
	return 'sequence' in entry;
}

function time(ms: number): string {
	const seconds = Math.floor(ms / 1000);
	return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

export class MeetingEditor extends EditorPane {
	readonly id = MEETING_EDITOR_ID;
	private root!: HTMLElement;
	private readonly page = this._register(new MutableDisposable<MeetingDocument>());

	constructor(
		@ICallService private readonly calls: ICallService,
		@IChannelService private readonly channels: IChannelService,
		@IConfigurationService private readonly config: IConfigurationService,
		@IInstantiationService private readonly services: IInstantiationService,
		@IThemeService theme: IThemeService,
		@IStorageService storage: IStorageService,
	) { super(MEETING_EDITOR_ID, theme, storage); }

	override create(parent: HTMLElement): void {
		this.root = h(parent.ownerDocument, 'div', { className: 'ash-meeting-editor', properties: { tabIndex: -1 } });
		parent.append(this.root);
		super.create(this.root);
		this._register(toDisposable(() => this.root.remove()));
	}

	override async setInput(input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		signal.throwIfAborted();
		this.clearInput();
		const parts = input.resource.path.slice(1).split('/').map(decodeURIComponent);
		if (input.resource.scheme !== MEETING_SCHEME || parts.length !== 5 || parts.some(part => !part)) throw new Error('Invalid meeting resource');
		const [serverUrl, spaceId, memberId, channelId, meetingId] = parts;
		const page = new MeetingDocument(this.root, this.calls, this.channels, this.config, this.services, { serverUrl, spaceId, memberId, channelId, meetingId });
		this.page.value = page;
		const abort = () => { if (this.page.value === page) this.clearInput(); };
		signal.addEventListener('abort', abort, { once: true });
		try { await page.load(); }
		finally { signal.removeEventListener('abort', abort); }
		signal.throwIfAborted();
	}

	override clearInput(): void { this.page.clear(); this.root?.replaceChildren(); }
	override layout(_dimension: IDimension): void { }
	override focus(): void { this.root.focus(); }
}

/** A read-only, account-bound view. No transcript is retained in editor input or a working copy. */
export class MeetingDocument extends Disposable {
	private readonly controls = this._register(new DisposableStore());
	private readonly poll = this._register(new RunOnceScheduler(() => void this.load(), 3000));
	private readonly doc: Document;
	private info?: MeetingInfo;
	private minutes?: MeetingMinutes;
	private segments: MeetingSegment[] = [];
	private gaps: readonly MeetingGap[] = [];
	private operation?: AbortController;
	private epoch = 0;
	private loading = false;
	private error = '';
	private choosing = false;
	private from = 0;
	private through = 0;
	private selected?: number;
	private readonly actions: MeetingActions;

	constructor(
		private readonly root: HTMLElement,
		private readonly calls: ICallService,
		private readonly channels: IChannelService,
		private readonly config: IConfigurationService,
		services: IInstantiationService,
		private readonly ref: Reference,
	) {
		super();
		this.doc = root.ownerDocument;
		this.actions = this._register(new MeetingActions(services, ref, calls, channels, () => this.render(), () => this.load()));
		const role = () => channels.space?.members.find(m => m.id === ref.memberId)?.role;
		let previousRole = role();
		this._register(channels.watch());
		this._register(channels.onDidChange(() => {
			if (!this.hasAccess()) this.revoke();
			else if (!this.info && !this.loading) this.poll.schedule(0);
			else if (this.info && previousRole !== role()) {
				if (this.info.canManage && !this.isOwner()) this.cancel();
				this.actions.clear();
				void this.load();
				this.render();
			}
			previousRole = role();
		}));
		this._register(config.onDidChangeConfiguration(event => {
			if (!event.affectsConfiguration(ChatAIDisabledSettingId)) return;
			if (!this.canGenerate()) this.cancel();
			this.actions.clear();
			void this.load();
			this.render();
		}));
	}

	private hasAccess(): boolean {
		const space = this.channels.space;
		return !this.isDisposed && !this.channels.error && space?.id === this.ref.spaceId && space.serverUrl === this.ref.serverUrl
			&& space.memberId === this.ref.memberId && space.members.some(m => m.id === space.memberId)
			&& space.channels.some(c => c.id === this.ref.channelId && (!c.memberIds || c.memberIds.includes(space.memberId)));
	}

	private isOwner(): boolean {
		return !!this.channels.space?.members.some(m => m.id === this.ref.memberId && m.role === 'owner');
	}

	private canGenerate(): boolean {
		return this.isOwner() && !!this.info?.canManage && this.info.state === 'ended' && this.segments.length > 0 && this.calls.canStart !== false
			&& !!this.calls.summarizeMeeting && !this.config.getValue<boolean>(ChatAIDisabledSettingId);
	}

	private cancel(): void {
		this.operation?.abort();
		this.operation = undefined;
		this.choosing = false;
		this.error = '';
	}

	private revoke(): void {
		this.epoch++;
		this.loading = false;
		this.cancel();
		this.controls.clear();
		this.poll.cancel();
		this.actions.clear();
		this.info = this.minutes = undefined;
		this.segments = [];
		this.gaps = [];
		this.root.replaceChildren(h(this.doc, 'p', { attributes: { role: 'status' } }, localize('meeting.access', 'Meeting unavailable. Check your connection and channel access.')));
		if (!this.isDisposed) this.poll.schedule(8000);
	}

	override dispose(): void {
		this.epoch++;
		this.cancel();
		this.root.replaceChildren();
		super.dispose();
	}

	async load(): Promise<void> {
		const epoch = ++this.epoch;
		this.loading = true;
		if (!this.info) this.root.textContent = localize('meeting.loading', 'Loading meeting…');
		try {
			if (!this.channels.space) await this.channels.refresh();
			if (this.isDisposed || epoch !== this.epoch) return;
			if (!this.hasAccess() || !this.calls.meetingHistory) { this.revoke(); return; }
			const { serverUrl, spaceId, channelId, meetingId } = this.ref;
			const read = (after: number) => this.calls.meetingHistory!({ serverUrl, spaceId, channelId, meetingId, before: 0, after });
			const first = await read(0);
			if (epoch !== this.epoch || this.isDisposed) return;
			const info = first.meetings[0];
			if (!this.hasAccess() || !info?.canRead || info.id !== meetingId || (first.readerId && first.readerId !== this.ref.memberId)) { this.revoke(); return; }
			const tail = this.segments.at(-1)?.sequence ?? 0;
			const added: MeetingSegment[] = [];
			let page = first;
			let cursor = tail;
			for (; ;) {
				for (const segment of page.segments) {
					if (segment.sequence <= cursor) continue;
					added.push(segment);
					cursor = segment.sequence;
				}
				if (!page.hasMore) break;
				page = await read(cursor);
				if (this.isDisposed || epoch !== this.epoch) return;
				if (!this.hasAccess() || (page.readerId && page.readerId !== this.ref.memberId) || page.meetings[0]?.id !== meetingId || !page.meetings[0].canRead) { this.revoke(); return; }
				if (page.hasMore && (page.segments.at(-1)?.sequence ?? 0) <= cursor) throw new Error('Invalid meeting cursor');
			}
			const changed = this.actions.sync(first) || !!added.length || this.info?.state !== info.state || this.info.canManage !== info.canManage
				|| this.info.pending !== info.pending || this.info.host !== info.host || this.info.failure !== info.failure
				|| this.minutes?.version !== first.minutes?.version || JSON.stringify(first.gaps ?? []) !== JSON.stringify(this.gaps);
			this.info = info;
			this.segments.push(...added);
			this.minutes = first.minutes;
			this.gaps = first.gaps ?? [];
			if (!this.canGenerate()) this.cancel();
			if (changed) this.render();
			this.poll.schedule(info.state === 'ended' ? 15000 : 3000);
		} catch {
			if (!this.isDisposed && epoch === this.epoch) this.revoke();
		} finally {
			if (epoch === this.epoch) this.loading = false;
		}
	}

	private async generate(): Promise<void> {
		if (!this.calls.summarizeMeeting || !this.hasAccess() || !this.canGenerate() || this.operation) return;
		const { serverUrl, spaceId, channelId, meetingId } = this.ref;
		const controller = this.operation = new AbortController();
		this.error = '';
		this.render();
		try {
			const minutes = await this.calls.summarizeMeeting({
				serverUrl, spaceId, channelId, meetingId, expectedVersion: this.minutes?.version ?? 0,
				fromSequence: this.from, throughSequence: this.through,
			}, controller.signal);
			if (!this.hasAccess() || this.operation !== controller) return;
			this.epoch++;
			this.loading = false;
			this.minutes = minutes;
			this.choosing = false;
		} catch {
			if (!this.isDisposed && this.operation === controller) {
				this.error = localize('meeting.retryHelp', 'Could not save minutes. Check the configured model or retry a shorter range. The transcript is still available.');
			}
		} finally {
			if (!this.isDisposed && this.operation === controller) {
				this.operation = undefined;
				this.render();
				this.poll.schedule(3000);
			}
		}
	}

	private button(parent: HTMLElement, label: string, run: () => void, presentation: 'primary' | 'secondary' | 'quiet' = 'secondary'): Button {
		const button = this.controls.add(new Button(parent, { ...defaultButtonStyles, presentation, label }));
		this.controls.add(button.onDidClick(run));
		return button;
	}

	private range(parent: HTMLElement): void {
		if (!this.choosing) {
			this.button(parent, this.minutes ? localize('meeting.regenerate', 'Regenerate minutes') : localize('meeting.generate', 'Generate minutes'), () => {
				this.from = this.segments[0].sequence;
				this.through = this.segments[this.segments.length - 1].sequence;
				this.choosing = true;
				this.render();
				this.root.querySelector('select')?.focus();
			}, this.minutes ? 'secondary' : 'primary');
			return;
		}
		if (this.operation) {
			parent.append(h(this.doc, 'span', { attributes: { role: 'status' } }, localize('meeting.generating', 'Generating minutes…')));
		} else {
			parent.append(h(this.doc, 'p', {}, localize('meeting.disclosure', 'Send the selected transcript to the configured model. Saved minutes will be visible to authorized attendees.')));
			const select = (name: string, value: number) => {
				const field = h(this.doc, 'select', { attributes: { 'aria-label': name } });
				for (const segment of this.segments) {
					const option = h(this.doc, 'option', {}, time(segment.startMs) + ' · ' + segment.speaker + ' · ' + segment.text.slice(0, 36));
					option.value = String(segment.sequence);
					option.selected = value === segment.sequence;
					field.append(option);
				}
				parent.append(h(this.doc, 'label', {}, name, field));
				return field;
			};
			const from = select(localize('meeting.from', 'From'), this.from);
			const through = select(localize('meeting.through', 'Through'), this.through);
			const save = this.button(parent, this.error ? localize('meeting.retry', 'Retry') : localize('meeting.save', 'Generate and save'), () => void this.generate(), 'primary');
			const update = () => {
				this.from = Number(from.value);
				this.through = Number(through.value);
				save.enabled = this.from <= this.through;
			};
			this.controls.add(addDisposableListener(from, 'change', update));
			this.controls.add(addDisposableListener(through, 'change', update));
			update();
		}
		this.button(parent, localize('meeting.cancel', 'Cancel'), () => { this.cancel(); this.render(); }, 'quiet');
		if (this.error) parent.append(h(this.doc, 'p', { attributes: { role: 'alert' } }, this.error));
	}

	private reveal(sequence: number): void {
		const row = this.root.querySelector<HTMLElement>('[data-sequence="' + sequence + '"]');
		if (!row) return;
		this.root.querySelector('.meeting-source-selected')?.classList.remove('meeting-source-selected');
		row.classList.add('meeting-source-selected');
		this.selected = sequence;
		row.focus({ preventScroll: true });
		row.scrollIntoView?.({ block: 'center' });
	}

	private render(): void {
		const info = this.info;
		if (!info) return;
		const doc = this.doc;
		const active = doc.activeElement;
		const field = active?.tagName === 'TEXTAREA' && this.root.contains(active) ? active as HTMLTextAreaElement : undefined;
		const selection = field && [field.selectionStart, field.selectionEnd];
		const scrolled = this.root.querySelector<HTMLElement>('.meeting-speech');
		const stacked = this.root.scrollHeight > this.root.clientHeight && scrolled && scrolled.scrollHeight <= scrolled.clientHeight;
		const restore = transcriptScroll(stacked ? this.root : scrolled, !!scrolled && info.state !== 'ended');
		const notesTop = this.root.querySelector<HTMLElement>('.meeting-notes')?.scrollTop ?? 0;
		this.controls.clear();
		const heading = h(doc, 'header', {}, h(doc, 'h1', {}, info.title),
			h(doc, 'div', { className: 'meeting-meta' }, [this.channels.space?.channels.find(c => c.id === this.ref.channelId)?.name,
			new Date(info.startedAt).toLocaleString(), localize('meeting.host', 'Host · {0}', info.host),
			info.endedAt ? time(info.endedAt - info.startedAt) : meetingStateLabel(info)].join(' · ')));
		const grid = h(doc, 'div', { className: 'meeting-columns' });
		const notes = h(doc, 'section', { className: 'meeting-notes' });
		const speech = h(doc, 'section', { className: 'meeting-speech' });
		grid.append(notes, speech);
		this.root.replaceChildren(heading, grid);
		const sources = new Map(this.segments.map(s => [s.sequence, s]));
		const minutes = this.minutes;
		notes.append(h(doc, 'h2', {}, localize('meeting.editor', 'Meeting notes')));
		if (minutes) {
			notes.append(h(doc, 'p', { className: 'meeting-meta' }, localize('meeting.version', 'AI draft · v{0} · {1}', minutes.version, new Date(minutes.createdAt).toLocaleString())));
			if (minutes.fromSequence !== this.segments[0]?.sequence || minutes.throughSequence !== this.segments.at(-1)?.sequence) {
				notes.append(h(doc, 'p', {}, localize('meeting.partial', 'These minutes cover a selected part of the transcript.')));
			}
		} else {
			notes.append(h(doc, 'p', { className: 'meeting-meta' }, info.state === 'ended'
				? localize('meeting.noNotes', 'No minutes have been saved.')
				: localize('meeting.after', 'Minutes are available after transcription ends.')));
		}
		if (this.canGenerate()) {
			const controls = h(doc, 'div', { className: 'meeting-generation' });
			notes.append(controls);
			this.range(controls);
		}
		const cite = (row: HTMLElement, item: MeetingNote) => {
			for (const seq of item.sources) {
				const source = sources.get(seq);
				if (!source) continue;
				const link = this.button(row, source.speaker + ' · ' + time(source.startMs), () => this.reveal(seq), 'quiet');
				link.icon = Lxicon.link;
				link.element.title = localize('meeting.source', 'Jump to {0} at {1}', source.speaker, time(source.startMs));
			}
		};
		this.actions.render(notes, info, minutes, this.segments,
			this.calls.canStart !== false && !this.config.getValue<boolean>(ChatAIDisabledSettingId), cite);
		if (minutes) {
			for (const [kind, title] of [['summary', localize('meeting.summary', 'Summary')], ['decision', localize('meeting.decisions', 'Decisions')], ['action', localize('meeting.actions', 'Action items')]] as const) {
				const items = minutes.items.filter(note => note.kind === kind);
				notes.append(h(doc, 'h3', {}, title));
				if (!items.length) notes.append(h(doc, 'p', { className: 'meeting-meta' }, localize('meeting.none', 'None recorded.')));
				for (const item of items) {
					const row = h(doc, 'div', { className: 'meeting-note' }, h(doc, 'p', {}, item.text));
					notes.append(row);
					cite(row, item);
					if (kind === 'action') this.actions.renderTask(row, item, minutes.items.indexOf(item), minutes.version);
				}
			}
		}
		speech.append(h(doc, 'h2', {}, localize('meeting.transcript', 'Transcript')));
		if (!this.segments.length) speech.append(h(doc, 'p', {}, localize('meeting.emptyText', 'No transcript yet.')));
		const timeline = [...this.segments, ...this.gaps].sort((a, b) => a.startMs - b.startMs);
		for (const segment of timeline) {
			if (!isSegment(segment)) {
				const label = segment.endMs ? localize('meeting.gap', 'Transcription gap · {0} – {1}', time(segment.startMs), time(segment.endMs))
					: localize('meeting.pausedAt', 'Transcription paused · {0}', time(segment.startMs));
				speech.append(h(doc, 'p', { className: 'meeting-gap' }, label));
				continue;
			}
			const row = h(doc, 'div', { className: 'meeting-line', properties: { tabIndex: -1 } },
				h(doc, 'time', {}, time(segment.startMs)), h(doc, 'strong', {}, segment.speaker), h(doc, 'p', {}, segment.text));
			row.dataset.sequence = String(segment.sequence);
			row.classList.toggle('meeting-source-selected', this.selected === segment.sequence);
			speech.append(row);
		}
		restore(stacked ? this.root : speech);
		notes.scrollTop = notesTop;
		if (field && selection) {
			const next = Array.from(notes.querySelectorAll('textarea')).find(t => t.getAttribute('aria-label') === field.getAttribute('aria-label'));
			next?.focus({ preventScroll: true });
			next?.setSelectionRange(selection[0], selection[1]);
		}
	}
}
