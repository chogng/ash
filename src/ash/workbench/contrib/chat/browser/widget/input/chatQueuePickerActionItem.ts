import './media/chatQueuePicker.css';
import { addDisposableListener, getWindow, ModifierKeyEmitter, stopEvent } from '../../../../../../base/browser/dom.js';
import { ActionViewItem, type ActionViewItemOptions } from '../../../../../../base/browser/ui/actionbar/actionViewItems.js';
import type { Button } from '../../../../../../base/browser/ui/button/button.js';
import { AnchorPosition } from '../../../../../../base/browser/ui/contextview/contextview.js';
import type { IAction } from '../../../../../../base/common/actions.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { Lxicon } from '../../../../../../base/common/lxicons.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../../nls.js';
import { ActionListItemKind, type IActionListItem } from '../../../../../../platform/actionWidget/browser/actionList.js';
import { IActionWidgetService } from '../../../../../../platform/actionWidget/browser/actionWidget.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { ChatRequestQueueKind, ProductSlashCommands } from '../../../../../services/chat/common/chatService.js';
import { ChatConfiguration } from '../../../common/constants.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import type { Context, ContextKeyValue } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IKeybindingService } from '../../../../../../platform/keybinding/common/keybinding.js';
import { IActionViewItemService } from '../../../../../../platform/actions/browser/actionViewItemService.js';
import { MenuId, SubmenuItemAction } from '../../../../../../platform/actions/common/actions.js';
import { ChatContextKeys } from '../../../common/actions/chatContextKeys.js';
import { CancelChatActionId, ChatSubmitAction, type IChatExecuteActionContext } from '../../actions/chatExecuteActions.js';
import type { IChatWidget } from '../../chat.js';
import { ChatAskInSideChatAction, ChatQueueMessageAction, ChatSteerWithMessageAction } from '../../actions/chatQueueActions.js';
import { IChatSideChatService } from '../../../common/chatSideChatService.js';
import { LocalChatSessionUri } from '../../../common/model/chatUri.js';

export interface ChatQueuePickerOptions extends ActionViewItemOptions {
	/** Use the primary button as the context menu trigger in the Agent Window. */
	readonly singleButton?: boolean;
}

/** The composer owns submission and draft lifetime; this item only chooses how to submit. */
export class ChatQueuePickerActionItem extends ActionViewItem {
	private readonly enabledChanged = this._register(new Emitter<void>());
	override readonly onDidChangeEnabled = this.enabledChanged.event;
	private primary: Button | undefined;
	private more: Button | undefined;
	private alternate = false;
	private menuOpen = false;
	private readonly menuLifetime = this._register(new MutableDisposable());

	constructor(
		action: IAction,
		private readonly options: ChatQueuePickerOptions,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IActionWidgetService private readonly menus: IActionWidgetService,
		@ICommandService private readonly commands: ICommandService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IKeybindingService private readonly keybindings: IKeybindingService,
		@IChatSideChatService private readonly sideChats: IChatSideChatService,
	) {
		super(action, options);
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(ChatConfiguration.RequestQueueingDefaultAction)) {
				this.closeMenu();
				this.refresh();
			}
		}));
		this._register(contextKeys.onDidChangeContext(() => this.refresh()));
		if (action.onDidChange) this._register(action.onDidChange(() => this.refresh()));
		this._register(toDisposable(() => this.closeMenu()));
	}

	override render(container: HTMLElement): void {
		container.classList.add('ash-chat-queue-picker', 'ash-chat-input-send');
		container.setAttribute('role', 'group');
		container.setAttribute('aria-label', localize('chat.queuePicker.label', 'Send a Follow-up Message'));
		this.primary = this.createButton(container, {
			label: this.action.label, icon: this.options.singleButton ? Lxicon.arrowUp : Lxicon.add, iconOnly: true,
			presentation: this.options.singleButton ? 'primary' : this.options.buttonPresentation,
			onClick: () => {
				if (this.replyOnly) return this.execute(ChatSubmitAction.ID);
				return this.execute(this.effectiveKind() === ChatRequestQueueKind.Queued ? ChatQueueMessageAction.ID : ChatSteerWithMessageAction.ID);
			},
		});
		this.primary.element.classList.add('ash-chat-input-send-action');
		if (this.options.singleButton) {
			this.primary.element.setAttribute('aria-keyshortcuts', 'Shift+F10');
			this._register(addDisposableListener(container, 'contextmenu', event => {
				stopEvent(event);
				this.openMenu();
			}));
		} else {
			const moreLabel = localize('chat.queuePicker.more', 'More Send Options');
			this.more = this.createButton(container, {
				label: moreLabel, icon: Lxicon.chevronDown, iconOnly: true, title: moreLabel,
				onClick: () => this.menuOpen ? this.closeMenu() : this.openMenu(),
			});
		}
		const trigger = this.more ?? this.primary;
		trigger.element.setAttribute('aria-haspopup', 'menu');
		trigger.element.setAttribute('aria-expanded', 'false');
		this._register(addDisposableListener(container, 'keydown', event => {
			if (event.isComposing) return;
			if (this.more?.enabled && event.key === 'ArrowRight' && event.target === this.primary?.element) {
				stopEvent(event);
				this.more.focus();
			} else if (this.more && event.key === 'ArrowLeft' && event.target === this.more.element) {
				stopEvent(event);
				this.primary?.focus();
			} else if (event.target === trigger.element && (event.key === 'ArrowDown' || event.key === 'ArrowUp' ||
				this.options.singleButton && (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10'))) {
				stopEvent(event);
				this.openMenu();
			}
		}));
		const modifiers = ModifierKeyEmitter.getInstance(getWindow(container));
		this.alternate = modifiers.keyStatus.altKey;
		this._register(modifiers.event(status => {
			this.alternate = status.altKey;
			this.refresh();
		}));
		this.refresh();
	}

	override isEnabled(): boolean { return this.primary?.enabled ?? this.canSubmit(); }

	override focus(fromRight = false): void {
		if (fromRight && this.more?.enabled) this.more.focus();
		else this.primary?.focus();
	}

	override setActionContext(context: unknown): void {
		super.setActionContext(context ?? this.options.actionContext);
		this.refresh();
	}

	override setTabbable(tabbable: boolean): void {
		if (this.primary) this.primary.element.tabIndex = tabbable && this.canSubmit() ? 0 : -1;
		if (this.more) this.more.element.tabIndex = tabbable && this.more.enabled ? 0 : -1;
	}

	private get replyOnly(): boolean { return this.contextKeys.getValue(ChatContextKeys.replyOnlyInput.key) === true; }

	private canAskInSideChat(widget: IChatWidget | undefined): boolean {
		return !!widget?.visible && !!widget.sessionId && !!widget.threadId
			&& this.sideChats.canAskInSideChat(LocalChatSessionUri.forSession(widget.sessionId, widget.threadId));
	}

	private canSubmit(): boolean {
		return this.action.enabled && this.contextKeys.getValue<boolean>(ChatContextKeys.enabled.key) === true && this.contextKeys.getValue<boolean>(ChatContextKeys.inputHasText.key) === true
			&& this.contextKeys.getValue<boolean>(ChatContextKeys.inputBlocked.key) !== true
			&& this.contextKeys.getValue<boolean>(ChatContextKeys.transcriptProgressActive.key) !== true;
	}

	private get queueByDefault(): boolean {
		const scoped = this.contextKeys.getValue<string>(`config.${ChatConfiguration.RequestQueueingDefaultAction}`);
		return (scoped ?? this.configuration.getValue<string>(ChatConfiguration.RequestQueueingDefaultAction)) === 'queue';
	}

	private effectiveKind(): ChatRequestQueueKind {
		if (this.contextKeys.getValue(ChatContextKeys.inputStartsTaskCommand.key) === true) return ChatRequestQueueKind.Queued;
		const editing = this.contextKeys.getValue(ChatContextKeys.editingRequestType.key);
		const queue = editing === ChatContextKeys.EditingRequestType.Queue || editing !== ChatContextKeys.EditingRequestType.Steer && this.queueByDefault;
		return queue !== this.alternate ? ChatRequestQueueKind.Queued : ChatRequestQueueKind.Steering;
	}

	private refresh(): void {
		if (!this.primary) return;
		const queue = !this.replyOnly && this.effectiveKind() === ChatRequestQueueKind.Queued;
		this.primary.label = this.replyOnly ? localize('chat.input.send', 'Send')
			: queue ? localize('chat.queuePicker.queue', 'Add to Queue') : localize('chat.queuePicker.steer', 'Steer with Message');
		if (!this.options.singleButton) this.primary.icon = queue ? Lxicon.add : Lxicon.enter;
		this.primary.setTitle(this.options.singleButton
			? localize('chat.queuePicker.contextHint', '{0}\nRight-click for send options.', this.primary.label)
			: this.primary.label);
		const context = this.actionContext as IChatExecuteActionContext | undefined;
		const wasEnabled = this.primary.enabled;
		const moreEnabled = this.more?.enabled;
		this.primary.enabled = this.canSubmit();
		if (this.more) this.more.enabled = this.primary.enabled && (!this.replyOnly || this.canAskInSideChat(context?.widget));
		if (wasEnabled !== this.primary.enabled || moreEnabled !== this.more?.enabled) this.enabledChanged.fire();
		if (!(this.more ?? this.primary).enabled) this.closeMenu();
	}

	private async execute(commandId: string, current: () => boolean = () => true): Promise<void> {
		const context = this.actionContext as IChatExecuteActionContext | undefined;
		if (this.isDisposed || !this.canSubmit() || !context?.widget?.visible || !current()) return;
		this.closeMenu();
		await this.runActionWithContext({
			...this.action,
			run: () => current() ? this.commands.executeCommand(commandId, commandId === ChatSubmitAction.ID && !this.replyOnly
				? { ...context, acceptInputOptions: { cancelCurrentRequest: true } }
				: context) : undefined,
		});
	}

	private openMenu(): void {
		const trigger = this.more ?? this.primary;
		if (!trigger?.enabled || !this.canSubmit() || this.isDisposed || this.menuOpen) return;
		const widget = (this.actionContext as IChatExecuteActionContext | undefined)?.widget;
		if (!widget?.visible) return;
		const editing = this.contextKeys.getValue(ChatContextKeys.editingRequestType.key);
		const startsTaskCommand = this.contextKeys.getValue(ChatContextKeys.inputStartsTaskCommand.key) === true;
		const queueDefault = startsTaskCommand || editing === ChatContextKeys.EditingRequestType.Queue || editing !== ChatContextKeys.EditingRequestType.Steer && this.queueByDefault;
		const lookup: Context = {
			getValue: <T extends ContextKeyValue>(key: string) => (key === ChatContextKeys.inChatInput.key ? true : this.contextKeys.getValue(key)) as T | undefined,
		};
		const items: IActionListItem<string>[] = [];
		const stopAndSend: IActionListItem<string> = {
			kind: ActionListItemKind.Action, label: localize('chat.queuePicker.stop', 'Stop and Send'),
			description: localize('chat.queuePicker.stopDescription', 'Stop the current task and send this message.'),
			group: { title: '', icon: Lxicon.arrowUp }, item: ChatSubmitAction.ID,
		};
		if (!this.replyOnly && !this.options.singleButton) items.push(stopAndSend);
		if (!this.replyOnly || this.options.singleButton) {
			items.push({
				kind: ActionListItemKind.Action, label: localize('chat.queuePicker.queue', 'Add to Queue'), checked: this.replyOnly ? undefined : queueDefault,
				description: localize('chat.queuePicker.queueDescription', 'Send after the current task finishes without interrupting it.'),
				group: { title: '', icon: Lxicon.add }, item: ChatQueueMessageAction.ID, keybinding: this.replyOnly ? undefined : this.keybindings.lookupKeybinding(ChatQueueMessageAction.ID, lookup),
			});
		}
		if (!this.replyOnly && !startsTaskCommand) {
			items.push({
				kind: ActionListItemKind.Action, label: localize('chat.queuePicker.steer', 'Steer with Message'), checked: !queueDefault,
				description: localize('chat.queuePicker.steerDescription', 'Give the running task additional instructions at its next opportunity.'),
				group: { title: '', icon: Lxicon.enter }, item: ChatSteerWithMessageAction.ID, keybinding: this.keybindings.lookupKeybinding(ChatSteerWithMessageAction.ID, lookup),
			});
		}
		if (editing === undefined && this.canAskInSideChat(widget)) {
			items.push({
				kind: ActionListItemKind.Action, label: localize('chat.askInSideChat', 'Ask in Side Chat'), item: ChatAskInSideChatAction.ID,
				description: localize('slash.side.description', ProductSlashCommands.side.description), group: { title: '', icon: Lxicon.chat },
			});
		}
		if (this.options.singleButton) {
			const canStop = this.contextKeys.getValue(ChatContextKeys.requestInProgress.key);
			if (!this.replyOnly || canStop) items.push({ kind: ActionListItemKind.Separator, label: '' });
			if (!this.replyOnly) items.push(stopAndSend);
			if (canStop) {
				items.push({
					kind: ActionListItemKind.Action, label: localize('chat.input.stopTask', 'Stop task'),
					group: { title: '', icon: Lxicon.stop }, item: CancelChatActionId,
				});
			}
		}
		if (items.length === 0) return;
		trigger.focus();
		const lifetime = new DisposableStore();
		let active = true;
		const sessionId = widget.sessionId;
		const threadId = widget.threadId;
		const current = () => active && widget.visible && widget.sessionId === sessionId && widget.threadId === threadId;
		const cancel = () => { active = false; this.closeMenu(); };
		lifetime.add(widget.onDidHide(cancel));
		lifetime.add(widget.onDidChangeViewModel(cancel));
		this.menuLifetime.value = lifetime;
		this.menuOpen = true;
		this.menus.show('chat.queuePicker', false, items, {
			onSelect: command => this.execute(command, current),
			onHide: () => {
				this.menuOpen = false;
				this.menuLifetime.clear();
			},
		}, trigger.element, {
			dropdownTrigger: trigger.element, anchorPosition: AnchorPosition.Above,
			presentation: this.options.singleButton ? 'menu' : 'details',
			showRowTooltips: this.options.singleButton || undefined,
		});
	}

	private closeMenu(): void {
		if (this.menuOpen) this.menus.hide();
	}
}

/** Registers the queue submenu presentation once for each Workbench window. */
export class ChatQueuePickerRendering extends Disposable {
	static readonly ID = 'chat.queuePickerRendering';

	constructor(@IActionViewItemService presentations: IActionViewItemService) {
		super();
		this._register(presentations.register(MenuId.ChatExecute, MenuId.ChatExecuteQueue, (action, options, instantiation) => {
			return action instanceof SubmenuItemAction ? instantiation.createInstance(ChatQueuePickerActionItem, action, options) : undefined;
		}));
	}
}
