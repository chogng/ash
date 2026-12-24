import { addDisposableListener, getWindow, h, stopEvent } from '../../../../base/browser/dom.js';
import { observeResize } from '../../../../base/browser/observer.js';
import { AnimationFrameScheduler } from '../../../../base/browser/scheduler.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { AnchorAlignment, AnchorPosition, layout2d } from '../../../../base/common/layout.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { FloatingToolbar } from '../../../../platform/actions/browser/floatingToolbar.js';
import { Action2, MenuId } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ChatContextKeys } from '../common/actions/chatContextKeys.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IChatSideChatService } from '../common/chatSideChatService.js';
import { ChatContextMenuActionContext } from './chat.js';
import { getTranscriptSelection, resolveResponseSelection } from './responseSelectionResolver.js';
import type { ChatListItemRenderer } from './widget/chatListRenderer.js';
import './media/responseSelectionSideChatController.css';

const selectionInset = 8;

/** Presents transcript actions beside the native selection without taking focus on pointer activation. */
export class ResponseSelectionSideChatController extends Disposable {
	private readonly popup: HTMLElement;
	private readonly toolbar: FloatingToolbar;
	private readonly addToChat;
	private readonly sideChat;
	private readonly windowListeners = this._register(new MutableDisposable<DisposableStore>());
	private scheduler: AnimationFrameScheduler | undefined;
	private visible = true;
	private pointerId: number | undefined;
	private dismissedRange: Range | undefined;
	private focusTarget: HTMLElement | undefined;

	constructor(
		private readonly container: HTMLElement,
		private readonly viewport: HTMLElement,
		private readonly transcript: HTMLElement,
		private readonly getRow: (node: Node) => ChatListItemRenderer | undefined,
		private readonly createActionContext: (text: string, turnId: string | undefined) => ChatContextMenuActionContext,
		@IContextKeyService contextKeys: IContextKeyService,
		@IInstantiationService instantiation: IInstantiationService,
		@INotificationService notifications: INotificationService,
	) {
		super();
		this.popup = h(container.ownerDocument, 'div', { className: 'ash-chat-response-selection-toolbar', properties: { hidden: true } });
		container.append(this.popup);
		this._register(toDisposable(() => this.popup.remove()));
		const scope = this._register(contextKeys.createScoped(this.popup));
		this.addToChat = ChatContextKeys.contextMenuCanAddSelectionToChat.bindTo(scope);
		this.sideChat = ChatContextKeys.contextMenuCanAskInSideChat.bindTo(scope);
		this.toolbar = this._register(instantiation.createInstance(FloatingToolbar, viewport, {
			menuId: MenuId.ChatResponseSelection,
			contextKeyService: scope,
			compact: true,
			iconOnly: false,
			horizontalInset: selectionInset,
			ariaLabel: localize('chat.selection.toolbar', 'Selected text actions'),
		}));
		this.popup.append(this.toolbar.element);
		this._register(observeResize(this.toolbar.element, () => this.refresh()));
		this._register(this.toolbar.actions.actionRunner.onWillRun(() => this.dismiss(true)));
		this._register(this.toolbar.actions.actionRunner.onDidRun(({ error }) => {
			if (error && !isCancellationError(error) && !this.isDisposed) notifications.error(toErrorMessage(error));
		}));
		this._register(addDisposableListener(this.popup, 'mousedown', event => event.preventDefault()));
		this._register(addDisposableListener(container, 'pointerdown', () => this.bindWindow(), true));
		this._register(addDisposableListener(container, 'focusin', () => this.bindWindow(), true));
		this.bindWindow();
	}

	getSourceElement(focused: HTMLElement): HTMLElement | undefined {
		return this.popup.contains(focused) ? this.focusTarget : undefined;
	}

	refresh(): void {
		if (!this.popup.hidden) this.scheduler?.schedule();
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
		if (visible) {
			this.bindWindow();
		} else {
			// The next binding resets the selection. Avoid reading a range while detaching the transcript.
			this.hide(false);
			this.dismissedRange = undefined;
			this.windowListeners.clear();
			this.scheduler = undefined;
		}
	}

	private dismiss(restoreFocus = false): void {
		this.dismissedRange = this.getRange()?.cloneRange();
		this.scheduler?.cancel();
		this.hide(restoreFocus);
	}

	private bindWindow(): void {
		if (!this.visible) return;
		const window = getWindow(this.container);
		if (this.scheduler?.targetWindow === window) return;
		this.hide();
		this.pointerId = undefined;
		this.dismissedRange = undefined;
		const listeners = this.windowListeners.value = new DisposableStore();
		const scheduler = this.scheduler = listeners.add(new AnimationFrameScheduler(window, () => this.update()));
		const document = window.document;
		listeners.add(addDisposableListener(document, 'selectionchange', () => scheduler.schedule()));
		listeners.add(addDisposableListener(document, 'pointerdown', event => {
			// The overflow menu lives in a context view outside the transcript.
			if (this.toolbar.actions.isDropdownVisible || this.popup.contains(event.target as Node)) return;
			this.dismiss();
			if (event.button === 0 && event.isPrimary && this.transcript.contains(event.target as Node)) {
				this.dismissedRange = undefined;
				this.pointerId = event.pointerId;
			}
		}, true));
		listeners.add(addDisposableListener(window, 'pointerup', (event: PointerEvent) => {
			if (event.pointerId !== this.pointerId) return;
			this.pointerId = undefined;
			scheduler.schedule();
		}, true));
		listeners.add(addDisposableListener(window, 'pointercancel', (event: PointerEvent) => {
			if (event.pointerId !== this.pointerId) return;
			this.pointerId = undefined;
			this.dismiss();
		}, true));
		listeners.add(addDisposableListener(window, 'blur', () => {
			this.pointerId = undefined;
			this.dismiss();
		}));
		listeners.add(addDisposableListener(document, 'focusin', event => {
			if (!this.popup.hidden && !this.toolbar.actions.isDropdownVisible && !this.container.contains(event.target as Node)) this.dismiss();
		}));
		listeners.add(addDisposableListener(document, 'keydown', event => {
			if (event.key === 'Escape' && !event.defaultPrevented && !this.popup.hidden && !this.toolbar.actions.isDropdownVisible) {
				this.dismiss(true);
				stopEvent(event);
			}
		}));
		listeners.add(addDisposableListener(this.transcript, 'scroll', () => this.refresh(), true));
		listeners.add(addDisposableListener(window, 'resize', () => this.refresh()));
	}

	private getRange(): Range | undefined {
		const selection = getTranscriptSelection(this.transcript);
		return selection?.rangeCount === 1 ? selection.getRangeAt(0) : undefined;
	}

	private update(): void {
		if (this.toolbar.actions.isDropdownVisible) return;
		const range = this.getRange();
		if (!range) this.dismissedRange = undefined;
		const dismissed = this.dismissedRange;
		if (this.pointerId !== undefined || !range || !this.container.isConnected ||
			(dismissed && range.startContainer === dismissed.startContainer && range.startOffset === dismissed.startOffset
				&& range.endContainer === dismissed.endContainer && range.endOffset === dismissed.endOffset)) {
			this.hide();
			return;
		}
		this.dismissedRange = undefined;
		const text = this.transcript.ownerDocument.getSelection()!.toString();
		const target = resolveResponseSelection(range, text, this.getRow);
		if (!target) {
			this.hide();
			return;
		}
		const context = this.createActionContext(text, target.turnId);
		const canAdd = !!context.addToChat;
		const canAsk = !!context.sideChat;
		if (!canAdd && !canAsk) {
			this.hide();
			return;
		}
		const viewport = this.viewport.getBoundingClientRect();
		const bounds = range.getBoundingClientRect();
		const left = Math.max(bounds.left, viewport.left);
		const top = Math.max(bounds.top, viewport.top);
		const right = Math.min(bounds.right, viewport.right);
		const bottom = Math.min(bounds.bottom, viewport.bottom);
		const inset = selectionInset;
		if (left >= right || top >= bottom || viewport.width <= inset * 2 || viewport.height <= inset * 2) {
			this.hide();
			return;
		}
		this.focusTarget = target.row;
		this.toolbar.actions.context = context;
		const wasHidden = this.popup.hidden;
		this.popup.hidden = false;
		this.addToChat.set(canAdd);
		this.sideChat.set(canAsk);
		if (wasHidden) this.toolbar.actions.relayout();
		const origin = this.container.getBoundingClientRect();
		const size = this.popup.getBoundingClientRect();
		const position = layout2d(
			{ left: viewport.left + inset, top: viewport.top + inset, width: viewport.width - inset * 2, height: viewport.height - inset * 2 },
			size,
			{ left, top, width: right - left, height: bottom - top },
			{ anchorPosition: AnchorPosition.Above, anchorAlignment: AnchorAlignment.Center, gap: inset },
		);
		// When the toolbar flips below a short reply, leave its source and copy controls reachable.
		const rowBottom = target.row.getBoundingClientRect().bottom;
		const bodyBottom = target.body.getBoundingClientRect().bottom;
		const popupTop = position.anchorPosition === AnchorPosition.Below && position.bottom > bodyBottom && position.top < rowBottom
			&& rowBottom + size.height + 2 * inset <= viewport.bottom
			? rowBottom + inset : position.top;
		this.popup.style.left = `${position.left - origin.left}px`;
		this.popup.style.top = `${popupTop - origin.top}px`;
	}

	private hide(restoreFocus = true): void {
		const focused = this.popup.contains(this.popup.ownerDocument.activeElement);
		const target = this.focusTarget;
		this.popup.hidden = true;
		this.focusTarget = undefined;
		this.toolbar.actions.hideDropdown();
		this.toolbar.actions.context = undefined;
		if (restoreFocus && focused) (target?.isConnected ? target : this.transcript).focus({ preventScroll: true });
	}
}

const sideChatMenu = { group: 'navigation', order: 3, when: ChatContextKeys.contextMenuCanAskInSideChat.isEqualTo(true) };

export class AskSelectionInSideChatAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.chat.askSelectionInSideChat',
			get title() { return localize2('chat.askInSideChat', 'Ask in Side Chat'); },
			menu: { id: MenuId.ChatContext, ...sideChatMenu },
		});
	}

	override async run(accessor: ServicesAccessor, context: unknown): Promise<void> {
		if (!(context instanceof ChatContextMenuActionContext) || !context.sideChat) return;
		const { resource, turnId, isCurrent } = context.sideChat;
		const sideChats = accessor.get(IChatSideChatService);
		if (!isCurrent() || !sideChats.canAskInSideChat(resource)) return;
		const query = await accessor.get(IQuickInputService).input({
			placeHolder: localize('chat.btw.selectionQuestion', 'Enter a question about the selected text'),
		});
		if (query?.trim() && isCurrent() && sideChats.canAskInSideChat(resource)) {
			await sideChats.askInSideChat(resource, query.trim(), { text: context.text }, { sourceTurnId: turnId });
		}
	}
}

export class AddSelectionToSideChatAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.chat.addSelectionToSideChat',
			get title() { return localize2('chat.selection.addToSideChat', 'Add to Side Chat'); },
			menu: { id: MenuId.ChatResponseSelection, ...sideChatMenu },
		});
	}

	override async run(accessor: ServicesAccessor, context: unknown): Promise<void> {
		if (!(context instanceof ChatContextMenuActionContext) || !context.sideChat?.isCurrent() || !context.text.trim()) return;
		const { resource, turnId } = context.sideChat;
		const sideChats = accessor.get(IChatSideChatService);
		if (sideChats.canAskInSideChat(resource)) {
			await sideChats.openSideChatWithSelection(resource, turnId, { text: context.text });
		}
	}
}
