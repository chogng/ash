import './artifactChatInput.css';
import { addDisposableListener, h, stopEvent } from '../../../../base/browser/dom.js';
import type { ActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { canceled } from '../../../../base/common/errors.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize, localize2 } from '../../../../nls.js';
import { MenuEntryActionViewItem } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { MenuItemAction } from '../../../../platform/actions/common/actions.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { ChatInputPart } from '../../../../workbench/contrib/chat/browser/widget/input/chatInputPart.js';
import { ReplyChatInputFactory } from '../../../../workbench/contrib/sessions/browser/chat/replyChatInput.js';
import type { ChatContextAttachment } from '../../../../workbench/services/chat/common/chatContextService.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { revealArtifactChat } from './artifactConversationActions.js';

const visible = new RawContextKey<boolean>('sessions.artifacts.askVisible', false);
export const artifactChatInputCommand = {
	id: 'sessions.artifacts.toggleAsk', title: localize2({ bundle: 'ash.artifacts', key: 'askAsh' }, 'Ask Ash'),
	icon: Lxicon.chat, toggled: visible.isEqualTo(true),
};

export function artifactChatButton(action: MenuItemAction, options: ActionViewItemOptions): MenuEntryActionViewItem {
	return new MenuEntryActionViewItem(action, { ...options, iconOnly: false, buttonPresentation: 'secondary', buttonClassName: 'ash-artifact-ask' });
}

export function artifactSelection(name: string, content: string): ChatContextAttachment {
	return { id: generateUuid(), kind: 'artifactSelection', name, resolve: async () => ({ name, content }) };
}

const inputs = new WeakMap<object, ArtifactChatInput>();
CommandsRegistry.register(artifactChatInputCommand.id, (_accessor, target) => {
	if (target && typeof target === 'object') inputs.get(target)?.toggle();
});

interface ArtifactChatTarget {
	readonly toolbar: HTMLElement;
	readonly owner: object;
	readonly scope: IContextKeyService;
	focus(): void;
	selection(): ChatContextAttachment | undefined;
}

/** One draft per editor. Only Send or Voice needs to reveal the owning conversation. */
export class ArtifactChatInput extends Disposable {
	private readonly input = this._register(new MutableDisposable<ChatInputPart>());
	private readonly container: HTMLElement;
	private readonly pressed;

	constructor(
		private readonly target: ArtifactChatTarget,
		@IInstantiationService private readonly services: IInstantiationService,
		@IConfigurationService private readonly configuration: IConfigurationService,
	) {
		super();
		this.pressed = visible.bindTo(target.scope);
		this.container = h(target.toolbar.ownerDocument, 'div', { className: 'ash-artifact-chat-input' });
		this.container.hidden = true;
		target.toolbar.before(this.container);
		inputs.set(target.owner, this);
		this._register(toDisposable(() => {
			inputs.delete(target.owner);
			this.container.remove();
		}));
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(ChatAIDisabledSettingId) && this.disabled) this.hide();
		}));
		this._register(addDisposableListener(this.container, 'keydown', event => {
			if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
			stopEvent(event);
			this.hide();
			target.focus();
		}));
	}

	private get disabled(): boolean { return this.configuration.getValue<boolean>(ChatAIDisabledSettingId); }

	toggle(): void {
		if (this.isDisposed || this.disabled || !this.target.toolbar.checkVisibility()) return;
		if (!this.container.hidden) {
			this.hide();
			this.target.focus();
			return;
		}
		const input = this.input.value ??= this.createInput();
		this.container.hidden = false;
		this.pressed.set(true);
		input.setVisible(true);
		input.focus();
	}

	hide(): void {
		this.container.hidden = true;
		this.pressed.reset();
		this.input.value?.setVisible(false);
	}

	reset(): void {
		this.hide();
		this.input.clear();
	}

	private createInput(): ChatInputPart {
		const editors = this.services.get(IEditorService);
		const editor = editors.activeEditor;
		const isCurrent = () => !this.isDisposed && !this.container.hidden && this.container.checkVisibility()
			&& editors.activeEditor === editor;
		const reveal = async () => {
			const chat = await this.services.invokeFunction(revealArtifactChat, isCurrent);
			if (!chat || !isCurrent()) throw canceled();
			return chat;
		};
		const factory = this.services.createInstance(ReplyChatInputFactory);
		const placeholder = localize('sessions.artifacts.describeChange', 'Describe a change');
		return factory.createEmbedded(this.container, placeholder, {
			send: async (text, skills, contexts = [], options) => {
				const selection = this.target.selection();
				const chat = await reveal();
				if (!chat.sendReply || options?.signal?.aborted) throw canceled();
				await chat.sendReply(text, skills, selection ? [...contexts, selection] : contexts, options);
			},
			onDidSend: () => {
				if (!isCurrent()) return;
				const focused = this.container.contains(this.container.ownerDocument.activeElement);
				this.hide();
				if (focused) this.target.focus();
			},
			startVoice: async () => {
				const chat = await reveal();
				await chat.startVoiceConversation();
				if (isCurrent()) this.hide();
			},
		});
	}
}
