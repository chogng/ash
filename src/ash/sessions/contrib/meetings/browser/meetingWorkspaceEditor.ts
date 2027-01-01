import { addDisposableListener, getWindow, h, type IDimension } from '../../../../base/browser/dom.js';
import { status as announceStatus } from '../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun } from '../../../../base/common/observable.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { ICallService, type MeetingGap, type MeetingNote, type MeetingSegment } from '../../../../platform/call/common/callService.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IChannelService } from '../../../../platform/collab/common/channelService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { MoveEditorToNewWindowCommandId } from '../../../../workbench/browser/parts/editor/editorActions.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { CallWidget } from '../../../../workbench/contrib/call/browser/callWidget.js';
import { transcriptScroll } from '../../../../workbench/contrib/call/browser/meetingWidget.js';
import { MeetingDocument } from '../../../../workbench/contrib/collab/browser/meetingEditor.js';
import { MeetingTasks, workspaceLabel, type MeetingWorkspace } from '../../../../workbench/contrib/collab/browser/meetingTasks.js';
import {
	formatMeetingDuration,
	formatMeetingTime,
	ILocalMeetingsService,
	IMeetingsService,
	localMeetingReference,
	MEETING_WORKSPACE_EDITOR_ID,
	MEETING_WORKSPACE_SCHEME,
	type LocalMeeting,
	type SelectedMeeting,
} from './meetings.js';
import { MeetingRoomActions } from './meetingRoomActions.js';
import { meetingsFocusedContext } from './meetingsView.js';
import './media/meetingWorkspace.css';

type SideTab = 'transcript' | 'ask' | 'details';

interface TaskDraft {
	readonly claimId: string;
	text: string;
	target?: MeetingWorkspace;
}

function isSegment(entry: MeetingSegment | MeetingGap): entry is MeetingSegment {
	return 'sequence' in entry;
}

function parseWorkspaceResource(input: IResourceEditorInput): SelectedMeeting | undefined {
	if (input.resource.scheme !== MEETING_WORKSPACE_SCHEME) return undefined;
	const parts = input.resource.path.slice(1).split('/').map(decodeURIComponent);
	if (parts[0] === 'local' && parts[1]) {
		return { kind: 'local', id: parts[1] };
	}
	if (parts[0] === 'call') {
		return { kind: 'liveCall', channelId: parts[1] === 'active' ? undefined : parts[1], title: input.label ?? localize('meetings.call.activeTitle', 'Active Call') };
	}
	if (parts[0] === 'channel' && parts.length === 6 && parts.slice(1).every(Boolean)) {
		const [, serverUrl, spaceId, memberId, channelId, meetingId] = parts;
		return {
			kind: 'channel',
			ref: { serverUrl, spaceId, memberId, channelId, meetingId },
			title: input.label ?? localize('meeting.editor', 'Meeting notes'),
			channelName: '',
		};
	}
	return undefined;
}

export class MeetingWorkspaceEditor extends EditorPane {
	readonly id = MEETING_WORKSPACE_EDITOR_ID;
	private root!: HTMLElement;
	private readonly activeContent = this._register(new MutableDisposable<Disposable>());
	private contentProvider: (() => string) | undefined;

	constructor(
		@IMeetingsService private readonly meetings: IMeetingsService,
		@ILocalMeetingsService private readonly localMeetings: ILocalMeetingsService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IContextKeyService private readonly contexts: IContextKeyService,
		@ICommandService private readonly commands: ICommandService,
		@IThemeService theme: IThemeService,
		@IStorageService storage: IStorageService,
	) {
		super(MEETING_WORKSPACE_EDITOR_ID, theme, storage);
	}

	override create(parent: HTMLElement): void {
		this.root = h(parent.ownerDocument, 'section', {
			className: 'ash-meeting-workspace',
			attributes: { 'aria-label': localize('meetings.workspace', 'Meeting Workspace') },
			properties: { tabIndex: -1 },
		});
		const scoped = this._register(this.contexts.createScoped(this.root));
		scoped.createKey(meetingsFocusedContext, true);
		parent.append(this.root);
		super.create(this.root);
		this._register(toDisposable(() => this.root.remove()));
	}

	override async setInput(input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		signal.throwIfAborted();
		this.clearInput();
		const target = this.meetings.selected.get() ?? parseWorkspaceResource(input);
		if (!target) {
			this.meetings.openCatalog();
			return;
		}
		if (target.kind === 'local') {
			const view = this.instantiation.createInstance(LocalMeetingWorkspace, this.root, target.id);
			this.activeContent.value = view;
			this.contentProvider = () => view.getAccessibleContent();
			return;
		}
		if (target.kind === 'liveCall') {
			const view = this.instantiation.createInstance(LiveCallWorkspace, this.root, target.title);
			this.activeContent.value = view;
			this.contentProvider = () => view.getAccessibleContent();
			return;
		}
		const view = this.instantiation.createInstance(ChannelMeetingWorkspace, this.root, target.ref, target.title, target.channelName);
		this.activeContent.value = view;
		this.contentProvider = () => this.root.innerText;
		await view.load(signal);
	}

	getAccessibleContent(): string {
		return this.contentProvider?.() ?? this.root?.innerText ?? '';
	}

	override clearInput(): void {
		this.activeContent.clear();
		this.contentProvider = undefined;
		this.root?.replaceChildren();
	}

	override layout(_dimension: IDimension): void { }

	override focus(): void {
		const target = this.root?.querySelector<HTMLElement>('button, input, textarea') ?? this.root;
		target?.focus();
	}
}

class LocalMeetingWorkspace extends Disposable {
	private readonly controls = this._register(new DisposableStore());
	private readonly tasks: MeetingTasks;
	private readonly roomActions: MeetingRoomActions;
	private readonly doc: Document;
	private sideTab: SideTab = 'transcript';
	private selectedSequence: number | undefined;
	private editingTitle = false;
	private titleDraft = '';
	private choosingRange = false;
	private fromSequence = 0;
	private throughSequence = 0;
	private summarizing: AbortController | undefined;
	private summaryError = '';
	private asking: AbortController | undefined;
	private question = '';
	private answer: readonly MeetingNote[] | undefined;
	private askError = '';
	private taskDraft: TaskDraft | undefined;
	private taskStatus = '';
	private taskError = '';
	private taskBusy = false;
	private utteranceDraft = '';
	private liveTimer: ReturnType<typeof setInterval> | undefined;

	constructor(
		private readonly root: HTMLElement,
		private readonly meetingId: string,
		@ILocalMeetingsService private readonly localMeetings: ILocalMeetingsService,
		@IMeetingsService private readonly meetings: IMeetingsService,
		@IConfigurationService private readonly config: IConfigurationService,
		@ICommandService private readonly commands: ICommandService,
		@IDialogService private readonly dialogs: IDialogService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@INotificationService private readonly notifications: INotificationService,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		this.doc = root.ownerDocument;
		this.tasks = new MeetingTasks(instantiation, localMeetingReference(meetingId));
		this.roomActions = instantiation.createInstance(MeetingRoomActions);

		this._register(autorun(reader => {
			this.localMeetings.meetings.read(reader);
			this.localMeetings.activeRecordingId.read(reader);
			this.localMeetings.liveTranscript.read(reader);
			this.localMeetings.recordingError.read(reader);
			this.render();
		}));
		this._register(this.meetings.onDidChange(() => this.render()));
		this._register(this.config.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(ChatAIDisabledSettingId)) this.render();
		}));
	}

	private get meeting(): LocalMeeting | undefined {
		return this.localMeetings.get(this.meetingId);
	}

	private get aiEnabled(): boolean {
		return this.localMeetings.canSummarize && !this.config.getValue<boolean>(ChatAIDisabledSettingId);
	}

	private cancelOperations(): void {
		this.summarizing?.abort();
		this.summarizing = undefined;
		this.asking?.abort();
		this.asking = undefined;
	}

	override dispose(): void {
		this.cancelOperations();
		if (this.liveTimer) clearInterval(this.liveTimer);
		this.root.replaceChildren();
		super.dispose();
	}

	private button(parent: HTMLElement, label: string, run: () => void | Promise<void>, options?: { presentation?: 'primary' | 'secondary' | 'quiet'; icon?: typeof Lxicon.mic; iconOnly?: boolean; }): Button {
		const btn = this.controls.add(new Button(parent, {
			...defaultButtonStyles,
			presentation: options?.presentation ?? 'secondary',
			label,
			title: label,
			icon: options?.icon,
			iconOnly: options?.iconOnly,
		}));
		this.controls.add(btn.onDidClick(() => void Promise.resolve(run()).catch(error => {
			if (!this.isDisposed && !isCancellationError(error)) this.notifications.error(toErrorMessage(error));
		})));
		return btn;
	}

	private revealSegment(sequence: number): void {
		if (this.sideTab !== 'transcript') {
			this.sideTab = 'transcript';
			this.selectedSequence = sequence;
			this.render();
		}
		const row = this.root.querySelector<HTMLElement>(`[data-sequence="${sequence}"]`);
		if (!row) return;
		this.root.querySelector('.meeting-source-selected')?.classList.remove('meeting-source-selected');
		row.classList.add('meeting-source-selected');
		this.selectedSequence = sequence;
		row.focus({ preventScroll: true });
		row.scrollIntoView?.({ block: 'center' });
	}

	private async runSummarize(): Promise<void> {
		const meeting = this.meeting;
		if (!meeting || !meeting.segments.length || this.summarizing) return;
		const from = this.fromSequence || meeting.segments[0].sequence;
		const through = this.throughSequence || meeting.segments[meeting.segments.length - 1].sequence;
		const controller = this.summarizing = new AbortController();
		this.summaryError = '';
		this.render();
		try {
			await this.localMeetings.generateMinutes(meeting.id, from, through, controller.signal);
			if (this.summarizing !== controller) return;
			this.choosingRange = false;
			announceStatus(localize('meetings.minutesReady', 'Meeting minutes generated.'));
		} catch (error) {
			if (!this.isDisposed && this.summarizing === controller && !isCancellationError(error)) {
				this.summaryError = toErrorMessage(error);
			}
		} finally {
			if (this.summarizing === controller) {
				this.summarizing = undefined;
				this.render();
			}
		}
	}

	private async runAsk(): Promise<void> {
		const meeting = this.meeting;
		const q = this.question.trim();
		if (!meeting || !meeting.segments.length || !q || this.asking) return;
		const controller = this.asking = new AbortController();
		this.askError = '';
		this.answer = undefined;
		this.render();
		try {
			const items = await this.localMeetings.ask(
				meeting.id,
				q,
				meeting.segments[0].sequence,
				meeting.segments[meeting.segments.length - 1].sequence,
				controller.signal,
			);
			if (this.asking !== controller) return;
			this.answer = items;
		} catch (error) {
			if (!this.isDisposed && this.asking === controller && !isCancellationError(error)) {
				this.askError = toErrorMessage(error);
			}
		} finally {
			if (this.asking === controller) {
				this.asking = undefined;
				this.render();
			}
		}
	}

	private async exportMarkdown(meeting: LocalMeeting): Promise<void> {
		const lines: string[] = [`# ${meeting.title}`, ''];
		if (meeting.minutes) {
			for (const [kind, heading] of [
				['summary', localize('meeting.summary', 'Summary')],
				['decision', localize('meeting.decisions', 'Decisions')],
				['action', localize('meeting.actions', 'Action items')],
			] as const) {
				const items = meeting.minutes.items.filter(n => n.kind === kind);
				if (!items.length) continue;
				lines.push(`## ${heading}`, ...items.map(item => `- ${item.text}`), '');
			}
		}
		if (meeting.notes.trim()) {
			lines.push(`## ${localize('meetings.personalNotes', 'Scratchpad notes')}`, meeting.notes.trim(), '');
		}
		if (meeting.segments.length) {
			lines.push(`## ${localize('meeting.transcript', 'Transcript')}`);
			for (const segment of meeting.segments) {
				lines.push(`- [${formatMeetingTime(segment.startMs)}] **${segment.speaker}**: ${segment.text}`);
			}
		}
		await this.clipboard.writeText(lines.join('\n'));
		announceStatus(localize('meetings.copiedMarkdown', 'Meeting markdown copied to clipboard.'));
		this.notifications.info(localize('meetings.copiedMarkdown', 'Meeting markdown copied to clipboard.'));
	}

	private render(): void {
		if (this.liveTimer) {
			clearInterval(this.liveTimer);
			this.liveTimer = undefined;
		}
		const doc = this.doc;
		const meeting = this.meeting;
		if (!meeting) {
			this.controls.clear();
			const empty = h(doc, 'div', { className: 'ash-meeting-missing' },
				h(doc, 'p', { attributes: { role: 'status' } }, localize('meetings.local.notFound', 'This meeting is no longer available.')));
			this.button(empty, localize('meetings.backToList', 'Back to Meetings'), () => this.meetings.openCatalog(), { presentation: 'secondary', icon: Lxicon.chevronLeftLarge });
			this.root.replaceChildren(empty);
			return;
		}

		// Preserve active text input focus & scroll positions across reactive updates.
		const activeEl = doc.activeElement;
		const activeKey = activeEl instanceof HTMLElement ? activeEl.dataset.focusKey : undefined;
		const selection = (activeEl instanceof HTMLInputElement || activeEl instanceof HTMLTextAreaElement)
			? [activeEl.selectionStart, activeEl.selectionEnd] as const : undefined;
		const transcriptHost = this.root.querySelector<HTMLElement>('.ash-meeting-transcript-scroll');
		const restoreScroll = transcriptScroll(transcriptHost, !!transcriptHost && meeting.state === 'recording');
		const mainScrollTop = this.root.querySelector<HTMLElement>('.ash-meeting-main-pane')?.scrollTop ?? 0;

		this.controls.clear();

		// 1. Top Header Bar
		const header = h(doc, 'header', { className: 'ash-meeting-workspace-header' });
		const headerLeft = h(doc, 'div', { className: 'ash-meeting-workspace-header-left' });
		this.button(headerLeft, localize('meetings.back', 'Meetings'), () => this.meetings.openCatalog(), {
			presentation: 'quiet',
			icon: Lxicon.chevronLeftLarge,
		});

		const titleBlock = h(doc, 'div', { className: 'ash-meeting-workspace-title-block' });
		if (this.editingTitle) {
			const input = this.controls.add(new InputBox(titleBlock, {
				presentation: 'inline',
				ariaLabel: localize('meeting.title', 'Meeting title'),
			}));
			input.value = this.titleDraft;
			input.inputElement.dataset.focusKey = 'title-input';
			const commit = () => {
				const next = input.value.trim();
				this.editingTitle = false;
				if (next && next !== meeting.title) this.localMeetings.rename(meeting.id, next);
				else this.render();
			};
			this.controls.add(addDisposableListener(input.inputElement, 'input', () => { this.titleDraft = input.value; }));
			this.controls.add(addDisposableListener(input.inputElement, 'keydown', event => {
				if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); commit(); }
				else if (event.key === 'Escape') { event.preventDefault(); this.editingTitle = false; this.render(); }
			}));
			this.controls.add(addDisposableListener(input.inputElement, 'blur', commit));
		} else {
			const titleRow = h(doc, 'div', { className: 'ash-meeting-workspace-title-row' }, h(doc, 'h1', {}, meeting.title));
			this.button(titleRow, localize('meetings.rename', 'Rename Meeting'), () => {
				this.editingTitle = true;
				this.titleDraft = meeting.title;
				this.render();
				this.root.querySelector<HTMLInputElement>('[data-focus-key="title-input"]')?.focus();
			}, { presentation: 'quiet', icon: Lxicon.edit, iconOnly: true });
			titleBlock.append(titleRow);
		}

		const metaEl = h(doc, 'div', { className: 'ash-meeting-workspace-meta' });
		const updateMeta = () => {
			const stateLabel = meeting.state === 'recording'
				? localize('meetings.state.recording', 'Recording · {0}', formatMeetingTime(Math.max(0, Date.now() - meeting.startedAt)))
				: meeting.state === 'paused'
					? localize('meetings.state.paused', 'Paused')
					: localize('meetings.state.ended', 'Ended');
			const duration = meeting.endedAt > meeting.startedAt ? formatMeetingDuration(meeting.startedAt, meeting.endedAt) : undefined;
			metaEl.textContent = [
				localize('meetings.source.local', 'Local'),
				new Date(meeting.startedAt).toLocaleString(),
				duration,
				stateLabel,
			].filter(Boolean).join(' · ');
		};
		updateMeta();
		if (meeting.state === 'recording') {
			this.liveTimer = setInterval(updateMeta, 1000);
		}
		titleBlock.append(metaEl);
		headerLeft.append(titleBlock);

		const headerActions = h(doc, 'div', { className: 'ash-meeting-workspace-actions' });
		const win = getWindow(this.root);
		if (meeting.state === 'recording') {
			this.button(headerActions, localize('meetings.pause', 'Pause'), () => this.localMeetings.pauseRecording(meeting.id), { presentation: 'secondary', icon: Lxicon.clockPause });
			this.button(headerActions, localize('meetings.endMeeting', 'End Meeting'), () => this.localMeetings.stopRecording(meeting.id), { presentation: 'primary' });
		} else if (meeting.state === 'paused') {
			this.button(headerActions, meeting.segments.length ? localize('meetings.resumeRecording', 'Resume Recording') : localize('meetings.startRecording', 'Record'),
				() => this.localMeetings.startRecording(meeting.id, win), { presentation: 'primary', icon: Lxicon.mic });
			this.button(headerActions, localize('meetings.endMeeting', 'End Meeting'), () => this.localMeetings.stopRecording(meeting.id), { presentation: 'secondary' });
		} else {
			this.button(headerActions, localize('meetings.continueRecording', 'Continue Recording'), () => this.localMeetings.resumeRecording(meeting.id, win), { presentation: 'secondary', icon: Lxicon.mic });
			if (meeting.segments.length && this.aiEnabled) {
				this.button(headerActions, meeting.minutes ? localize('meeting.regenerate', 'Regenerate minutes') : localize('meeting.generate', 'Generate minutes'), () => {
					this.fromSequence = meeting.segments[0].sequence;
					this.throughSequence = meeting.segments[meeting.segments.length - 1].sequence;
					this.choosingRange = true;
					this.render();
				}, { presentation: meeting.minutes ? 'secondary' : 'primary' });
			}
		}

		if (this.meetings.canCall || this.meetings.canManageSpace) {
			this.button(headerActions, localize('meetings.invite', 'Invite'), () => this.roomActions.promptInviteFromMeeting(), {
				presentation: 'secondary',
				icon: Lxicon.collab,
			});
		}

		this.button(headerActions, localize('meetings.copyMarkdown', 'Copy Markdown'), () => this.exportMarkdown(meeting), {
			presentation: 'quiet',
			icon: Lxicon.copy,
			iconOnly: true,
		});
		this.button(headerActions, localize('meetings.popout', 'Open in New Window'), () => this.commands.executeCommand(MoveEditorToNewWindowCommandId), {
			presentation: 'quiet',
			icon: Lxicon.openInWindow,
			iconOnly: true,
		});
		this.button(headerActions, localize('meetings.delete', 'Delete Meeting'), async () => {
			const { confirmed } = await this.dialogs.confirm({
				custom: true,
				destructive: true,
				message: localize('meetings.confirmDelete', 'Delete “{0}”?', meeting.title),
				detail: localize('meetings.deleteDetail', 'Its local transcript, notes, and saved minutes will be removed from this device.'),
				primaryButton: localize('meetings.delete', 'Delete Meeting'),
			});
			if (!confirmed || this.isDisposed) return;
			await this.localMeetings.delete(meeting.id);
			this.meetings.openCatalog();
		}, { presentation: 'quiet', icon: Lxicon.trash, iconOnly: true });

		header.append(headerLeft, headerActions);

		// 2. Two-Column Body
		const body = h(doc, 'div', { className: 'ash-meeting-workspace-columns' });
		const mainPane = h(doc, 'section', { className: 'ash-meeting-main-pane' });
		const sidePane = h(doc, 'aside', { className: 'ash-meeting-side-pane' });
		body.append(mainPane, sidePane);

		this.renderMainPane(mainPane, meeting);
		this.renderSidePane(sidePane, meeting);

		this.root.replaceChildren(header, body);

		const nextTranscript = this.root.querySelector<HTMLElement>('.ash-meeting-transcript-scroll');
		if (nextTranscript) restoreScroll(nextTranscript);
		mainPane.scrollTop = mainScrollTop;

		if (activeKey) {
			const restored = this.root.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(activeKey)}"]`);
			if (restored) {
				restored.focus({ preventScroll: true });
				if (selection && (restored instanceof HTMLInputElement || restored instanceof HTMLTextAreaElement)) {
					restored.setSelectionRange(selection[0], selection[1]);
				}
			}
		}
	}

	private renderMainPane(parent: HTMLElement, meeting: LocalMeeting): void {
		const doc = this.doc;
		const recordingError = this.localMeetings.recordingError.get();
		if (recordingError) {
			const alertBox = h(doc, 'div', { className: 'ash-meeting-callout error', attributes: { role: 'alert' } },
				h(doc, 'p', {}, recordingError));
			this.button(alertBox, localize('meetings.openDictationSettings', 'Dictation Settings'), () => this.meetings.openDictationSettings(), { presentation: 'secondary' });
			parent.append(alertBox);
		}

		const liveText = this.localMeetings.activeRecordingId.get() === meeting.id ? this.localMeetings.liveTranscript.get() : '';
		if (meeting.state === 'recording') {
			const liveStrip = h(doc, 'div', { className: 'ash-meeting-callout live', attributes: { role: 'status', 'aria-live': 'polite' } },
				h(doc, 'strong', {}, localize('meetings.liveCaptionLabel', 'Listening…')),
				h(doc, 'p', {}, liveText || localize('meetings.liveCaptionIdle', 'Speak into your microphone. Finalized statements appear in the transcript.')));
			parent.append(liveStrip);
		}

		// Minutes Section
		const minutesSection = h(doc, 'section', { className: 'ash-meeting-card-section' });
		const minutesHead = h(doc, 'div', { className: 'ash-meeting-section-header' },
			h(doc, 'h2', {}, localize('meeting.editor', 'Meeting notes')));
		if (meeting.segments.length && this.aiEnabled && !this.choosingRange) {
			this.button(minutesHead, meeting.minutes ? localize('meeting.regenerate', 'Regenerate minutes') : localize('meeting.generate', 'Generate minutes'), () => {
				this.fromSequence = meeting.segments[0].sequence;
				this.throughSequence = meeting.segments[meeting.segments.length - 1].sequence;
				this.choosingRange = true;
				this.render();
			}, { presentation: meeting.minutes ? 'secondary' : 'primary' });
		}
		minutesSection.append(minutesHead);

		if (this.choosingRange) {
			this.renderRangePicker(minutesSection, meeting);
		}

		const sources = new Map(meeting.segments.map(s => [s.sequence, s]));
		const cite = (row: HTMLElement, item: MeetingNote) => {
			for (const seq of item.sources) {
				const source = sources.get(seq);
				if (!source) continue;
				const link = this.button(row, `${source.speaker} · ${formatMeetingTime(source.startMs)}`, () => this.revealSegment(seq), { presentation: 'quiet', icon: Lxicon.link });
				link.element.classList.add('ash-meeting-cite');
			}
		};

		if (meeting.minutes) {
			minutesSection.append(h(doc, 'p', { className: 'ash-meeting-meta' },
				localize('meeting.version', 'AI draft · v{0} · {1}', meeting.minutes.version, new Date(meeting.minutes.createdAt).toLocaleString())));
			if (this.taskError) minutesSection.append(h(doc, 'p', { className: 'ash-meeting-error', attributes: { role: 'alert' } }, this.taskError));
			if (this.taskStatus) minutesSection.append(h(doc, 'p', { className: 'ash-meeting-meta', attributes: { role: 'status' } }, this.taskStatus));

			for (const [kind, heading] of [
				['summary', localize('meeting.summary', 'Summary')],
				['decision', localize('meeting.decisions', 'Decisions')],
				['action', localize('meeting.actions', 'Action items')],
			] as const) {
				const items = meeting.minutes.items.filter(n => n.kind === kind);
				minutesSection.append(h(doc, 'h3', {}, heading));
				if (!items.length) {
					minutesSection.append(h(doc, 'p', { className: 'ash-meeting-meta' }, localize('meeting.none', 'None recorded.')));
					continue;
				}
				for (const item of items) {
					const noteIndex = meeting.minutes.items.indexOf(item);
					const row = h(doc, 'div', { className: kind === 'action' ? 'ash-meeting-note action-card' : 'ash-meeting-note' },
						h(doc, 'p', {}, item.text));
					const metaRow = h(doc, 'div', { className: 'ash-meeting-note-footer' });
					cite(metaRow, item);
					row.append(metaRow);
					if (kind === 'action') {
						this.renderLocalActionTask(row, meeting, item, noteIndex, meeting.minutes.version);
					}
					minutesSection.append(row);
				}
			}
		} else {
			minutesSection.append(h(doc, 'p', { className: 'ash-meeting-meta' }, meeting.segments.length
				? (this.aiEnabled
					? localize('meetings.local.readyForMinutes', 'Transcript ready. Generate AI minutes to extract summary, decisions, and action items.')
					: localize('meetings.local.aiUnavailable', 'AI minutes require a configured model and an active Ash backend.'))
				: localize('meetings.local.noTranscriptForMinutes', 'Record audio or add transcript lines on the right to generate cited AI minutes.')));
		}
		parent.append(minutesSection);

		// Personal Notes / Scratchpad
		const notesSection = h(doc, 'section', { className: 'ash-meeting-card-section' });
		notesSection.append(h(doc, 'h2', {}, localize('meetings.personalNotes', 'Scratchpad notes')));
		const notesBox = this.controls.add(new InputBox(notesSection, {
			presentation: 'form',
			flexibleHeight: true,
			multiline: { sizing: 'auto' },
			placeholder: localize('meetings.personalNotesPlaceholder', 'Jot down agendas, decisions, or context…'),
			ariaLabel: localize('meetings.personalNotes', 'Scratchpad notes'),
		}));
		notesBox.value = meeting.notes;
		notesBox.inputElement.dataset.focusKey = 'personal-notes';
		this.controls.add(addDisposableListener(notesBox.inputElement, 'input', () => {
			this.localMeetings.updateNotes(meeting.id, notesBox.value);
		}));
		parent.append(notesSection);
	}

	private renderRangePicker(parent: HTMLElement, meeting: LocalMeeting): void {
		const doc = this.doc;
		const panel = h(doc, 'div', { className: 'ash-meeting-panel' });
		if (this.summarizing) {
			panel.append(h(doc, 'span', { attributes: { role: 'status' } }, localize('meeting.generating', 'Generating minutes…')));
			this.button(panel, localize('meeting.cancel', 'Cancel'), () => {
				this.summarizing?.abort();
				this.summarizing = undefined;
				this.render();
			}, { presentation: 'quiet' });
			parent.append(panel);
			return;
		}
		panel.append(h(doc, 'p', { className: 'ash-meeting-meta' }, localize('meetings.local.disclosure', 'Send the selected transcript range to your configured model. No tools run and nothing is uploaded to a collaboration server.')));
		const buildSelect = (labelText: string, value: number) => {
			const select = h(doc, 'select', { attributes: { 'aria-label': labelText } });
			for (const seg of meeting.segments) {
				const opt = h(doc, 'option', {}, `${formatMeetingTime(seg.startMs)} · ${seg.speaker} · ${seg.text.slice(0, 40)}`);
				opt.value = String(seg.sequence);
				opt.selected = seg.sequence === value;
				select.append(opt);
			}
			panel.append(h(doc, 'label', { className: 'ash-meeting-field-label' }, labelText, select));
			return select;
		};
		const from = buildSelect(localize('meeting.from', 'From'), this.fromSequence || meeting.segments[0].sequence);
		const through = buildSelect(localize('meeting.through', 'Through'), this.throughSequence || meeting.segments[meeting.segments.length - 1].sequence);
		const actions = h(doc, 'div', { className: 'ash-meeting-panel-actions' });
		const go = this.button(actions, this.summaryError ? localize('meeting.retry', 'Retry') : localize('meeting.save', 'Generate and save'), () => this.runSummarize(), { presentation: 'primary' });
		this.button(actions, localize('meeting.cancel', 'Cancel'), () => { this.choosingRange = false; this.summaryError = ''; this.render(); }, { presentation: 'quiet' });
		const syncRange = () => {
			this.fromSequence = Number(from.value);
			this.throughSequence = Number(through.value);
			go.enabled = this.fromSequence <= this.throughSequence;
		};
		this.controls.add(addDisposableListener(from, 'change', syncRange));
		this.controls.add(addDisposableListener(through, 'change', syncRange));
		syncRange();
		panel.append(actions);
		if (this.summaryError) {
			panel.append(h(doc, 'p', { className: 'ash-meeting-error', attributes: { role: 'alert' } }, this.summaryError));
		}
		parent.append(panel);
	}

	private renderLocalActionTask(row: HTMLElement, meeting: LocalMeeting, item: MeetingNote, index: number, version: number): void {
		if (!this.tasks.available) return;
		const doc = this.doc;
		const taskBar = h(doc, 'div', { className: 'ash-meeting-task-row' });
		row.append(taskBar);

		const claim = meeting.claims.find(c => c.version === version && c.itemIndex === index);
		if (!claim) {
			this.button(taskBar, localize('meetings.prepareTask', 'Turn into Ash Task'), async () => {
				const claimId = generateUuid();
				this.localMeetings.claimAction(meeting.id, version, index, claimId);
				const target = await this.tasks.current();
				if (!this.isDisposed) {
					this.taskDraft = { claimId, text: item.text, target };
					this.taskError = this.taskStatus = '';
					this.render();
				}
			}, { presentation: 'secondary', icon: Lxicon.play });
			return;
		}

		const run = this.tasks.get(claim.claimId);
		if (run?.sessionId && run.threadId) {
			this.button(taskBar, localize('meeting.openTask', 'Open task'), () => this.tasks.open(claim.claimId), { presentation: 'secondary' });
		}
		if (run?.sent) {
			taskBar.append(h(doc, 'span', { className: 'ash-meeting-meta' }, localize('meetings.taskStarted', 'Task started in Ash')));
			return;
		}

		const draft = this.taskDraft;
		if (draft?.claimId !== claim.claimId) {
			this.button(taskBar, localize('meeting.prepare', 'Prepare task'), async () => {
				const target = run?.target ?? await this.tasks.current();
				if (!this.isDisposed) {
					this.taskDraft = { claimId: claim.claimId, text: item.text, target };
					this.render();
				}
			}, { presentation: 'secondary' });
			this.button(taskBar, localize('meeting.release', 'Release'), () => {
				this.localMeetings.releaseAction(meeting.id, version, index);
			}, { presentation: 'quiet' });
			return;
		}

		const panel = h(doc, 'div', { className: 'ash-meeting-panel' });
		taskBar.append(panel);
		const targetRow = h(doc, 'div', { className: 'ash-meeting-panel-actions' },
			h(doc, 'strong', {}, draft.target ? workspaceLabel(draft.target) : localize('meeting.folder', 'Choose task workspace')));
		if (!run && this.tasks.canBrowse) {
			this.button(targetRow, localize('meeting.browse', 'Choose folder…'), async () => {
				const selected = await this.tasks.browse();
				if (selected && !this.isDisposed) {
					draft.target = selected;
					this.render();
				}
			}, { presentation: 'secondary' });
		}
		panel.append(targetRow);

		const input = this.controls.add(new InputBox(panel, {
			presentation: 'form',
			flexibleHeight: true,
			multiline: { sizing: 'auto' },
			ariaLabel: localize('meeting.request', 'Task request'),
		}));
		input.value = draft.text;
		input.inputElement.dataset.focusKey = 'task-request-' + claim.claimId;
		this.controls.add(addDisposableListener(input.inputElement, 'input', () => {
			draft.text = input.value;
			startBtn.enabled = !this.taskBusy && !!draft.target && !!draft.text.trim();
		}));

		panel.append(h(doc, 'p', { className: 'ash-meeting-meta' }, localize('meeting.confirmTask', 'Only this request goes to a new private session. Tools follow your normal approval settings. Nothing is shared automatically.')));
		const buttons = h(doc, 'div', { className: 'ash-meeting-panel-actions' });
		const startBtn = this.button(buttons, localize('meeting.startTask', 'Confirm and start task'), async () => {
			if (!draft.target || !draft.text.trim() || this.taskBusy) return;
			this.taskBusy = true;
			this.taskError = '';
			this.render();
			const controller = new AbortController();
			try {
				await this.tasks.start(claim.claimId, draft.target, draft.text, controller.signal, async () => {
					this.localMeetings.markActionStarted(meeting.id, version, index, claim.claimId);
				});
				if (!this.isDisposed) {
					this.taskDraft = undefined;
					this.taskStatus = localize('meetings.taskCreated', 'Task created. Use Open task to view progress.');
				}
			} catch (error) {
				if (!this.isDisposed && !isCancellationError(error)) {
					this.taskError = toErrorMessage(error);
				}
			} finally {
				if (!this.isDisposed) {
					this.taskBusy = false;
					this.render();
				}
			}
		}, { presentation: 'primary' });
		startBtn.enabled = !this.taskBusy && !!draft.target && !!draft.text.trim();
		this.button(buttons, localize('meeting.cancel', 'Cancel'), () => {
			this.taskDraft = undefined;
			if (!claim.started) this.localMeetings.releaseAction(meeting.id, version, index);
			this.render();
		}, { presentation: 'quiet' });
		panel.append(buttons);
	}

	private renderSidePane(parent: HTMLElement, meeting: LocalMeeting): void {
		const doc = this.doc;
		const tablist = h(doc, 'div', {
			className: 'ash-meeting-tabs',
			attributes: { role: 'tablist', 'aria-label': localize('meetings.sideViews', 'Meeting details') },
		});
		const tabs: readonly [SideTab, string][] = [
			['transcript', localize('meeting.transcript', 'Transcript')],
			['ask', localize('meetings.tab.ask', 'Ask Ash')],
			['details', localize('meetings.tab.details', 'Details')],
		];
		const panelId = 'ash-meeting-tabpanel';
		for (const [id, label] of tabs) {
			const selected = this.sideTab === id;
			const tab = h(doc, 'button', {
				className: selected ? 'ash-meeting-tab active' : 'ash-meeting-tab',
				attributes: {
					id: `ash-meeting-tab-${id}`,
					type: 'button',
					role: 'tab',
					'aria-selected': String(selected),
					'aria-controls': panelId,
					tabindex: selected ? '0' : '-1',
				},
			}, label);
			tab.dataset.focusKey = `tab-${id}`;
			const selectTab = (next: SideTab, focusTab: boolean) => {
				if (this.sideTab !== next) {
					this.sideTab = next;
					this.render();
				}
				if (focusTab) {
					this.root.querySelector<HTMLButtonElement>(`[data-focus-key="tab-${next}"]`)?.focus();
				}
			};
			this.controls.add(addDisposableListener(tab, 'click', () => selectTab(id, false)));
			this.controls.add(addDisposableListener(tab, 'keydown', event => {
				const idx = tabs.findIndex(entry => entry[0] === id);
				if (event.key === 'ArrowRight') {
					event.preventDefault();
					selectTab(tabs[(idx + 1) % tabs.length][0], true);
				} else if (event.key === 'ArrowLeft') {
					event.preventDefault();
					selectTab(tabs[(idx - 1 + tabs.length) % tabs.length][0], true);
				} else if (event.key === 'Home') {
					event.preventDefault();
					selectTab(tabs[0][0], true);
				} else if (event.key === 'End') {
					event.preventDefault();
					selectTab(tabs[tabs.length - 1][0], true);
				}
			}));
			tablist.append(tab);
		}
		parent.append(tablist);

		const panel = h(doc, 'div', {
			className: 'ash-meeting-tabpanel',
			attributes: { id: panelId, role: 'tabpanel', 'aria-labelledby': `ash-meeting-tab-${this.sideTab}` },
		});
		parent.append(panel);

		if (this.sideTab === 'transcript') {
			this.renderTranscriptTab(panel, meeting);
		} else if (this.sideTab === 'ask') {
			this.renderAskTab(panel, meeting);
		} else {
			this.renderDetailsTab(panel, meeting);
		}
	}

	private renderTranscriptTab(parent: HTMLElement, meeting: LocalMeeting): void {
		const doc = this.doc;
		const list = h(doc, 'div', { className: 'ash-meeting-transcript-scroll', attributes: { role: 'log', 'aria-live': 'polite' } });
		const timeline = [...meeting.segments, ...meeting.gaps].sort((a, b) => a.startMs - b.startMs);
		if (!timeline.length && meeting.state !== 'recording') {
			list.append(h(doc, 'p', { className: 'ash-meeting-meta' }, localize('meetings.local.emptyTranscript', 'No transcript yet. Click Record to transcribe your microphone, or type/paste transcript lines below.')));
		}
		for (const item of timeline) {
			if (!isSegment(item)) {
				list.append(h(doc, 'p', { className: 'meeting-gap' },
					localize('meeting.gap', 'Transcription gap · {0} – {1}', formatMeetingTime(item.startMs), formatMeetingTime(item.endMs))));
				continue;
			}
			const row = h(doc, 'div', { className: 'meeting-line', properties: { tabIndex: -1 } },
				h(doc, 'time', {}, formatMeetingTime(item.startMs)),
				h(doc, 'strong', {}, item.speaker),
				h(doc, 'p', {}, item.text));
			row.dataset.sequence = String(item.sequence);
			row.classList.toggle('meeting-source-selected', this.selectedSequence === item.sequence);
			list.append(row);
		}
		const liveText = this.localMeetings.activeRecordingId.get() === meeting.id ? this.localMeetings.liveTranscript.get() : '';
		if (liveText) {
			list.append(h(doc, 'div', { className: 'meeting-line interim' },
				h(doc, 'strong', {}, meeting.host),
				h(doc, 'p', {}, liveText)));
		}

		// Quick add / paste transcript composer
		const composer = h(doc, 'div', { className: 'ash-meeting-transcript-composer' });
		const input = this.controls.add(new InputBox(composer, {
			presentation: 'form',
			flexibleHeight: true,
			multiline: { sizing: 'auto' },
			placeholder: localize('meetings.addTranscriptPlaceholder', 'Add or paste transcript lines (e.g. “Alice: Ship Friday”)…'),
			ariaLabel: localize('meetings.addTranscript', 'Add transcript lines'),
		}));
		input.value = this.utteranceDraft;
		input.inputElement.dataset.focusKey = 'transcript-composer';
		const submit = () => {
			const text = input.value.trim();
			if (!text) return;
			this.utteranceDraft = '';
			input.value = '';
			this.localMeetings.addSegments(meeting.id, text);
		};
		this.controls.add(addDisposableListener(input.inputElement, 'input', () => {
			this.utteranceDraft = input.value;
			addBtn.enabled = !!input.value.trim();
		}));
		this.controls.add(addDisposableListener(input.inputElement, 'keydown', event => {
			if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
				event.preventDefault();
				submit();
			}
		}));
		const addBtn = this.button(composer, localize('meetings.addTranscriptButton', 'Add'), submit, { presentation: 'secondary' });
		addBtn.enabled = !!this.utteranceDraft.trim();

		parent.append(list, composer);
	}

	private renderAskTab(parent: HTMLElement, meeting: LocalMeeting): void {
		const doc = this.doc;
		const wrap = h(doc, 'div', { className: 'ash-meeting-ask-pane' });
		if (!meeting.segments.length) {
			wrap.append(h(doc, 'p', { className: 'ash-meeting-meta' }, localize('meetings.askNoTranscript', 'Add or record transcript segments before asking questions about this meeting.')));
			parent.append(wrap);
			return;
		}
		if (!this.aiEnabled) {
			wrap.append(h(doc, 'p', { className: 'ash-meeting-meta' }, localize('meetings.local.aiUnavailable', 'AI minutes require a configured model and an active Ash backend.')));
			parent.append(wrap);
			return;
		}
		wrap.append(h(doc, 'p', { className: 'ash-meeting-meta' }, localize('meeting.privacy', 'Send your question and this transcript to the configured model. Only you see the answer. No tools run.')));
		const input = this.controls.add(new InputBox(wrap, {
			presentation: 'form',
			flexibleHeight: true,
			multiline: { sizing: 'auto' },
			placeholder: localize('meetings.askPlaceholder', 'Ask what was decided, who owns an action, or summarize a topic…'),
			ariaLabel: localize('meeting.question', 'Question'),
		}));
		input.value = this.question;
		input.inputElement.dataset.focusKey = 'ask-input';
		input.inputElement.disabled = !!this.asking;
		this.controls.add(addDisposableListener(input.inputElement, 'input', () => {
			this.question = input.value;
			askBtn.enabled = !this.asking && !!this.question.trim();
		}));
		this.controls.add(addDisposableListener(input.inputElement, 'keydown', event => {
			if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
				event.preventDefault();
				void this.runAsk();
			}
		}));
		const controls = h(doc, 'div', { className: 'ash-meeting-panel-actions' });
		const askBtn = this.button(controls, localize('meeting.askNow', 'Ask privately'), () => this.runAsk(), { presentation: 'primary' });
		askBtn.enabled = !this.asking && !!this.question.trim();
		if (this.asking) {
			this.button(controls, localize('meeting.cancel', 'Cancel'), () => {
				this.asking?.abort();
				this.asking = undefined;
				this.render();
			}, { presentation: 'quiet' });
			controls.append(h(doc, 'span', { className: 'ash-meeting-meta', attributes: { role: 'status' } }, localize('meeting.working', 'Working…')));
		}
		wrap.append(controls);
		if (this.askError) wrap.append(h(doc, 'p', { className: 'ash-meeting-error', attributes: { role: 'alert' } }, this.askError));
		if (this.answer) {
			const sources = new Map(meeting.segments.map(s => [s.sequence, s]));
			if (!this.answer.length) {
				wrap.append(h(doc, 'p', { className: 'ash-meeting-meta' }, localize('meeting.noEvidence', 'No supporting statement was found in this transcript.')));
			}
			for (const note of this.answer) {
				const card = h(doc, 'div', { className: 'ash-meeting-note' }, h(doc, 'p', {}, note.text));
				const footer = h(doc, 'div', { className: 'ash-meeting-note-footer' });
				for (const seq of note.sources) {
					const src = sources.get(seq);
					if (!src) continue;
					const link = this.button(footer, `${src.speaker} · ${formatMeetingTime(src.startMs)}`, () => this.revealSegment(seq), { presentation: 'quiet', icon: Lxicon.link });
					link.element.classList.add('ash-meeting-cite');
				}
				card.append(footer);
				wrap.append(card);
			}
		}
		parent.append(wrap);
	}

	private renderDetailsTab(parent: HTMLElement, meeting: LocalMeeting): void {
		const doc = this.doc;
		const details = h(doc, 'div', { className: 'ash-meeting-details-pane' });
		const rows: readonly [string, string][] = [
			[localize('meetings.detail.storage', 'Storage'), localize('meetings.detail.localOnly', 'Saved locally in your Ash profile')],
			[localize('meetings.detail.room', 'Room & Team'), this.meetings.hasSpace
				? localize('meetings.detail.spaceValue', 'Team Space · {0}', this.meetings.spaceName ?? '')
				: localize('meetings.detail.soloValue', 'Solo meeting — use Invite to open a room or invite a channel')],
			[localize('meetings.detail.started', 'Started'), new Date(meeting.startedAt).toLocaleString()],
			[localize('meetings.detail.segments', 'Transcript statements'), String(meeting.segments.length)],
			[localize('meetings.detail.transcription', 'Microphone transcription'), this.localMeetings.canRecordAudio
				? localize('meetings.detail.ready', 'Ready')
				: localize('meetings.detail.needsSetup', 'Requires dictation setup')],
		];
		const dl = h(doc, 'dl', { className: 'ash-meeting-dl' });
		for (const [term, value] of rows) {
			dl.append(h(doc, 'dt', {}, term), h(doc, 'dd', {}, value));
		}
		details.append(dl);
		const actions = h(doc, 'div', { className: 'ash-meeting-panel-actions' });
		if (this.meetings.canCall || this.meetings.canManageSpace) {
			this.button(actions, localize('meetings.invite', 'Invite'), () => this.roomActions.promptInviteFromMeeting(), { presentation: 'secondary', icon: Lxicon.collab });
		}
		this.button(actions, localize('meetings.openDictationSettings', 'Dictation Settings'), () => this.meetings.openDictationSettings(), { presentation: 'secondary' });
		this.button(actions, localize('meetings.copyMarkdown', 'Copy Markdown'), () => this.exportMarkdown(meeting), { presentation: 'secondary', icon: Lxicon.copy });
		details.append(actions);
		parent.append(details);
	}

	getAccessibleContent(): string {
		const meeting = this.meeting;
		if (!meeting) return '';
		return [
			meeting.title,
			...(meeting.minutes?.items.map(i => `${i.kind}: ${i.text}`) ?? []),
			meeting.notes,
			...meeting.segments.map(s => `[${formatMeetingTime(s.startMs)}] ${s.speaker}: ${s.text}`),
		].filter(Boolean).join('\n');
	}
}

class ChannelMeetingWorkspace extends Disposable {
	private readonly controls = this._register(new DisposableStore());
	private readonly docHost: HTMLElement;
	private readonly documentView: MeetingDocument;

	constructor(
		root: HTMLElement,
		ref: { readonly serverUrl: string; readonly spaceId: string; readonly channelId: string; readonly meetingId: string; readonly memberId: string; },
		title: string,
		channelName: string,
		@IMeetingsService private readonly meetings: IMeetingsService,
		@ICallService calls: ICallService,
		@IChannelService channels: IChannelService,
		@IConfigurationService config: IConfigurationService,
		@ICommandService commands: ICommandService,
		@INotificationService notifications: INotificationService,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const doc = root.ownerDocument;
		const bar = h(doc, 'div', { className: 'ash-meeting-channel-bar' });
		const back = this.controls.add(new Button(bar, {
			...defaultButtonStyles,
			presentation: 'quiet',
			icon: Lxicon.chevronLeftLarge,
			label: localize('meetings.back', 'Meetings'),
		}));
		this.controls.add(back.onDidClick(() => this.meetings.openCatalog()));
		bar.append(h(doc, 'span', { className: 'ash-meeting-channel-crumb' }, channelName ? `#${channelName} · ${title}` : title));
		const barActions = h(doc, 'div', { className: 'ash-meeting-channel-actions' });
		if (this.meetings.canCall) {
			const joinCall = this.controls.add(new Button(barActions, {
				...defaultButtonStyles,
				presentation: 'secondary',
				icon: Lxicon.voiceMode,
				label: localize('meetings.joinChannelCall', 'Join Channel Call'),
			}));
			this.controls.add(joinCall.onDidClick(() => {
				void this.meetings.joinChannelCall(ref.channelId).catch(error => {
					if (!this.isDisposed && !isCancellationError(error)) notifications.error(toErrorMessage(error));
				});
			}));
		}
		const popout = this.controls.add(new Button(barActions, {
			...defaultButtonStyles,
			presentation: 'quiet',
			icon: Lxicon.openInWindow,
			iconOnly: true,
			label: localize('meetings.popout', 'Open in New Window'),
			title: localize('meetings.popout', 'Open in New Window'),
		}));
		this.controls.add(popout.onDidClick(() => void commands.executeCommand(MoveEditorToNewWindowCommandId)));
		bar.append(barActions);
		this.docHost = h(doc, 'div', { className: 'ash-meeting-editor ash-meeting-channel-host' });
		root.replaceChildren(bar, this.docHost);
		this.documentView = this._register(new MeetingDocument(this.docHost, calls, channels, config, instantiation, ref));
	}

	async load(signal: AbortSignal): Promise<void> {
		const abort = () => this.dispose();
		signal.addEventListener('abort', abort, { once: true });
		try {
			await this.documentView.load();
		} finally {
			signal.removeEventListener('abort', abort);
		}
	}
}

class LiveCallWorkspace extends Disposable {
	private readonly controls = this._register(new DisposableStore());
	private readonly barControls = this._register(new DisposableStore());
	private readonly callWidget: CallWidget;
	private readonly roomActions: MeetingRoomActions;
	private readonly calls: ICallService | undefined;
	private readonly barActions: HTMLElement;

	constructor(
		root: HTMLElement,
		title: string,
		@IMeetingsService private readonly meetings: IMeetingsService,
		@ICommandService private readonly commands: ICommandService,
		@INotificationService private readonly notifications: INotificationService,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const doc = root.ownerDocument;
		this.calls = instantiation.invokeFunction(accessor => accessor.getOptional(ICallService));
		this.roomActions = instantiation.createInstance(MeetingRoomActions);
		const bar = h(doc, 'div', { className: 'ash-meeting-channel-bar' });
		const back = this.controls.add(new Button(bar, {
			...defaultButtonStyles,
			presentation: 'quiet',
			icon: Lxicon.chevronLeftLarge,
			label: localize('meetings.back', 'Meetings'),
		}));
		this.controls.add(back.onDidClick(() => this.meetings.openCatalog()));
		bar.append(h(doc, 'span', { className: 'ash-meeting-channel-crumb' }, title));
		this.barActions = h(doc, 'div', { className: 'ash-meeting-channel-actions' });
		bar.append(this.barActions);
		const body = h(doc, 'div', { className: 'ash-meeting-live-call-host' });
		root.replaceChildren(bar, body);
		this.callWidget = this._register(instantiation.createInstance(CallWidget, body, undefined));
		if (this.calls) {
			this._register(this.calls.onDidChange(() => this.renderBarActions()));
		}
		this._register(this.meetings.onDidChange(() => this.renderBarActions()));
		this.renderBarActions();
	}

	private renderBarActions(): void {
		this.barControls.clear();
		this.barActions.replaceChildren();
		const doc = this.barActions.ownerDocument;
		const state = this.calls?.state;
		const active = !!state && !['ended', 'failed'].includes(state.connection);
		if (active && state.canManage && !state.channelId) {
			const copyInvite = this.barControls.add(new Button(this.barActions, {
				...defaultButtonStyles,
				presentation: 'primary',
				icon: Lxicon.link,
				label: localize('meetings.copyInviteLink', 'Copy Invite Link'),
			}));
			this.barControls.add(copyInvite.onDidClick(() => {
				void this.roomActions.copyActiveRoomInvite().catch(error => {
					if (!this.isDisposed && !isCancellationError(error)) this.notifications.error(toErrorMessage(error));
				});
			}));
		} else if (active && state.channelId) {
			this.barActions.append(h(doc, 'span', { className: 'ash-meeting-meta' }, localize('meetings.channelMembersJoin', 'Space members can join directly')));
			if (this.meetings.spaceRole === 'owner') {
				const inviteMember = this.barControls.add(new Button(this.barActions, {
					...defaultButtonStyles,
					presentation: 'secondary',
					icon: Lxicon.collab,
					label: localize('meetings.space.inviteMember', 'Invite Member…'),
				}));
				this.barControls.add(inviteMember.onDidClick(() => {
					void this.roomActions.promptInviteSpaceMember().catch(error => {
						if (!this.isDisposed && !isCancellationError(error)) this.notifications.error(toErrorMessage(error));
					});
				}));
			}
		}
		if (this.meetings.canManageSpace) {
			const spaceBtn = this.barControls.add(new Button(this.barActions, {
				...defaultButtonStyles,
				presentation: 'quiet',
				icon: Lxicon.collab,
				label: this.meetings.hasSpace ? (this.meetings.spaceName ?? localize('meetings.space.title', 'Team Space')) : localize('meetings.space.title', 'Team Space'),
			}));
			this.barControls.add(spaceBtn.onDidClick(() => {
				void this.roomActions.promptSpaceMenu().catch(error => {
					if (!this.isDisposed && !isCancellationError(error)) this.notifications.error(toErrorMessage(error));
				});
			}));
		}
		const popout = this.barControls.add(new Button(this.barActions, {
			...defaultButtonStyles,
			presentation: 'quiet',
			icon: Lxicon.openInWindow,
			iconOnly: true,
			label: localize('meetings.popout', 'Open in New Window'),
			title: localize('meetings.popout', 'Open in New Window'),
		}));
		this.barControls.add(popout.onDidClick(() => void this.commands.executeCommand(MoveEditorToNewWindowCommandId)));
	}

	getAccessibleContent(): string {
		return this.callWidget.getAccessibleContent();
	}
}
