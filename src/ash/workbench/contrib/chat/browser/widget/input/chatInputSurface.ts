import { addDisposableListener, h } from '../../../../../../base/browser/dom.js';
import type { ActionViewItemProvider } from '../../../../../../base/browser/ui/actionbar/actionbar.js';
import { ButtonActionViewItem, type ActionViewItemOptions } from '../../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { appendIcon } from '../../../../../../base/browser/ui/lxicons/lxicon.js';
import { Lxicon } from '../../../../../../base/common/lxicons.js';
import { setAriaAttribute } from '../../../../../../base/browser/ui/aria/aria.js';
import type { IAction } from '../../../../../../base/common/actions.js';
import type { IObservable } from '../../../../../../base/common/observable.js';
import type { Icon } from '../../../../../../base/common/icon.js';
import { Disposable, toDisposable, type IDisposable } from '../../../../../../base/common/lifecycle.js';
import { SuggestController } from '../../../../../../editor/contrib/suggest/browser/suggestController.js';
import { localize } from '../../../../../../nls.js';
import { MenuId } from '../../../../../../platform/actions/common/actions.js';
import type { IContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import type { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { MenuWorkbenchToolBar, WorkbenchToolBar, type IMenuWorkbenchToolBarOptions } from '../../../../../../platform/actions/browser/toolbar.js';
import type { IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';
import { defaultButtonStyles } from '../../../../../../platform/theme/browser/defaultStyles.js';
import { CHAT_INPUT_SUGGEST_GAP, type IChatInputEditor } from './chatInputEditorRegistry.js';
import { type ChatInputRowPreference, installChatInputLayout } from './chatInputLayout.js';
import '../media/chat.css';

export type ChatInputLayout = 'compact' | 'compact-without-footer';
export type ChatInputModelPickerPosition = 'leading' | 'inline';

export interface ChatInputControlHosts {
	readonly contextKeyService: IContextKeyService;
	readonly footer: HTMLElement;
}

export interface ChatInputCompactControls extends IDisposable {
	readonly actionViewItemProvider?: ActionViewItemProvider;
}

interface ChatInputSurfaceOptions<T extends IChatInputEditor> {
	readonly instantiationService: IInstantiationService;
	readonly contextKeyService: IContextKeyService;
	readonly createEditor: (container: HTMLElement) => T;
	readonly submit: () => void;
	readonly modelPickerPosition: ChatInputModelPickerPosition;
	readonly layout?: ChatInputLayout;
	readonly preferredRows?: IObservable<ChatInputRowPreference>;
	readonly renderCompactControls?: (hosts: ChatInputControlHosts) => ChatInputCompactControls;
	readonly actionViewItemProvider: ActionViewItemProvider;
}

/** Renders the composer form and its toolbars. The host supplies state and actions. */
export class ChatInputSurface<T extends IChatInputEditor> extends Disposable {
	readonly form: HTMLFormElement;
	readonly editor: T;
	readonly toolbar: WorkbenchToolBar | undefined;
	readonly attachmentToolbar: MenuWorkbenchToolBar | undefined;
	readonly inlineActionsToolbar: WorkbenchToolBar | undefined;
	readonly footer: HTMLElement | undefined;

	constructor(container: HTMLElement, contextMenus: IContextMenuService, options: ChatInputSurfaceOptions<T>) {
		super();
		const document = container.ownerDocument;
		this.form = h(document, 'form', { className: 'ash-chat-input-container' });
		const editorHost = h(document, 'div', { className: 'ash-chat-input-editor-host' });
		container.append(this.form);
		this.form.append(editorHost);
		this.editor = this._register(options.createEditor(editorHost));
		if (this.editor.codeEditor) {
			SuggestController.get(this.editor.codeEditor)?.widget.setAnchorElement(this.form, CHAT_INPUT_SUGGEST_GAP);
		}
		this._register(addDisposableListener(this.form, 'mousedown', event => {
			// Padding belongs to the input; descendants retain their own selection and action handling.
			if (event.button !== 0 || event.defaultPrevented
				|| (event.target !== this.form && event.target !== editorHost)) return;
			event.preventDefault();
			this.editor.focus();
		}));
		const actionViewItemProvider: ActionViewItemProvider = (action, presentation) =>
			options.actionViewItemProvider(action, presentation)
			?? (action instanceof ChatInputAction ? new ChatInputButtonViewItem(action) : undefined);
		const ariaLabel = localize('chat.input.actions', 'Chat input actions');
		if (options.layout !== 'compact-without-footer') {
			this.toolbar = this._register(new WorkbenchToolBar(this.form, contextMenus, { ariaLabel, actionViewItemProvider }));
			this.toolbar.element.classList.add('ash-chat-input-toolbars');
			if (options.layout === 'compact') {
				this.footer = h(document, 'div', { className: 'ash-chat-input-footer' }, this.toolbar.element);
			}
		}
		if (options.layout) {
			container.classList.add('compact');
			const controls = this.footer && options.renderCompactControls
				? this._register(options.renderCompactControls({ footer: this.footer, contextKeyService: options.contextKeyService }))
				: undefined;
			this.attachmentToolbar = this._register(options.instantiationService.createInstance(MenuWorkbenchToolBar, this.form, MenuId.ChatInput, {
				ariaLabel: localize('chat.context.add', 'Add context'),
				contextKeyService: options.contextKeyService,
				menuOptions: { shouldForwardArgs: true },
				tabNavigation: 'each-action',
				actionViewItemProvider: (action, presentation) => controls?.actionViewItemProvider?.(action, presentation) ?? actionViewItemProvider(action, presentation),
			} satisfies IMenuWorkbenchToolBarOptions));
			const inlineModelPicker = options.modelPickerPosition === 'inline';
			this.inlineActionsToolbar = this._register(new WorkbenchToolBar(this.form, contextMenus, {
				ariaLabel, actionViewItemProvider,
				tabNavigation: inlineModelPicker ? 'each-action' : undefined,
			}));
			this.inlineActionsToolbar.element.classList.add('ash-chat-input-toolbars');
			this.form.classList.toggle('model-picker-inline', inlineModelPicker);
			this._register(installChatInputLayout(this.form, this.editor, this.inlineActionsToolbar.element, this.attachmentToolbar.element, options.preferredRows));
		}
		this._register(addDisposableListener(this.form, 'submit', event => {
			event.preventDefault();
			options.submit();
		}));
		this._register(this.editor.onDidSubmit(() => this.form.requestSubmit()));
		this._register(toDisposable(() => {
			this.form.remove();
			this.footer?.remove();
		}));
	}
}

type ChatInputToolbarPresentation = 'attach' | 'deep-search' | 'mode' | 'model' | 'dictation-cancel' | 'dictation-finish' | 'voice' | 'voice-session' | 'send' | 'interrupt';

// The toolbar uses this identity to retain keyboard focus across Start, Cancel and Stop.
export const CHAT_INPUT_VOICE_ACTION_ID = 'ash.chat.input.voice';

export class ChatInputAction implements IAction {
	constructor(
		readonly id: string,
		public label: string,
		public tooltip: string,
		readonly icon: Icon | undefined,
		readonly enabled: boolean,
		readonly presentation: ChatInputToolbarPresentation,
		readonly callback: () => void | Promise<void>,
		readonly checked: boolean | undefined = undefined,
	) { }

	run(): void | Promise<void> {
		return this.callback();
	}
}

export class ChatInputButtonViewItem extends ButtonActionViewItem {
	constructor(private readonly inputAction: ChatInputAction, options?: ActionViewItemOptions) {
		super(inputAction, { buttonStyles: defaultButtonStyles, ...options });
	}

	override render(container: HTMLElement): void {
		super.render(container);
		const { presentation } = this.inputAction;
		container.classList.add(`ash-chat-input-${presentation}`);
		container.classList.toggle('disabled', !this.action.enabled);
		this.button.toggleClassName('ash-chat-input-action', true);
		this.button.toggleClassName(`ash-chat-input-${presentation}-action`, true);
		this.button.toggleClassName('disabled', !this.action.enabled);
		if (presentation === 'deep-search') {
			setAriaAttribute(this.button.element, 'label', this.action.tooltip);
			appendIcon(Lxicon.closeLarge, this.button.element);
		}
		if (this.action.id === CHAT_INPUT_VOICE_ACTION_ID) {
			// Keep the caret in the editor when clicking a control that can change during connection.
			this._register(addDisposableListener(this.button.element, 'mousedown', event => {
				if (event.button === 0) event.preventDefault();
			}));
		}
		if (presentation === 'voice-session') {
			const document = container.ownerDocument;
			const dots = h(document, 'span', { className: 'ash-chat-input-voice-connecting-dots', attributes: { 'aria-hidden': 'true' } });
			dots.append(h(document, 'span'), h(document, 'span'), h(document, 'span'));
			this.button.element.prepend(dots);
			setAriaAttribute(this.button.element, 'label', this.action.tooltip);
		}
	}
}
