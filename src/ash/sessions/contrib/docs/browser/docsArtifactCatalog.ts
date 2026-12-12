import { IDocsService } from '../common/docsService.js';
import { DOCS_EDITOR_ID, DOCX_CONTENT_TYPE, isDocsResource, isLocalDocx } from '../common/docs.js';
import { Event } from '../../../../base/common/event.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { artifactSessionBindingKeyPrefix, readArtifactSessionBindings } from '../../../common/artifactSessionBinding.js';
import { localize } from '../../../../nls.js';
import { IArtifactCatalogService } from '../../../../workbench/services/artifactCatalog/common/artifactCatalogService.js';
import { OPEN_ARTIFACT_CONVERSATION_COMMAND_ID, OPEN_DOCS_ARTIFACT_COMMAND_ID } from '../../../common/sessionCommands.js';
import { basename } from '../../../../base/common/resources.js';
import { observableFromEvent } from '../../../../base/common/observable.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { getArtifactTitle } from '../../artifact/browser/artifactKindPresentation.js';
import { registerArtifactCatalogSource, type ArtifactCard } from '../../artifact/browser/artifactWorkspaceRegistry.js';

export function isRetainedDocsInput(input: IResourceEditorInput, generated: IArtifactCatalogService, docs: IDocsService): boolean {
	const { resource } = input;
	return (isDocsResource(resource) || input.editorId === DOCS_EDITOR_ID && /\.md$/iu.test(resource.path))
		&& !docs.isProfileDocumentPath(resource) && !generated.hasResource(resource);
}

registerArtifactCatalogSource(accessor => {
	const editors = accessor.get(IEditorPart);
	const generated = accessor.get(IArtifactCatalogService);
	const docs = accessor.get(IDocsService);
	const storage = accessor.get(IStorageService);
	const bindingsChanged: Event<void> = listener => storage.onDidChangeValue(event => {
		if (event.scope === StorageScope.WORKSPACE && event.key.startsWith(artifactSessionBindingKeyPrefix)) listener();
	});
	return {
		isRestoring: observableFromEvent(generated, generated.onDidChange, () => generated.loading),
		error: observableFromEvent(docs, Event.any(generated.onDidChange, docs.onDidChange), () => generated.error ?? docs.error),
		cards: observableFromEvent(editors, Event.any(editors.onDidChangeEditors, generated.onDidChange, docs.onDidChange, bindingsChanged), () => {
			const cards: ArtifactCard[] = generated.files.filter(file => file.contentType === DOCX_CONTENT_TYPE && isDocsResource(file.resource)).map(file => ({
				title: file.title, owner: 'you', resource: file.resource, createdAt: file.createdAt,
				kind: 'docs',
				detail: localize('document.output.docx', 'Word document (DOCX)'),
				artifactResource: file.resource.toString(),
				command: { id: OPEN_ARTIFACT_CONVERSATION_COMMAND_ID, args: [file.id] },
			}));
			const documents = new Set<string>();
			for (const binding of readArtifactSessionBindings(storage)) {
				if (binding.kind !== 'docs' || !isDocsResource(binding.resource) || generated.hasResource(binding.resource)) continue;
				const identity = binding.resource.toString();
				documents.add(identity);
				cards.push({
					title: isLocalDocx(binding.resource) ? basename(binding.resource) : localize('sessions.artifacts.untitled', 'Untitled {0}', getArtifactTitle('docs')),
					kind: 'docs', owner: 'you', resource: binding.resource, detail: getArtifactTitle('docs'),
					command: { id: OPEN_DOCS_ARTIFACT_COMMAND_ID, args: [identity] },
				});
			}
			for (const input of editors.groups.flatMap(group => group.editors.map(editor => editor.input))) {
				if (!isRetainedDocsInput(input, generated, docs)) continue;
				// Code and Artifacts can display the same working copy in separate editor groups.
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
			return cards;
		}),
	};
});
