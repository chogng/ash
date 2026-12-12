import { IDocsService } from '../common/docsService.js';
import { isLocalDocx } from '../common/docs.js';
import { Event } from '../../../../base/common/event.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { artifactSessionBindingKeyPrefix, readArtifactSessionBindings, EXTERNAL_DOCUMENT_SCHEME } from '../../../common/artifactSessionBinding.js';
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
	const { resource, contentType } = input;
	return (contentType === 'text/markdown' || /\.md$/iu.test(resource.path))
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
			const cards: ArtifactCard[] = generated.files.filter(file => file.contentType === 'text/markdown').map(file => ({
				title: file.title, owner: 'you', resource: file.resource, createdAt: file.createdAt,
				kind: 'docs',
				detail: file.contentType === 'text/markdown' ? localize('sessions.artifacts.markdown', 'Markdown') : file.contentType,
				artifactResource: file.resource.toString(),
				command: { id: OPEN_ARTIFACT_CONVERSATION_COMMAND_ID, args: [file.id] },
			}));
			const documents = new Set<string>();
			for (const binding of readArtifactSessionBindings(storage)) {
				if (binding.kind !== 'docs' || binding.resource.scheme === EXTERNAL_DOCUMENT_SCHEME || generated.hasResource(binding.resource)) continue;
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
					title: input.label ?? basename(input.resource).replace(/\.md$/iu, ''),
					kind: 'docs', owner: 'you', resource: input.resource,
					detail: getArtifactTitle('docs'),
					command: { id: OPEN_DOCS_ARTIFACT_COMMAND_ID, args: [identity] },
				});
			}
			return cards;
		}),
	};
});
