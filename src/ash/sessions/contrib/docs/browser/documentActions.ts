import { getArtifactDraftHome } from '../../artifact/browser/artifactStorage.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IUserDataProfileService } from '../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { IWorkingCopyBackupService } from '../../../../workbench/services/workingCopy/common/workingCopyBackupService.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { basename } from '../../../../base/common/resources.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IExtensionManagementService, type ExtensionsInstalledPackage } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { localize } from '../../../../nls.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IAgentWindowService } from '../../../services/agentWindow/common/agentWindowService.js';
import { INativeHostService } from '../../../../workbench/common/services.js';
import { IWordConnection } from './wordConnection.js';
import { artifactDetailEntry } from '../../artifact/common/artifactWorkspace.js';
import { createArkdownDocsInput, createDocxInput } from './docsEditorInput.js';
import { isLocalDocx } from '../common/docs.js';
import { boundArtifactSessionEntry } from '../../artifact/browser/artifactSessionEntry.js';
import { AgentWindowModeContext } from '../../../common/contextkeys.js';

export const CONNECT_LOCAL_DOCX_COMMAND_ID = 'sessions.docs.connectLocal';

/** A Word application connection never falls back to opening a disk copy. */
export function docsConnectorAction(accessor: ServicesAccessor, installation: ExtensionsInstalledPackage) {
	if (installation.package.id !== 'marketplace.docs@ash' || installation.state !== 'installed') return undefined;
	const connector = installation.capabilities.find(item => item.kind === 'connector' && (item.id === 'word-app' || item.id === 'local-docx'));
	if (!connector || connector.contractVersion !== '1' || connector.authenticationProvider !== null) return undefined;
	const context = accessor.get(IContextKeyService);
	if (context.getValue(AgentWindowModeContext.key) === 'code') return undefined;
	const extensions = accessor.get(IExtensionManagementService);
	const commands = accessor.get(ICommandService);
	const application = connector.id === 'word-app';
	const available = !application || !!accessor.getOptional(INativeHostService)?.wordApplication;
	const word = application && available ? accessor.get(IWordConnection) : undefined;
	let label = localize({ bundle: 'ash.docs', key: 'connectLocal' }, 'Connect Local Word Document…');
	let status = localize({ bundle: 'ash.docs', key: 'localConnectorStatus' }, 'Select a Word document to edit in Chat. Changes save automatically to the original file.');
	if (application) {
		label = localize({ bundle: 'ash.docs', key: 'wordConnect' }, 'Connect Microsoft Word…');
		status = localize({ bundle: 'ash.docs', key: 'wordStatus' }, 'Open a document in the Microsoft Word desktop app on Windows, then connect to edit it in Chat.');
		if (word?.name) {
			label = localize({ bundle: 'ash.docs', key: 'wordDisconnect' }, 'Disconnect Microsoft Word');
			status = localize({ bundle: 'ash.docs', key: 'wordConnected' }, 'Connected to “{0}” in Microsoft Word.', word.name);
		}
	}
	return {
		name: application ? localize({ bundle: 'ash.docs', key: 'wordApplication' }, 'Microsoft Word')
			: localize({ bundle: 'ash.docs', key: 'localWordDocument' }, 'Local Word document'),
		label, status, available,
		serverLabel: (id: string) => id === 'docs' ? localize({ bundle: 'ash.docs', key: 'offlineReader' }, 'Optional read-only tool (Python)') : undefined,
		async run(isCurrent: () => boolean): Promise<void> {
			if (!available || !isCurrent() || context.getValue(AgentWindowModeContext.key) === 'code') { return; }
			if (word?.name) { await word.disconnect(); return; }
			const { lease, spec } = await extensions.acquireCapability(connector.reference.id);
			try {
				if (!isCurrent() || context.getValue(AgentWindowModeContext.key) === 'code') return;
				if (lease.installationId !== installation.installationId || lease.capability.id !== connector.reference.id
					|| spec.kind !== 'connector' || spec.contractVersion !== '1' || spec.authenticationProvider !== null || spec.mcp !== null) {
					throw new Error(localize({ bundle: 'ash.docs', key: 'connectorUnavailable' }, 'The local Word connector is unavailable. Reopen the Docs plugin and try again.'));
				}
				if (word) {
					await word.connect(installation, connector.reference.id, () => isCurrent() && context.getValue(AgentWindowModeContext.key) !== 'code');
				} else {
					await commands.executeCommand(CONNECT_LOCAL_DOCX_COMMAND_ID);
				}
			} finally {
				await extensions.releaseCapability(lease.id);
			}
		},
	};
}

export async function createDocsDocument(accessor: ServicesAccessor, title = localize('document.untitled', 'Untitled')): Promise<void> {
	await createDocsOpener(accessor)(newDocsResource(title));
}

const activeDocsKey = 'sessions.docs.activeDocument';

export function restoredDocsResource(storage: IStorageService): URI | undefined {
	const saved = storage.get(activeDocsKey, StorageScope.WORKSPACE);
	if (!saved) return undefined;
	const resource = URI.parse(saved);
	if (isLocalDocx(resource)) return resource;
	if (![Schemas.file, Schemas.untitled, Schemas.vscodeUserData].includes(resource.scheme) || !/\.md$/iu.test(resource.path)) return undefined;
	return resource;
}

export function newDocsResource(name: string): URI {
	return URI.from({ scheme: 'untitled', path: `/${generateUuid()}/${name}.md` });
}

export async function createDocsDraftFile(accessor: ServicesAccessor, filename: string, content = ''): Promise<URI> {
	const files = accessor.get(IFileService);
	const profiles = accessor.get(IUserDataProfileService);
	const workspace = accessor.get(IWorkspaceContextService);
	const home = URI.joinPath(getArtifactDraftHome(profiles.currentProfile.location, workspace.getWorkspace().id), 'docs', generateUuid());
	await files.createDirectory(home);
	const resource = URI.joinPath(home, filename);
	await files.writeFile({ resource, content }, { create: true, overwrite: false });
	return resource;
}

export function createDocsOpener(accessor: ServicesAccessor) {
	const storage = accessor.get(IStorageService);
	const agentWindow = accessor.get(IAgentWindowService);
	const instantiation = accessor.get(IInstantiationService);
	const remember = (resource: URI) => storage.store(activeDocsKey, resource.toString(), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	return async (resource: URI, options: { source?: 'restore'; label?: string; initialText?: string; } = {}) => {
		const connected = isLocalDocx(resource);
		if (!connected && !/\.md$/iu.test(resource.path)) throw new Error(localize({ bundle: 'ash.docs', key: 'unsupportedImport' }, 'This document contains content that Docs cannot import.'));
		const draftSource = resource.scheme === Schemas.untitled ? resource : undefined;
		// Chat drafts have an internal file identity before editing; export chooses a separate destination.
		if (resource.scheme === Schemas.untitled) {
			const backups = instantiation.invokeFunction(accessor => accessor.get(IWorkingCopyBackupService));
			const backup = await backups.resolve(resource);
			const content = options.initialText ?? backup?.content ?? '';
			const target = await instantiation.invokeFunction(createDocsDraftFile, basename(resource), content);
			options = { ...options, label: options.label ?? basename(resource), initialText: undefined };
			resource = target;
		}
		const source = { resource, label: options.label, initialText: options.initialText };
		const input = connected ? createDocxInput(source) : createArkdownDocsInput(source);
		const sessionEntry = instantiation.invokeFunction(boundArtifactSessionEntry, resource);
		const entry = {
			...artifactDetailEntry, ...sessionEntry, id: 'docs',
			restoreCommand: 'sessions.restore.docs',
			editorInput: input,
			onEditorInputReplaced: (previous: IResourceEditorInput, replacement: IResourceEditorInput) => {
				if (storage.get(activeDocsKey, StorageScope.WORKSPACE) === previous.resource.toString()) remember(replacement.resource);
			},
		} as const;
		await agentWindow.openEntry(entry, () => {
			remember(input.resource);
			return entry;
		}, { source: options.source });
		if (draftSource) {
			await storage.flush();
			await instantiation.invokeFunction(accessor => accessor.get(IWorkingCopyBackupService)).delete(draftSource);
		}
	};
}
