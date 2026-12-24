import type { ChatInputState } from '../../../chat/browser/widget/input/chatInput.js';

export function canChangeChatContext(state: ChatInputState): boolean {
	return !state.aiDisabled && state.phase !== 'submitting';
}
