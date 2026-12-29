import type { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { observeSessionsChatInputLayout } from '../../../../services/sessions/common/configuration.js';
import type { ChatInputEditorOptions } from '../../../chat/browser/widget/input/chatInputEditorRegistry.js';
import type { ChatInputPart, ChatInputPartOptions } from '../../../chat/browser/widget/input/chatInputPart.js';
import type { ChatInputLayout } from '../../../chat/browser/widget/input/chatInputSurface.js';
import { SESSIONS_CHAT_INPUT_EXPANDED_LINES, SESSIONS_CHAT_INPUT_HEIGHT } from './chatPresentation.js';
import './media/chatInput.css';
import './media/chatInputCard.css';
import './media/nativeChatInput.css';

export type SessionChatInputOptions = Pick<ChatInputPartOptions, 'inputLabel' | 'replyOnly' | 'layout'> & Pick<NonNullable<ChatInputPartOptions['attachMenuHost']>, 'additionalActions'> & {
	readonly draftScope?: string;
	/** A pending draft for the same recipient, composed before a thread was selected. */
	readonly initialUntitledId?: string;
};

/** Keep the picker and the editor's expanded minimum in sync with the available controls. */
export function getNewChatComposerOptions(configuration: IConfigurationService, layout: ChatInputLayout = 'compact') {
	const hasFooter = layout === 'compact';
	const input = {
		layout,
		layoutPreference: hasFooter ? observeSessionsChatInputLayout(configuration) : undefined,
		modelPickerPosition: hasFooter ? 'inline' : 'leading',
		agentWindowControls: hasFooter,
		agentPicker: 'hidden',
		renderSecondaryToolbar: false,
		draftStorage: 'host',
	} satisfies ChatInputPartOptions;
	return {
		hasFooter,
		input,
		editor: (options: ChatInputEditorOptions) => ({
			...options,
			tabFocusMode: true,
			height: options.height ?? SESSIONS_CHAT_INPUT_HEIGHT,
			expandedMinLines: hasFooter ? SESSIONS_CHAT_INPUT_EXPANDED_LINES : undefined,
		}),
	};
}

export type ChatComposerHostOptions = Omit<ChatInputPartOptions, keyof ReturnType<typeof getNewChatComposerOptions>['input']>;

/** The shared form owns the card. The surrounding host owns welcome content and controls. */
export function applyNewChatComposerLayout(input: ChatInputPart, host: 'session' | 'reply' | 'native'): void {
	const parent = input.element;
	input.composerForm.classList.add('ash-sessions-chat-input-card', 'floating-card');
	if (host === 'native') {
		parent.classList.add('ash-sessions-native-chat-input', 'native-chat-composer');
	} else {
		parent.classList.add('ash-sessions-chat-input');
		if (host === 'session') {
			parent.classList.add('chat-composer');
			input.composerFooter?.classList.add('ash-sessions-chat-input-footer');
		}
	}
	if (host !== 'session') input.useResponsiveFooter();
}
