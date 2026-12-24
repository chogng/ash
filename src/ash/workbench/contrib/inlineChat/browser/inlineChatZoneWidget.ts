import { addDisposableListener } from '../../../../base/browser/dom.js';
import type { ICodeEditor } from '../../../../editor/browser/editorBrowser.js';
import { ZoneWidget } from '../../../../editor/contrib/zoneWidget/browser/zoneWidget.js';
import { localize } from '../../../../nls.js';
import './media/inlineChat.css';

export type InlineAction = 'send' | 'keep' | 'cancel' | 'close' | 'continue' | 'rephrase';

export class InlineChatZoneWidget extends ZoneWidget {
	private input!: HTMLTextAreaElement;
	private output!: HTMLElement;
	private primary!: HTMLButtonElement;
	private retry!: HTMLButtonElement;
	private more!: HTMLButtonElement;
	private action: InlineAction = 'send';

	constructor(editor: ICodeEditor, private readonly run: (action: InlineAction) => void) {
		super(editor, { className: 'ash-inline-chat', showFrame: false, showArrow: false, isAccessible: true, keepEditorSelection: true });
		this.create();
	}

	protected _fillContainer(container: HTMLElement): void {
		const doc = container.ownerDocument;
		const body = doc.createElement('div');
		body.className = 'inline-chat-body';
		this.input = doc.createElement('textarea');
		this.input.placeholder = localize('inlineChat.prompt', 'Describe a change or ask a question');
		this.input.setAttribute('aria-label', this.input.placeholder);
		this.output = doc.createElement('pre');
		this.output.setAttribute('role', 'status');
		this.output.tabIndex = 0;
		this.output.hidden = true;
		const bar = doc.createElement('div');
		bar.className = 'inline-chat-actions';
		const button = (label: string, action: () => void) => {
			const element = doc.createElement('button');
			element.type = 'button';
			element.textContent = label;
			this._register(addDisposableListener(element, 'click', action));
			bar.append(element);
			return element;
		};
		this.primary = button(localize('inlineChat.send', 'Send'), () => this.run(this.action));
		this.retry = button(localize('inlineChat.retry', 'Rephrase'), () => this.run('rephrase'));
		this.retry.hidden = true;
		this.more = button(localize('inlineChat.continue', 'Continue in Chat'), () => this.run('continue'));
		button(localize('inlineChat.close', 'Close'), () => this.run('close'));
		body.append(this.input, this.output, bar);
		container.append(body);
		this._register(addDisposableListener(body, 'keydown', event => {
			event.stopPropagation();
			if (event.isComposing) return;
			if (event.key === 'Escape') {
				event.preventDefault();
				this.run(this.action === 'cancel' ? 'cancel' : 'close');
			} else if (event.key === 'Enter' && !event.shiftKey && (event.target === this.input || (this.action === 'keep' && (event.ctrlKey || event.metaKey)))) {
				event.preventDefault();
				this.run(this.action);
			}
		}));
	}

	get prompt(): string { return this.input.value.trim(); }

	preview(original: string, replacement: string): void {
		this.render('keep', replacement || localize('inlineChat.delete', 'Delete the selected text'));
		const doc = this.output.ownerDocument;
		const proposed = doc.createElement('ins');
		proposed.textContent = this.output.textContent;
		this.output.replaceChildren(proposed);
		if (original) {
			const previous = doc.createElement('del');
			previous.textContent = original;
			this.output.prepend(previous);
		}
	}

	edit(prompt = this.input.value): void {
		this.input.value = prompt;
		this.render('send', '');
	}

	render(action: 'send' | 'keep' | 'cancel', message: string): void {
		this.action = action;
		this.input.hidden = action !== 'send';
		this.output.hidden = !message;
		this.output.textContent = message;
		this.primary.textContent = action === 'keep' ? localize('inlineChat.keep', 'Keep') : action === 'cancel' ? localize('inlineChat.stop', 'Stop') : localize('inlineChat.send', 'Send');
		this.more.disabled = action === 'cancel';
		this.retry.hidden = action !== 'keep';
		this._relayout(message && action !== 'cancel' ? 11 : 6);
		this.focus();
	}

	focus(): void { (this.input.hidden ? this.primary : this.input).focus(); }

	protected _doLayout(): void { }
}
