import './media/dictationSession.css';
import { Emitter } from '../../../../../base/common/event.js';
import { addDisposableListener } from '../../../../../base/browser/dom.js';
import { DisposableStore, toDisposable, type IDisposable } from '../../../../../base/common/lifecycle.js';
import { canceled } from '../../../../../base/common/errors.js';
import type { ICodeEditor } from '../../../../../editor/browser/editorBrowser.js';
import { EditorOption } from '../../../../../editor/common/config/editorOptions.js';
import type { Range } from '../../../../../editor/common/core/range.js';
import { Selection } from '../../../../../editor/common/core/selection.js';
import { TrackedRangeStickiness } from '../../../../../editor/common/model.js';
import type { ILogService } from '../../../../../platform/log/common/log.js';
import { type ChatDictationSurface, type IChatSpeechToTextService } from './chatSpeechToTextService.js';

interface EditorRecording {
	readonly service: IChatSpeechToTextService;
	readonly editor: ICodeEditor;
	readonly lifetime: DisposableStore;
	readonly surface: ChatDictationSurface;
	readonly wholeDraft: boolean;
	readonly revert: () => void;
	readonly applyTranscript: (text: string, final?: boolean) => void;
	readonly isTranscriptEdited: () => boolean;
	starting: Promise<void>;
	committed: string;
	cancelled: boolean;
	stopping?: Promise<void>;
}

interface AccuracySample { service: IChatSpeechToTextService; text: string; backend: string; surface: ChatDictationSurface; disposal: IDisposable; }
const samples = new WeakMap<ICodeEditor, AccuracySample>();
const editorChanged = new Emitter<void>();
export const onDidChangeDictationEditor = editorChanged.event;
let recording: EditorRecording | undefined;
let releasing = Promise.resolve();
let generation = 0;
let pending: { editor: ICodeEditor; promise: Promise<void>; } | undefined;
let publishedEditor: ICodeEditor | undefined;

function publishEditor(): void {
	const editor = activeDictationEditor();
	if (editor === publishedEditor) return;
	publishedEditor = editor;
	editorChanged.fire();
}

function finishRecording(current: EditorRecording): void {
	if (recording !== current) return;
	recording = undefined;
	current.lifetime.dispose();
	if (!current.cancelled && current.wholeDraft && current.committed) {
		const { editor, service, surface } = current;
		samples.set(editor, { service, text: current.committed, backend: service.currentBackend, surface, disposal: editor.onDidDispose(() => settleSample(editor, false)) });
	}
	publishEditor();
}

export function isDictating(): boolean { return !!recording || !!pending; }
export function activeDictationEditor(): ICodeEditor | undefined { return recording?.editor ?? pending?.editor; }
export function isDictationActiveForEditor(editor: ICodeEditor): boolean { return activeDictationEditor() === editor; }

/** A replacement waits for the old inference resource before binding a different editor. */
export function startDictation(service: IChatSpeechToTextService, editor: ICodeEditor, window: Window & typeof globalThis, logService: ILogService, surface: ChatDictationSurface = 'chat', signal?: AbortSignal): Promise<void> {
	if (signal?.aborted) return Promise.reject(canceled());
	if (pending?.editor === editor) return pending.promise;
	const promise = bindEditor(service, editor, window, logService, surface, signal);
	const request = { editor, promise };
	pending = request;
	publishEditor();
	const settled = (): void => { if (pending === request) { pending = undefined; publishEditor(); } };
	void promise.then(settled, settled);
	return promise;
}

async function bindEditor(service: IChatSpeechToTextService, editor: ICodeEditor, window: Window & typeof globalThis, logService: ILogService, surface: ChatDictationSurface, signal?: AbortSignal): Promise<void> {
	if (recording?.editor === editor) return recording.starting;
	const model = editor.getModel();
	cancelDictation();
	const request = ++generation;
	await releasing;
	if (request !== generation || signal?.aborted) throw canceled();
	if (!model || editor.getModel() !== model) throw canceled();
	if (editor.getOption(EditorOption.readOnly)) return;
	settleSample(editor, false);
	const lifetime = new DisposableStore();
	const edits = new Map<string, { readonly original: string; readonly dictated: string; }>();
	const revert = (): void => {
		if (editor.getModel() !== model || editor.getOption(EditorOption.readOnly)) return;
		// Restore only ranges still owned by this recording. Manual edits and undo
		// can change a range before cancellation, and must survive it.
		for (const [id, { original, dictated }] of [...edits].reverse()) {
			const range = model.getDecorationRange(id);
			if (range && model.getValueInRange(range) === dictated) {
				editor.executeEdits('dictation', [{ range, text: original }]);
			}
		}
	};
	const current: EditorRecording = {
		service, editor, lifetime, surface, wholeDraft: model.getValue().length === 0, revert, applyTranscript,
		isTranscriptEdited: () => !!current.committed && !getUneditedTranscript(),
		starting: Promise.resolve(), committed: '', cancelled: false,
	};
	lifetime.add(toDisposable(() => {
		if (!model.isDisposed()) model.deltaDecorations([...edits.keys()], []);
		edits.clear();
	}));
	recording = current;
	const abort = (): void => { if (recording === current) cancelDictation(); };
	if (signal) lifetime.add(addDisposableListener(signal, 'abort', abort, { once: true }));
	// Formatting can revise the first word. Never replace a gap, an undone
	// phrase, or a range the user edited while waiting for the model.
	function getUneditedTranscript(): { span: Range; separator: string; } | undefined {
		if (!model || editor.getModel() !== model || editor.getOption(EditorOption.readOnly)) return;
		let span: Range | undefined;
		for (const [id, { dictated }] of edits) {
			const range = model.getDecorationRange(id);
			if (!range || model.getValueInRange(range) !== dictated) return;
			if (span && !span.getEndPosition().equals(range.getStartPosition())) return;
			span = span ? span.plusRange(range) : range;
		}
		if (!span) return;
		const raw = model.getValueInRange(span);
		const separator = raw === ' ' + current.committed ? ' ' : '';
		return raw === separator + current.committed ? { span, separator } : undefined;
	}
	function replaceDictatedText(text: string): void {
		const transcript = getUneditedTranscript();
		if (!text || !transcript) return;
		const { span, separator } = transcript;
		editor.pushUndoStop();
		if (editor.executeEdits('dictation', [{ range: span, text: separator + text }])) current.committed = text;
		editor.pushUndoStop();
	}
	function applyTranscript(finalizedText: string, final = false): void {
		if (recording !== current || current.cancelled || finalizedText === current.committed) return;
		if (final && surface === 'chat' && current.committed) {
			replaceDictatedText(finalizedText);
			return;
		}
		if (!finalizedText.startsWith(current.committed)) return;
		const text = finalizedText.slice(current.committed.length);
		current.committed = finalizedText;
		const selection = editor.getSelection();
		if (!text || !selection || editor.getOption(EditorOption.readOnly)) return;
		const model = editor.getModel();
		if (!model) return;
		const before = model.getValue().slice(0, model.getOffsetAt(selection.getStartPosition()));
		const separator = /[A-Za-z0-9]$/u.test(before) && /^[A-Za-z0-9]/u.test(text) ? ' ' : '';
		const original = model.getValueInRange(selection);
		editor.pushUndoStop();
		editor.executeEdits('dictation', [{ range: selection, text: separator + text }], inverse => inverse.map(edit => {
			const [id] = model.deltaDecorations([], [{
				range: edit.range,
				options: {
					description: 'dictation-transcript',
					inlineClassName: current.stopping ? undefined : 'ash-dictation-provisional-text',
					stickiness: TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
				},
			}]);
			edits.set(id, { original, dictated: model.getValueInRange(edit.range) });
			return Selection.fromPositions(edit.range.getEndPosition());
		}));
		editor.pushUndoStop();
		editor.focus();
	}
	lifetime.add(service.onDidUpdateTranscript(event => {
		if (event.completed || service.showTranscriptWhileDictating) applyTranscript(event.finalizedText);
	}));
	lifetime.add(editor.onWillChangeModel(() => cancelDictation()));
	lifetime.add(editor.onDidDispose(() => cancelDictation()));
	// Capture can become idle before its finalization promise settles. Keep the
	// editor bound so another submit waits for the same final transcript or error.
	lifetime.add(service.onDidChangeState(() => { if (!service.isBusy && !current.stopping) finishRecording(current); }));
	const timeout = window.setTimeout(() => { if (recording === current) void stopDictation().catch(error => logService.error(error)); }, 20 * 60 * 1000);
	lifetime.add(toDisposable(() => window.clearTimeout(timeout)));
	current.starting = service.start(window, surface);
	publishEditor();
	try {
		await current.starting;
		if (current.cancelled) throw canceled();
		// Provider acquisition can finish before Started arrives. The service still owns that pending capture.
		if (!service.isBusy && !current.stopping) finishRecording(current);
	} catch (error) { finishRecording(current); throw error; }
}

export async function stopDictation(): Promise<void> {
	const current = recording;
	if (!current && pending) { await pending.promise; return stopDictation(); }
	if (!current) return releasing;
	current.stopping ??= (async () => {
		try {
			await current.starting;
			if (!current.cancelled) {
				const final = await current.service.stopAndTranscribe({ isTranscriptEdited: current.isTranscriptEdited });
				if (final) current.applyTranscript(final, true);
			}
		} finally {
			finishRecording(current);
		}
	})();
	return current.stopping;
}

export async function stopDictationForEditor(editor: ICodeEditor): Promise<void> {
	if (pending?.editor === editor) await pending.promise;
	if (recording?.editor === editor) await stopDictation();
	else await releasing;
}

/** Retire listeners before cancelling so a late result cannot edit a replacement model. */
export function cancelDictation(): void {
	generation++;
	pending = undefined;
	const current = recording;
	if (!current) { publishEditor(); return; }
	current.cancelled = true;
	recording = undefined;
	current.revert();
	current.lifetime.dispose();
	// The service owns late acquisition cleanup. A pending browser permission request must not block the next input.
	releasing = current.service.cancel().catch(() => undefined);
	publishEditor();
}

export function notifyDictationSubmitted(editor: ICodeEditor): void { settleSample(editor, true); }

function settleSample(editor: ICodeEditor, submitted: boolean): void {
	const sample = samples.get(editor);
	if (!sample) return;
	samples.delete(editor);
	sample.disposal.dispose();
	sample.service.logDictationAccuracy({ dictatedText: sample.text, submittedText: editor.getModel()?.getValue() ?? '', backend: sample.backend, surface: sample.surface, submitted });
}
