import { ButtonActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import type { ActionViewItemProvider } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { onDidChangeLanguage, localize, localize2 } from '../../../../nls.js';
import { MenuId, MenusRegistry } from '../../../../platform/actions/common/actions.js';
import { RawContextKey, type IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import type { IChatWidgetModel } from '../../../../workbench/contrib/chat/browser/widget/chatWidget.js';
import type { ChatInputPart } from '../../../../workbench/contrib/chat/browser/widget/input/chatInputPart.js';
import type { ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
import { creationIcons, getArtifactTitle } from '../../artifact/browser/artifactKindPresentation.js';
import './media/chatInputArtifactPill.css';

export interface ChatCreationModel {
	readonly creationKind: ChatCreationKind | undefined;
	setCreationKind(kind: ChatCreationKind | undefined): boolean;
}

export function getChatCreationHelp(): string {
	return localize('sessions.artifacts.draftHelp', 'If a draft has an artifact type, Tab to its Remove button and press Enter or Space to clear the type and return to the message input. Your draft text and attachments stay in place.');
}

const removeId = 'sessions.chat.removeCreationType';
const creationVisible = new RawContextKey<boolean>('chatDraftCreationVisible', false);
MenusRegistry.appendMenuItem(MenuId.ChatInput, {
	command: { id: removeId, title: localize2('sessions.artifacts.creationType', 'Artifact type') },
	when: creationVisible.isEqualTo(true), group: 'navigation', order: 3,
});

class CreationActionItem extends ButtonActionViewItem {
	constructor(private readonly kind: ChatCreationKind, run: () => void) {
		super({ id: removeId, label: '', tooltip: '', enabled: true, icon: creationIcons[kind], run }, { iconOnly: true, buttonPresentation: 'secondary' });
	}

	override render(container: HTMLElement): void {
		super.render(container);
		container.classList.add('ash-chat-input-artifact-pill', 'ash-artifact-type');
		this.button.element.classList.add('ash-chat-input-action');
		this.update(this.kind);
		appendIcon(Lxicon.close, this.button.element);
	}

	update(kind: ChatCreationKind): void {
		const label = localize('sessions.artifacts.removeDraftType', 'Remove {0}', chatCreationTitle(kind));
		this.button.element.parentElement!.dataset.artifactKind = kind;
		this.button.element.setAttribute('aria-label', label);
		this.button.setTitle(label);
		this.button.icon = creationIcons[kind];
	}
}

/** The composer owns the draft choice across toolbar rebuilds. */
export class ChatInputArtifactPill extends Disposable {
	private input?: ChatInputPart;
	private item?: CreationActionItem;
	private kind?: ChatCreationKind;
	readonly actionViewItemProvider: ActionViewItemProvider;

	constructor(context: IContextKeyService, model: IChatWidgetModel & Partial<ChatCreationModel>) {
		super();
		const visible = creationVisible.bindTo(context);
		this.actionViewItemProvider = action => {
			if (action.id !== removeId || !this.kind) return undefined;
			return this.item = new CreationActionItem(this.kind, () => {
				const kind = model.creationKind;
				if (!kind || !model.setCreationKind?.(undefined)) return;
				this.input?.focus();
				status(localize('sessions.artifacts.draftRemoved', 'Removed {0} from this draft.', chatCreationTitle(kind)));
			});
		};
		const render = (languageChanged = false) => {
			const kind = model.creationKind;
			if (!languageChanged && this.kind === kind) return;
			this.kind = kind;
			visible.set(!!kind);
			this.input?.setDraftPlaceholder(kind && getChatCreationPlaceholder(kind));
			if (!kind) this.item = undefined;
			else {
				this.item?.update(kind);
				if (!languageChanged) status(localize('sessions.artifacts.draftSelected', '{0} selected for this draft.', chatCreationTitle(kind)));
			}
		};
		this._register(model.onDidChange(() => render()));
		this._register(onDidChangeLanguage(() => render(true)));
		render();
	}

	bind(input: ChatInputPart): void {
		this.input = input;
		if (this.kind) input.setDraftPlaceholder(getChatCreationPlaceholder(this.kind));
	}
}

function chatCreationTitle(kind: ChatCreationKind): string {
	return localize('sessions.artifacts.draftTitle', 'Ash {0}', getArtifactTitle(kind));
}

function getChatCreationPlaceholder(kind: ChatCreationKind): string {
	switch (kind) {
		case 'docs': return localize('sessions.artifacts.promptDocs', 'What should this document be about?');
		case 'slides': return localize('sessions.artifacts.promptSlides', 'What should this deck be about?');
		case 'design': return localize('sessions.artifacts.promptDesign', 'What should this design show?');
		case 'sheet': return localize('sessions.artifacts.promptSheet', 'What should this sheet track?');
		case 'whiteboard': return localize('sessions.artifacts.promptWhiteboard', 'What should this whiteboard map out?');
		case 'data': return localize('sessions.artifacts.promptData', 'What do you want to learn from your data?');
		case 'motion': return localize('sessions.artifacts.promptMotion', 'What would you like to animate?');
	}
}
