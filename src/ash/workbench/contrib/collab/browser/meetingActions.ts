import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { ICallService, MeetingAssignment, MeetingInfo, MeetingMinutes, MeetingNote, MeetingPage, MeetingReference, MeetingSegment } from '../../../../platform/call/common/callService.js';
import type { IChannelService } from '../../../../platform/collab/common/channelService.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { appendMeetingNotes, quotedText } from './meetingPublish.js';
import { MeetingTasks, workspaceLabel, type MeetingWorkspace } from './meetingTasks.js';

type Share = { title: string; text: string; sections?: readonly { name: string; text: string; }[]; selected?: number; } & (
	| { purpose: 'shareMinutes'; version: number; }
	| { purpose: 'shareAnswer' | undefined; version?: never; }
);
type Draft = { claimId: string; text: string; target?: MeetingWorkspace; };

export class MeetingActions extends Disposable {
	private readonly controls = this._register(new DisposableStore());
	private readonly tasks: MeetingTasks;
	private working?: AbortController;
	private asking = false;
	private querying = false;
	private revealShare = false;
	private question = '';
	private answer?: readonly MeetingNote[];
	private share?: Share;
	private draft?: Draft;
	private status = '';
	private error = '';
	private claims: readonly MeetingAssignment[] = [];
	private enabled = false;
	private questionsAllowed = true;
	private sharingAllowed = true;
	private version?: number;
	private ai = false;
	private title = '';

	constructor(
		private readonly services: IInstantiationService,
		private readonly ref: MeetingReference,
		private readonly calls: ICallService,
		private readonly channels: IChannelService,
		private readonly changed: () => void,
		private readonly refresh: () => Promise<void>,
	) {
		super();
		this.tasks = new MeetingTasks(services, ref);
	}

	private get canWrite(): boolean {
		const role = this.channels.space?.members.find(m => m.id === this.ref.memberId)?.role;
		return this.enabled && (role === 'owner' || role === 'editor');
	}

	sync(page: MeetingPage, permissions = page.permissions): boolean {
		const enabled = page.readerId === this.ref.memberId;
		const claims = page.assignments ?? [];
		const questions = permissions?.questions !== false;
		const sharing = permissions?.sharing !== false;
		const changed = this.enabled !== enabled || this.questionsAllowed !== questions || this.sharingAllowed !== sharing
			|| JSON.stringify(claims) !== JSON.stringify(this.claims);
		this.questionsAllowed = questions;
		this.sharingAllowed = sharing;
		if (!questions) {
			if (this.querying) this.working?.abort();
			this.asking = false;
			this.answer = undefined;
			this.question = '';
		}
		if (this.share?.purpose && (!sharing || (!questions && this.share.purpose === 'shareAnswer'))) {
			this.share = undefined;
			this.revealShare = false;
		}
		if (this.enabled && !enabled) this.clear();
		this.enabled = enabled;
		this.claims = claims;
		if (this.draft && !claims.some(c => c.claimId === this.draft?.claimId && c.memberId === this.ref.memberId)) this.draft = undefined;
		return changed;
	}

	clear(): void {
		this.working?.abort();
		this.working = undefined;
		this.answer = this.share = this.draft = undefined;
		this.question = this.error = this.status = this.title = '';
		this.asking = this.querying = this.enabled = false;
		this.claims = [];
		this.controls.clear();
	}

	override dispose(): void { this.clear(); super.dispose(); }

	private async run(failure: string, action: (signal: AbortSignal) => Promise<void>): Promise<void> {
		if (this.working || this.isDisposed || !this.enabled) return;
		const operation = this.working = new AbortController();
		this.error = this.status = '';
		this.changed();
		try {
			await action(operation.signal);
		} catch {
			if (!operation.signal.aborted) {
				this.error = failure;
				await this.refresh();
			}
		} finally {
			if (this.working === operation) {
				this.working = undefined;
				this.querying = false;
				this.changed();
			}
		}
	}

	private button(parent: HTMLElement, label: string, run: () => void, primary = false): Button {
		const button = this.controls.add(new Button(parent, { ...defaultButtonStyles, label, presentation: primary ? 'primary' : 'secondary' }));
		button.enabled = !this.working;
		this.controls.add(button.onDidClick(run));
		return button;
	}

	private field(parent: HTMLElement, label: string, value: string, update: (value: string) => void): HTMLTextAreaElement {
		const input = h(parent.ownerDocument, 'textarea', { attributes: { 'aria-label': label, rows: '3' } });
		input.value = value;
		this.controls.add(addDisposableListener(input, 'input', () => update(input.value)));
		parent.append(h(parent.ownerDocument, 'label', {}, label, input));
		return input;
	}

	private preview(share: Share): void {
		this.share = share;
		this.revealShare = true;
		this.error = this.status = '';
		this.changed();
	}

	private async authorize(signal: AbortSignal, draft: Share): Promise<void> {
		const { serverUrl, spaceId, channelId, meetingId, memberId } = this.ref;
		// Private follow-up task results use ordinary channel editing access.
		const { purpose, version } = draft;
		const page = await this.calls.meetingHistory!({ serverUrl, spaceId, channelId, meetingId, after: 0, before: 0, purpose });
		signal.throwIfAborted();
		const space = this.channels.space;
		if (!this.canWrite || this.share !== draft || (purpose && page.permissions?.sharing === false) ||
			(purpose === 'shareAnswer' && page.permissions?.questions === false) ||
			this.channels.error || space?.memberId !== memberId || space.id !== spaceId || space.serverUrl !== serverUrl ||
			page.readerId !== memberId || page.meetings[0]?.id !== meetingId || !page.meetings[0].canRead ||
			(version !== undefined && page.minutes?.version !== version)) throw new Error('Meeting access changed');
	}

	private renderShare(parent: HTMLElement, draft: Share): void {
		const doc = parent.ownerDocument;
		const name = this.channels.space?.channels.find(c => c.id === this.ref.channelId)?.name ?? '';
		const panel = h(doc, 'div', { className: 'meeting-panel' });
		parent.append(panel);
		panel.append(h(doc, 'strong', {}, localize('meeting.publishTo', 'Append to {0} · Arkdown notes', name)),
			h(doc, 'p', {}, localize('meeting.audience', 'Everyone with access to channel notes can read this, including people who missed the meeting. Review the text before sharing.')));
		if (draft.sections) {
			const label = localize('meeting.scope', 'Content to share');
			const select = h(doc, 'select', { attributes: { 'aria-label': label } });
			for (const section of draft.sections) select.append(h(doc, 'option', {}, section.name));
			select.selectedIndex = draft.selected ?? 0;
			select.disabled = !!this.working;
			this.controls.add(addDisposableListener(select, 'change', () => {
				draft.selected = select.selectedIndex;
				draft.text = draft.sections![select.selectedIndex].text;
				this.changed();
			}));
			panel.append(h(doc, 'label', {}, label, select));
		}
		const field = this.field(panel, localize('meeting.excerpt', 'Text to share'), draft.text, text => { draft.text = text; save.enabled = !!text.trim(); });
		field.rows = 6;
		if (this.revealShare && !this.working) {
			this.revealShare = false;
			queueMicrotask(() => { if (field.isConnected) { field.focus(); panel.scrollIntoView({ block: 'nearest' }); } });
		}
		field.disabled = !!this.working;
		const save = this.button(panel, localize('meeting.publish', 'Append to channel notes'), () => {
			if (!this.canWrite || this.share !== draft || !draft.text.trim()) return;
			const markdown = '## ' + quotedText(this.title) + ' · ' + quotedText(draft.title) + '\n\n' +
				draft.text.split(/\r?\n/u).filter(line => line.trim()).map(line => '- ' + quotedText(line)).join('\n');
			void this.run(localize('meeting.publishFailed', 'Could not confirm the update. Check channel notes and permissions before retrying.'), async signal => {
				await appendMeetingNotes(this.services, this.ref, markdown, signal, () => this.authorize(signal, draft));
				signal.throwIfAborted();
				this.share = undefined;
				this.status = localize('meeting.published', 'Added to channel notes.');
			});
		}, true);
		save.enabled = !this.working && !!draft.text.trim();
		this.button(panel, localize('meeting.cancel', 'Cancel'), () => { this.share = undefined; this.changed(); });
	}

	render(parent: HTMLElement, info: MeetingInfo, minutes: MeetingMinutes | undefined, segments: readonly MeetingSegment[], ai: boolean,
		cite: (row: HTMLElement, note: MeetingNote) => void): void {
		this.controls.clear();
		if (!this.enabled) return;
		this.ai = ai;
		this.title = info.title;
		this.version = minutes?.version;
		if (this.share?.version && this.share.version !== this.version) this.share = undefined;
		const doc = parent.ownerDocument;
		const header = h(doc, 'div', { className: 'meeting-tools' });
		parent.append(header);
		if (ai && this.questionsAllowed && this.calls.askMeeting && segments.length) {
			this.button(header, this.asking ? localize('meeting.closeAsk', 'Close Q&A') : localize('meeting.ask', 'Ask about this meeting'), () => {
				this.asking = !this.asking;
				if (!this.asking) { this.answer = undefined; this.question = ''; }
				this.changed();
			});
		}
		if (this.canWrite && this.sharingAllowed && minutes) {
			this.button(header, localize('meeting.shareMinutes', 'Share minutes'), () => {
				const labels = { summary: localize('meeting.summary', 'Summary'), decision: localize('meeting.decisions', 'Decisions'), action: localize('meeting.actions', 'Action items') };
				const text = minutes.items.map(n => labels[n.kind] + ' · ' + n.text).join('\n');
				const sections = [{ name: localize('meeting.full', 'All minutes'), text }];
				for (const [kind, name] of Object.entries(labels)) {
					const excerpt = minutes.items.filter(n => n.kind === kind).map(n => name + ' · ' + n.text).join('\n');
					if (excerpt) sections.push({ name, text: excerpt });
				}
				this.preview({ purpose: 'shareMinutes', title: localize('meeting.editor', 'Meeting notes'), version: minutes.version, text, sections });
			});
		}
		if (this.working) header.append(h(doc, 'span', { attributes: { role: 'status' } }, localize('meeting.working', 'Working…')));
		if (this.error) parent.append(h(doc, 'p', { attributes: { role: 'alert' } }, this.error));
		if (this.status) parent.append(h(doc, 'p', { attributes: { role: 'status' } }, this.status));
		if (this.share && this.canWrite) this.renderShare(parent, this.share);
		if (this.asking && ai && segments.length && this.calls.askMeeting) {
			const panel = h(doc, 'div', { className: 'meeting-panel' });
			parent.append(panel);
			panel.append(h(doc, 'p', { className: 'meeting-meta' }, localize('meeting.privacy', 'Send your question and this transcript to the configured model. Only you see the answer. No tools run.')));
			const input = this.field(panel, localize('meeting.question', 'Question'), this.question, value => { this.question = value; ask.enabled = !!value.trim(); });
			input.disabled = !!this.working;
			const ask = this.button(panel, localize('meeting.askNow', 'Ask privately'), () => {
				const question = input.value.trim();
				if (!question) return;
				this.answer = undefined;
				this.querying = true;
				void this.run(localize('meeting.askFailed', 'Could not answer this question. Check the model and meeting access.'), async signal => {
					const items = await this.calls.askMeeting!({ ...this.ref, question, fromSequence: segments[0].sequence, throughSequence: segments.at(-1)!.sequence }, signal);
					signal.throwIfAborted();
					this.answer = items;
				});
			}, true);
			ask.enabled = !this.working && !!this.question.trim();
			if (this.querying) this.button(panel, localize('meeting.cancel', 'Cancel'), () => {
				this.working?.abort();
				this.working = undefined;
				this.querying = false;
				this.changed();
			}).enabled = true;
			if (this.answer) {
				if (!this.answer.length) panel.append(h(doc, 'p', {}, localize('meeting.noEvidence', 'No supporting statement was found in this transcript.')));
				for (const note of this.answer) {
					const row = h(doc, 'div', { className: 'meeting-note' }, h(doc, 'p', {}, note.text));
					panel.append(row);
					cite(row, note);
				}
				if (this.canWrite && this.sharingAllowed && this.answer.length) this.button(panel, localize('meeting.shareAnswer', 'Share answer'), () => {
					this.preview({ purpose: 'shareAnswer', title: localize('meeting.answer', 'Answer'), text: this.answer!.map(n => n.text).join('\n') });
				});
			}
		}
	}

	private change(change: 'claim' | 'release' | 'start', index: number, version: number, claimId: string, operationId = generateUuid()): Promise<readonly MeetingAssignment[]> {
		if (!this.canWrite || version !== this.version || !this.calls.assignMeeting) throw new Error('Meeting changed');
		return this.calls.assignMeeting({ ...this.ref, change, itemIndex: index, version, claimId, operationId });
	}

	renderTask(row: HTMLElement, item: MeetingNote, index: number, version: number): void {
		if (!this.enabled || !this.calls.assignMeeting) return;
		const doc = row.ownerDocument;
		const claim = this.claims.find(c => c.itemIndex === index && c.version === version);
		const actions = h(doc, 'div', { className: 'meeting-task' });
		row.append(actions);
		const failure = localize('meeting.assignmentError', 'This task may have changed. Check your access and the current assignment.');
		const update = (kind: 'claim' | 'release') => void this.run(failure, async signal => {
			const result = await this.change(kind, index, version, claim?.claimId ?? generateUuid());
			signal.throwIfAborted();
			this.claims = result;
			this.draft = undefined;
			await this.refresh();
		});
		if (!claim) {
			if (this.canWrite) this.button(actions, localize('meeting.claim', 'Claim'), () => update('claim'));
			return;
		}
		const member = this.channels.space?.members.find(m => m.id === claim.memberId);
		const name = member?.name ?? localize('meeting.former', 'Former member');
		actions.append(h(doc, 'span', { className: 'meeting-meta' }, claim.started ? localize('meeting.started', 'Task reserved · {0}', name) : localize('meeting.assigned', 'Claimed by {0}', name)));
		if (!this.canWrite || claim.memberId !== this.ref.memberId) return;
		const id = claim.claimId;
		const run = this.tasks.get(id);
		if (!claim.started) this.button(actions, localize('meeting.release', 'Release'), () => update('release'));
		if (!this.tasks.available) return;
		if (run?.sessionId && run.threadId) {
			this.button(actions, localize('meeting.openTask', 'Open task'), () => void this.run(failure, () => this.tasks.open(id)));
		}
		if (run?.sent) {
			this.button(actions, localize('meeting.result', 'Review result'), () => void this.run(failure, async signal => {
				const text = await this.tasks.result(id);
				signal.throwIfAborted();
				if (text) this.preview({ purpose: undefined, title: localize('meeting.taskResult', 'Task result'), text });
				else this.status = localize('meeting.notReady', 'Open the task to review progress, approvals or later conversation. Only a single completed reply can be shared here.');
			}));
			return;
		}
		if (!this.ai || (claim.started && !run)) return;
		const draft = this.draft;
		if (draft?.claimId !== id) {
			this.button(actions, localize('meeting.prepare', 'Prepare task'), () => void this.run(failure, async signal => {
				const target = run?.target ?? await this.tasks.current();
				signal.throwIfAborted();
				this.draft = { claimId: id, text: item.text, target };
			}));
			return;
		}
		const panel = h(doc, 'div', { className: 'meeting-panel' });
		actions.append(panel);
		panel.append(h(doc, 'strong', {}, draft.target ? workspaceLabel(draft.target) : localize('meeting.folder', 'Choose task workspace')));
		if (!run && this.tasks.canBrowse) this.button(panel, localize('meeting.browse', 'Choose folder…'), () => void this.run(failure, async signal => {
			const selected = await this.tasks.browse();
			signal.throwIfAborted();
			if (selected) draft.target = selected;
		}));
		const field = this.field(panel, localize('meeting.request', 'Task request'), draft.text, text => {
			draft.text = text;
			start.enabled = !!draft.target && !!text.trim();
		});
		field.disabled = !!this.working;
		panel.append(h(doc, 'p', {}, localize('meeting.confirmTask', 'Only this request goes to a new private session. Tools follow your normal approval settings. Nothing is shared automatically.')));
		const start = this.button(panel, localize('meeting.startTask', 'Confirm and start task'), () => {
			const target = draft.target;
			if (!target || !draft.text.trim()) return;
			void this.run(localize('meeting.taskFailed', 'Could not confirm task submission. Review the assignment before retrying.'), async signal => {
				await this.tasks.start(id, target, draft.text, signal, async operation => {
					const claims = await this.change('start', index, version, id, operation);
					signal.throwIfAborted();
					if (!claims.some(c => c.claimId === id && c.started && c.version === version && c.itemIndex === index && c.memberId === this.ref.memberId)) throw new Error('Task authorization missing');
					this.claims = claims;
				});
				signal.throwIfAborted();
				this.draft = undefined;
				await this.refresh();
			});
		}, true);
		start.enabled = !this.working && !!draft.target && !!draft.text.trim();
		this.button(panel, localize('meeting.cancel', 'Cancel'), () => { this.draft = undefined; this.changed(); });
	}
}
