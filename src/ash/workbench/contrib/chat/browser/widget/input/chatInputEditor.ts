import { observeResize } from '../../../../../../base/browser/observer.js';
import { onDidChangeLanguage } from '../../../../../../nls.js';
import { Selection } from '../../../../../../editor/common/core/selection.js';
import type { ChatInputEditorSelection, ChatInputRowLayout } from './chatInputEditorRegistry.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../../../platform/layout/browser/layoutService.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { IsPhoneLayoutContext } from '../../../../../common/contextkeys.js';
import { getChatInputEditorFont } from '../chatOptions.js';
import './chatInputEditor.css';
import './editor/chatInputEditorContrib.js';
import './editor/chatInputEditorHover.js';
import { ChatInlineAttachments } from './editor/chatInlineAttachments.js';
import { addDisposableListener, stopEvent, h } from '../../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../../base/browser/keyboardEvent.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { RunOnceScheduler } from '../../../../../../base/common/async.js';
import { Disposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { EditorLineWrapping, EditorOption } from '../../../../../../editor/common/config/editorOptions.js';
import { CodeEditorWidget, type CodeEditorWidgetOptions } from '../../../../../../editor/browser/widget/codeEditor/codeEditorWidget.js';
import { getSimpleEditorOptions } from '../../../../codeEditor/browser/simpleEditorOptions.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { ChatInputConfiguration } from '../../../common/constants.js';
import { EditorCoreCommandId } from '../../../../../../editor/browser/coreCommands.js';
import { Position } from '../../../../../../editor/common/core/position.js';
import type { ITextModel } from '../../../../../../editor/common/model.js';
import { IModelService } from '../../../../../../editor/common/services/model.js';
import { LineInjectedText } from '../../../../../../editor/common/textModelEvents.js';
import { CHAT_INPUT_DEFAULT_MAX_HEIGHT, createChatInputUri, type ChatInputEditorOptions, type IChatInputEditor } from './chatInputEditorRegistry.js';
import { CHAT_INPUT_LANGUAGE_ID, createChatCommandCompletionProvider, createChatSkillCompletionProvider } from './editor/chatInputCompletions.js';
import type { ChatContextAttachment } from '../../../../../services/chat/common/chatContextService.js';
import { InputEditorCommandArgumentHint } from './editor/chatInputCommandArgumentHint.js';
import { isBareChatCompletion } from './editor/chatInputCompletionUtils.js';
import { LinkDetector } from '../../../../../../editor/contrib/links/browser/links.js';
import { CopyPasteController } from '../../../../../../editor/contrib/dropOrPasteInto/browser/copyPasteController.js';
import { PlaceholderTextContribution } from '../../../../../../editor/contrib/placeholderText/browser/placeholderTextContribution.js';
import { EditorContributionInstantiation } from '../../../../../../editor/browser/editorExtensions.js';
import { SuggestController } from '../../../../../../editor/contrib/suggest/browser/suggestController.js';
import '../../../../../../editor/contrib/placeholderText/browser/placeholderText.css';

const CHAT_INPUT_EDITOR_PADDING = Object.freeze({ top: 0, right: 0, bottom: 0, left: 0 });
const CHAT_INPUT_CARET_INSET = 2;
const CHAT_INPUT_SCROLLBAR_WIDTH = 8;
// The input container owns the inset; editor heights exclude it to avoid applying it twice.
const CHAT_INPUT_MIN_HEIGHT = 40;

/** Stanza-backed embedded editor hosted by the Chat input part. */
export class ChatInputEditor extends Disposable implements IChatInputEditor {
	readonly element: HTMLDivElement;
	private readonly model: ITextModel;
	private readonly editor: CodeEditorWidget;
	private readonly verticalScrollbarSize: number;
	private scrollbarInset = 0;
	private hasContextReferences = false;
	public get codeEditor(): CodeEditorWidget { return this.editor; }
	private readonly _onDidChange = this._register(new Emitter<string>());
	private readonly _onDidSubmit = this._register(new Emitter<void>());
	readonly onDidChange: Event<string> = this._onDidChange.event;
	readonly onDidSubmit: Event<void> = this._onDidSubmit.event;
	private height = CHAT_INPUT_MIN_HEIGHT;
	private readonly minimumHeight: number;
	private readonly maximumHeight: number;
	private readonly phoneLayout: ILayoutService | undefined;
	private readonly expandedMinLines: number;
	private rowLayout: ChatInputRowLayout = 'inline';
	private defaultPlaceholder: string;
	private readonly tabFocusMode: boolean;
	private readonly inlineAttachments: ChatInlineAttachments;

	constructor(
		options: ChatInputEditorOptions & { readonly expandedMinLines?: number; },
		@IInstantiationService instantiationService: IInstantiationService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IModelService models: IModelService,
	) {
		super();
		this.model = this._register(models.createModel('', { languageId: CHAT_INPUT_LANGUAGE_ID, onDidChange: Event.None }, options.inputUri ?? createChatInputUri(), false));
		this.phoneLayout = instantiationService.getOptional(IContextKeyService)?.getValue(IsPhoneLayoutContext.key)
			? instantiationService.get(ILayoutService) : undefined;
		this.minimumHeight = options.height?.minimum ?? CHAT_INPUT_MIN_HEIGHT;
		this.maximumHeight = options.height?.maximum ?? CHAT_INPUT_DEFAULT_MAX_HEIGHT;
		this.expandedMinLines = options.expandedMinLines ?? 0;
		this.defaultPlaceholder = options.placeholder;
		this.tabFocusMode = options.tabFocusMode ?? false;
		this.height = this.minimumHeight;
		this.element = h(options.container.ownerDocument, 'div');
		this.element.className = 'ash-chat-input-editor';
		this.element.style.height = `${this.height}px`;
		this.element.style.minHeight = `${this.minimumHeight}px`;
		options.container.append(this.element);
		const completionProviders = [
			...(options.slashCommands ? [createChatCommandCompletionProvider(options.slashCommands, text => {
				if (!this.isDisposed && this.value === text) this._onDidSubmit.fire();
			}, text => {
				if (!this.isDisposed && this.value === text && this.editor.hasTextFocus()) SuggestController.get(this.editor)?.triggerSuggest();
			}, this.element.ownerDocument)] : []),
			...(!options.hostCompletions && options.skills ? [createChatSkillCompletionProvider(options.skills)] : []),
		];
		// Keep basic text commands alongside Chat features; unrelated editor features add work to every Chat tab.
		const contributionIds = [EditorCoreCommandId.selectAll, 'editor.contrib.codeServices', SuggestController.ID, 'editor.contrib.hover', CopyPasteController.ID, LinkDetector.ID, 'chatTokenDeleter'];
		this.editor = this._register(instantiationService.createInstance(CodeEditorWidget, {
			...getSimpleEditorOptions(),
			container: this.element,
			model: null,
			...this.getFontOptions(),
			ariaLabel: options.ariaLabel,
			placeholder: options.placeholder,
			// Keep floating widgets in the composer's layer, including when it is hosted by Quick Chat.
			fixedOverflowWidgets: true,
			overflowWidgetsDomNode: this.element,
			padding: CHAT_INPUT_EDITOR_PADDING,
			revealHorizontalRightPadding: CHAT_INPUT_CARET_INSET,
			lineWrapping: EditorLineWrapping.On,
			wrappingStrategy: 'advanced',
			tabFocusMode: this.tabFocusMode, tabCompletion: 'on',
			contributionIds,
			// Plain-text hosts do not activate the full editor feature package.
			contributions: [{ id: PlaceholderTextContribution.ID, ctor: PlaceholderTextContribution, instantiation: EditorContributionInstantiation.Eager }],
			completionProviders,
		}));
		this.editor.setModel(this.model);
		SuggestController.get(this.editor)?.forceRenderingAbove();
		this.verticalScrollbarSize = this.editor.getOption(EditorOption.scrollbar).verticalScrollbarSize;
		const { textArea, element } = this.editor.controller;
		const textbox = textArea ?? element;
		if (options.ariaDescribedBy) textbox.setAttribute('aria-describedby', options.ariaDescribedBy);
		// The visual placeholder is an aria-hidden editor overlay.
		textbox.setAttribute('aria-placeholder', options.placeholder);
		this._register(this.editor.onDidChangeConfiguration(event => {
			if (event.hasChanged(EditorOption.placeholder)) textbox.setAttribute('aria-placeholder', this.editor.getOption(EditorOption.placeholder) ?? '');
		}));
		this.inlineAttachments = this._register(instantiationService.createInstance(ChatInlineAttachments, this.editor, options.imageAnnotationTarget));
		if (options.slashCommands) {
			this._register(new InputEditorCommandArgumentHint(this.editor, options.slashCommands));
			this._register(options.slashCommands.onDidChange(() => {
				const suggest = SuggestController.get(this.editor);
				if (suggest?.widget.visible && this.editor.hasTextFocus() && !this.editor.inComposition && this.value.trimStart().startsWith('/')) {
					suggest.triggerSuggest();
				}
			}));
		}
		const layout = this._register(new RunOnceScheduler(() => this.layout(), 0));
		this._register(onDidChangeLanguage(() => {
			// Re-read localized defaults without displacing a preview or a dictation prompt.
			const usingDefault = this.editor.getOption(EditorOption.placeholder) === this.defaultPlaceholder;
			this.defaultPlaceholder = options.placeholder;
			this.editor.updateOptions({ ariaLabel: options.ariaLabel, ...(usingDefault ? { placeholder: this.defaultPlaceholder } : {}) });
		}));
		this._register(this.configurationService.onDidChangeConfiguration(event => {
			if (!Object.values(ChatInputConfiguration).some(key => event.affectsConfiguration(key))) return;
			this.editor.updateOptions(this.getFontOptions());
			layout.schedule();
		}));
		this._register(this.model.onDidChangeContent(() => {
			layout.schedule();
			this._onDidChange.fire(this.value);
		}));
		this._register(addDisposableListener(this.editor.controller.element, 'keydown', event => {
			if (event.defaultPrevented || event.key !== 'Enter' || event.shiftKey
				|| (options.submitWithModifier && !event.ctrlKey && !event.metaKey)) return;
			if (this.editor.inComposition || new StandardKeyboardEvent(event).isComposing) return;
			if (event.altKey && !event.ctrlKey && !event.metaKey) {
				stopEvent(event);
				this.inlineAttachments.openActivePill();
				return;
			}
			if (this.editor.getOption(EditorOption.readOnly)) return;
			stopEvent(event);
			// A selected suggestion has already handled Enter. Do not send an unfinished selector.
			if (SuggestController.get(this.editor)?.widget.visible && (this.value.trim() === '/' || isBareChatCompletion(this.value.slice(0, this.getSelection().active)))) return;
			this._onDidSubmit.fire();
		}));
		this._register(toDisposable(() => this.element.remove()));
		this._register(observeResize(this.element, () => layout.schedule()));
		if (this.phoneLayout) this._register(this.phoneLayout.onDidLayoutMainContainer(() => layout.schedule()));
		layout.schedule();
	}

	get value(): string {
		return this.model.getValue();
	}

	getModel(): ITextModel {
		return this.model;
	}

	renderContextReferences(references: readonly ChatContextAttachment[], remove: (id: string) => void): void {
		if (!references.length && !this.hasContextReferences) return;
		this.hasContextReferences = references.length > 0;
		this.inlineAttachments.refresh(references, remove);
		this.editor.updateOptions({ ...this.getFontOptions(), tabFocusMode: this.tabFocusMode || this.inlineAttachments.getPillReferences().length > 0 });
		this.layout();
	}

	set value(value: string) {
		if (this.model.getValue() === value) return;
		this.model.applyEdits([{ range: this.model.getFullModelRange(), text: value }]);
		this.editor.setPosition(this.model.getFullModelRange().getEndPosition());
	}

	getSelection(): ChatInputEditorSelection {
		const selection = this.editor.getSelection()!;
		return {
			anchor: this.model.getOffsetAt(new Position(selection.selectionStartLineNumber, selection.selectionStartColumn)),
			active: this.model.getOffsetAt(selection.getPosition()),
		};
	}

	setSelection(selection: ChatInputEditorSelection): void {
		const anchor = this.model.getPositionAt(selection.anchor);
		const active = this.model.getPositionAt(selection.active);
		this.editor.setSelection(new Selection(anchor.lineNumber, anchor.column, active.lineNumber, active.column));
	}

	isAtHistoryBoundary(direction: 'previous' | 'next'): boolean {
		if (!this.editor.getSelection()?.isEmpty()) return false;
		const position = this.editor.getPosition();
		if (!position) return false;
		const top = this.editor.getTopForPosition(position.lineNumber, position.column);
		return direction === 'previous' ? top === this.editor.getTopForPosition(1, 1)
			: top === this.editor.getTopForPosition(this.model.getLineCount(), this.model.getLineLength(this.model.getLineCount()) + 1);
	}

	focus(): void {
		this.editor.focus();
	}

	setReadOnly(readOnly: boolean): void {
		if (this.editor.getOption(EditorOption.readOnly) === readOnly) return;
		this.editor.updateOptions({ readOnly });
		this.editor.controller.element.setAttribute('aria-disabled', String(readOnly));
	}

	setPlaceholder(placeholder = this.defaultPlaceholder): void {
		if (this.editor.getOption(EditorOption.placeholder) !== placeholder) this.editor.updateOptions({ placeholder });
	}

	public insertText(text: string): void {
		const selection = this.editor.getSelection()!;
		const before = this.value.slice(0, this.model.getOffsetAt(selection.getStartPosition()));
		const separator = /[A-Za-z0-9]$/u.test(before) && /^[A-Za-z0-9]/u.test(text) ? ' ' : '';
		this.editor.pushUndoStop();
		this.editor.executeEdits('dictation', [{ range: selection, text: separator + text }], inverseEdits =>
			inverseEdits.map(edit => Selection.fromPositions(edit.range.getEndPosition())));
		this.editor.pushUndoStop();
	}

	fitsOnSingleLine(width: number): boolean {
		if (this.model.getLineCount() !== 1) return false;
		const font = this.editor.getOption(EditorOption.fontInfo);
		const layout = this.editor.getOption(EditorOption.layoutInfo);
		// The compact editor keeps a caret inset, with no space reserved for a scrollbar.
		const contentWidth = width - (layout.width - layout.contentWidth) - CHAT_INPUT_CARET_INSET;
		const injected = this.model.getLineInjectedText(1);
		const line = LineInjectedText.applyInjectedText(this.model.getLineContent(1), injected);
		let measuredWidth = 0;
		let offset = 0;
		for (const range of LineInjectedText.getFixedWidthInjectedTextRanges(injected)) {
			measuredWidth += this.editor.view.measureTextWidth(line.slice(offset, range.startOffset)) + range.widthInEm * font.fontSize;
			offset = range.endOffset;
		}
		measuredWidth += this.editor.view.measureTextWidth(line.slice(offset));
		return measuredWidth <= contentWidth;
	}

	setRowLayout(layout: ChatInputRowLayout, rightPadding: number): boolean {
		const layoutChanged = this.rowLayout !== layout;
		this.rowLayout = layout;
		const compact = layout === 'inline';
		const wordWrap = compact ? 'off' : 'on';
		const scrollbarInset = compact ? 0 : Math.min(rightPadding, CHAT_INPUT_SCROLLBAR_WIDTH);
		if (this.editor.getOption(EditorOption.wordWrap) === wordWrap && this.scrollbarInset === scrollbarInset) return layoutChanged;
		this.scrollbarInset = scrollbarInset;
		this.editor.updateOptions({ wordWrap, scrollbar: { verticalScrollbarSize: scrollbarInset } });
		return true;
	}

	layout(): void {
		// Keep room for the attachment strip and actions as the keyboard resizes the window.
		const maximumHeight = this.phoneLayout
			? Math.min(this.maximumHeight, Math.max(this.minimumHeight, this.editor.getOption(EditorOption.lineHeight) * 2,
				Math.floor((this.phoneLayout.mainContainerDimension.height - this.phoneLayout.mainContainerOffset.top) / 4)))
			: this.maximumHeight;
		const expandedHeight = this.rowLayout === 'tall' ? this.expandedMinLines * this.editor.getOption(EditorOption.lineHeight) : 0;
		const textWidth = this.element.clientWidth;
		if (textWidth <= 0) {
			// Replacement drafts are configured before their pane is attached. Reserve
			// the expanded rows immediately, without measuring wrapped content yet.
			const reserved = Math.min(maximumHeight, expandedHeight);
			if (this.height < reserved) {
				this.height = reserved;
				this.element.style.height = `${reserved}px`;
			}
			return;
		}
		// Adaptive inputs place the scrollbar in the form's right padding, outside the text width.
		const width = textWidth + this.scrollbarInset;
		const hadScrollbar = this.scrollbarInset === 0 && this.editor.getOption(EditorOption.scrollbar).verticalScrollbarSize > 0;
		const scrollTop = hadScrollbar ? this.editor.getScrollTop() : 0;
		// Check fit at full width so a scrollbar cannot keep itself visible after text is deleted.
		if (hadScrollbar) this.editor.updateOptions({ scrollbar: { verticalScrollbarSize: 0 } });
		this.editor.layout({ width, height: this.height });
		const contentHeight = this.editor.getBottomForLineNumber(this.model.getLineCount()) + CHAT_INPUT_EDITOR_PADDING.bottom;
		const needsScrollbar = this.scrollbarInset === 0 && contentHeight > maximumHeight;
		if (needsScrollbar) this.editor.updateOptions({ scrollbar: { verticalScrollbarSize: this.verticalScrollbarSize } });
		const height = Math.min(maximumHeight, Math.max(this.minimumHeight, expandedHeight, contentHeight));
		if (height !== this.height) {
			this.height = height;
			this.element.style.height = `${height}px`;
			this.editor.layout({ width, height });
		}
		if (hadScrollbar && needsScrollbar) this.editor.setScrollTop(scrollTop);
		this.inlineAttachments.layout();
	}

	private getFontOptions(): Pick<CodeEditorWidgetOptions, 'fontFamily' | 'fontSize' | 'lineHeight'> {
		const font = getChatInputEditorFont(this.configurationService, this.phoneLayout ? 16 : undefined);
		const hasAttachmentControls = this.inlineAttachments?.getPillReferences().some(attachment => attachment.kind !== 'file' && attachment.kind !== 'codeSelection') ?? false;
		return {
			...font,
			lineHeight: Math.max(hasAttachmentControls ? 28 : 0, font.lineHeight),
		};
	}
}
