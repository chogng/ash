import { observeResize } from '../../../../../../base/browser/observer.js';
import { getWindow, h } from '../../../../../../base/browser/dom.js';
import { AnimationFrameScheduler } from '../../../../../../base/browser/scheduler.js';
import { DisposableStore, type IDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { autorun, type IObservable } from '../../../../../../base/common/observable.js';
import { EditorOption } from '../../../../../../editor/common/config/editorOptions.js';
import type { ChatInputRowLayout, IChatInputEditor } from './chatInputEditorRegistry.js';
import './chatInputLayout.css';

export type ChatInputRowPreference = 'inline' | 'tall' | 'auto';

// Send or Stop takes Voice's usual place. Ignore the displaced button only for
// the placeholder, so typing the first character doesn't change the resting layout.
function displacedVoiceWidth(actions: HTMLElement): number {
	const voice = actions.querySelector<HTMLElement>('.ash-chat-input-voice:not(:last-child)');
	if (!voice?.offsetWidth || !voice.parentElement) return 0;
	return voice.offsetWidth + (parseFloat(getWindow(voice).getComputedStyle(voice.parentElement).columnGap) || 0);
}

/** Keeps short drafts and composer actions on the same line when they fit. */
export function installChatInputLayout(container: HTMLElement, input: IChatInputEditor, actions: HTMLElement, attachments: HTMLElement, preferredRows?: IObservable<ChatInputRowPreference>): IDisposable {
	const store = new DisposableStore();
	container.classList.add('ash-chat-input-adaptive');
	actions.classList.add('ash-chat-input-inline-toolbar');
	attachments.classList.add('ash-chat-input-inline-toolbar', 'ash-chat-input-attachment-toolbar');

	const fitsOnSingleLine = input.fitsOnSingleLine?.bind(input);
	if (!fitsOnSingleLine) return store;
	const apply = (rows: ChatInputRowLayout, rightPadding: number) => {
		const expanded = rows !== 'inline';
		const changed = expanded !== container.classList.contains('expanded');
		container.classList.toggle('expanded', expanded);
		const editorChanged = input.setRowLayout?.(rows, rightPadding);
		if (changed || editorChanged) input.layout();
	};
	// Reserve the initial rows before a replacement draft is attached and measurable.
	if (preferredRows?.get() === 'tall') apply('tall', 0);
	// Keep measuring the untruncated hint while the editor hides it behind a draft.
	const editor = input.codeEditor;
	const probe = preferredRows && editor ? h(container.ownerDocument, 'span', {
		className: 'ash-chat-input-placeholder-probe',
		attributes: { 'aria-hidden': 'true' },
	}) : undefined;
	if (probe && editor) {
		editor.applyFontInfo(probe);
		probe.dataset.placeholder = editor.getOption(EditorOption.placeholder) ?? '';
		container.append(probe);
		store.add(toDisposable(() => probe.remove()));
	}
	// Measure after the composer and its toolbars update, before the frame is painted.
	const layout = store.add(new AnimationFrameScheduler(getWindow(container), () => {
		if (container.clientWidth === 0) return;
		const style = getWindow(container).getComputedStyle(container);
		const rightPadding = parseFloat(style.paddingRight);
		const rows = preferredRows?.get() ?? 'inline';
		if (rows === 'tall') return apply(rows, rightPadding);
		// Measure the space next to the controls even while they sit on the next row.
		const compactWidth = container.clientWidth - parseFloat(style.paddingLeft) - rightPadding
			- actions.offsetWidth - attachments.offsetWidth - 2 * parseFloat(style.columnGap);
		if (rows === 'auto' && probe) {
			const missingWidth = probe.offsetWidth - compactWidth;
			if (missingWidth > 0 && missingWidth > displacedVoiceWidth(actions)) return apply('stacked', rightPadding);
		}
		apply(fitsOnSingleLine(compactWidth) ? 'inline' : 'tall', rightPadding);
	}));
	const schedule = (): void => layout.schedule();
	if (preferredRows) {
		store.add(autorun(reader => {
			preferredRows.read(reader);
			schedule();
		}));
	}
	store.add(input.onDidChange(schedule));
	if (editor) {
		store.add(editor.onDidChangeConfiguration(event => {
			if (event.hasChanged(EditorOption.fontInfo)) {
				if (probe) editor.applyFontInfo(probe);
				schedule();
			}
			if (probe && event.hasChanged(EditorOption.placeholder)) probe.dataset.placeholder = editor.getOption(EditorOption.placeholder) ?? '';
		}));
		store.add(editor.onDidChangeModelDecorations(schedule));
	}
	store.add(observeResize([container, actions, attachments, ...(probe ? [probe] : [])], schedule));
	schedule();
	return store;
}
