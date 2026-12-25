import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { ChatShareMessage } from '../../../../platform/chat/common/chatShare.js';
import type { IEditorService } from '../../../services/editor/common/editorService.js';

/** Transcript documents carry readable text and never become live Chat sessions. */
export async function openChatTranscript(
	editors: IEditorService, label: string,
	transcript: { readonly title: string; readonly messages: readonly (ChatShareMessage & { readonly partial?: boolean; })[]; },
): Promise<void> {
	const content = transcript.messages.map(message => {
		const role = message.role === 'user' ? localize('chat.copyAll.user', 'User') : localize('chat.copyAll.assistant', 'Assistant');
		const partial = message.partial ? ` (${localize('chat.transfer.partial', 'partial')})` : '';
		return `## ${role}${partial}\n\n${message.text}`;
	}).join('\n\n');
	await editors.openEditor({
		resource: URI.from({ scheme: 'ash-chat-transcript', path: `/${generateUuid()}.md` }),
		label, languageId: 'markdown', readOnly: true, showBreadcrumbs: false,
		initialText: `# ${transcript.title}\n\n${content}`,
	}, { pinned: true });
}
