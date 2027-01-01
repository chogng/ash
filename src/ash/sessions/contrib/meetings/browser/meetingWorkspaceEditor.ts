import { addDisposableListener, getWindow, h, type IDimension } from '../../../../base/browser/dom.js';
import { status as announceStatus } from '../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Separator, type IAction } from '../../../../base/common/actions.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun } from '../../../../base/common/observable.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { ScreenVideo } from '../../../../platform/call/browser/screenVideo.js';
import { ICallService, type CallDocument, type MeetingGap, type MeetingNote, type MeetingSegment, type ScreenFrame } from '../../../../platform/call/common/callService.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IChannelService, type ChannelMessage, type ChannelRole } from '../../../../platform/collab/common/channelService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { MoveEditorToNewWindowCommandId } from '../../../../workbench/browser/parts/editor/editorActions.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { roomSettingsTitle } from '../../../../workbench/contrib/call/browser/meetingPermissions.js';
import { MeetingWidget, transcriptScroll } from '../../../../workbench/contrib/call/browser/meetingWidget.js';
import { MeetingDocument } from '../../../../workbench/contrib/collab/browser/meetingEditor.js';
import { MeetingTasks, workspaceLabel, type MeetingWorkspace } from '../../../../workbench/contrib/collab/browser/meetingTasks.js';
import { DocumentTypes, isCollabEditor } from '../../../../workbench/services/documentEditor/common/documentTypes.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { createMeetingAction, MeetingFloatingToolbar } from './meetingFloatingToolbar.js';
import {
	formatMeetingDuration,
	formatMeetingTime,
	ILocalMeetingsService,
	IMeetingsService,
	localMeetingReference,
	MEETING_WORKSPACE_EDITOR_ID,
	MEETING_WORKSPACE_SCHEME,
	meetingSettingsTitle,
	type LocalMeeting,
	type SelectedMeeting,
} from './meetings.js';
import { MeetingRoomActions } from './meetingRoomActions.js';
import { bindMeetingsAccessibility } from './meetingsView.js';
import './media/meetingWorkspace.css';

type SideTab = 'transcript' | 'ask' | 'details';
type CallDrawer = 'participants' | 'chat' | 'transcript' | 'settings';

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
		this._register(this.instantiation.invokeFunction(bindMeetingsAccessibility, this.root));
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
	private readonly contentHost: HTMLElement;
	private readonly floatingToolbar: MeetingFloatingToolbar;
	private lastToolbarKey = '';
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
		this.contentHost = h(this.doc, 'div', { className: 'ash-meeting-workspace-content' });
		this.root.append(this.contentHost);
		this.floatingToolbar = this._register(instantiation.createInstance(MeetingFloatingToolbar, this.root));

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
		this.contentHost.remove();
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
			this.floatingToolbar.setHidden(true);
			const empty = h(doc, 'div', { className: 'ash-meeting-missing' },
				h(doc, 'p', { attributes: { role: 'status' } }, localize('meetings.local.notFound', 'This meeting is no longer available.')));
			this.button(empty, localize('meetings.backToList', 'Back to Meetings'), () => this.meetings.openCatalog(), { presentation: 'secondary', icon: Lxicon.chevronLeftLarge });
			this.contentHost.replaceChildren(empty);
			return;
		}
		this.floatingToolbar.setHidden(false);

		// Preserve active text input focus & scroll positions across reactive updates.
		const activeEl = doc.activeElement;
		const activeKey = activeEl instanceof HTMLElement ? activeEl.dataset.focusKey : undefined;
		const selection = (activeEl instanceof HTMLInputElement || activeEl instanceof HTMLTextAreaElement)
			? [activeEl.selectionStart, activeEl.selectionEnd] as const : undefined;
		const transcriptHost = this.contentHost.querySelector<HTMLElement>('.ash-meeting-transcript-scroll');
		const restoreScroll = transcriptScroll(transcriptHost, !!transcriptHost && meeting.state === 'recording');
		const mainScrollTop = this.contentHost.querySelector<HTMLElement>('.ash-meeting-main-pane')?.scrollTop ?? 0;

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
				this.contentHost.querySelector<HTMLInputElement>('[data-focus-key="title-input"]')?.focus();
			}, { presentation: 'quiet', icon: Lxicon.edit, iconOnly: true });
			titleBlock.append(titleRow);
		}

		const metaEl = h(doc, 'div', { className: 'ash-meeting-workspace-meta' });
		const updateMeta = () => {
			const stateLabel = meeting.state === 'recording'
				? localize('meetings.state.recording', 'Recording · {0}', formatMeetingTime(Math.max(0, Date.now() - meeting.startedAt)))
				: meeting.state === 'paused'
					? localize('meetings.state.paused', 'Paused')
					: meeting.state === 'idle'
						? localize('meetings.state.ready', 'Not recording')
						: localize('meetings.state.ended', 'Ended');
			const duration = meeting.endedAt > meeting.startedAt ? formatMeetingDuration(meeting.startedAt, meeting.endedAt) : undefined;
			metaEl.textContent = [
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

		this.contentHost.replaceChildren(header, body);
		this.updateFloatingToolbar(meeting);

		const nextTranscript = this.contentHost.querySelector<HTMLElement>('.ash-meeting-transcript-scroll');
		if (nextTranscript) restoreScroll(nextTranscript);
		mainPane.scrollTop = mainScrollTop;

		if (activeKey) {
			const restored = this.contentHost.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(activeKey)}"]`);
			if (restored) {
				restored.focus({ preventScroll: true });
				if (selection && (restored instanceof HTMLInputElement || restored instanceof HTMLTextAreaElement)) {
					restored.setSelectionRange(selection[0], selection[1]);
				}
			}
		}
	}

	private safeRun(run: () => void | Promise<void>): void {
		void Promise.resolve(run()).catch(error => {
			if (!this.isDisposed && !isCancellationError(error)) this.notifications.error(toErrorMessage(error));
		});
	}

	private updateFloatingToolbar(meeting: LocalMeeting): void {
		const canEnd = meeting.state === 'recording'
			|| meeting.state === 'paused'
			|| (meeting.state === 'idle' && (meeting.segments.length > 0 || meeting.notes.trim().length > 0 || !!meeting.minutes));
		const key = JSON.stringify([meeting.id, meeting.state, canEnd, this.sideTab, this.meetings.canCall, this.meetings.canManageSpace]);
		if (key === this.lastToolbarKey) return;
		this.lastToolbarKey = key;

		const win = getWindow(this.root);
		const recordAction = meeting.state === 'recording'
			? createMeetingAction('pause', localize('meetings.pause', 'Pause'), Lxicon.clockPause,
				() => this.safeRun(() => this.localMeetings.pauseRecording(meeting.id)), { checked: true })
			: meeting.state === 'paused'
				? createMeetingAction('resume', localize('meetings.resumeRecording', 'Resume Recording'), Lxicon.mic,
					() => this.safeRun(() => this.localMeetings.startRecording(meeting.id, win)))
				: meeting.state === 'idle'
					? createMeetingAction('record', localize('meetings.startRecording', 'Record'), Lxicon.mic,
						() => this.safeRun(() => this.localMeetings.startRecording(meeting.id, win)))
					: createMeetingAction('continue', localize('meetings.continueRecording', 'Continue Recording'), Lxicon.mic,
						() => this.safeRun(() => this.localMeetings.resumeRecording(meeting.id, win)));

		const primary: IAction[] = [recordAction];
		if (this.meetings.canCall || this.meetings.canManageSpace) {
			primary.push(createMeetingAction('invite', localize('meetings.invite', 'Invite'), Lxicon.collab,
				() => this.safeRun(() => this.roomActions.promptInviteFromMeeting())));
		}
		primary.push(
			new Separator(),
			createMeetingAction('tab-transcript', localize('meeting.transcript', 'Transcript'), Lxicon.fileText,
				() => { this.sideTab = 'transcript'; this.render(); }, { checked: this.sideTab === 'transcript', iconOnly: true }),
			createMeetingAction('tab-ask', localize('meetings.tab.ask', 'Ask Ash'), Lxicon.chat,
				() => { this.sideTab = 'ask'; this.render(); }, { checked: this.sideTab === 'ask', iconOnly: true }),
			createMeetingAction('tab-details', localize('meetings.tab.details', 'Details'), Lxicon.info,
				() => { this.sideTab = 'details'; this.render(); }, { checked: this.sideTab === 'details', iconOnly: true }),
		);

		const secondary: IAction[] = [
			createMeetingAction('copy-markdown', localize('meetings.copyMarkdown', 'Copy Markdown'), Lxicon.copy,
				() => this.safeRun(() => this.exportMarkdown(meeting))),
			createMeetingAction('settings', meetingSettingsTitle.value, Lxicon.settings,
				() => this.safeRun(() => this.meetings.openSettings())),
		];

		const trailing: IAction[] = canEnd
			? [createMeetingAction('end', localize('meetings.endMeeting', 'End Meeting'), Lxicon.close,
				() => this.safeRun(() => this.localMeetings.stopRecording(meeting.id)))]
			: [];

		this.floatingToolbar.setActions(primary, secondary, trailing);
	}

	private renderMainPane(parent: HTMLElement, meeting: LocalMeeting): void {
		const doc = this.doc;
		const recordingError = this.localMeetings.recordingError.get();
		if (recordingError) {
			const alertBox = h(doc, 'div', { className: 'ash-meeting-callout error', attributes: { role: 'alert' } },
				h(doc, 'p', {}, recordingError));
			this.button(alertBox, localize('meetings.settings.openVoice', 'Open voice settings'), () => this.commands.executeCommand<void>('sessions.manage.dictation'), { presentation: 'secondary' });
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
				if (!items.length) continue;
				minutesSection.append(h(doc, 'h3', {}, heading));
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
				: localize('meetings.detail.soloValue', 'Personal meeting — use Invite to open a live room or invite a channel')],
			[localize('meetings.detail.started', 'Started'), new Date(meeting.startedAt).toLocaleString()],
			[localize('meetings.detail.segments', 'Transcript statements'), String(meeting.segments.length)],
			[localize('meetings.detail.transcription', 'Microphone transcription'), this.localMeetings.canRecordAudio
				? localize('meetings.detail.ready', 'Ready')
				: localize('meetings.detail.needsSetup', 'Requires transcription setup')],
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
		this.button(actions, meetingSettingsTitle.value, () => this.meetings.openSettings(), { presentation: 'secondary' });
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

class CallSharedScreen extends Disposable {
	readonly figure: HTMLElement;
	private readonly imageDomNode: HTMLImageElement;
	private readonly canvas: HTMLCanvasElement;
	private readonly video = this._register(new MutableDisposable<ScreenVideo>());
	private readonly captionDomNode: HTMLElement;
	private readonly spotlightBtn: Button;
	private readonly imageUrl = this._register(new MutableDisposable());
	private frame: ScreenFrame | undefined;

	constructor(container: HTMLElement, onToggleSpotlight: () => void) {
		super();
		const doc = container.ownerDocument;
		this.figure = h(doc, 'figure', { className: 'ash-meeting-call-screen' });
		this.imageDomNode = h(doc, 'img');
		this.captionDomNode = h(doc, 'figcaption');
		this.canvas = h(doc, 'canvas', { attributes: { role: 'img' }, properties: { hidden: true } });
		const screenBar = h(doc, 'div', { className: 'ash-meeting-call-screen-bar' });
		screenBar.append(this.captionDomNode);
		this.spotlightBtn = this._register(new Button(screenBar, {
			...defaultButtonStyles,
			presentation: 'quiet',
			iconOnly: true,
			icon: Lxicon.screenFull,
			label: localize('meetings.call.spotlight', 'Spotlight screen'),
			title: localize('meetings.call.spotlight', 'Spotlight screen'),
		}));
		this._register(this.spotlightBtn.onDidClick(onToggleSpotlight));
		this._register(addDisposableListener(this.imageDomNode, 'click', onToggleSpotlight));
		this._register(addDisposableListener(this.canvas, 'click', onToggleSpotlight));
		this.figure.append(screenBar, this.imageDomNode, this.canvas);
		container.append(this.figure);
		this._register(toDisposable(() => {
			this.imageDomNode.removeAttribute('src');
			this.figure.remove();
		}));
	}

	setSpotlight(active: boolean): void {
		this.figure.classList.toggle('is-spotlight', active);
		const label = active
			? localize('meetings.call.exitSpotlight', 'Exit spotlight')
			: localize('meetings.call.spotlight', 'Spotlight screen');
		this.spotlightBtn.icon = active ? Lxicon.screenNormal : Lxicon.screenFull;
		this.spotlightBtn.label = label;
		this.spotlightBtn.setTitle(label);
		this.spotlightBtn.checked = active;
	}

	update(frame: ScreenFrame, label: string): void {
		if (this.imageDomNode.alt !== label) {
			this.imageDomNode.alt = label;
			this.canvas.setAttribute('aria-label', label);
			this.captionDomNode.textContent = label;
		}
		if (this.frame === frame) return;
		this.frame = frame;
		if (frame.chunks) {
			if (!this.video.value) {
				this.imageUrl.clear();
				this.imageDomNode.removeAttribute('src');
				this.imageDomNode.hidden = true;
				this.canvas.hidden = false;
				this.video.value = new ScreenVideo(this.canvas);
			}
			this.video.value.submit(frame.chunks);
			return;
		}
		this.video.clear();
		this.canvas.hidden = true;
		this.imageDomNode.hidden = false;
		const url = URL.createObjectURL(new Blob([frame.data], { type: 'image/jpeg' }));
		this.imageDomNode.src = url;
		this.imageUrl.value = toDisposable(() => URL.revokeObjectURL(url));
	}
}

class LiveCallWorkspace extends Disposable {
	private readonly doc: Document;
	private readonly calls: ICallService | undefined;
	private readonly channels: IChannelService | undefined;
	private readonly roomActions: MeetingRoomActions;
	private readonly contentHost: HTMLElement;
	private readonly floatingToolbar: MeetingFloatingToolbar;
	private readonly barStatus: HTMLElement;
	private readonly stage: HTMLElement;
	private readonly stageNotice: HTMLElement;
	private readonly documentsHost: HTMLElement;
	private readonly screenHost: HTMLElement;
	private readonly participantGrid: HTMLElement;
	private readonly screens = this._register(new DisposableMap<string, CallSharedScreen>());
	private readonly drawer: HTMLElement;
	private readonly drawerTitle: HTMLElement;
	private readonly drawerBody: HTMLElement;
	private readonly drawerControls = this._register(new DisposableStore());
	private readonly stageControls = this._register(new DisposableStore());
	private readonly docControls = this._register(new DisposableStore());
	private readonly chatPoll = this._register(new RunOnceScheduler(() => void this.syncChat(), 2500));
	private readonly transcriptWidget: MeetingWidget | undefined;
	private readonly transcriptHost: HTMLElement;
	private activeDrawer: CallDrawer | undefined;
	private renderedDrawer: CallDrawer | undefined;
	private spotlightTrackId: string | undefined;
	private busy = false;
	private lastToolbarKey = '';
	private chatMessages: ChannelMessage[] = [];
	private chatLoadedChannelId: string | undefined;
	private chatLogEl: HTMLElement | undefined;
	private chatErrorEl: HTMLElement | undefined;
	private chatReading = false;
	private chatError = '';
	private chatDraft = '';

	constructor(
		private readonly root: HTMLElement,
		title: string,
		@IMeetingsService private readonly meetings: IMeetingsService,
		@ICommandService private readonly commands: ICommandService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@INotificationService private readonly notifications: INotificationService,
		@IEditorService private readonly editors: IEditorService,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const doc = this.doc = root.ownerDocument;
		this.calls = instantiation.invokeFunction(accessor => accessor.getOptional(ICallService));
		this.channels = instantiation.invokeFunction(accessor => accessor.getOptional(IChannelService));
		this.roomActions = instantiation.createInstance(MeetingRoomActions);

		this.contentHost = h(doc, 'div', { className: 'ash-meeting-workspace-content ash-meeting-call-layout' });
		const bar = h(doc, 'header', { className: 'ash-meeting-channel-bar' });
		const back = this._register(new Button(bar, {
			...defaultButtonStyles,
			presentation: 'quiet',
			icon: Lxicon.chevronLeftLarge,
			label: localize('meetings.back', 'Meetings'),
		}));
		this._register(back.onDidClick(() => this.meetings.openCatalog()));
		const titleBlock = h(doc, 'div', { className: 'ash-meeting-channel-title' });
		titleBlock.append(h(doc, 'span', { className: 'ash-meeting-channel-crumb' }, title));
		this.barStatus = h(doc, 'span', { className: 'ash-meeting-workspace-meta', attributes: { role: 'status' } });
		titleBlock.append(this.barStatus);
		bar.append(titleBlock);
		const popout = this._register(new Button(bar, {
			...defaultButtonStyles,
			presentation: 'quiet',
			icon: Lxicon.openInWindow,
			iconOnly: true,
			label: localize('meetings.popout', 'Open in New Window'),
			title: localize('meetings.popout', 'Open in New Window'),
		}));
		this._register(popout.onDidClick(() => void this.commands.executeCommand(MoveEditorToNewWindowCommandId)));

		const body = h(doc, 'div', { className: 'ash-meeting-call-body' });
		this.stage = h(doc, 'section', {
			className: 'ash-meeting-call-stage',
			attributes: { 'aria-label': localize('meetings.call.stage', 'Meeting stage') },
		});
		this.stageNotice = h(doc, 'div', { className: 'ash-meeting-call-notice', attributes: { role: 'status' } });
		this.documentsHost = h(doc, 'div', {
			className: 'ash-meeting-call-documents',
			attributes: { 'aria-label': localize({ bundle: 'ash.workbench', key: 'call.document.list' }, 'Documents shared in this call') },
			properties: { hidden: true },
		});
		this.screenHost = h(doc, 'div', {
			className: 'ash-meeting-call-screens',
			attributes: { 'aria-label': localize('call.screens', 'Shared screens') },
		});
		this.participantGrid = h(doc, 'div', {
			className: 'ash-meeting-call-participants',
			attributes: { 'aria-label': localize('call.people', 'People in this call') },
		});
		this.stage.append(this.stageNotice, this.documentsHost, this.screenHost, this.participantGrid);

		this.drawer = h(doc, 'aside', {
			className: 'ash-meeting-call-drawer',
			attributes: { 'aria-label': localize('meetings.call.panel', 'Meeting panel') },
			properties: { hidden: true },
		});
		const drawerHead = h(doc, 'div', { className: 'ash-meeting-call-drawer-header' });
		this.drawerTitle = h(doc, 'h2', {});
		const closeDrawer = this._register(new Button(drawerHead, {
			...defaultButtonStyles,
			presentation: 'quiet',
			iconOnly: true,
			icon: Lxicon.close,
			label: localize('meetings.call.closePanel', 'Close panel'),
			title: localize('meetings.call.closePanel', 'Close panel'),
		}));
		this._register(closeDrawer.onDidClick(() => {
			this.activeDrawer = undefined;
			this.render();
		}));
		drawerHead.append(this.drawerTitle, closeDrawer.element);
		this.drawerBody = h(doc, 'div', { className: 'ash-meeting-call-drawer-body' });
		this.transcriptHost = h(doc, 'div', { className: 'ash-meeting-call-transcript-host', properties: { hidden: true } });
		if (this.calls?.meeting) {
			this.transcriptWidget = this._register(new MeetingWidget(doc, this.calls, this.quickInput));
			this.transcriptHost.append(this.transcriptWidget.element);
		}
		this.drawer.append(drawerHead, this.drawerBody, this.transcriptHost);

		body.append(this.stage, this.drawer);
		this.contentHost.append(bar, body);
		this.root.append(this.contentHost);
		this.floatingToolbar = this._register(instantiation.createInstance(MeetingFloatingToolbar, this.root));

		if (this.calls) {
			this._register(this.calls.onDidChange(() => this.render()));
			this._register(this.calls.onDidChangeScreens(() => this.renderScreens()));
		}
		if (this.channels) {
			this._register(this.channels.onDidChange(() => {
				if (this.activeDrawer === 'participants') {
					this.renderDrawer(true);
				}
			}));
		}
		this._register(this.meetings.onDidChange(() => this.render()));
		this.render();
	}

	private safeRun(run: () => void | Promise<unknown>): void {
		void Promise.resolve(run()).catch(error => {
			if (!this.isDisposed && !isCancellationError(error)) this.notifications.error(toErrorMessage(error));
		});
	}

	private runControl(run: () => Promise<unknown>): void {
		if (this.busy || this.isDisposed) return;
		this.busy = true;
		this.syncBusyControls();
		void run().catch(error => {
			if (!this.isDisposed && !isCancellationError(error)) this.notifications.error(toErrorMessage(error));
		}).finally(() => {
			this.busy = false;
			if (!this.isDisposed) {
				this.syncBusyControls();
			}
		});
	}

	private syncBusyControls(): void {
		const state = this.calls?.state;
		const active = !!state && !['ended', 'failed'].includes(state.connection);
		this.renderDocuments(state, active);
		this.renderStage(state, active);
		this.renderToolbar(state, active);
	}

	private toggleDrawer(next: CallDrawer): void {
		this.activeDrawer = this.activeDrawer === next ? undefined : next;
		this.render();
	}

	private toggleSpotlight(trackId: string): void {
		this.spotlightTrackId = this.spotlightTrackId === trackId ? undefined : trackId;
		this.renderScreens();
	}

	private async promptShareScreen(): Promise<void> {
		if (!this.calls) return;
		const sources = await this.calls.screenSources();
		if (this.isDisposed || this.calls.state?.connection !== 'connected') return;
		if (!sources.length) {
			throw new Error(localize('call.noSources', 'No displays or windows are available to share.'));
		}
		const sourceTypeLabel = (type: 'display' | 'window' | 'renderer') => type === 'display'
			? localize('call.display', 'Display')
			: type === 'renderer'
				? localize('meetings.call.currentWindow', 'Current Window')
				: localize('call.window', 'Window');
		const picked = await this.quickInput.pick(sources.map(source => ({
			label: source.title,
			description: localize('call.sourceDescription', '{0}: {1} ({2} × {3})',
				sourceTypeLabel(source.target.type),
				source.title,
				source.width,
				source.height),
			target: source.target,
		})), {
			title: localize('call.source', 'Display or window to share'),
			placeHolder: localize('meetings.call.sharePlaceholder', 'Choose a display or window to share'),
		});
		if (!picked || this.isDisposed || this.calls.state?.connection !== 'connected') return;
		const fpsOptions = [
			{ label: '60 FPS', value: 60 },
			{ label: '30 FPS', value: 30 },
			{ label: localize('call.fpsExperimental', '120 FPS (experimental)'), value: 120 },
		];
		const fps = await this.quickInput.pick(fpsOptions, {
			title: localize('call.frameRate', 'Maximum frame rate'),
			placeHolder: localize('meetings.call.fpsPlaceholder', 'Choose frame rate (default 60 FPS)'),
		});
		if (!fps || this.isDisposed || this.calls.state?.connection !== 'connected') return;
		await this.calls.shareScreen(picked.target, fps.value);
	}

	private async linkCurrentDocument(): Promise<void> {
		if (!this.calls) return;
		const active = this.editors.activeEditor;
		const pane = this.editors.visibleEditorPanes.find(entry => entry.workingCopy?.resource.toString() === active?.resource.toString());
		const document = isCollabEditor(pane) ? pane.getCollaborationDocument() : undefined;
		if (!document) {
			throw new Error(localize({ bundle: 'ash.workbench', key: 'call.document.startFirst' }, 'Start remote collaboration in the active document editor before linking it to this call.'));
		}
		await this.calls.shareDocument({ ...document, title: active?.label || document.title });
	}

	private async openDocument(document: CallDocument): Promise<void> {
		const resource = URI.from({ scheme: 'untitled', path: `/call-document/${generateUuid()}` });
		if (!DocumentTypes.find({ resource, contentType: document.contentType })) {
			throw new Error(localize({ bundle: 'ash.workbench', key: 'call.document.unavailable' }, 'Enable an editor for this document format before opening it.'));
		}
		await this.editors.openEditor({ resource, contentType: document.contentType, label: document.title });
		if (this.isDisposed) return;
		const pane = this.editors.visibleEditorPanes.find(entry => entry.workingCopy?.resource.toString() === resource.toString());
		if (!isCollabEditor(pane)) {
			throw new Error(localize({ bundle: 'ash.workbench', key: 'call.document.unavailable' }, 'Enable an editor for this document format before opening it.'));
		}
		await pane.joinCollaborationDocument(document);
	}

	private render(): void {
		const state = this.calls?.state;
		const active = !!state && !['ended', 'failed'].includes(state.connection);
		if (state) {
			if (active) {
				const stateText = state.connection === 'connected'
					? localize('meetings.live.connected', 'In call · {0} participants', state.participants.length)
					: state.connection === 'reconnecting'
						? localize('meetings.live.reconnecting', 'Reconnecting…')
						: localize('meetings.live.connecting', 'Connecting…');
				const micText = !state.microphoneAllowed
					? localize('meetings.call.listenOnly', 'Listen only')
					: state.muted
						? localize('meetings.call.micOff', 'Mic muted')
						: localize('meetings.call.micOn', 'Mic live');
				this.barStatus.textContent = state.screenSharing
					? `${stateText} · ${micText} · ${localize('meetings.call.sharingScreen', 'Sharing screen')}`
					: `${stateText} · ${micText}`;
				this.barStatus.hidden = false;
			} else {
				this.barStatus.textContent = state.connection === 'failed'
					? localize('call.connectionFailed', 'Connection failed')
					: localize('call.ended', 'Call ended');
				this.barStatus.hidden = false;
			}
		} else {
			this.barStatus.textContent = '';
			this.barStatus.hidden = true;
		}

		this.renderScreens();
		this.renderDocuments(state, active);
		this.renderStage(state, active);
		if (this.activeDrawer === 'chat' && !(state?.channelId && this.channels?.space)) {
			this.activeDrawer = undefined;
		}
		if (this.activeDrawer === 'transcript' && !(state?.channelId && this.calls?.meeting)) {
			this.activeDrawer = undefined;
		}
		if (this.activeDrawer === 'settings' && !(state?.channelId && state.canManage && state.connection === 'connected')) {
			this.activeDrawer = undefined;
		}
		if (this.activeDrawer !== this.renderedDrawer || this.activeDrawer === 'participants') {
			this.renderDrawer(false);
		}
		this.renderToolbar(state, active);
	}

	private renderDocuments(state: NonNullable<ICallService['state']> | undefined, active: boolean): void {
		this.docControls.clear();
		this.documentsHost.replaceChildren();
		const documents = active && state ? state.documents : [];
		if (!documents.length) {
			this.documentsHost.hidden = true;
			return;
		}
		const doc = this.doc;
		this.documentsHost.hidden = false;
		const connected = state!.connection === 'connected';
		for (const document of documents) {
			const chip = h(doc, 'div', { className: 'ash-meeting-call-document-chip' });
			chip.append(h(doc, 'span', { className: 'ash-meeting-call-document-title' }, document.title));
			const openBtn = this.docControls.add(new Button(chip, {
				...defaultButtonStyles,
				presentation: 'secondary',
				label: localize({ bundle: 'ash.workbench', key: 'call.document.open' }, 'Open document'),
				ariaLabel: localize({ bundle: 'ash.workbench', key: 'call.document.openNamed' }, 'Open {0}', document.title),
				enabled: connected && !this.busy,
			}));
			this.docControls.add(openBtn.onDidClick(() => this.runControl(() => this.openDocument(document))));
			if (state!.canManage) {
				const unlinkBtn = this.docControls.add(new Button(chip, {
					...defaultButtonStyles,
					presentation: 'quiet',
					iconOnly: true,
					icon: Lxicon.close,
					label: localize({ bundle: 'ash.workbench', key: 'call.document.removeNamed' }, 'Unlink {0}', document.title),
					title: localize({ bundle: 'ash.workbench', key: 'call.document.removeNamed' }, 'Unlink {0}', document.title),
					enabled: connected && !this.busy,
				}));
				this.docControls.add(unlinkBtn.onDidClick(() => this.runControl(() => this.calls!.unshareDocument(document))));
			}
			this.documentsHost.append(chip);
		}
	}

	private renderScreens(): void {
		const frames = this.calls?.screens ?? [];
		const activeIds = new Set(frames.map(frame => frame.trackId));
		for (const [id] of this.screens) {
			if (!activeIds.has(id)) this.screens.deleteAndDispose(id);
		}
		if (this.spotlightTrackId && !activeIds.has(this.spotlightTrackId)) {
			this.spotlightTrackId = undefined;
		}
		const hasSpotlight = !!this.spotlightTrackId;
		this.screenHost.classList.toggle('spotlight', hasSpotlight);
		for (const frame of frames) {
			let screen = this.screens.get(frame.trackId);
			if (!screen) {
				screen = new CallSharedScreen(this.screenHost, () => this.toggleSpotlight(frame.trackId));
				this.screens.set(frame.trackId, screen);
			}
			const index = this.calls?.state?.participants.findIndex(person => person.id === frame.participantId) ?? -1;
			const person = index < 0 ? undefined : this.calls?.state?.participants[index];
			const name = person?.name?.trim() || (index < 0 ? undefined : localize('call.participant', 'Participant {0}', index + 1));
			screen.update(frame, name
				? localize('meetings.call.namedScreen', '{0} shared screen', name)
				: localize('call.screen', 'Shared screen'));
			const isSpotlight = this.spotlightTrackId === frame.trackId;
			screen.setSpotlight(isSpotlight);
			screen.figure.hidden = hasSpotlight && !isSpotlight;
		}
		this.screenHost.hidden = !frames.length;
		this.participantGrid.classList.toggle('compact', frames.length > 0);
	}

	private renderStage(state: NonNullable<ICallService['state']> | undefined, active: boolean): void {
		const doc = this.doc;
		this.stageControls.clear();
		this.stageNotice.replaceChildren();
		const noticeText = this.calls?.screenError
			|| (state?.error && (state.connection === 'connected' || state.connection === 'reconnecting')
				? localize('call.screenShareStopped', 'Screen sharing stopped: {0}', state.error)
				: state?.error);
		if (noticeText) {
			this.stageNotice.className = 'ash-meeting-call-notice error';
			this.stageNotice.append(h(doc, 'p', {}, noticeText));
			this.stageNotice.hidden = false;
		} else if (!active) {
			this.stageNotice.className = 'ash-meeting-call-notice';
			const text = state?.connection === 'failed'
				? localize('call.connectionFailed', 'Connection failed')
				: localize('call.ended', 'Call ended');
			this.stageNotice.append(h(doc, 'p', {}, text));
			const backBtn = this.stageControls.add(new Button(this.stageNotice, {
				...defaultButtonStyles,
				presentation: 'secondary',
				label: localize('meetings.backToList', 'Back to Meetings'),
			}));
			this.stageControls.add(backBtn.onDidClick(() => this.meetings.openCatalog()));
			this.stageNotice.hidden = false;
		} else if (state?.screenSharing) {
			this.stageNotice.className = 'ash-meeting-call-notice';
			this.stageNotice.append(h(doc, 'p', {}, localize('call.sharing', 'You are sharing your screen.')));
			const stopBtn = this.stageControls.add(new Button(this.stageNotice, {
				...defaultButtonStyles,
				presentation: 'secondary',
				label: localize('call.stopShare', 'Stop sharing'),
				enabled: !this.busy,
			}));
			this.stageControls.add(stopBtn.onDidClick(() => this.runControl(() => this.calls!.stopScreenShare())));
			this.stageNotice.hidden = false;
		} else {
			this.stageNotice.hidden = true;
		}

		this.participantGrid.replaceChildren();
		if (!active || !state) {
			this.participantGrid.hidden = true;
			return;
		}
		this.participantGrid.hidden = false;

		const addCard = (name: string, statusText: string, liveMic: boolean, isSelf = false) => {
			const card = h(doc, 'div', { className: isSelf ? 'ash-meeting-participant-card self' : 'ash-meeting-participant-card' });
			const avatar = h(doc, 'span', { className: liveMic ? 'ash-meeting-participant-avatar live' : 'ash-meeting-participant-avatar', attributes: { 'aria-hidden': 'true' } });
			appendIcon(isSelf ? Lxicon.mic : Lxicon.account, avatar);
			const text = h(doc, 'div', { className: 'ash-meeting-participant-text' },
				h(doc, 'strong', {}, name),
				h(doc, 'span', {}, statusText));
			card.append(avatar, text);
			this.participantGrid.append(card);
		};

		const selfStatus = !state.microphoneAllowed
			? localize('meetings.call.listenOnly', 'Listen only')
			: state.muted
				? localize('meetings.call.micOff', 'Mic muted')
				: localize('meetings.call.micOn', 'Mic live');
		addCard(localize('meetings.local.you', 'You'), selfStatus, state.microphoneAllowed && !state.muted, true);

		state.participants.forEach((person, index) => {
			if (person.id.startsWith('meeting-')) {
				addCard(localize('meeting.assistant', 'Meeting assistant · listen only'), localize('meetings.call.listenOnly', 'Listen only'), false);
			} else {
				addCard(
					person.name?.trim() || localize('call.participant', 'Participant {0}', index + 1),
					person.muted ? localize('meetings.call.micOff', 'Mic muted') : localize('meetings.call.micOn', 'Mic live'),
					!person.muted,
				);
			}
		});
	}

	private renderDrawer(force: boolean): void {
		const drawer = this.activeDrawer;
		if (!force && drawer === this.renderedDrawer && drawer !== 'participants') {
			return;
		}
		this.renderedDrawer = drawer;
		this.drawerControls.clear();
		this.drawerBody.replaceChildren();
		this.chatLogEl = undefined;
		this.chatErrorEl = undefined;
		if (!drawer) {
			this.chatPoll.cancel();
			this.drawer.hidden = true;
			this.transcriptHost.hidden = true;
			return;
		}
		this.drawer.hidden = false;
		if (drawer === 'transcript') {
			this.chatPoll.cancel();
			this.drawerTitle.textContent = localize('meeting.transcript', 'Transcript');
			this.drawerBody.hidden = true;
			this.transcriptHost.hidden = false;
			return;
		}
		this.transcriptHost.hidden = true;
		this.drawerBody.hidden = false;
		if (drawer === 'settings' && this.transcriptWidget) {
			this.chatPoll.cancel();
			this.drawerTitle.textContent = roomSettingsTitle();
			this.drawerBody.append(this.transcriptWidget.roomSettings.element);
		} else if (drawer === 'participants') {
			this.chatPoll.cancel();
			this.drawerTitle.textContent = localize('meetings.participants', 'Participants');
			this.renderParticipantsDrawer();
		} else if (drawer === 'chat') {
			this.drawerTitle.textContent = localize('meetings.chat', 'Chat');
			this.renderChatDrawer();
			this.chatPoll.schedule(0);
		}
	}

	private renderParticipantsDrawer(): void {
		const doc = this.doc;
		const state = this.calls?.state;
		const list = h(doc, 'ul', { className: 'ash-meeting-drawer-list', attributes: { role: 'list' } });
		if (state) {
			const selfStatus = !state.microphoneAllowed
				? localize('meetings.call.listenOnly', 'Listen only')
				: state.muted
					? localize('meetings.call.micOff', 'Mic muted')
					: localize('meetings.call.micOn', 'Mic live');
			list.append(h(doc, 'li', { className: 'ash-meeting-drawer-row' },
				h(doc, 'strong', {}, localize('meetings.local.you', 'You')),
				h(doc, 'span', { className: 'ash-meeting-meta' }, selfStatus)));
			state.participants.forEach((person, index) => {
				const name = person.id.startsWith('meeting-')
					? localize('meeting.assistant', 'Meeting assistant · listen only')
					: (person.name?.trim() || localize('call.participant', 'Participant {0}', index + 1));
				const status = person.muted ? localize('meetings.call.micOff', 'Mic muted') : localize('meetings.call.micOn', 'Mic live');
				list.append(h(doc, 'li', { className: 'ash-meeting-drawer-row' },
					h(doc, 'strong', {}, name),
					h(doc, 'span', { className: 'ash-meeting-meta' }, status)));
			});
		}
		const space = this.channels?.space;
		if (state?.channelId && space?.members.length) {
			this.drawerBody.append(h(doc, 'h3', { className: 'ash-meeting-drawer-heading' }, localize('meetings.call.inCallNow', 'In call now')), list);
			const membersList = h(doc, 'ul', { className: 'ash-meeting-drawer-list', attributes: { role: 'list' } });
			const roleLabel = (role: ChannelRole) => role === 'owner'
				? localize('meetings.role.owner', 'Administrator')
				: role === 'editor'
					? localize('meetings.role.editor', 'Editor')
					: localize('meetings.role.viewer', 'Viewer');
			for (const member of space.members) {
				membersList.append(h(doc, 'li', { className: 'ash-meeting-drawer-row' },
					h(doc, 'strong', {}, member.name),
					h(doc, 'span', { className: 'ash-meeting-meta' }, roleLabel(member.role))));
			}
			this.drawerBody.append(h(doc, 'h3', { className: 'ash-meeting-drawer-heading' }, localize('meetings.call.spaceMembers', 'Space members')), membersList);
		} else {
			this.drawerBody.append(list);
		}
		const inviteBtn = this.drawerControls.add(new Button(this.drawerBody, {
			...defaultButtonStyles,
			presentation: 'secondary',
			icon: Lxicon.share,
			label: localize('meetings.invite', 'Invite'),
		}));
		this.drawerControls.add(inviteBtn.onDidClick(() => this.safeRun(() =>
			state?.canManage && !state.channelId
				? this.roomActions.copyActiveRoomInvite()
				: this.roomActions.promptInviteFromMeeting(),
		)));
	}

	private renderChatDrawer(): void {
		const doc = this.doc;
		const space = this.channels?.space;
		const channelId = this.calls?.state?.channelId;
		if (!space || !channelId) return;
		if (this.chatLoadedChannelId !== channelId) {
			this.chatLoadedChannelId = channelId;
			this.chatMessages = [];
			this.chatError = '';
		}
		this.chatErrorEl = h(doc, 'p', { className: 'ash-meeting-error', attributes: { role: 'alert' }, properties: { hidden: true } });
		this.chatLogEl = h(doc, 'div', { className: 'ash-meeting-chat-log', attributes: { role: 'log', 'aria-live': 'polite' } });
		this.drawerBody.append(this.chatErrorEl, this.chatLogEl);
		this.renderChatMessages(true);

		const role = this.meetings.spaceRole;
		if (role === 'viewer') {
			this.drawerBody.append(h(doc, 'p', { className: 'ash-meeting-meta' }, localize('meetings.chat.readOnly', 'Read-only chat')));
			return;
		}
		const composer = h(doc, 'div', { className: 'ash-meeting-transcript-composer' });
		const input = this.drawerControls.add(new InputBox(composer, {
			presentation: 'form',
			flexibleHeight: true,
			multiline: { sizing: 'auto' },
			placeholder: localize('meetings.chat.placeholder', 'Send a message…'),
			ariaLabel: localize('meetings.chat.input', 'Message'),
		}));
		input.value = this.chatDraft;
		const send = () => {
			const text = input.value.trim();
			if (!text || !this.channels?.space || !this.calls?.state?.channelId) return;
			this.chatDraft = '';
			input.value = '';
			sendBtn.enabled = false;
			void this.channels.messages({
				serverUrl: this.channels.space.serverUrl,
				spaceId: this.channels.space.id,
				channelId: this.calls.state.channelId,
				memberId: this.channels.space.memberId,
			}, { type: 'send', requestId: generateUuid(), text, bot: null }).then(() => {
				if (!this.isDisposed && this.activeDrawer === 'chat') void this.syncChat();
			}, error => {
				if (!this.isDisposed && !isCancellationError(error)) {
					this.chatError = toErrorMessage(error);
					this.renderChatMessages(false);
				}
			});
		};
		this.drawerControls.add(addDisposableListener(input.inputElement, 'input', () => {
			this.chatDraft = input.value;
			sendBtn.enabled = !!input.value.trim();
		}));
		this.drawerControls.add(addDisposableListener(input.inputElement, 'keydown', event => {
			if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
				event.preventDefault();
				send();
			}
		}));
		const sendBtn = this.drawerControls.add(new Button(composer, {
			...defaultButtonStyles,
			presentation: 'primary',
			label: localize('meetings.chat.send', 'Send'),
		}));
		sendBtn.enabled = !!this.chatDraft.trim();
		this.drawerControls.add(sendBtn.onDidClick(send));
		this.drawerBody.append(composer);
	}

	private renderChatMessages(forceScroll: boolean): void {
		const doc = this.doc;
		const space = this.channels?.space;
		const log = this.chatLogEl;
		const errorEl = this.chatErrorEl;
		if (!log || !errorEl || !space) return;
		const nearBottom = forceScroll || log.scrollHeight - log.scrollTop - log.clientHeight < 48;
		const prevTop = log.scrollTop;
		if (this.chatError) {
			errorEl.textContent = this.chatError;
			errorEl.hidden = false;
		} else {
			errorEl.textContent = '';
			errorEl.hidden = true;
		}
		log.replaceChildren();
		if (!this.chatMessages.length) {
			log.append(h(doc, 'p', { className: 'ash-meeting-meta' }, localize('meetings.chat.empty', 'No messages yet.')));
		} else {
			for (const msg of this.chatMessages) {
				const own = !msg.bot && msg.memberId === space.memberId;
				const time = new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
				log.append(h(doc, 'article', { className: own ? 'ash-meeting-chat-message own' : 'ash-meeting-chat-message' },
					h(doc, 'div', { className: 'ash-meeting-chat-meta' },
						h(doc, 'strong', {}, msg.author),
						h(doc, 'time', {}, time)),
					h(doc, 'p', {}, msg.text)));
			}
		}
		log.scrollTop = nearBottom ? log.scrollHeight : prevTop;
	}

	private async syncChat(): Promise<void> {
		const space = this.channels?.space;
		const channelId = this.calls?.state?.channelId;
		if (!this.channels || !space || !channelId || this.activeDrawer !== 'chat' || this.chatReading) return;
		this.chatReading = true;
		try {
			const page = await this.channels.messages(
				{ serverUrl: space.serverUrl, spaceId: space.id, channelId, memberId: space.memberId },
				this.chatMessages.length
					? { type: 'after', sequence: this.chatMessages[this.chatMessages.length - 1].sequence }
					: { type: 'latest' },
			);
			if (this.isDisposed || this.activeDrawer !== 'chat') return;
			this.chatError = '';
			if (page.messages.length) {
				const seen = new Set(this.chatMessages.map(m => m.sequence));
				const added = page.messages.filter(m => !seen.has(m.sequence));
				if (added.length) {
					this.chatMessages = [...this.chatMessages, ...added];
					this.renderChatMessages(false);
					return;
				}
			}
			this.renderChatMessages(false);
		} catch (error) {
			if (!this.isDisposed && !isCancellationError(error) && this.activeDrawer === 'chat') {
				this.chatError = toErrorMessage(error);
				this.renderChatMessages(false);
			}
		} finally {
			this.chatReading = false;
			if (!this.isDisposed && this.activeDrawer === 'chat') {
				this.chatPoll.schedule();
			}
		}
	}

	private renderToolbar(state: NonNullable<ICallService['state']> | undefined, active: boolean): void {
		if (!active || !state || !this.calls) {
			this.floatingToolbar.setHidden(true);
			this.lastToolbarKey = '';
			return;
		}
		this.floatingToolbar.setHidden(false);
		const hasChannel = !!state.channelId && !!this.channels?.space;
		const hasTranscript = !!state.channelId && !!this.calls.meeting;
		const key = JSON.stringify([
			state.connection,
			state.muted,
			state.deafened,
			state.microphoneAllowed,
			state.screenSharing,
			state.screenAllowed,
			state.canManage,
			state.channelId,
			this.activeDrawer,
			this.meetings.canManageSpace,
			hasChannel,
			hasTranscript,
			this.busy,
		]);
		if (key === this.lastToolbarKey) return;
		this.lastToolbarKey = key;

		const connected = state.connection === 'connected';
		const primary: IAction[] = [];
		if (state.microphoneAllowed) {
			primary.push(createMeetingAction(
				'mute',
				state.muted ? localize('meetings.unmute', 'Unmute') : localize('meetings.mute', 'Mute'),
				Lxicon.mic,
				() => this.runControl(() => this.calls!.mute(!state.muted)),
				{ checked: state.muted, enabled: connected && !this.busy },
			));
		}
		primary.push(createMeetingAction(
			'share',
			state.screenSharing ? localize('call.stopShare', 'Stop sharing') : localize('meetings.call.share', 'Share'),
			state.screenSharing ? Lxicon.screenNormal : Lxicon.screenFull,
			() => this.runControl(() => state.screenSharing ? this.calls!.stopScreenShare() : this.promptShareScreen()),
			{ checked: state.screenSharing, enabled: connected && state.screenAllowed && !this.busy },
		));
		if (hasTranscript) {
			primary.push(createMeetingAction(
				'transcript',
				localize('meeting.transcript', 'Transcript'),
				Lxicon.voiceMode,
				() => this.toggleDrawer('transcript'),
				{ checked: this.activeDrawer === 'transcript' },
			));
		}
		primary.push(
			new Separator(),
			createMeetingAction(
				'participants',
				localize('meetings.participants', 'Participants'),
				Lxicon.collab,
				() => this.toggleDrawer('participants'),
				{ checked: this.activeDrawer === 'participants' },
			),
		);
		if (hasChannel) {
			primary.push(createMeetingAction(
				'chat',
				localize('meetings.chat', 'Chat'),
				Lxicon.chat,
				() => this.toggleDrawer('chat'),
				{ checked: this.activeDrawer === 'chat' },
			));
		}
		primary.push(createMeetingAction(
			'invite',
			localize('meetings.invite', 'Invite'),
			Lxicon.share,
			() => this.safeRun(() => state.canManage && !state.channelId
				? this.roomActions.copyActiveRoomInvite()
				: this.roomActions.promptInviteFromMeeting()),
		));

		const secondary: IAction[] = [];
		if (state.canManage && state.channelId && this.transcriptWidget) {
			secondary.push(createMeetingAction(
				'room-settings', roomSettingsTitle(), Lxicon.settings,
				() => this.toggleDrawer('settings'),
				{ enabled: connected && !this.busy },
			));
		}
		if (state.canManage) {
			secondary.push(createMeetingAction(
				'link-document',
				localize({ bundle: 'ash.workbench', key: 'call.document.link' }, 'Link current document'),
				Lxicon.link,
				() => this.runControl(() => this.linkCurrentDocument()),
				{ enabled: connected && !this.busy },
			));
		}
		secondary.push(
			createMeetingAction(
				'deafen',
				state.deafened ? localize('call.resumeListening', 'Resume listening') : localize('call.stopListening', 'Stop listening'),
				undefined,
				() => this.runControl(() => this.calls!.deafen(!state.deafened)),
				{ enabled: !this.busy },
			),
			createMeetingAction(
				'device',
				localize('call.device', 'Use microphone on this device'),
				Lxicon.mic,
				() => this.runControl(() => this.calls!.selectDevice()),
				{ enabled: !this.busy },
			),
		);
		if (this.meetings.canManageSpace) {
			secondary.push(createMeetingAction(
				'space',
				localize('meetings.menu.manageSpace', 'Team Space…'),
				Lxicon.collab,
				() => this.safeRun(() => this.roomActions.promptSpaceMenu()),
			));
		}
		if (state.canManage) {
			secondary.push(createMeetingAction(
				'end-all',
				localize('call.end', 'End for everyone'),
				Lxicon.stop,
				() => this.runControl(() => this.calls!.end()),
				{ enabled: !this.busy },
			));
		}

		const trailing: IAction[] = [
			createMeetingAction(
				'leave',
				localize('meetings.leave', 'Leave'),
				Lxicon.close,
				() => this.runControl(() => this.calls!.leave()),
				{ enabled: !this.busy },
			),
		];

		this.floatingToolbar.setActions(primary, secondary, trailing);
	}

	getAccessibleContent(): string {
		return [
			this.barStatus.textContent,
			this.stageNotice.hidden ? '' : this.stageNotice.textContent,
			this.participantGrid.textContent,
			this.drawer.hidden ? '' : this.drawer.innerText,
		].filter(Boolean).join('\n');
	}

	override dispose(): void {
		this.chatPoll.cancel();
		this.contentHost.remove();
		super.dispose();
	}
}
