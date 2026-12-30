import { registerUntitledArtifact, rememberArtifact } from '../../../../workbench/contrib/sessions/common/untitledArtifact.js';
import { activeDocsKey, artifactDraftHome, managedArtifactId } from '../../artifact/common/artifactStorage.js';
import { IUserDataProfileService } from '../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { IWorkingCopyBackupService } from '../../../../workbench/services/workingCopy/common/workingCopyBackupService.js';
import type { Event } from '../../../../base/common/event.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { basename, extUri } from '../../../../base/common/resources.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { localize } from '../../../../nls.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { IAgentWindowService, type IAgentWindowEntry } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { artifactDetailEntry, artifactPropertiesContainerId } from '../../artifact/common/artifactWorkspace.js';
import { createDocsInput } from './docsEditorInput.js';
import { createDocsPackage } from './docsWriter.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { isDocsResource } from '../common/docs.js';
import { artifactChatEntry, sessionEntryForBinding } from '../../artifact/browser/artifactSessionEntry.js';
import { readArtifactSessionBindings } from '../../../../workbench/contrib/sessions/common/artifactSessionBinding.js';

export const docsTitlePrefix = 'sessions.artifacts.documentTitle.';
export const CONNECT_LOCAL_DOCX_COMMAND_ID = 'sessions.docs.connectLocal';

export async function createDocsDocument(accessor: ServicesAccessor): Promise<void> {
	await createDocsOpener(accessor)(newDocsResource(localize('document.untitled', 'Untitled')));
}

export function restoredDocsResource(storage: IStorageService): URI | undefined {
	const saved = storage.get(activeDocsKey, StorageScope.WORKSPACE);
	if (!saved) return undefined;
	const resource = URI.parse(saved);
	if (isDocsResource(resource)) return resource;
	if (![Schemas.file, Schemas.untitled, Schemas.vscodeUserData].includes(resource.scheme) || !/\.md$/iu.test(resource.path)) return undefined;
	return resource;
}

export function newDocsResource(name: string): URI {
	return URI.from({ scheme: 'untitled', path: `/${generateUuid()}/${name}.docx` });
}

export async function createDocsDraftFile(accessor: ServicesAccessor, filename: string, content: string | Uint8Array = ''): Promise<URI> {
	const files = accessor.get(IFileService);
	const profiles = accessor.get(IUserDataProfileService);
	const home = artifactDraftHome(profiles.currentProfile.location, 'docs').joinPathSegment(generateUuid());
	const resource = URI.joinPath(home, filename);
	if (typeof content === 'string' && !content.trim() && /\.docx$/iu.test(filename)) {
		registerUntitledArtifact(accessor.get(IStorageService), resource, () => true);
		return resource;
	}
	const bytes = typeof content === 'string' ? createDocsPackage(content, accessor.get(IEditorPart).domNode.ownerDocument) : content;
	await files.createDirectory(home);
	await files.writeFileBytes(resource, bytes, { create: true, overwrite: false });
	return resource;
}

export function createDocsOpener(accessor: ServicesAccessor) {
	const storage = accessor.get(IStorageService);
	const agentWindow = accessor.get(IAgentWindowService);
	const instantiation = accessor.get(IInstantiationService);
	return async (resource: URI, options: { source?: 'restore' | 'link'; label?: string; initialText?: string; bytes?: Uint8Array; } = {}) => {
		const draft = resource.scheme === Schemas.untitled && /\.docx$/iu.test(resource.path);
		if (!draft && !isDocsResource(resource) && !/\.md$/iu.test(resource.path)) {
			throw new Error(localize({ bundle: 'ash.docs', key: 'unsupportedImport' }, 'This document contains content that Docs cannot import.'));
		}
		const draftSource = draft ? resource : undefined;
		// Chat drafts have an internal file identity before editing; export chooses a separate destination.
		if (draftSource) {
			const backups = instantiation.invokeFunction(accessor => accessor.get(IWorkingCopyBackupService));
			const backup = await backups.resolve(resource);
			const content = options.bytes ?? options.initialText ?? backup?.content ?? '';
			const target = await instantiation.invokeFunction(createDocsDraftFile, basename(resource), content);
			options = { ...options, label: options.label ?? basename(resource), initialText: undefined };
			resource = target;
		}
		const source = { resource, label: options.label, initialText: options.initialText };
		const entry = instantiation.invokeFunction(docsEntry, source);
		await agentWindow.openEntry(entry, undefined, { source: options.source });
		if (draftSource) {
			await storage.flush();
			await instantiation.invokeFunction(accessor => accessor.get(IWorkingCopyBackupService)).delete(draftSource);
		}
	};
}

export function resolveDocsInput(storage: IStorageService, source: IResourceEditorInput) {
	const binding = readArtifactSessionBindings(storage).find(item => item.kind === 'docs' && extUri.isEqual(item.resource, source.resource));
	const key = docsTitlePrefix + source.resource.toString();
	const onDidChangeLabel: Event<void> = listener => storage.onDidChangeValue(event => {
		if (event.scope === StorageScope.WORKSPACE && event.key === key) listener();
	});
	const editorInput: IResourceEditorInput = {
		...createDocsInput(source),
		// A link or saved tab can carry the draft's internal filename as its label.
		get label() { return storage.get(key, StorageScope.WORKSPACE) ?? binding?.creation?.title ?? source.label; },
		onDidChangeLabel,
	};
	return { binding, editorInput };
}

export function docsChatTarget(accessor: ServicesAccessor, resource: URI) {
	const profile = accessor.getOptional(IUserDataProfileService)?.currentProfile.location;
	const documentId = profile && managedArtifactId('docs', resource, profile);
	return documentId ? { kind: 'docs' as const, resource, documentId } : undefined;
}

export function docsEntry(accessor: ServicesAccessor, source: IResourceEditorInput): IAgentWindowEntry {
	const storage = accessor.get(IStorageService);
	const { binding, editorInput } = resolveDocsInput(storage, source);
	const remember = (resource: URI) => rememberArtifact(storage, activeDocsKey, resource);
	const target = !binding && docsChatTarget(accessor, source.resource);
	const chat = target ? artifactChatEntry(accessor, target)
		: sessionEntryForBinding(accessor, binding);
	return {
		...artifactDetailEntry, ...chat, id: 'docs',
		detailsContainerId: artifactPropertiesContainerId('docs'),
		restoreCommand: 'sessions.restore.docs',
		editorInput,
		onDidActivateEditor: current => remember(current.resource),
		onEditorInputReplaced: (previous, replacement) => {
			if (storage.get(activeDocsKey, StorageScope.WORKSPACE) === previous.resource.toString()) remember(replacement.resource);
		},
	};
}
