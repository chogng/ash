import { IndexedDB } from '../../../../base/browser/indexedDB.js';
import { DeferredPromise, ResourceQueue } from '../../../../base/common/async.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { isRecord } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { getNLSLanguage, localize } from '../../../../nls.js';
import {
	buildPrivateChatShareLink, chatShareCreationWindowMs, chatShareDurationHeader, chatShareId, chatShareMaxBytes,
	chatShareMaxMessages, chatShareModeHeader, chatSharePageLabels, chatShareReaderHeader, isChatShareDuration, parseChatShareOrigin,
	type ChatShareDuration, type ChatShareLifetime, type ChatShareSnapshot,
} from '../../../../platform/chat/common/chatShare.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope, Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { toPortableMarkdown } from '../../../../workbench/contrib/chat/browser/widget/chatClipboard.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { IChatService } from '../../../../workbench/services/chat/common/chatService.js';
import { IChatSessionNavigationService } from '../../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { showChatShareLink, type ChatShareLink } from './chatShareLinkDialog.js';

const serviceSetting = 'sessions.chat.shareServiceUrl';
const privateServiceSetting = 'sessions.chat.privateShareServiceUrl';
const defaultShareOrigin = 'https://ash-chat-share.lanxiang0901.workers.dev';
const storeName = 'shares';
const encoder = new TextEncoder();

function configuredOrigin(value: unknown): string {
	const origin = parseChatShareOrigin(value);
	if (!origin) throw new TypeError(localize('sessions.chat.shareServiceInvalid', 'Enter an HTTPS service origin or an HTTP loopback origin for local testing.'));
	return origin;
}

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: serviceSetting,
	defaultValue: defaultShareOrigin,
	scope: ConfigurationScope.APPLICATION_MACHINE,
	parse: configuredOrigin,
	setting: {
		valueType: 'text',
		placeholder: defaultShareOrigin,
		title: localize('sessions.chat.shareServiceTitle', 'Ash share service'),
		description: localize('sessions.chat.shareServiceDescription', 'The service that hosts read-only snapshots of native Ash chats.'),
	},
});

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

interface ShareHandle {
	readonly conversation: string;
	readonly id: string;
	readonly origin: string;
	readonly title: string;
	readonly key: CryptoKey;
	readonly private?: true;
}

function readHandle(value: unknown): ShareHandle {
	if (!isRecord(value) || typeof value.conversation !== 'string' || typeof value.id !== 'string' || !chatShareId.test(value.id)
		|| typeof value.origin !== 'string' || parseChatShareOrigin(value.origin) !== value.origin || typeof value.title !== 'string'
		|| (value.private !== undefined && value.private !== true)
		|| !(value.key instanceof CryptoKey) || value.key.type !== 'secret' || value.key.extractable || value.key.algorithm.name !== 'HMAC'
		|| !value.key.usages.includes('sign')) {
		throw new Error(localize('sessions.chat.shareHandleInvalid', 'The saved share management key is unavailable.'));
	}
	return { conversation: value.conversation, id: value.id, origin: value.origin, title: value.title, key: value.key, private: value.private };
}

function serviceUnavailable(): Error {
	return new Error(localize('sessions.chat.shareUnavailable', 'The Ash share service is unavailable. Try again later.'));
}

async function shareCredential(handle: ShareHandle, purpose: 'owner' | 'reader'): Promise<string> {
	const value = purpose === 'owner' ? handle.id : `reader:${handle.id}`;
	const signature = await crypto.subtle.sign('HMAC', handle.key, encoder.encode(value));
	return Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Owns the preview and lease for each native branch shared from the Agents window. */
export class NativeChatShare extends Disposable {
	private database: Promise<IndexedDB> | undefined;
	private readonly operations = this._register(new ResourceQueue());

	constructor(
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IChatService private readonly chat: IChatService,
		@IChatSessionNavigationService private readonly navigation: IChatSessionNavigationService,
		@IDialogService private readonly dialogs: IDialogService,
		@ILayoutService private readonly layout: ILayoutService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@INotificationService private readonly notifications: INotificationService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@IHostService private readonly hostService: IHostService,
	) { super(); }

	private getDatabase(): Promise<IndexedDB> {
		this.assertNotDisposed();
		return this.database ??= IndexedDB.create('ash-conversation-share-keys', 1, [storeName]).catch(error => {
			this.database = undefined;
			throw error;
		});
	}

	protected override disposeCore(): void {
		void this.database?.then(database => database.close(), () => { });
		super.disposeCore();
	}

	private async runExclusive(conversation: string, operation: () => Promise<void>): Promise<void> {
		if (navigator.locks) {
			await navigator.locks.request(`ash-conversation-share:${conversation}`, async () => {
				if (!this.isDisposed) await operation();
			});
			return;
		}
		await this.operations.queueFor(URI.from({ scheme: 'conversation-share', path: '/' + conversation }), operation);
	}

	async open(sessionId: string, threadId: string): Promise<void> {
		const privateSetting = this.configuration.getValue<string>(privateServiceSetting);
		const privateOrigin = privateSetting ? configuredOrigin(privateSetting) : undefined;
		// Keep existing web links manageable if the publisher changes their sharing service.
		const conversation = JSON.stringify(privateOrigin ? [sessionId, threadId, privateOrigin] : [sessionId, threadId]);
		await this.runExclusive(conversation, async () => {
			const database = await this.getDatabase();
			const saved = await database.runInTransaction(storeName, 'readonly', store => store.get(conversation));
			let handle = saved === undefined ? undefined : readHandle(saved);
			if (handle) {
				const state = await this.request(handle, 'GET');
				if (state.ok) {
					await showChatShareLink(this.layout.activeContainer, this.clipboard, localize('sessions.chat.shareManage', 'Manage share link'),
						await this.shareLink(handle, await this.readLifetime(state)), () => !this.isDisposed, this.hostService);
					return;
				}
				if (state.status !== 404 && state.status !== 410) throw serviceUnavailable();
				if (state.status === 410 || Date.now() >= Number(handle.id.slice(0, 13)) + chatShareCreationWindowMs) {
					await database.runInTransaction(storeName, 'readwrite', store => store.delete(conversation));
					handle = undefined;
				}
			}
			const origin = handle?.origin ?? privateOrigin ?? parseChatShareOrigin(this.configuration.getValue(serviceSetting));
			if (!origin) throw serviceUnavailable();
			using connection = this.navigation.captureConnection?.(sessionId);
			if (!connection) throw new Error(localize('chat.sessionLink.missing', 'This chat is unavailable on this connection.'));
			const source = await this.chat.readThread(sessionId, threadId);
			await connection.assertCurrent();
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
			await showChatShareLink(this.layout.activeContainer, this.clipboard, localize('sessions.chat.sharePreview', 'Preview share'), {
				message: privateOrigin
					? localize('sessions.chat.privateSharePreviewDetail', 'Anyone with the link and access to the private network can open a read-only snapshot of “{0}” in Ash.', title)
					: localize('sessions.chat.sharePreviewDetail', 'Anyone with the link can read this snapshot of “{0}”.', title),
				detail: preview,
				chooseDuration: true,
				publish: async duration => {
					await connection.assertCurrent();
					if (!handle) {
						// Persist an origin-bound, non-exportable key before the request. A dropped response can be recovered from the same record.
						const key = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
						handle = { conversation, origin, title, key, id: `${Date.now()}-${crypto.randomUUID()}`, private: privateOrigin ? true : undefined };
						await database.runInTransaction(storeName, 'readwrite', store => store.add(handle, conversation));
					}
					await connection.assertCurrent();
					let result = await this.request(handle, 'PUT', { duration, body });
					if (result.status === 409) result = await this.request(handle, 'GET');
					if (!result.ok) throw serviceUnavailable();
					return this.shareLink(handle, await this.readLifetime(result));
				},
			}, () => !this.isDisposed, this.hostService);
		});
	}

	async revokeFromPicker(): Promise<void> {
		const database = await this.getDatabase();
		const records: unknown[] = await database.runInTransaction(storeName, 'readonly', store => store.getAll());
		if (!records.length) {
			this.notifications.info(localize('sessions.chat.shareNone', 'There are no Ash share links to manage.'));
			return;
		}
		const items = records.map(value => {
			const handle = readHandle(value);
			return { label: handle.title, description: new Date(Number(handle.id.slice(0, 13))).toLocaleString(getNLSLanguage()), conversation: handle.conversation };
		});
		using resources = new DisposableStore();
		const picker = resources.add(this.quickInput.createQuickPick<(typeof items)[number]>());
		const selected = new DeferredPromise<(typeof items)[number] | undefined>();
		picker.items = items;
		picker.placeholder = localize('sessions.chat.shareChoose', 'Choose a shared chat');
		resources.add(picker.onDidAccept(() => { void selected.complete(picker.selectedItems[0]); }));
		resources.add(picker.onDidHide(() => { void selected.complete(undefined); }));
		picker.show();
		const choice = await selected.p;
		picker.hide();
		if (!choice) return;
		await this.runExclusive(choice.conversation, async () => {
			const value = await database.runInTransaction(storeName, 'readonly', store => store.get(choice.conversation));
			if (value === undefined) return;
			const handle = readHandle(value);
			const state = await this.request(handle, 'GET');
			if (state.ok) await this.revoke(database, handle);
			else if (state.status === 410 || state.status === 404 && Date.now() >= Number(handle.id.slice(0, 13)) + chatShareCreationWindowMs) {
				await database.runInTransaction(storeName, 'readwrite', store => store.delete(handle.conversation));
				this.notifications.info(localize('sessions.chat.shareExpired', 'The share link is already unavailable.'));
			} else if (state.status === 404) await this.revoke(database, handle);
			else throw serviceUnavailable();
		});
	}

	private async request(handle: ShareHandle, method: 'GET' | 'PUT' | 'PATCH' | 'DELETE', publication?: { duration: ChatShareDuration; body?: string; }): Promise<Response> {
		const headers = new Headers({ Authorization: `Bearer ${await shareCredential(handle, 'owner')}` });
		if (publication) headers.set(chatShareDurationHeader, publication.duration);
		if (publication?.body !== undefined) headers.set('Content-Type', 'application/json');
		try {
			const options: RequestInit = { credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(30_000) };
			if (method === 'PUT' && handle.private) {
				const health = await fetch(`${handle.origin}/health`, options);
				if (!health.ok || health.headers.get(chatShareModeHeader) !== 'private') throw serviceUnavailable();
				headers.set(chatShareReaderHeader, await shareCredential(handle, 'reader'));
			}
			const response = await fetch(`${handle.origin}/v1/shares/${handle.id}`, {
				...options, method, headers, body: publication?.body,
			});
			if (response.headers.get('X-Ash-Share-Protocol') !== '1' || (handle.private && response.headers.get(chatShareModeHeader) !== 'private')) throw serviceUnavailable();
			return response;
		} catch { throw serviceUnavailable(); }
	}

	private async readLifetime(response: Response): Promise<ChatShareLifetime> {
		const value: unknown = await response.json().catch(() => undefined);
		if (!isRecord(value) || !isChatShareDuration(value.duration)) throw serviceUnavailable();
		const { duration, expiresAt } = value;
		if (duration === 'permanent' && expiresAt === null) return { duration, expiresAt };
		if (duration !== 'permanent' && typeof expiresAt === 'number' && Number.isSafeInteger(expiresAt)
			&& expiresAt > 0 && expiresAt < 8.64e15) {
			return { duration, expiresAt };
		}
		throw serviceUnavailable();
	}

	private async shareLink(handle: ShareHandle, lifetime: ChatShareLifetime): Promise<ChatShareLink> {
		return {
			url: handle.private
				? buildPrivateChatShareLink({ origin: handle.origin, id: handle.id, reader: await shareCredential(handle, 'reader') }).toString()
				: `${handle.origin}/s/${handle.id}`,
			expiration: {
				lifetime,
				update: async duration => {
					const result = await this.request(handle, 'PATCH', { duration });
					if (result.status === 404 || result.status === 410) {
						throw new Error(localize('sessions.chat.shareExpired', 'The share link is already unavailable.'));
					}
					if (!result.ok) throw serviceUnavailable();
					return this.readLifetime(result);
				},
			},
		};
	}

	private async revoke(database: IndexedDB, handle: ShareHandle): Promise<void> {
		const choice = await this.dialogs.confirm({
			message: localize('sessions.chat.shareRevokeConfirm', 'Revoke the share link for “{0}”?', handle.title),
			detail: localize('sessions.chat.shareRevokeDetail', 'Recipients will lose access to the snapshot.'),
			primaryButton: localize('sessions.chat.shareRevoke', 'Revoke Link'),
			destructive: true,
			custom: true,
		});
		if (!choice.confirmed) return;
		const result = await this.request(handle, 'DELETE');
		if (result.status !== 204) throw serviceUnavailable();
		await database.runInTransaction(storeName, 'readwrite', store => store.delete(handle.conversation));
		this.notifications.info(localize('sessions.chat.shareRevoked', 'Share link revoked.'));
	}

}
