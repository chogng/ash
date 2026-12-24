import type { IEditorService } from '../../../../services/editor/common/editorService.js';
import { BrowserEditorInput } from '../../../browserView/common/browserEditorInput.js';
import type { IBrowserViewWorkbenchService } from '../../../browserView/common/browserView.js';
import type { IAgentWindowService } from '../../../../services/sessions/common/agentWindowService.js';

export async function openChatBrowserTab(
	initialUrl: string,
	entries: IAgentWindowService,
	browsers: IBrowserViewWorkbenchService,
	editors: IEditorService,
	reuseExisting = false,
): Promise<boolean> {
	let opened = false;
	await entries.openConversationBrowser(async target => {
		const existing = reuseExisting ? entries.conversationEditors.find((input): input is BrowserEditorInput =>
			input instanceof BrowserEditorInput && input.model?.state.url === initialUrl) : undefined;
		if (existing) await editors.openEditor(existing, { pinned: true }, target);
		else await browsers.createBrowserView({ initialUrl, owner: { type: 'user' } }, undefined, { target });
		opened = true;
	});
	return opened;
}
