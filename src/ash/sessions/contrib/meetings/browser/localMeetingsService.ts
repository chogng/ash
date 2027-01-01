import { Emitter } from '../../../../base/common/event.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { canceled, isCancellationError } from '../../../../base/common/errors.js';
import { combinedDisposable, Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../base/common/observable.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { ICallService, type MeetingAssignment, type MeetingGap, type MeetingMinutes, type MeetingNote, type MeetingSegment } from '../../../../platform/call/common/callService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { meetingMinutesOptions } from '../../../../workbench/contrib/call/common/meetingMinutes.js';
import { ChatSpeechToTextState, IChatSpeechToTextService } from '../../../../workbench/contrib/chat/browser/speechToText/chatSpeechToTextService.js';
import { parseTranscriptLines, type ILocalMeetingsService, type LocalMeeting } from './meetings.js';

const storageKey = 'sessions.meetings.local.v1';
const maxStoredMeetings = 200;

interface ActiveCapture {
	readonly meetingId: string;
	readonly startedWallMs: number;
	readonly baseElapsedMs: number;
	segmentStartMs: number;
	committedLength: number;
	lastText: string;
}

function isSegment(value: unknown): value is MeetingSegment {
	if (!value || typeof value !== 'object') return false;
	const candidate = value as Record<string, unknown>;
	return typeof candidate.sequence === 'number'
		&& typeof candidate.memberId === 'string'
		&& typeof candidate.speaker === 'string'
		&& typeof candidate.startMs === 'number'
		&& typeof candidate.endMs === 'number'
		&& typeof candidate.text === 'string';
}

function isGap(value: unknown): value is MeetingGap {
	if (!value || typeof value !== 'object') return false;
	const candidate = value as Record<string, unknown>;
	return typeof candidate.startMs === 'number' && typeof candidate.endMs === 'number';
}

function isValidLocalMeeting(value: unknown): value is LocalMeeting {
	if (!value || typeof value !== 'object') return false;
	const candidate = value as Record<string, unknown>;
	return typeof candidate.id === 'string'
		&& typeof candidate.title === 'string'
		&& typeof candidate.host === 'string'
		&& typeof candidate.createdAt === 'number'
		&& typeof candidate.startedAt === 'number'
		&& typeof candidate.endedAt === 'number'
		&& (candidate.state === 'idle' || candidate.state === 'recording' || candidate.state === 'paused' || candidate.state === 'ended')
		&& Array.isArray(candidate.segments) && candidate.segments.every(isSegment)
		&& Array.isArray(candidate.gaps) && candidate.gaps.every(isGap)
		&& Array.isArray(candidate.claims)
		&& typeof candidate.notes === 'string';
}

function normalizeLoadedMeetings(raw: string | undefined): LocalMeeting[] {
	if (!raw) return [];
	try {
		const parsed = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return parsed.filter(isValidLocalMeeting).map(meeting => {
			if (meeting.state === 'recording') {
				// A previous window reload cannot still hold a live microphone stream.
				return { ...meeting, state: 'paused', openGapStartMs: meeting.openGapStartMs ?? Math.max(0, Date.now() - meeting.startedAt) };
			}
			if (meeting.state === 'paused' && !meeting.segments.length && !meeting.gaps.length && meeting.openGapStartMs === undefined) {
				// Legacy unrecorded meetings defaulted to paused; treat them as idle.
				return { ...meeting, state: 'idle' };
			}
			return meeting;
		});
	} catch {
		return [];
	}
}

export class LocalMeetingsService extends Disposable implements ILocalMeetingsService {
	declare readonly _serviceBrand: undefined;
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly ended = this._register(new Emitter<LocalMeeting>());
	readonly onDidEndMeeting = this.ended.event;
	readonly meetings = observableValue<readonly LocalMeeting[]>(this, []);
	readonly activeRecordingId = observableValue<string | undefined>(this, undefined);
	readonly liveTranscript = observableValue<string>(this, '');
	readonly recordingError = observableValue<string | undefined>(this, undefined);

	private readonly speech: IChatSpeechToTextService | undefined;
	private readonly calls: ICallService | undefined;
	private readonly speechListeners = this._register(new MutableDisposable());
	private capture: ActiveCapture | undefined;
	private saving = false;

	constructor(
		@IStorageService private readonly storage: IStorageService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		this.speech = instantiation.invokeFunction(accessor => accessor.getOptional(IChatSpeechToTextService));
		this.calls = instantiation.invokeFunction(accessor => accessor.getOptional(ICallService));
		this.meetings.set(normalizeLoadedMeetings(storage.get(storageKey, StorageScope.PROFILE)), undefined);
		this._register(storage.onDidChangeValue(event => {
			if (this.saving || event.scope !== StorageScope.PROFILE || event.key !== storageKey) return;
			const next = normalizeLoadedMeetings(storage.get(storageKey, StorageScope.PROFILE));
			const activeId = this.capture?.meetingId;
			this.meetings.set(activeId ? next.map(m => m.id === activeId ? { ...m, state: 'recording' } : m) : next, undefined);
			this.changed.fire();
		}));
	}

	get canRecordAudio(): boolean {
		return !!this.speech?.isConfigured;
	}

	get canSummarize(): boolean {
		return !!this.calls?.summarizeLocalMeeting
			&& this.calls.canStart !== false
			&& !this.configuration.getValue<boolean>(ChatAIDisabledSettingId);
	}

	get(id: string): LocalMeeting | undefined {
		return this.meetings.get().find(meeting => meeting.id === id);
	}

	private persist(next: readonly LocalMeeting[]): void {
		const bounded = next.slice(0, maxStoredMeetings);
		this.meetings.set(bounded, undefined);
		this.saving = true;
		try {
			this.storage.store(storageKey, JSON.stringify(bounded), StorageScope.PROFILE, StorageTarget.MACHINE);
		} finally {
			this.saving = false;
		}
		this.changed.fire();
	}

	private update(id: string, transform: (meeting: LocalMeeting) => LocalMeeting): LocalMeeting | undefined {
		const current = this.meetings.get();
		const index = current.findIndex(meeting => meeting.id === id);
		if (index < 0) return undefined;
		const updated = transform(current[index]);
		const next = [...current];
		next[index] = updated;
		this.persist(next);
		return updated;
	}

	private defaultTitle(now: number): string {
		const time = new Date(now).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
		return localize('meetings.local.defaultTitle', 'Meeting · {0}', time);
	}

	create(title?: string): LocalMeeting {
		const now = Date.now();
		const cleanTitle = title?.trim().slice(0, 120) || this.defaultTitle(now);
		const meeting: LocalMeeting = {
			id: generateUuid(),
			title: cleanTitle,
			host: localize('meetings.local.you', 'You'),
			createdAt: now,
			startedAt: now,
			endedAt: 0,
			state: 'idle',
			segments: [],
			gaps: [],
			claims: [],
			notes: '',
		};
		this.persist([meeting, ...this.meetings.get()]);
		return meeting;
	}

	rename(id: string, title: string): void {
		const clean = title.trim().slice(0, 120);
		if (!clean) return;
		this.update(id, meeting => ({ ...meeting, title: clean }));
	}

	async delete(id: string): Promise<void> {
		if (this.capture?.meetingId === id) {
			await this.cancelActiveCapture();
		}
		const current = this.meetings.get();
		if (!current.some(meeting => meeting.id === id)) return;
		this.persist(current.filter(meeting => meeting.id !== id));
	}

	updateNotes(id: string, notes: string): void {
		this.update(id, meeting => meeting.notes === notes ? meeting : { ...meeting, notes });
	}

	addSegments(id: string, rawText: string, speaker?: string): readonly MeetingSegment[] {
		const meeting = this.get(id);
		if (!meeting) return [];
		const defaultSpeaker = speaker?.trim() || meeting.host;
		const parsed = parseTranscriptLines(rawText, defaultSpeaker);
		if (!parsed.length) return [];
		const added: MeetingSegment[] = [];
		this.update(id, current => {
			let sequence = current.segments.at(-1)?.sequence ?? 0;
			let startMs = this.currentElapsedMs(current);
			const nextSegments = [...current.segments];
			for (const entry of parsed) {
				sequence += 1;
				const endMs = startMs + Math.max(1000, Math.min(15000, entry.text.length * 60));
				const segment: MeetingSegment = {
					sequence,
					memberId: 'local',
					speaker: entry.speaker,
					startMs,
					endMs,
					text: entry.text,
				};
				nextSegments.push(segment);
				added.push(segment);
				startMs = endMs + 250;
			}
			return { ...current, segments: nextSegments };
		});
		return added;
	}

	private currentElapsedMs(meeting: LocalMeeting): number {
		if (this.capture?.meetingId === meeting.id) {
			return this.capture.baseElapsedMs + Math.max(0, Date.now() - this.capture.startedWallMs);
		}
		const lastEnd = meeting.segments.at(-1)?.endMs ?? 0;
		const wallElapsed = Math.max(0, Date.now() - meeting.startedAt);
		return meeting.state === 'ended' ? Math.max(lastEnd, Math.max(0, meeting.endedAt - meeting.startedAt)) : Math.max(lastEnd, wallElapsed);
	}

	async startRecording(id: string, targetWindow: Window & typeof globalThis): Promise<void> {
		const meeting = this.get(id);
		if (!meeting) return;
		this.recordingError.set(undefined, undefined);
		if (this.capture && this.capture.meetingId !== id) {
			await this.pauseRecording(this.capture.meetingId);
		}
		if (this.capture?.meetingId === id) return;
		if (!this.speech) {
			this.recordingError.set(localize('meetings.local.speechUnavailable', 'Microphone transcription is unavailable in this window. You can still type or paste notes and transcript lines.'), undefined);
			return;
		}
		if (!this.speech.isConfigured) {
			this.recordingError.set(localize('meetings.local.modelRequired', 'Microphone recording requires a transcription model in Settings → Voice. Transcript lines can still be added manually.'), undefined);
			return;
		}
		const now = Date.now();
		const firstRecording = meeting.state === 'idle' && !meeting.segments.length && !meeting.gaps.length && meeting.openGapStartMs === undefined;
		const baseElapsedMs = firstRecording
			? 0
			: Math.max(meeting.segments.at(-1)?.endMs ?? 0, meeting.openGapStartMs ?? 0, Math.max(0, now - meeting.startedAt));
		this.update(id, current => {
			const gaps = current.openGapStartMs !== undefined && baseElapsedMs > current.openGapStartMs
				? [...current.gaps, { startMs: current.openGapStartMs, endMs: baseElapsedMs }]
				: current.gaps;
			return {
				...current,
				startedAt: firstRecording ? now : current.startedAt,
				state: 'recording',
				endedAt: 0,
				openGapStartMs: undefined,
				gaps,
			};
		});
		const capture: ActiveCapture = {
			meetingId: id,
			startedWallMs: now,
			baseElapsedMs,
			segmentStartMs: baseElapsedMs,
			committedLength: 0,
			lastText: '',
		};
		this.capture = capture;
		this.activeRecordingId.set(id, undefined);
		this.liveTranscript.set('', undefined);
		this.attachSpeechListeners(capture);
		try {
			await this.speech.start(targetWindow, 'meeting');
		} catch (error) {
			if (this.capture === capture) {
				const nextState = firstRecording && !this.get(id)?.segments.length ? 'idle' : 'paused';
				this.finishCapture(capture, nextState);
				if (!isCancellationError(error)) {
					this.recordingError.set(toErrorMessage(error), undefined);
				}
			}
		}
	}

	async resumeRecording(id: string, targetWindow: Window & typeof globalThis): Promise<void> {
		await this.startRecording(id, targetWindow);
	}

	async pauseRecording(id: string): Promise<void> {
		const meeting = this.get(id);
		if (!meeting) return;
		if (this.capture?.meetingId === id) {
			await this.stopCaptureAndFlush(this.capture, 'paused');
			return;
		}
		if (meeting.state === 'recording') {
			const elapsed = this.currentElapsedMs(meeting);
			this.update(id, current => ({ ...current, state: 'paused', openGapStartMs: current.openGapStartMs ?? elapsed }));
		}
	}

	async stopRecording(id: string): Promise<void> {
		const meeting = this.get(id);
		if (!meeting || meeting.state === 'ended') return;
		if (this.capture?.meetingId === id) {
			await this.stopCaptureAndFlush(this.capture, 'ended');
			return;
		}
		const now = Date.now();
		const ended = this.update(id, current => {
			const elapsed = Math.max(current.segments.at(-1)?.endMs ?? 0, Math.max(0, now - current.startedAt));
			const gaps = current.openGapStartMs !== undefined && elapsed > current.openGapStartMs
				? [...current.gaps, { startMs: current.openGapStartMs, endMs: elapsed }]
				: current.gaps;
			return { ...current, state: 'ended', endedAt: current.endedAt || now, openGapStartMs: undefined, gaps };
		});
		if (ended) this.ended.fire(ended);
	}

	private attachSpeechListeners(capture: ActiveCapture): void {
		const speech = this.speech;
		if (!speech) return;
		this.speechListeners.value = combinedDisposable(
			speech.onDidUpdateTranscript(event => {
				if (this.capture !== capture || this.isDisposed) return;
				this.consumeTranscriptUpdate(capture, event.text, event.finalizedText);
			}),
			speech.onDidChangeState(state => {
				if (this.capture !== capture || this.isDisposed) return;
				if (state === ChatSpeechToTextState.Idle && !speech.isBusy) {
					this.flushRemainder(capture, capture.lastText);
					this.finishCapture(capture, 'paused');
				}
			}),
		);
	}

	private consumeTranscriptUpdate(capture: ActiveCapture, fullText: string, finalizedText: string): void {
		capture.lastText = fullText;
		if (finalizedText.length > capture.committedLength) {
			const delta = finalizedText.slice(capture.committedLength).trim();
			capture.committedLength = finalizedText.length;
			if (delta) {
				this.appendCapturedUtterance(capture, delta);
			}
		}
		const live = fullText.startsWith(finalizedText)
			? fullText.slice(finalizedText.length).trim()
			: fullText.slice(Math.min(capture.committedLength, fullText.length)).trim();
		this.liveTranscript.set(live, undefined);
	}

	private flushRemainder(capture: ActiveCapture, text: string | undefined): void {
		const source = text ?? capture.lastText;
		if (!source || source.length <= capture.committedLength) return;
		const delta = source.slice(capture.committedLength).trim();
		capture.committedLength = source.length;
		if (delta) {
			this.appendCapturedUtterance(capture, delta);
		}
	}

	private appendCapturedUtterance(capture: ActiveCapture, text: string): void {
		const endMs = capture.baseElapsedMs + Math.max(0, Date.now() - capture.startedWallMs);
		const startMs = Math.min(capture.segmentStartMs, endMs);
		capture.segmentStartMs = endMs;
		this.update(capture.meetingId, current => {
			const sequence = (current.segments.at(-1)?.sequence ?? 0) + 1;
			const segment: MeetingSegment = {
				sequence,
				memberId: 'local',
				speaker: current.host,
				startMs,
				endMs: Math.max(endMs, startMs + 500),
				text,
			};
			return { ...current, segments: [...current.segments, segment] };
		});
	}

	private async stopCaptureAndFlush(capture: ActiveCapture, nextState: 'paused' | 'ended'): Promise<void> {
		const speech = this.speech;
		this.speechListeners.clear();
		let finalText: string | undefined;
		try {
			if (speech?.isBusy && speech.currentSurface === 'meeting') {
				finalText = await speech.stopAndTranscribe({ preserveLiveTranscript: true });
			}
		} catch (error) {
			if (!isCancellationError(error)) {
				this.recordingError.set(toErrorMessage(error), undefined);
			}
		}
		if (this.capture === capture) {
			this.flushRemainder(capture, finalText);
			this.finishCapture(capture, nextState);
		}
	}

	private async cancelActiveCapture(): Promise<void> {
		const capture = this.capture;
		if (!capture) return;
		this.speechListeners.clear();
		this.capture = undefined;
		this.activeRecordingId.set(undefined, undefined);
		this.liveTranscript.set('', undefined);
		if (this.speech?.isBusy && this.speech.currentSurface === 'meeting') {
			await this.speech.cancel().catch(() => undefined);
		}
	}

	private finishCapture(capture: ActiveCapture, nextState: 'idle' | 'paused' | 'ended'): void {
		this.speechListeners.clear();
		if (this.capture === capture) {
			this.capture = undefined;
			this.activeRecordingId.set(undefined, undefined);
			this.liveTranscript.set('', undefined);
		}
		const now = Date.now();
		const elapsed = capture.baseElapsedMs + Math.max(0, now - capture.startedWallMs);
		const meeting = this.update(capture.meetingId, current => {
			if (nextState === 'ended') {
				return { ...current, state: 'ended', endedAt: now, openGapStartMs: undefined };
			}
			if (nextState === 'idle') {
				return { ...current, state: 'idle', openGapStartMs: undefined };
			}
			return { ...current, state: 'paused', openGapStartMs: elapsed };
		});
		if (meeting?.state === 'ended') this.ended.fire(meeting);
	}

	async generateMinutes(id: string, fromSequence: number, throughSequence: number, signal: AbortSignal): Promise<MeetingMinutes> {
		const meeting = this.get(id);
		if (!meeting) throw new Error(localize('meetings.local.notFound', 'This meeting is no longer available.'));
		if (!this.canSummarize || !this.calls?.summarizeLocalMeeting) {
			throw new Error(localize('meetings.local.aiUnavailable', 'AI minutes require a configured model and an active Ash backend.'));
		}
		const selected = meeting.segments.filter(segment => segment.sequence >= fromSequence && segment.sequence <= throughSequence);
		if (!selected.length) {
			throw new Error(localize('meetings.local.emptyRange', 'Select at least one transcript statement before generating minutes.'));
		}
		const minutes = await this.calls.summarizeLocalMeeting({
			expectedVersion: meeting.minutes?.version ?? 0,
			options: meetingMinutesOptions(this.configuration),
			segments: selected,
		}, signal);
		signal.throwIfAborted();
		const latest = this.get(id);
		if (!latest || latest.minutes?.version !== meeting.minutes?.version) throw canceled();
		this.update(id, current => ({ ...current, minutes }));
		return minutes;
	}

	async ask(id: string, question: string, fromSequence: number, throughSequence: number, signal: AbortSignal): Promise<readonly MeetingNote[]> {
		const meeting = this.get(id);
		if (!meeting) throw new Error(localize('meetings.local.notFound', 'This meeting is no longer available.'));
		if (!this.calls?.askLocalMeeting || this.configuration.getValue<boolean>(ChatAIDisabledSettingId)) {
			throw new Error(localize('meetings.local.aiUnavailable', 'AI minutes require a configured model and an active Ash backend.'));
		}
		const selected = meeting.segments.filter(segment => segment.sequence >= fromSequence && segment.sequence <= throughSequence);
		if (!selected.length) return [];
		return this.calls.askLocalMeeting({ question: question.trim(), segments: selected }, signal);
	}

	claimAction(id: string, version: number, itemIndex: number, claimId: string): readonly MeetingAssignment[] {
		const updated = this.update(id, current => {
			if (current.claims.some(c => c.version === version && c.itemIndex === itemIndex)) return current;
			return {
				...current,
				claims: [...current.claims, { version, itemIndex, claimId, memberId: 'local', started: false }],
			};
		});
		return updated?.claims ?? [];
	}

	releaseAction(id: string, version: number, itemIndex: number): readonly MeetingAssignment[] {
		const updated = this.update(id, current => ({
			...current,
			claims: current.claims.filter(c => !(c.version === version && c.itemIndex === itemIndex && !c.started)),
		}));
		return updated?.claims ?? [];
	}

	markActionStarted(id: string, version: number, itemIndex: number, claimId: string): readonly MeetingAssignment[] {
		const updated = this.update(id, current => ({
			...current,
			claims: current.claims.map(c => c.version === version && c.itemIndex === itemIndex && c.claimId === claimId
				? { ...c, started: true }
				: c),
		}));
		return updated?.claims ?? [];
	}

	override dispose(): void {
		void this.cancelActiveCapture();
		super.dispose();
	}
}
