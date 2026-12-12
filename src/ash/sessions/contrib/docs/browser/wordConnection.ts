import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IExtensionManagementService, type ExtensionsInstalledPackage } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { createServiceIdentifier, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { WordRequest, WordResult } from '../../../../platform/native/common/wordApplication.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { INativeHostService } from '../../../../workbench/common/services.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { saveArtifactSessionBinding, WORD_APPLICATION_SCHEME } from '../../../common/artifactSessionBinding.js';
import { SHOW_ASH_CHAT_COMMAND } from '../../../common/chatWorkspace.js';

export const IWordConnection = createServiceIdentifier<WordConnection>('wordConnection');

function unavailable(): Error {
	return new Error(localize({ bundle: 'ash.docs', key: 'wordUnavailable' }, 'Open a document in Microsoft Word on Windows, then reconnect from the Docs plugin.'));
}

interface WordBinding {
	readonly id: string;
	readonly name: string;
	readonly installationId: string;
	readonly capabilityId: string;
}

/** The window owns the live connection. Restored conversations cannot grant access to Word. */
export class WordConnection extends Disposable {
	private binding?: WordBinding;

	constructor(
		@IInstantiationService private readonly services: IInstantiationService,
		@IExtensionManagementService private readonly extensions: IExtensionManagementService,
	) {
		super();
		this._register(toDisposable(() => { void this.disconnect(); }));
		this._register(extensions.onDidChangeInstalled(() => {
			const current = this.binding;
			if (!current) { return; }
			void extensions.listInstalled().then(installed => {
				if (this.binding === current && !installed.some(item => item.installationId === current.installationId
					&& item.state === 'installed' && item.capabilities.some(cap => cap.reference.id === current.capabilityId))) {
					void this.disconnect();
				}
			}, () => { if (this.binding === current) { void this.disconnect(); } });
		}));
	}

	public get name(): string | undefined { return this.binding?.name; }

	private async invoke(request: WordRequest): Promise<WordResult> {
		const word = this.services.getOptional(INativeHostService)?.wordApplication;
		if (!word) { throw unavailable(); }
		return word(request);
	}

	public async disconnect(): Promise<void> {
		const current = this.binding;
		this.binding = undefined;
		if (current) { await this.invoke({ action: 'disconnect', id: current.id }).catch(() => undefined); }
	}

	public async connect(installation: ExtensionsInstalledPackage, capabilityId: string, isCurrent: () => boolean): Promise<void> {
		if (this.binding || !isCurrent()) { return; }
		const document = await this.invoke({ action: 'connect' });
		if (document.kind !== 'document') { throw unavailable(); }
		const { id, name } = document;
		try {
			if (!isCurrent()) { return; }
			const { confirmed } = await this.services.get(IDialogService).confirm({
				custom: true,
				message: localize({ bundle: 'ash.docs', key: 'wordConsent' }, 'Connect to “{0}” in Microsoft Word?', name),
				detail: localize({ bundle: 'ash.docs', key: 'wordConsentDetail' }, 'This chat can read unsaved text and edit this document directly in Word. Word controls saving and undo. Disconnect from the Docs plugin to end access.'),
				primaryButton: localize({ bundle: 'ash.docs', key: 'wordConfirm' }, 'Connect'),
			});
			if (!confirmed || !isCurrent()) { return; }
			const sessions = this.services.get(ISessionsManagementService);
			const { session, threadId } = await sessions.startNewSession(name, {
				workspace: { type: 'current' }, providerId: LOCAL_AGENT_HOST_PROVIDER_ID,
				creation: { kind: 'chat', catalogOnly: true, token: CancellationToken.None },
			});
			const sessionId = session.sessionId;
			await sessions.prepareThread(sessionId, threadId);
			if (!isCurrent()) { return; }
			const resource = URI.from({ scheme: WORD_APPLICATION_SCHEME, path: '/' + id });
			await saveArtifactSessionBinding(this.services.get(IStorageService), { resource, kind: 'docs', sessionId, threadId });
			if (!isCurrent()) { return; }
			this.binding = { id, name, installationId: installation.installationId, capabilityId };
			this.services.get(ISessionsService).selectChatThread(sessionId, threadId);
			await this.services.get(ICommandService).executeCommand(SHOW_ASH_CHAT_COMMAND);
		} catch (error) {
			if (this.binding?.id === id) { this.binding = undefined; }
			throw error;
		} finally {
			if (this.binding?.id !== id) { await this.invoke({ action: 'disconnect', id }).catch(() => undefined); }
		}
	}

	public async withDocument<T>(resource: URI, operation: (request: (command: WordRequest) => Promise<WordResult>, id: string) => Promise<T>): Promise<T> {
		const current = this.binding;
		if (!current || resource.path !== '/' + current.id) { throw unavailable(); }
		const { lease, spec } = await this.extensions.acquireCapability(current.capabilityId);
		try {
			if (this.binding !== current || lease.installationId !== current.installationId || lease.capability.id !== current.capabilityId
				|| spec.kind !== 'connector' || spec.contractVersion !== '1' || spec.authenticationProvider !== null || spec.mcp !== null) {
				throw unavailable();
			}
			return await operation(async request => {
				if (this.binding !== current) { throw unavailable(); }
				const response = await this.invoke(request);
				if (response.kind === 'unavailable') {
					if (this.binding === current) { await this.disconnect(); }
					throw unavailable();
				}
				return response;
			}, current.id);
		} finally {
			await this.extensions.releaseCapability(lease.id);
		}
	}
}
