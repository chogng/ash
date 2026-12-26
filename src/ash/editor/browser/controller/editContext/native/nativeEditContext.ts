import './nativeEditContext.css';
import { addDisposableListener, getActiveElement, h } from '../../../../../base/browser/dom.js';
import { FastDomNode } from '../../../../../base/browser/fastDomNode.js';
import { StandardKeyboardEvent, type IKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { disposableTimeout } from '../../../../../base/common/async.js';
import { MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { Emitter, type Event } from '../../../../../base/common/event.js';
import { IME } from '../../../../../base/common/ime.js';
import { AbstractEditContext, type EditContextCharacterBounds, type EditContextCompositionData, type EditContextOptions, type EditContextPosition, type EditContextTextFormat, type EditContextTextFormatUpdate, type EditContextTextUpdate } from '../editContext.js';
import { type Position } from '../../../../common/core/position.js';
import { normalizeTextLineEndings } from '../../../../common/core/textChange.js';
import { type IEditorAriaOptions } from '../../../editorBrowser.js';
import { isHighSurrogate, isLowSurrogate } from '../../../../../base/common/strings.js';
import { editContextAddDisposableListener, FocusTracker, MAX_CHARACTER_BOUNDS_REQUEST_LENGTH, clampOffset, createNativeTextWindow, isFiniteOffset, isNativeTextUpdateEvent, isValidOffset } from './nativeEditContextUtils.js';
import { NativeEditContextRegistry } from './nativeEditContextRegistry.js';
import { ScreenReaderSupport } from './screenReaderSupport.js';
import { EditContext } from './editContextFactory.js';
import { type RenderingContext, type RestrictedRenderingContext } from '../../../view/renderingContext.js';
import { type ViewContext } from '../../../../common/viewModel/viewContext.js';
import * as viewEvents from '../../../../common/viewEvents.js';
import { EditorOption } from '../../../../common/config/editorOptions.js';
import { type ILogService } from '../../../../../platform/log/common/log.js';
import { CopyOptions } from '../clipboardUtils.js';

type BoundsOrigin = Pick<EditContextPosition, 'left' | 'top'>;

export interface NativeEditContextOptions extends EditContextOptions {
	readonly logService: ILogService;
}

/** Native EditContext adapter used when the browser exposes the API. */
export class NativeEditContext extends AbstractEditContext {
	readonly domNode: FastDomNode<HTMLElement>;
	readonly nativeContext: globalThis.EditContext;
	private readonly imeTextArea: HTMLTextAreaElement;

	private readonly focusEmitter = this._register(new Emitter<void>());
	private readonly blurEmitter = this._register(new Emitter<void>());
	private readonly beforeInputEmitter = this._register(new Emitter<InputEvent>());
	private readonly inputEmitter = this._register(new Emitter<InputEvent>());
	private readonly textUpdateEmitter = this._register(new Emitter<EditContextTextUpdate>());
	private readonly textFormatUpdateEmitter = this._register(new Emitter<EditContextTextFormatUpdate>());
	private readonly keydownEmitter = this._register(new Emitter<IKeyboardEvent>());
	private readonly keyupEmitter = this._register(new Emitter<IKeyboardEvent>());
	private readonly compositionStartEmitter = this._register(new Emitter<EditContextCompositionData>());
	private readonly compositionUpdateEmitter = this._register(new Emitter<EditContextCompositionData>());
	private readonly compositionEndEmitter = this._register(new Emitter<EditContextCompositionData>());
	private connected = false;
	private readOnlyState: boolean;
	private shadowText = '';
	private shadowModelVersion: number | undefined;
	/** Absolute model offset represented by the first UTF-16 unit in shadowText. */
	private shadowOffset = 0;
	private shadowSelectionStart = 0;
	private shadowSelectionEnd = 0;
	private composing = false;
	private compositionStartOffset = 0;
	private compositionEndOffset = 0;
	private compositionText = '';
	private compositionActiveOffset = 0;
	private pendingLineBreakTextUpdate = false;
	private pendingHighSurrogate: TextUpdateEvent | undefined;
	private compositionPosition: EditContextPosition | undefined;
	private lastRenderPosition: Position | null = null;
	private readonly pendingBounds = this._register(new MutableDisposable());
	private readonly characterBoundsProvider: (modelOffset: number) => EditContextCharacterBounds | undefined;
	private readonly focusTracker: FocusTracker;
	private readonly screenReaderSupport: ScreenReaderSupport;
	private readonly logService: ILogService;
	private focused = false;
	private imeFallbackFocused = false;

	readonly onDidFocus: Event<void> = this.focusEmitter.event;
	readonly onDidBlur: Event<void> = this.blurEmitter.event;
	readonly onDidBeforeInput: Event<InputEvent> = this.beforeInputEmitter.event;
	readonly onDidInput: Event<InputEvent> = this.inputEmitter.event;
	readonly onDidTextUpdate: Event<EditContextTextUpdate> = this.textUpdateEmitter.event;
	readonly onDidTextFormatUpdate: Event<EditContextTextFormatUpdate> = this.textFormatUpdateEmitter.event;
	readonly onKeyDown: Event<IKeyboardEvent> = this.keydownEmitter.event;
	readonly onKeyUp: Event<IKeyboardEvent> = this.keyupEmitter.event;
	readonly onDidCompositionStart: Event<EditContextCompositionData> = this.compositionStartEmitter.event;
	readonly onDidCompositionUpdate: Event<EditContextCompositionData> = this.compositionUpdateEmitter.event;
	readonly onDidCompositionEnd: Event<EditContextCompositionData> = this.compositionEndEmitter.event;

	constructor(
		context: ViewContext,
		private readonly container: HTMLElement,
		options: NativeEditContextOptions,
	) {
		super(context);
		const ownerDocument = container.ownerDocument;
		const ownerWindow = ownerDocument.defaultView;
		if (!ownerWindow || typeof ownerWindow.EditContext !== 'function') {
			throw new Error('The native EditContext API is unavailable');
		}
		const element = h(ownerDocument, 'div');
		const nativeContext = EditContext.create(ownerWindow, {
			text: '',
			selectionStart: 0,
			selectionEnd: 0,
		});
		if (
			typeof nativeContext.updateText !== 'function' ||
			typeof nativeContext.updateSelection !== 'function' ||
			typeof nativeContext.addEventListener !== 'function' ||
			typeof nativeContext.removeEventListener !== 'function'
		) {
			throw new Error('The native EditContext implementation is incomplete');
		}
		this.domNode = new FastDomNode(element);
		this.nativeContext = nativeContext;
		this.readOnlyState = options.readOnly;
		if (typeof options.characterBoundsProvider !== 'function') {
			throw new TypeError('Native EditContext character bounds provider must be a function');
		}
		this.characterBoundsProvider = options.characterBoundsProvider;
		this.logService = options.logService;
		const imeTextArea = h(ownerDocument, 'textarea');
		this.imeTextArea = imeTextArea;
		element.className = 'stanza-editor-input stanza-native-edit-context';
		element.tabIndex = this._context.configuration.options.get(EditorOption.tabIndex);
		element.dir = options.textDirection;
		element.setAttribute('role', 'textbox');
		element.setAttribute('aria-label', options.ariaLabel ?? 'Stanza editor input');
		element.setAttribute('aria-multiline', 'true');
		element.setAttribute('aria-autocomplete', this.readOnlyState ? 'none' : 'both');
		element.setAttribute('aria-roledescription', 'code editor');
		element.setAttribute('aria-readonly', String(this.readOnlyState));
		element.setAttribute('autocomplete', 'off');
		element.setAttribute('autocapitalize', 'off');
		element.setAttribute('spellcheck', 'false');
		imeTextArea.className = 'stanza-native-ime-text-area';
		imeTextArea.tabIndex = -1;
		imeTextArea.readOnly = true;
		imeTextArea.setAttribute('aria-hidden', 'true');
		this.setEditContextOnDomNode();
		this._register(NativeEditContextRegistry.register(options.ownerId, this));
		container.append(imeTextArea);
		this.focusTracker = this._register(new FocusTracker(options.logService, element, focused => this.handleElementFocusChange(focused)));
		this.initializeController(options);
		this.screenReaderSupport = this._register(new ScreenReaderSupport({
			domNode: this.domNode,
			context,
			viewport: options.viewport,
			viewController: options.viewController,
			onDidFocus: this.onDidFocus,
			onDidBlur: this.onDidBlur,
			semanticTokenSource: options.semanticTokenSource,
		}));
		this.synchronizeState();
		this.connect();
	}

	get readOnly(): boolean {
		return this.readOnlyState;
	}

	public override dispose(): void {
		this.handleElementBlur();
		this.domNode.domNode.editContext = undefined;
		this.domNode.domNode.blur();
		this.domNode.domNode.remove();
		this.imeTextArea.remove();
		super.dispose();
	}

	/** The model range currently represented by the browser's native buffer. */
	get textWindow(): { readonly startOffset: number; readonly endOffset: number; } {
		return Object.freeze({
			startOffset: this.shadowOffset,
			endOffset: this.shadowOffset + this.shadowText.length,
		});
	}

	/** Installs DOM and native-context listeners after semantic consumers subscribe. */
	private connect(): void {
		this.assertNotDisposed();
		if (this.connected) return;
		this.connected = true;
		this._register(addDisposableListener<KeyboardEvent>(
			this.domNode.domNode,
			'keydown',
			event => this.keydownEmitter.fire(new StandardKeyboardEvent(event)),
		));
		this._register(addDisposableListener<KeyboardEvent>(
			this.domNode.domNode,
			'keyup',
			event => this.keyupEmitter.fire(new StandardKeyboardEvent(event)),
		));
		this._register(addDisposableListener<KeyboardEvent>(
			this.imeTextArea,
			'keydown',
			event => this.keydownEmitter.fire(new StandardKeyboardEvent(event)),
		));
		this._register(addDisposableListener<KeyboardEvent>(
			this.imeTextArea,
			'keyup',
			event => this.keyupEmitter.fire(new StandardKeyboardEvent(event)),
		));
		this._register(addDisposableListener(this.imeTextArea, 'blur', () => {
			if (this.imeFallbackFocused && this.imeTextArea.ownerDocument.activeElement !== this.domNode.domNode) {
				this.imeFallbackFocused = false;
				this.focusTracker.resume();
				this.handleElementBlur();
			}
		}));
		this._register(IME.onDidChange(enabled => this.handleImeStateChange(enabled)));
		this._register(addDisposableListener<InputEvent>(
			this.domNode.domNode,
			'beforeinput',
			event => {
				if (this.readOnlyState && isEditingInputType(event.inputType)) {
					event.preventDefault();
					this.pendingLineBreakTextUpdate = false;
					this.restoreNativeState();
					return;
				}
				if (
					event.inputType === 'historyUndo' ||
					event.inputType === 'historyRedo' ||
					event.inputType === 'insertLineBreak' ||
					event.inputType === 'insertParagraph'
				) {
					if (event.inputType === 'insertLineBreak' || event.inputType === 'insertParagraph') {
						this.pendingLineBreakTextUpdate = true;
					}
					this.beforeInputEmitter.fire(event);
					if (!event.defaultPrevented) this.pendingLineBreakTextUpdate = false;
					else if (this.pendingLineBreakTextUpdate) {
						queueMicrotask(() => {
							this.pendingLineBreakTextUpdate = false;
						});
					}
				}
			},
		));
		this._register(addDisposableListener<InputEvent>(
			this.domNode.domNode,
			'input',
			event => this.inputEmitter.fire(event),
		));
		this._register(addDisposableListener<ClipboardEvent>(
			this.domNode.domNode,
			'copy',
			event => {
				if (!this.isFocused()) {
					event.preventDefault();
					return;
				}
				CopyOptions.electronBugWorkaroundCopyEventHasFired = true;
				const copyEvent = this.fireWillCopy(event, false);
				if (!copyEvent.isHandled) copyEvent.ensureClipboardGetsEditorData();
			},
		));
		this._register(addDisposableListener<ClipboardEvent>(
			this.domNode.domNode,
			'cut',
			event => {
				if (!this.isFocused()) {
					event.preventDefault();
					return;
				}
				CopyOptions.cutEventHasFired = true;
				const cutEvent = this.fireWillCopy(event, true);
				if (cutEvent.isHandled) return;
				if (this.compositionController.composing) {
					cutEvent.setHandled();
					return;
				}
				this.screenReaderSupport.onWillCut();
				cutEvent.ensureClipboardGetsEditorData();
				this.viewController.cut();
			},
		));
		this._register(addDisposableListener<ClipboardEvent>(
			this.domNode.domNode,
			'paste',
			event => {
				if (!this.isFocused()) {
					event.preventDefault();
					return;
				}
				const pasteEvent = this.fireWillPaste(event);
				if (pasteEvent.isHandled) {
					event.preventDefault();
					return;
				}
				if (this.compositionController.composing) {
					pasteEvent.setHandled();
					return;
				}
				event.preventDefault();
				if (!pasteEvent.text) return;
				this.screenReaderSupport.onWillPaste();
				const metadata = pasteEvent.metadata;
				this.viewController.paste(
					pasteEvent.text,
					this._context.configuration.options.get(EditorOption.emptySelectionClipboard) && !!metadata?.isFromEmptySelection,
					metadata?.multicursorText ?? null,
					metadata?.mode ?? null,
				);
			},
		));
		this._register(editContextAddDisposableListener(
			this.nativeContext,
			'textupdate',
			event => this.handleTextUpdate(event),
		));
		this._register(editContextAddDisposableListener(
			this.nativeContext,
			'textformatupdate',
			event => this.handleTextFormatUpdate(event),
		));
		this._register(editContextAddDisposableListener(
			this.nativeContext,
			'characterboundsupdate',
			event => this.handleCharacterBoundsUpdate(event),
		));
		this._register(editContextAddDisposableListener(
			this.nativeContext,
			'compositionstart',
			event => this.handleCompositionStart(event as CompositionEvent),
		));
		this._register(editContextAddDisposableListener(
			this.nativeContext,
			'compositionend',
			event => this.handleCompositionEnd(event as CompositionEvent),
		));
		this._register(editContextAddDisposableListener(
			this.nativeContext,
			'compositionupdate',
			event => {
				if (!this.composing) return;
				const compositionEvent = event as CompositionEvent;
				this.compositionUpdateEmitter.fire({
					data: normalizeTextLineEndings(compositionEvent.data ?? ''),
				});
			},
		));
	}

	focus(): void {
		this.setEditContextOnDomNode();
		if (!IME.enabled) {
			this.focusImeFallback();
			return;
		}
		this.imeFallbackFocused = false;
		this.focusTracker.focus();
	}

	isFocused(): boolean {
		return this.focused;
	}

	refreshFocusState(): void {
		if (this.imeFallbackFocused) {
			this.handleElementFocusChange(this.imeTextArea.ownerDocument.activeElement === this.imeTextArea);
			return;
		}
		this.focusTracker.refreshFocusState();
	}

	public setEditContextOnDomNode(): void {
		const element = this.domNode.domNode;
		if (element.editContext !== this.nativeContext) element.editContext = this.nativeContext;
	}

	setAriaOptions(options: IEditorAriaOptions): void {
		this.screenReaderSupport.setAriaOptions(options);
	}

	public handleWillPaste(): void {
		this.logService.trace('NativeEditContext#handleWillPaste');
		this.screenReaderSupport.onWillPaste();
	}

	public handleWillCopy(): void {
		this.logService.trace('NativeEditContext#handleWillCopy');
		this.logService.trace('NativeEditContext#isFocused : ', this.domNode.domNode === getActiveElement(this.domNode.domNode.ownerDocument));
	}

	getLastRenderData(): Position | null {
		return this.lastRenderPosition;
	}

	writeScreenReaderContent(_reason: string): void {
		this.screenReaderSupport.writeScreenReaderContent();
	}

	public override onFocusChanged(event: viewEvents.ViewFocusChangedEvent): boolean {
		return event.isFocused;
	}

	public override onConfigurationChanged(event: viewEvents.ViewConfigurationChangedEvent): boolean {
		if (event.hasChanged(EditorOption.readOnly)) {
			this.setReadOnly(this._context.configuration.options.get(EditorOption.readOnly));
		}
		if (event.hasChanged(EditorOption.ariaLabel)) {
			this.domNode.setAttribute('aria-label', this._context.configuration.options.get(EditorOption.ariaLabel));
		}
		if (event.hasChanged(EditorOption.tabIndex)) {
			this.domNode.domNode.tabIndex = this._context.configuration.options.get(EditorOption.tabIndex);
		}
		this.screenReaderSupport.onConfigurationChanged(event);
		return event.hasChanged(EditorOption.readOnly) || event.hasChanged(EditorOption.ariaLabel) || event.hasChanged(EditorOption.tabIndex);
	}

	public override onCursorStateChanged(event: viewEvents.ViewCursorStateChangedEvent): boolean {
		this.synchronizeState();
		this.screenReaderSupport.onCursorStateChanged(event);
		return true;
	}

	public override onDecorationsChanged(_event: viewEvents.ViewDecorationsChangedEvent): boolean {
		return true;
	}

	public override onFlushed(_event: viewEvents.ViewFlushedEvent): boolean {
		this.synchronizeState();
		return true;
	}

	public override onLineMappingChanged(_event: viewEvents.ViewLineMappingChangedEvent): boolean {
		this.synchronizeState();
		return true;
	}

	public override onLinesChanged(_event: viewEvents.ViewLinesChangedEvent): boolean {
		this.synchronizeState();
		return true;
	}

	public override onLinesDeleted(_event: viewEvents.ViewLinesDeletedEvent): boolean {
		this.synchronizeState();
		return true;
	}

	public override onLinesInserted(_event: viewEvents.ViewLinesInsertedEvent): boolean {
		this.synchronizeState();
		return true;
	}

	public override onScrollChanged(_event: viewEvents.ViewScrollChangedEvent): boolean {
		return true;
	}

	public override onZonesChanged(_event: viewEvents.ViewZonesChangedEvent): boolean {
		return true;
	}

	public override prepareRender(context: RenderingContext): void {
		this.screenReaderSupport.prepareRender(context);
	}

	public override render(context: RestrictedRenderingContext): void {
		// Measuring the input parent here forces layout while the view is
		// writing rows. Coalesce renders and read the latest caret and scroll
		// together. Composition and character bounds requests stay synchronous.
		if (this.isFocused() && !this.composing && !this.pendingBounds.value) {
			this.pendingBounds.value = disposableTimeout(() => {
				this.pendingBounds.clear();
				if (this.isFocused() && !this.composing) this.updateBounds(this.readPosition());
			});
		}
		this.screenReaderSupport.render(context);
	}

	private handleElementFocusChange(focused: boolean): void {
		if (!focused) {
			this.composing = false;
			this.pendingHighSurrogate = undefined;
			if (!this.imeFallbackFocused) this.handleElementBlur();
			return;
		}
		if (this.focused) return;
		this.focused = true;
		this._context.viewModel.setHasFocus(true);
		this.focusEmitter.fire(undefined);
	}

	private handleElementBlur(): void {
		if (!this.focused) return;
		this.focused = false;
		this.pendingBounds.clear();
		this._context.viewModel.setHasFocus(false);
		this.blurEmitter.fire(undefined);
	}

	private handleImeStateChange(enabled: boolean): void {
		if (!enabled && this.focused && !this.imeFallbackFocused) {
			this.focusImeFallback();
		} else if (enabled && this.imeFallbackFocused) {
			this.imeFallbackFocused = false;
			this.focusTracker.resume();
			this.focusTracker.focus();
		}
	}

	private focusImeFallback(): void {
		if (!this.imeFallbackFocused) {
			this.imeFallbackFocused = true;
			if (!this.focused) {
				this.focused = true;
				this._context.viewModel.setHasFocus(true);
				this.focusEmitter.fire(undefined);
			}
		}
		this.imeTextArea.focus({ preventScroll: true });
	}

	/** Native EditContext retains its own editing buffer; there is no textarea value to clear. */
	clear(): void { }

	private synchronizeState(): void {
		if (this.composing) return;
		const { model } = this._context.viewModel;
		const selection = this._context.viewModel.getSelections()[0]!;
		this.lastRenderPosition = selection.getPosition();
		const selectionStart = model.getOffsetAt(selection.getStartPosition());
		const selectionEnd = selection.isEmpty() ? selectionStart : model.getOffsetAt(selection.getEndPosition());
		const version = model.getVersionId();
		// Only a browser edit can change the native text independently of this
		// adapter. Read Blink's string once when reconciling such an edit.
		const nativeText = this.shadowModelVersion === undefined ? this.nativeContext.text ?? this.shadowText : this.shadowText;
		// A single model revision can emit line, mapping and cursor events. The
		// native window still represents this selection until the browser edits it.
		if (this.shadowModelVersion !== version || selectionStart !== this.shadowOffset + this.shadowSelectionStart || selectionEnd !== this.shadowOffset + this.shadowSelectionEnd) {
			const window = createNativeTextWindow(model.getTextBuffer(), selectionStart, selectionEnd);
			this.shadowText = window.text;
			this.shadowOffset = window.startOffset;
			this.shadowSelectionStart = selectionStart - window.startOffset;
			this.shadowSelectionEnd = selectionEnd - window.startOffset;
			this.shadowModelVersion = version;
		}
		this.pendingHighSurrogate = undefined;
		this.restoreNativeState(nativeText);
	}

	setReadOnly(readOnly: boolean): void {
		this.readOnlyState = readOnly;
		this.domNode.setAttribute('aria-readonly', String(readOnly));
		this.domNode.setAttribute('aria-autocomplete', readOnly ? 'none' : 'both');
		if (readOnly) this.restoreNativeState();
	}

	updateBounds(position: EditContextPosition): void {
		if (!this.isFocused()) {
			return;
		}
		const bounds = this.createBounds(position, this.readBoundsOrigin());
		if (!bounds) return;
		this.nativeContext.updateSelectionBounds?.(bounds);
		this.nativeContext.updateControlBounds?.(bounds);
	}

	prepareComposition(): void {
		this.pendingBounds.clear();
		this.composing = true;
		this.shadowModelVersion = undefined;
		this.pendingHighSurrogate = undefined;
		this.compositionStartOffset = Math.min(this.shadowSelectionStart, this.shadowSelectionEnd);
		this.compositionEndOffset = Math.max(this.shadowSelectionStart, this.shadowSelectionEnd);
		this.domNode.toggleClassName('ime-input', true);
	}

	positionComposition(position: EditContextPosition): void {
		this.compositionPosition = position;
		const scroll = this._context.viewLayout.getScrollable().getCurrentScrollPosition();
		this.domNode.setLeft(position.left - scroll.scrollLeft);
		this.domNode.setTop(position.top - scroll.scrollTop);
		this.domNode.setHeight(position.height);
		this.updateBounds(position);
	}

	clearComposition(): void {
		this.composing = false;
		this.compositionText = '';
		this.compositionActiveOffset = 0;
		this.pendingHighSurrogate = undefined;
		this.compositionPosition = undefined;
		this.domNode.toggleClassName('ime-input', false);
		this.domNode.setLeft('');
		this.domNode.setTop('');
		this.domNode.setHeight('');
	}

	private handleTextUpdate(event: TextUpdateEvent): void {
		this.shadowModelVersion = undefined;
		if (!isNativeTextUpdateEvent(event)) return;
		if (!this.isFocused()) {
			this.pendingHighSurrogate = undefined;
			this.restoreNativeState();
			return;
		}
		const text = normalizeTextLineEndings(event.text);
		if (text.length === 1 && isHighSurrogate(text.charCodeAt(0))) {
			this.pendingHighSurrogate = event;
			return;
		}
		const pending = this.pendingHighSurrogate;
		this.pendingHighSurrogate = undefined;
		if (pending && text.length === 1 && isLowSurrogate(text.charCodeAt(0)) && event.updateRangeStart > 0) {
			this.applyTextUpdate({
				...event,
				text: `${pending.text}${text}`,
				updateRangeStart: pending.updateRangeStart,
				updateRangeEnd: pending.updateRangeEnd,
			});
			return;
		}
		if (pending) this.applyTextUpdate(pending);
		this.applyTextUpdate(event);
	}

	private applyTextUpdate(event: TextUpdateEvent): void {
		const previousText = this.shadowText;
		const previousSelectionStart = this.shadowSelectionStart;
		const previousSelectionEnd = this.shadowSelectionEnd;
		if (!isValidOffset(event.updateRangeStart, previousText.length) || !isValidOffset(event.updateRangeEnd, previousText.length)) return;
		const updateRangeStart = event.updateRangeStart;
		const updateRangeEnd = event.updateRangeEnd;
		if (updateRangeEnd < updateRangeStart) return;
		const text = normalizeTextLineEndings(event.text);
		if (this.pendingLineBreakTextUpdate && text === '\n') {
			this.pendingLineBreakTextUpdate = false;
			this.restoreNativeState();
			return;
		}
		const nextText = previousText.slice(0, updateRangeStart) + text + previousText.slice(updateRangeEnd);
		const selectionStart = clampOffset(
			isFiniteOffset(event.selectionStart) ? event.selectionStart : updateRangeStart + text.length,
			nextText.length,
		);
		const selectionEnd = clampOffset(
			isFiniteOffset(event.selectionEnd) ? event.selectionEnd : selectionStart,
			nextText.length,
		);
		if (this.readOnlyState) {
			this.restoreNativeState();
			return;
		}
		const absoluteUpdateRangeStart = this.shadowOffset + updateRangeStart;
		const absoluteUpdateRangeEnd = this.shadowOffset + updateRangeEnd;
		const absoluteSelectionStart = this.shadowOffset + selectionStart;
		const absoluteSelectionEnd = this.shadowOffset + selectionEnd;
		const absolutePreviousSelectionStart = this.shadowOffset + previousSelectionStart;
		const absolutePreviousSelectionEnd = this.shadowOffset + previousSelectionEnd;
		this.shadowText = nextText;
		this.shadowSelectionStart = selectionStart;
		this.shadowSelectionEnd = selectionEnd;
		this.textUpdateEmitter.fire({
			text,
			updateRangeStart: absoluteUpdateRangeStart,
			updateRangeEnd: absoluteUpdateRangeEnd,
			selectionStart: absoluteSelectionStart,
			selectionEnd: absoluteSelectionEnd,
			previousSelectionStart: absolutePreviousSelectionStart,
			previousSelectionEnd: absolutePreviousSelectionEnd,
			inputType: inferInputType(text, absoluteUpdateRangeStart, absoluteUpdateRangeEnd, absolutePreviousSelectionStart, absolutePreviousSelectionEnd),
		});
		if (this.composing) {
			this.compositionEndOffset = Math.max(this.compositionStartOffset, updateRangeStart + text.length);
			this.emitCompositionType();
		}
	}

	private handleCompositionStart(event: CompositionEvent): void {
		this.shadowModelVersion = undefined;
		if (!this.isFocused()) {
			event.preventDefault();
			this.restoreNativeState();
			return;
		}
		if (
			this.composing ||
			this.readOnlyState ||
			this._context.viewModel.getSelections().length !== 1
		) {
			if (this.readOnlyState || this._context.viewModel.getSelections().length !== 1) {
				event.preventDefault();
				this.restoreNativeState();
			}
			return;
		}
		this.composing = true;
		this.compositionStartOffset = Math.min(this.shadowSelectionStart, this.shadowSelectionEnd);
		this.compositionEndOffset = Math.max(this.shadowSelectionStart, this.shadowSelectionEnd);
		this.compositionText = '';
		this.compositionActiveOffset = 0;
		this.compositionStartEmitter.fire({
			data: normalizeTextLineEndings(event.data ?? ''),
		});
	}

	private handleCompositionEnd(event: CompositionEvent): void {
		if (this.pendingHighSurrogate) {
			const pending = this.pendingHighSurrogate;
			this.pendingHighSurrogate = undefined;
			this.applyTextUpdate(pending);
		}
		if (!this.composing) return;
		this.emitCompositionType();
		this.composing = false;
		this.compositionText = '';
		this.compositionActiveOffset = 0;
		this.compositionEndEmitter.fire({ data: normalizeTextLineEndings(event.data ?? '') });
	}

	private handleTextFormatUpdate(event: TextFormatUpdateEvent): void {
		const formats = event.getTextFormats?.();
		if (!formats) return;
		const normalized: EditContextTextFormat[] = [];
		for (const format of formats) {
			if (
				!isValidOffset(format.rangeStart, this.shadowText.length) ||
				!isValidOffset(format.rangeEnd, this.shadowText.length) ||
				format.rangeEnd < format.rangeStart
			) {
				continue;
			}
			normalized.push(Object.freeze({
				rangeStart: this.shadowOffset + format.rangeStart,
				rangeEnd: this.shadowOffset + format.rangeEnd,
				underlineThickness: typeof format.underlineThickness === 'string'
					? format.underlineThickness
					: 'none',
			}));
		}
		this.textFormatUpdateEmitter.fire(Object.freeze({
			formats: Object.freeze(normalized),
			browserEvent: event,
		}));
	}

	private handleCharacterBoundsUpdate(event: CharacterBoundsUpdateEvent): void {
		const updateStart = event.rangeStart;
		const updateEnd = event.rangeEnd;
		if (
			!this.isFocused() ||
			!isValidOffset(updateStart, this.shadowText.length) ||
			!isValidOffset(updateEnd, this.shadowText.length) ||
			updateEnd < updateStart ||
			updateEnd - updateStart > MAX_CHARACTER_BOUNDS_REQUEST_LENGTH
		) {
			return;
		}
		const bounds: DOMRect[] = [];
		// An IME can request character bounds before the first focused frame.
		let origin: BoundsOrigin | undefined;
		let fallbackPosition = this.compositionPosition;
		for (let offset = updateStart; offset < updateEnd; offset += 1) {
			origin ??= this.readBoundsOrigin();
			const geometry = this.characterBoundsProvider(this.shadowOffset + offset);
			const position = geometry ?? (fallbackPosition ??= this.readPosition());
			const bound = this.createBounds(position, origin, geometry?.width);
			if (bound) bounds.push(bound);
		}
		if (bounds.length === updateEnd - updateStart) {
			this.nativeContext.updateCharacterBounds?.(updateStart, bounds);
		}
	}

	private restoreNativeState(nativeText = this.nativeContext.text ?? this.shadowText): void {
		if (nativeText !== this.shadowText) {
			this.nativeContext.updateText(0, nativeText.length, this.shadowText);
		}
		if (
			this.nativeContext.selectionStart !== this.shadowSelectionStart ||
			this.nativeContext.selectionEnd !== this.shadowSelectionEnd
		) {
			this.nativeContext.updateSelection(this.shadowSelectionStart, this.shadowSelectionEnd);
		}
	}

	private emitCompositionType(): void {
		const start = clampOffset(this.compositionStartOffset, this.shadowText.length);
		const end = clampOffset(Math.max(start, this.compositionEndOffset), this.shadowText.length);
		const text = this.shadowText.slice(start, end);
		const activeOffset = clampOffset(this.shadowSelectionEnd - start, text.length);
		if (text === this.compositionText && activeOffset === this.compositionActiveOffset) return;
		const caretOnly = text === this.compositionText;
		this.emitType({
			text: caretOnly ? '' : text,
			replacePrevCharCnt: caretOnly ? 0 : this.compositionActiveOffset,
			replaceNextCharCnt: caretOnly ? 0 : this.compositionText.length - this.compositionActiveOffset,
			positionDelta: caretOnly ? activeOffset - this.compositionActiveOffset : activeOffset - text.length,
		});
		this.compositionText = text;
		this.compositionActiveOffset = activeOffset;
	}

	private readBoundsOrigin(): BoundsOrigin {
		const bounds = this.container.getBoundingClientRect();
		const scroll = this._context.viewLayout.getScrollable().getCurrentScrollPosition();
		return { left: bounds.left - scroll.scrollLeft, top: bounds.top - scroll.scrollTop };
	}

	private createBounds(position: EditContextPosition, origin: BoundsOrigin, width = Math.max(1, position.height / 2)): DOMRect | undefined {
		const Rect = this.domNode.domNode.ownerDocument.defaultView?.DOMRect;
		if (typeof Rect !== 'function') return undefined;
		return new Rect(
			origin.left + position.left,
			origin.top + position.top,
			Math.max(1, width),
			Math.max(1, position.height),
		);
	}
}

function inferInputType(
	text: string,
	updateRangeStart: number,
	updateRangeEnd: number,
	previousSelectionStart: number,
	previousSelectionEnd: number,
): string | undefined {
	if (text.length > 0) {
		if (text === '\n') return 'insertLineBreak';
		return updateRangeStart === updateRangeEnd ? 'insertText' : 'insertReplacementText';
	}
	if (updateRangeStart !== updateRangeEnd) {
		if (previousSelectionStart !== previousSelectionEnd) return 'deleteContentBackward';
		return updateRangeEnd <= previousSelectionStart ? 'deleteContentBackward' : 'deleteContentForward';
	}
	return undefined;
}

function isEditingInputType(inputType: string): boolean {
	return typeof inputType === 'string' && (inputType.startsWith('insert') ||
		inputType.startsWith('delete') ||
		inputType === 'historyUndo' ||
		inputType === 'historyRedo');
}
