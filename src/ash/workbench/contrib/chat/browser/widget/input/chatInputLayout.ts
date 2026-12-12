import { getWindow } from '../../../../../../base/browser/dom.js';
import { RunOnceScheduler } from '../../../../../../base/common/async.js';
import { DisposableStore, toDisposable, type IDisposable } from '../../../../../../base/common/lifecycle.js';
import { autorun, type IObservable } from '../../../../../../base/common/observable.js';
import { EditorOption } from '../../../../../../editor/common/config/editorOptions.js';
import type { IChatInputEditor } from './chatInputEditorRegistry.js';
import './chatInputLayout.css';

/** Keeps short drafts and composer actions on the same line when they fit. */
export function installChatInputLayout(container: HTMLElement, input: IChatInputEditor, actions: HTMLElement, attachments: HTMLElement, alwaysExpanded?: IObservable<boolean>): IDisposable {
	const store = new DisposableStore();
	container.classList.add('ash-chat-input-adaptive');
	actions.classList.add('ash-chat-input-inline-toolbar');
	attachments.classList.add('ash-chat-input-inline-toolbar', 'ash-chat-input-attachment-toolbar');

	const fitsOnSingleLine = input.fitsOnSingleLine?.bind(input);
	if (!fitsOnSingleLine) return store;
	// The stacked setting is known before measurement. Apply it before the first
	// frame so mounting a replacement draft does not briefly show one input row.
	if (alwaysExpanded?.get()) {
		container.classList.add('expanded');
		input.setCompactLayout?.(false, 0);
		input.layout();
	}
	const layout = store.add(new RunOnceScheduler(() => {
		if (container.clientWidth === 0) return;
		const style = getWindow(container).getComputedStyle(container);
		// Measure the space next to the controls even while they sit on the next row.
		const gap = parseFloat(style.rowGap);
		const rightPadding = parseFloat(style.paddingRight);
		const compactWidth = container.clientWidth - parseFloat(style.paddingLeft) - rightPadding
			- actions.offsetWidth - gap - attachments.offsetWidth - gap;
		const expanded = alwaysExpanded?.get() === true || !fitsOnSingleLine(compactWidth);
		const changed = expanded !== container.classList.contains('expanded');
		container.classList.toggle('expanded', expanded);
		const editorChanged = input.setCompactLayout?.(!expanded, rightPadding);
		if (changed || editorChanged) input.layout();
	}, 0));
	const schedule = (): void => layout.schedule();
	if (alwaysExpanded) {
		store.add(autorun(reader => {
			alwaysExpanded.read(reader);
			schedule();
		}));
	}
	store.add(input.onDidChange(schedule));
	if (input.codeEditor) {
		store.add(input.codeEditor.onDidChangeConfiguration(event => {
			if (event.hasChanged(EditorOption.fontInfo)) schedule();
		}));
		store.add(input.codeEditor.onDidChangeModelDecorations(schedule));
	}
	const observer = new ResizeObserver(schedule);
	store.add(toDisposable(() => observer.disconnect()));
	observer.observe(container);
	observer.observe(actions);
	observer.observe(attachments);
	schedule();
	return store;
}
