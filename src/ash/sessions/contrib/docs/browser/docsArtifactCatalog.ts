import type { URI } from '../../../../base/common/uri.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { exportDocsFile } from './docsImportExport.js';
import { docsExportActions, docsShareSource } from './docsShare.js';
import { isUntitledArtifact, onDidResolveUntitledArtifact } from '../../../../workbench/contrib/sessions/common/untitledArtifact.js';
import { isUUID } from '../../../../base/common/uuid.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IUserDataProfileService } from '../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { IWorkingCopyService } from '../../../../workbench/services/workingCopy/common/workingCopyService.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ArtifactVersionHistory } from '../../artifact/browser/artifactVersionHistory.js';
import { getArtifactDraftHome } from '../../artifact/browser/artifactStorage.js';
import { openArtifactCommands } from '../../artifact/common/artifactWorkspace.js';
import { createDocsDraftFile, createDocsOpener, docsTitlePrefix } from './documentActions.js';
import { decodeDocsDocument, DocsWorkingCopy } from './docsWorkingCopy.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { h } from '../../../../base/browser/dom.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { readDocxPackage, word } from './docsPackage.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IDocsService } from '../common/docsService.js';
import { DOCS_EDITOR_ID, DOCX_CONTENT_TYPE, DOCX_MAX_BYTES, isDocsResource, isLocalDocx } from '../common/docs.js';
import { Event } from '../../../../base/common/event.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { artifactSessionBindingKeyPrefix, readArtifactSessionBindings, updateCreatedArtifactTitle } from '../../../../workbench/contrib/sessions/common/artifactSessionBinding.js';
import { localize } from '../../../../nls.js';
import { IArtifactCatalogService } from '../../../../workbench/services/artifactCatalog/common/artifactCatalogService.js';
import { OPEN_DOCS_ARTIFACT_COMMAND_ID } from '../../../common/sessionCommands.js';
import { basename, dirname, extUri } from '../../../../base/common/resources.js';
import { observableFromEvent } from '../../../../base/common/observable.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { registerArtifactCatalogSource, type ArtifactCard } from '../../artifact/browser/artifactWorkspaceRegistry.js';
import './docsPreview.css';

export function isRetainedDocsInput(input: IResourceEditorInput, generated: IArtifactCatalogService, docs: IDocsService): boolean {
	const { resource } = input;
	return (isDocsResource(resource) || input.editorId === DOCS_EDITOR_ID && /\.md$/iu.test(resource.path))
		&& !docs.isProfileDocumentPath(resource) && !generated.hasResource(resource);
}

// Links name only a catalog ID. Never interpret a URL parameter as a document path.
CommandsRegistry.register(openArtifactCommands.docs, async (accessor, id) => {
	if (typeof id !== 'string') return false;
	if (isUUID(id)) {
		const docs = accessor.get(IDocsService);
		const open = createDocsOpener(accessor);
		await docs.refreshDrafts();
		const draft = docs.drafts.find(resource => basename(dirname(resource)) === id);
		if (!draft) return false;
		await open(draft, { label: basename(draft) });
	} else {
		if (!/^[a-f0-9]{64}$/u.test(id)) return false;
		await accessor.get(ICommandService).executeCommand(openPublishedDocument, id);
	}
	return true;
});

const openPublishedDocument = 'sessions.docs.openPublishedDocument';

// Resolve the current account's catalog entry even when the original chat has been deleted.
CommandsRegistry.register(openPublishedDocument, async (accessor, id) => {
	if (typeof id !== 'string' || !/^[a-f0-9]{64}$/u.test(id)) throw new TypeError('Invalid generated file identity');
	const catalog = accessor.get(IArtifactCatalogService);
	const opener = accessor.get(IOpenerService);
	await catalog.refresh();
	const file = catalog.files.find(entry => entry.id === id && entry.contentType === DOCX_CONTENT_TYPE && isDocsResource(entry.resource));
	if (!file || !await opener.open(file.resource, { fromUserGesture: true })) {
		throw new Error(localize({ bundle: 'ash.artifacts', key: 'artifactUnavailable' }, 'This artifact is unavailable.'));
	}
});

registerArtifactCatalogSource(accessor => {
	const editors = accessor.get(IEditorPart);
	const files = accessor.get(IFileService);
	async function createPreview(this: ArtifactCard, owner: Document, signal: AbortSignal) {
		if (!this.resource || !isDocsResource(this.resource)) return undefined;
		const { bytes } = await files.readFileBytes(this.resource, { size: DOCX_MAX_BYTES });
		if (signal.aborted) return undefined;
		const { body } = await readDocxPackage(bytes, owner, signal);
		const page = h(owner, 'span', { className: 'ash-artifacts-document' });
		for (const paragraph of body.getElementsByTagNameNS(word, 'p')) {
			const text = Array.from(paragraph.getElementsByTagNameNS(word, 't'), run => run.textContent).join('').trim();
			if (text) page.append(h(owner, 'span', {}, text.slice(0, 240)));
			if (page.childElementCount === 6) break;
		}
		return page.childElementCount ? page : undefined;
	}
	const generated = accessor.get(IArtifactCatalogService);
	const docs = accessor.get(IDocsService);
	const storage = accessor.get(IStorageService);
	const services = accessor.get(IInstantiationService);
	const profile = accessor.get(IUserDataProfileService).currentProfile.location;
	const home = getArtifactDraftHome(profile);
	const draftHome = home.joinPathSegment('docs');
	// Keep action references stable when an unrelated editor or catalog entry changes.
	async function rename(this: ArtifactCard, title: string) {
		const resource = this.resource!;
		storage.store(docsTitlePrefix + resource.toString(), title, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		updateCreatedArtifactTitle(storage, resource, title);
	}
	async function documentBytes(resource: URI, signal: AbortSignal, duplicate = false) {
		const working = services.get(IWorkingCopyService).get(resource).find(copy => copy.isDirty);
		return working instanceof DocsWorkingCopy ? working.serialize(signal, duplicate)
			: working?.backupKind === 'text' ? new TextEncoder().encode(working.backup())
				: (await files.readFileBytes(resource, { size: DOCX_MAX_BYTES })).bytes;
	}
	async function duplicate(this: ArtifactCard, title: string) {
		const resource = this.resource!;
		const bytes = await documentBytes(resource, new AbortController().signal, true);
		const copy = await services.invokeFunction(createDocsDraftFile, isDocsResource(resource) ? 'document.docx' : 'document.md', bytes);
		storage.store(docsTitlePrefix + copy.toString(), title, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		await docs.refreshDrafts();
	}
	async function remove(this: ArtifactCard) {
		const resource = this.resource!;
		if (this.artifactResource) {
			const file = generated.files.find(entry => entry.resource.toString() === this.artifactResource && this.workspaceKey === `docs:${entry.id}`);
			if (!file || !await generated.removeDocument(file.source.sessionId, file.id)) {
				throw new Error(localize({ bundle: 'ash.artifacts', key: 'artifactUnavailable' }, 'This artifact is unavailable.'));
			}
		} else {
			await files.delete(resource, 'ignore', 'fileOrEmptyDirectory');
			if (!(await files.readDirectory(dirname(resource))).length) await files.delete(dirname(resource), 'ignore', 'fileOrEmptyDirectory');
			await docs.refreshDrafts();
		}
		storage.remove(docsTitlePrefix + resource.toString(), StorageScope.WORKSPACE);
		await new ArtifactVersionHistory(files, home, resource).remove();
	}
	function documentCard(card: ArtifactCard): ArtifactCard {
		const resource = card.resource!;
		const id = basename(dirname(resource));
		const title = storage.get(docsTitlePrefix + resource.toString(), StorageScope.WORKSPACE) ?? card.title;
		async function read(signal: AbortSignal) {
			const working = services.get(IWorkingCopyService).get(resource).find(copy => copy.isDirty);
			if (working instanceof DocsWorkingCopy) return working.model.getValue();
			if (working?.backupKind === 'text') return working.backup();
			if (!isDocsResource(resource)) return (await files.readFile(resource)).content;
			const { bytes } = await files.readFileBytes(resource, { size: DOCX_MAX_BYTES });
			return (await decodeDocsDocument(bytes, extUri.isEqualOrParent(resource, profile), mainWindow.document, signal)).source;
		}
		const draft = isUUID(id) && extUri.isEqual(dirname(dirname(resource)), draftHome);
		return {
			...card, previewLayout: 'page', watchPreviewResource: true, createPreview, rename, duplicate,
			title, shareSource: docsShareSource(resource, () => title, read, docsExportActions(async format => {
				const signal = new AbortController().signal;
				const source = format === 'docx' && isDocsResource(resource) ? await documentBytes(resource, signal) : await read(signal);
				await services.invokeFunction(exportDocsFile, source, resource, format, mainWindow.document, () => true);
			})),
			workspaceKey: draft ? `docs:${id}` : card.workspaceKey,
			delete: draft ? remove : card.delete,
		};
	}
	const bindingsChanged: Event<void> = listener => storage.onDidChangeValue(event => {
		if (event.scope === StorageScope.WORKSPACE && (event.key.startsWith(artifactSessionBindingKeyPrefix) || event.key.startsWith(docsTitlePrefix))) listener();
	});
	return {
		isRestoring: observableFromEvent(generated, generated.onDidChange, () => generated.loading),
		error: observableFromEvent(docs, Event.any(generated.onDidChange, docs.onDidChange), () => generated.error ?? docs.error),
		cards: observableFromEvent(editors, Event.any(editors.onDidChangeEditors, generated.onDidChange, docs.onDidChange, bindingsChanged, onDidResolveUntitledArtifact), () => {
			const cards: ArtifactCard[] = generated.files.filter(file => file.contentType === DOCX_CONTENT_TYPE && isDocsResource(file.resource)).map(file => ({
				title: file.title, owner: 'you', resource: file.resource, createdAt: file.createdAt,
				kind: 'docs',
				detail: localize('document.output.docx', 'Word document (DOCX)'),
				artifactResource: file.resource.toString(), workspaceKey: `docs:${file.id}`,
				delete: file.source.providerId === LOCAL_AGENT_HOST_PROVIDER_ID && file.source.accountId === null && file.source.partId === 'markdown'
					? remove : undefined,
				command: { id: openPublishedDocument, args: [file.id] },
			}));
			const documents = new Set<string>();
			for (const binding of readArtifactSessionBindings(storage)) {
				if (binding.kind !== 'docs' || isUntitledArtifact(storage, binding.resource) || !isDocsResource(binding.resource) || generated.hasResource(binding.resource)) continue;
				const identity = binding.resource.toString();
				if (documents.has(identity)) continue;
				documents.add(identity);
				cards.push({
					title: binding.creation?.title ?? (isLocalDocx(binding.resource) ? basename(binding.resource) : localize('sessions.artifacts.untitled', 'Untitled {0}', getArtifactTitle('docs'))),
					kind: 'docs', owner: 'you', resource: binding.resource, detail: getArtifactTitle('docs'),
					command: { id: OPEN_DOCS_ARTIFACT_COMMAND_ID, args: [identity] },
				});
			}
			for (const input of editors.groups.flatMap(group => group.editors.map(editor => editor.input))) {
				if (!isRetainedDocsInput(input, generated, docs)) continue;
				// Code and Artifacts can display the same working copy in separate editor groups.
				if (isUntitledArtifact(storage, input.resource)) continue;
				const identity = input.resource.toString();
				if (documents.has(identity)) continue;
				documents.add(identity);
				cards.push({
					title: input.label ?? basename(input.resource).replace(/\.docx$/iu, ''),
					kind: 'docs', owner: 'you', resource: input.resource,
					detail: getArtifactTitle('docs'),
					command: { id: OPEN_DOCS_ARTIFACT_COMMAND_ID, args: [identity] },
				});
			}
			for (const resource of docs.drafts) {
				const identity = resource.toString();
				if (isUntitledArtifact(storage, resource) || documents.has(identity) || generated.hasResource(resource)) continue;
				cards.push({
					title: basename(resource) === 'document.docx' ? localize('sessions.artifacts.untitledDocument', 'Untitled document') : basename(resource).replace(/\.docx$/iu, ''),
					kind: 'docs', owner: 'you', resource, detail: getArtifactTitle('docs'),
					command: { id: OPEN_DOCS_ARTIFACT_COMMAND_ID, args: [identity] },
				});
			}
			return cards.map(documentCard);
		}),
	};
});
