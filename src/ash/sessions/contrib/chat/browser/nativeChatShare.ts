import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { getNLSLanguage, localize } from '../../../../nls.js';
import {
	chatShareMaxBytes, chatShareMaxMessages, chatShareMediaType, chatSharePageLabels, type ChatShareSnapshot,
} from '../../../../platform/chat/common/chatShare.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope, Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { toPortableMarkdown } from '../../../../workbench/contrib/chat/browser/widget/chatClipboard.js';
import { LocalChatSessionUri } from '../../../../workbench/contrib/chat/common/model/chatUri.js';
import { IChatService } from '../../../../workbench/services/chat/common/chatService.js';
import { IChatSessionNavigationService } from '../../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { share } from '../../share/browser/shareActions.js';
import { configuredOrigin, IShareService, type IShareSource } from '../../share/browser/shareService.js';

const privateServiceSetting = 'sessions.chat.privateShareServiceUrl';
const encoder = new TextEncoder();

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: privateServiceSetting,
	defaultValue: '',
	scope: ConfigurationScope.APPLICATION_MACHINE,
	parse: (value: unknown) => value === '' ? '' : configuredOrigin(value),
	setting: {
		valueType: 'text',
		placeholder: 'https://share.example.internal',
		title: localize('sessions.chat.privateShareServiceTitle', 'Ash private share service'),
		description: localize('sessions.chat.privateShareServiceDescription', 'Use this private HTTPS service for native Ash share links opened in Ash. Leave empty to use the web share service.'),
	},
});

/** Prepare the selected branch once so the shared snapshot matches the preview. */
export class NativeChatShare extends Disposable {
	constructor(
		@IShareService private readonly shares: IShareService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IChatService private readonly chat: IChatService,
		@IChatSessionNavigationService private readonly navigation: IChatSessionNavigationService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IDialogService private readonly dialogs: IDialogService,
		@INotificationService private readonly notifications: INotificationService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
	) { super(); }

	async open(sessionId: string, threadId: string): Promise<void> {
		const privateSetting = this.configuration.getValue<string>(privateServiceSetting);
		const privateOrigin = privateSetting ? configuredOrigin(privateSetting) : undefined;
		const resource = LocalChatSessionUri.forSession(sessionId, threadId);
		const link = await this.shares.getShareLink(resource, privateOrigin, true);
		// A saved link remains manageable when the original conversation is offline.
		using connection = link ? undefined : this.navigation.captureConnection?.(sessionId);
		if (!link && !connection) throw new Error(localize('chat.sessionLink.missing', 'This chat is unavailable on this connection.'));
		const snapshot = connection && await this.readSnapshot(sessionId, threadId);
		await connection?.assertCurrent();
		const title = snapshot?.title ?? link?.title ?? localize('sessions.list.untitledChat', 'Untitled Chat');
		const source: IShareSource = {
			resource, title, privateOrigin, immutable: true, icon: Lxicon.chat, previewText: snapshot?.preview,
			accessDetail: privateOrigin
				? localize('sessions.chat.privateSharePreviewDetail', 'Anyone with the link and access to the private network can open a read-only snapshot of “{0}” in Ash.', title)
				: undefined,
			isCurrent: () => !this.isDisposed && (this.configuration.getValue<string>(privateServiceSetting) || undefined) === privateOrigin,
			canRender: () => !!snapshot,
			render: async () => {
				if (!snapshot || !connection) throw new Error(localize('sessions.chat.shareExpired', 'The share link is already unavailable.'));
				await connection.assertCurrent();
				return { contentType: chatShareMediaType, content: snapshot.body };
			},
		};
		// Keep the transcript out of global command events.
		await this.instantiation.invokeFunction(share, source);
	}

	private async readSnapshot(sessionId: string, threadId: string) {
		const source = await this.chat.readThread(sessionId, threadId);
		if (source.thread.sessionId !== sessionId || source.thread.threadId !== threadId) {
			throw new Error(localize('chat.sessionLink.missing', 'This chat is unavailable on this connection.'));
		}
		const messages: ChatShareSnapshot['messages'][number][] = [];
		for (const entry of source.transcript.entries) {
			if (entry.type !== 'item' || entry.transient) continue;
			const item = entry.item;
			if (item.type !== 'userMessage' && !(item.type === 'agentMessage' && (item.phase == null || item.phase === 'final_answer'))) continue;
			const text = toPortableMarkdown(item.text);
			if (text.trim()) messages.push({ role: item.type === 'userMessage' ? 'user' : 'assistant', text });
		}
		if (!messages.length) throw new Error(localize('sessions.chat.shareEmpty', 'This chat has no messages to share yet.'));
		const title = source.thread.title.trim().slice(0, 256) || localize('sessions.list.untitledChat', 'Untitled Chat');
		const snapshot: ChatShareSnapshot = { version: 1, title, messages };
		const body = JSON.stringify(snapshot);
		if (messages.length > chatShareMaxMessages || encoder.encode(body).byteLength > chatShareMaxBytes) {
			throw new Error(localize('sessions.chat.shareTooLarge', 'This chat exceeds the share limit of 1 MiB or 2,000 messages.'));
		}
		const labels = chatSharePageLabels();
		const preview = messages.map(message => `${message.role === 'user' ? labels.user : labels.assistant}\n${message.text}`).join('\n\n');
		return { title, body, preview };
	}

	async revokeFromPicker(): Promise<void> {
		const records = await this.shares.listShares(LocalChatSessionUri.scheme);
		if (!records.length) {
			this.notifications.info(localize('sessions.chat.shareNone', 'There are no Ash share links to manage.'));
			return;
		}
		const items = records.map(saved => ({
			label: saved.title, description: new Date(Number(saved.id.slice(0, 13))).toLocaleString(getNLSLanguage()), saved,
		}));
		const choice = await this.quickInput.pick(items, { placeHolder: localize('sessions.chat.shareChoose', 'Choose a shared chat') });
		if (!choice) return;
		const { confirmed } = await this.dialogs.confirm({
			message: localize('sessions.chat.shareRevokeConfirm', 'Revoke the share link for “{0}”?', choice.label),
			detail: localize('sessions.chat.shareRevokeDetail', 'Recipients will lose access to the snapshot.'),
			primaryButton: localize('sessions.chat.shareRevoke', 'Revoke Link'),
			destructive: true,
			custom: true,
		});
		if (!confirmed) return;
		await this.shares.revoke(choice.saved);
		this.notifications.info(localize('sessions.chat.shareRevoked', 'Share link revoked.'));
	}
}
