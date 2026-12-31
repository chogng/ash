import { localize } from '../../../../nls.js';
import { readChatShareSnapshot } from '../../../../platform/chat/common/chatShare.js';
import { shareModeHeader, shareProtocolHeader } from '../../../../platform/share/common/shareProtocol.js';
import { isPrivateShareLink, parsePrivateShareLink } from '../../../../platform/share/common/shareLink.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IURLService } from '../../../../platform/url/common/url.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../common/contributions.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { openChatTranscript } from './chatTranscriptEditor.js';

registerWorkbenchContribution('workbench.contrib.chatShareLink', WorkbenchPhase.BlockRestore, accessor => {
	const notifications = accessor.get(INotificationService);
	const editors = accessor.get(IEditorService);
	return accessor.get(IURLService).registerHandler({
		async handleURL(uri) {
			if (!isPrivateShareLink(uri)) return false;
			const link = parsePrivateShareLink(uri);
			if (!link) {
				notifications.error(localize('chat.share.invalidLink', 'This Ash share link is invalid.'));
				return true;
			}
			try {
				const response = await fetch(`${link.origin}/v1/read/${link.id}`, {
					headers: { Authorization: `Bearer ${link.reader}` },
					credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15_000),
				});
				if (!response.ok || response.headers.get(shareModeHeader) !== 'private'
					|| response.headers.get(shareProtocolHeader) !== '1') {
					void response.body?.cancel().catch(() => { });
					throw new Error('Ash chat share is unavailable');
				}
				const snapshot = await readChatShareSnapshot(response.body);
				await openChatTranscript(editors, localize('chat.share.readOnlyTitle', 'Shared Chat: {0} (Read-Only)', snapshot.title), snapshot);
			} catch {
				notifications.error(localize('chat.share.unavailable', 'This Ash share is unavailable. Check the network connection and whether the link is still active.'));
			}
			return true;
		},
	});
});
