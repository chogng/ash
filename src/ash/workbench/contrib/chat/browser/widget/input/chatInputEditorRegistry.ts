import { observeResize } from '../../../../../../base/browser/observer.js';
import { addDisposableListener, getWindow, h } from '../../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../../base/browser/keyboardEvent.js';
import { Emitter, type Event } from '../../../../../../base/common/event.js';
import { Disposable, type IDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { RunOnceScheduler } from '../../../../../../base/common/async.js';
import { URI } from '../../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../../base/common/uuid.js';
import type { ITextModel } from '../../../../../../editor/common/model.js';
import type { ICodeEditor } from '../../../../../../editor/browser/editorBrowser.js';
import type { SlashCommandCatalog } from '../../../common/slashCommands.js';
import type { SkillSelectorCatalog } from '../../../common/skillSelectors.js';
import type { ChatContextAttachment } from '../../../../../services/chat/common/chatContextService.js';
import type { IChatImageAnnotationTarget } from '../../attachments/chatAttachmentWidgets.js';

export const CHAT_INPUT_DEFAULT_MAX_HEIGHT = 314;
export const CHAT_INPUT_SUGGEST_GAP = 8;
export const chatInputScheme = 'ash-chat-input';

export function createChatInputUri(): URI {
	return URI.from({ scheme: chatInputScheme, path: `/${generateUuid()}` });
}

/** Construction inputs shared by Chat input editor implementations. */
export interface ChatInputEditorOptions {
	readonly inputUri?: URI;
	readonly container: HTMLElement;
	readonly placeholder: string;
	readonly ariaLabel: string;
	readonly ariaDescribedBy?: string;
	readonly slashCommands?: SlashCommandCatalog;
	readonly skills?: SkillSelectorCatalog;
	readonly submitWithModifier?: boolean;
	/** The owning composer registers backend Skill and context providers. */
	readonly hostCompletions?: boolean;
	readonly imageAnnotationTarget?: () => IChatImageAnnotationTarget | undefined;
	readonly height?: { readonly minimum?: number; readonly maximum?: number; };
	/** Move to the next control with Tab instead of inserting indentation. */
	readonly tabFocusMode?: boolean;
}

export interface ChatInputEditorSelection {
	readonly anchor: number;
	readonly active: number;
}

/** Stacked puts controls below the text. Tall also reserves the editor's expanded minimum. */
export type ChatInputRowLayout = 'inline' | 'stacked' | 'tall';

/** Text editing contract consumed by the Chat composer. */
export interface IChatInputEditor extends IDisposable {
	readonly inputUri?: URI;
	readonly codeEditor?: ICodeEditor;
	readonly element: HTMLElement;
	readonly onDidChange: Event<string>;
	readonly onDidSubmit: Event<void>;
	value: string;
	getSelection(): ChatInputEditorSelection;
	setSelection(selection: ChatInputEditorSelection): void;
	setReadOnly(readOnly: boolean): void;
	/** Overrides the empty editor hint, or restores the configured hint when omitted. */
	setPlaceholder(placeholder?: string): void;
	isAtHistoryBoundary(direction: 'previous' | 'next'): boolean;
	/** Insert recognized text at the current selection using the editor's edit lifecycle. */
	insertText(text: string): void;
	/** Whether the current draft fits on one visual line at the proposed editor width in CSS pixels. */
	fitsOnSingleLine?(width: number): boolean;
	/** Sets the row layout and reports whether the editor needs a new layout. */
	setRowLayout?(layout: ChatInputRowLayout, rightPadding: number): boolean;
	/** Rich inputs expose their own model for reference decorations and undo tracking. */
	getModel?(): ITextModel;
	/** Rich inputs render context actions in the space reserved by reference decorations. */
	renderContextReferences?(references: readonly ChatContextAttachment[], remove: (id: string) => void): void;
	focus(): void;
	layout(): void;
}

/** Product-selected implementation of the Chat text editing surface. */
export interface IChatInputEditorProvider {
	readonly id: string;
	create(options: ChatInputEditorOptions): IChatInputEditor;
}

/** Selects one optional rich Chat editor while retaining a textarea fallback. */
export class ChatInputEditorRegistry {
	private provider: IChatInputEditorProvider | undefined;

	register(provider: IChatInputEditorProvider): IDisposable {
		this.add(provider);
		return toDisposable(() => {
			if (this.provider === provider) this.provider = undefined;
		});
	}

	/** Registers a provider that intentionally lives for the module realm. */
	registerStatic(provider: IChatInputEditorProvider): void {
		this.add(provider);
	}

	create(options: ChatInputEditorOptions): IChatInputEditor {
		return this.provider?.create(options) ?? new TextareaChatInputEditor(options);
	}

	get activeProviderId(): string {
		return this.provider?.id ?? 'textarea';
	}

	private add(provider: IChatInputEditorProvider): void {
		validateProvider(provider);
		if (this.provider) {
			throw new Error(`Chat input editor is already registered: ${this.provider.id}`);
		}
		this.provider = provider;
	}
}

/** Realm-scoped Chat input editor selected by the active product graph. */
export const ChatInputEditors = new ChatInputEditorRegistry();

class TextareaChatInputEditor extends Disposable implements IChatInputEditor {
	readonly inputUri: URI;
	readonly element: HTMLTextAreaElement;
	private readonly _onDidChange = this._register(new Emitter<string>());
	private readonly _onDidSubmit = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;
	readonly onDidSubmit = this._onDidSubmit.event;
	private readonly minimumHeight: number;
	private readonly maximumHeight: number;
	private readonly defaultPlaceholder: string;
	private textMeasurement: CanvasRenderingContext2D | null | undefined;

	constructor(options: ChatInputEditorOptions) {
		super();
		this.inputUri = options.inputUri ?? createChatInputUri();
		this.minimumHeight = options.height?.minimum ?? 40;
		this.maximumHeight = options.height?.maximum ?? CHAT_INPUT_DEFAULT_MAX_HEIGHT;
		this.defaultPlaceholder = options.placeholder;
		this.element = h(options.container.ownerDocument, 'textarea');
		this.element.className = 'ash-chat-textarea-input';
		this.element.rows = 2;
		this.element.style.minHeight = `${this.minimumHeight}px`;
		this.element.style.height = `${this.minimumHeight}px`;
		this.element.placeholder = options.placeholder;
		this.element.setAttribute('aria-label', options.ariaLabel);
		if (options.ariaDescribedBy) this.element.setAttribute('aria-describedby', options.ariaDescribedBy);
		options.container.append(this.element);
		this._register(addDisposableListener(this.element, 'input', () => {
			this.layout();
			this._onDidChange.fire(this.value);
		}));
		this._register(addDisposableListener(this.element, 'keydown', (event) => {
			if (event.key !== 'Enter' || event.shiftKey || this.element.readOnly
				|| (options.submitWithModifier && !event.ctrlKey && !event.metaKey)
				|| new StandardKeyboardEvent(event).isComposing) return;
			event.preventDefault();
			event.stopPropagation();
			this._onDidSubmit.fire();
		}));
		this._register(toDisposable(() => this.element.remove()));
		const layout = this._register(new RunOnceScheduler(() => this.layout(), 0));
		this._register(observeResize(this.element, () => layout.schedule()));
	}

	get value(): string {
		return this.element.value;
	}

	set value(value: string) {
		if (this.element.value === value) return;
		this.element.value = value;
		this.layout();
		this._onDidChange.fire(value);
	}

	getSelection(): ChatInputEditorSelection {
		return this.element.selectionDirection === 'backward'
			? { anchor: this.element.selectionEnd, active: this.element.selectionStart }
			: { anchor: this.element.selectionStart, active: this.element.selectionEnd };
	}

	setSelection(selection: ChatInputEditorSelection): void {
		this.element.setSelectionRange(Math.min(selection.anchor, selection.active), Math.max(selection.anchor, selection.active), selection.anchor > selection.active ? 'backward' : 'forward');
	}

	setReadOnly(readOnly: boolean): void {
		this.element.readOnly = readOnly;
	}

	setPlaceholder(placeholder = this.defaultPlaceholder): void {
		if (this.element.placeholder !== placeholder) this.element.placeholder = placeholder;
	}

	isAtHistoryBoundary(direction: 'previous' | 'next'): boolean {
		if (this.element.selectionStart !== this.element.selectionEnd) return false;
		const offset = this.element.selectionStart;
		// Native textareas do not expose visual caret rows; only their exact endpoints are unambiguous when text wraps.
		return direction === 'previous' ? offset === 0 : offset === this.value.length;
	}

	focus(): void {
		this.element.focus();
	}

	public insertText(text: string): void {
		const before = this.value.slice(0, this.element.selectionStart);
		const separator = /[A-Za-z0-9]$/u.test(before) && /^[A-Za-z0-9]/u.test(text) ? ' ' : '';
		this.element.setRangeText(separator + text, this.element.selectionStart, this.element.selectionEnd, 'end');
		this.layout();
		this._onDidChange.fire(this.value);
	}

	fitsOnSingleLine(width: number): boolean {
		const text = this.value;
		if (!text) return true;
		if (text.includes('\n')) return false;
		if (this.textMeasurement === undefined) {
			this.textMeasurement = h(this.element.ownerDocument, 'canvas').getContext('2d');
		}
		const context = this.textMeasurement;
		if (!context) return false;
		const style = getWindow(this.element).getComputedStyle(this.element);
		context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
		context.letterSpacing = style.letterSpacing === 'normal' ? '0px' : style.letterSpacing;
		const tabSize = parseFloat(style.tabSize);
		const tabWidth = Math.max(1, style.tabSize.endsWith('px') ? tabSize : tabSize * context.measureText(' ').width);
		const runs = text.split('\t');
		let textWidth = context.measureText(runs[0]).width;
		for (const run of runs.slice(1)) {
			textWidth = (Math.floor(textWidth / tabWidth) + 1) * tabWidth + context.measureText(run).width;
		}
		return textWidth <= width;
	}

	layout(): void {
		if (this.element.clientWidth <= 0) return;
		const scrollTop = this.element.scrollTop;
		this.element.style.height = `${this.minimumHeight}px`;
		const height = Math.min(this.maximumHeight, Math.max(this.minimumHeight, this.element.scrollHeight));
		this.element.style.height = `${height}px`;
		this.element.scrollTop = scrollTop;
	}
}

function validateProvider(provider: IChatInputEditorProvider): void {
	if (!/^[A-Za-z][A-Za-z0-9._-]{0,127}$/.test(provider.id)) {
		throw new TypeError(`Invalid Chat input editor ID: ${provider.id}`);
	}
}
