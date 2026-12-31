import { managedArtifactId } from '../../artifact/common/artifactStorage.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { IWorkingCopyService } from '../../../../workbench/services/workingCopy/common/workingCopyService.js';
import { IUserDataProfileService } from '../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { DOCS_EDITOR_ID, isLocalDocx } from '../common/docs.js';
import { DocsWorkingCopy } from './docsWorkingCopy.js';
import { resolveUntitledArtifact, isUntitledArtifact } from '../../../../workbench/contrib/sessions/common/untitledArtifact.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { dirname } from '../../../../base/common/resources.js';
import type { URI } from '../../../../base/common/uri.js';
import { artifactUnavailable, mismatchedEdit, registerArtifactDraftProvider, revisionConflict } from '../../artifact/common/artifactDraftService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { shareCommand } from '../../share/browser/share.js';
import { exportDocsCard } from './docsExport.js';
import { docsCardShareSource } from './docsShare.js';
import { CREATE_DOCS_ARTIFACT_DRAFT_COMMAND_ID, OPEN_DOCS_ARTIFACT_COMMAND_ID } from '../../../common/sessionCommands.js';

function assertCardResource(accessor: ServicesAccessor, resource: URI): void {
	if (!managedArtifactId('docs', resource, accessor.get(IUserDataProfileService).currentProfile.location)) throw artifactUnavailable();
}

registerArtifactDraftProvider('docs', {
	async create(accessor, content) {
		if (content.type !== 'blank' && (content.type !== 'document' || !content.text.trim())) throw new Error('Expected a nonempty document.');
		const files = accessor.get(IFileService);
		const storage = accessor.get(IStorageService);
		const resource = await accessor.get(ICommandService).executeCommand<URI>(CREATE_DOCS_ARTIFACT_DRAFT_COMMAND_ID, content.type === 'blank' ? '' : content.text);
		return { resource, discard: async () => isUntitledArtifact(storage, resource) ? resolveUntitledArtifact(storage, resource, false) : files.delete(dirname(resource), 'ignore', 'recursive') };
	},
	async withContent(accessor, { resource, signal, createdThisTurn, recordBefore, recordSaved }, run) {
		const location = accessor.get(IUserDataProfileService).currentProfile.location;
		const copies = accessor.get(IWorkingCopyService);
		const managed = managedArtifactId('docs', resource, location);
		if (!isLocalDocx(resource) && !managed) {
			throw artifactUnavailable();
		}
		// Only this host's creating turn may lease a managed draft without an editor.
		// A persisted path or an arbitrary local DOCX is never enough to grant access.
		const connected = () => copies.get({ resource, typeId: DOCS_EDITOR_ID });
		const owned = createdThisTurn && !!managed;
		const editor = connected();
		using background = !editor && owned ? await DocsWorkingCopy.open(resource, accessor.get(IFileService),
			accessor.get(IEditorPart).domNode.ownerDocument, signal, true, accessor.get(IStorageService)) : undefined;
		const copy = editor ?? background;
		if (!(copy instanceof DocsWorkingCopy) || copy.hasExternalChange || background && connected()) {
			return run(undefined);
		}
		const currentVersion = () => owned && !copy.isDirty ? copy.savedRevision : copy.editVersion;
		const version = copy.editVersion;
		const source = copy.model.getValue();
		return await run({
			content: source, version: currentVersion(), format: 'docx',
			commit: async edit => {
				if (edit.type !== 'editBoundDocument') throw mismatchedEdit();
				if (copy.supportsVersions) await recordBefore(source);
				if (background && connected()) throw revisionConflict();
				const content = await copy.editFromChat(version, edit.edits, signal);
				const savedVersion = currentVersion();
				if (copy.supportsVersions) await recordSaved(content);
				return { content, version: savedVersion };
			},
		});
	},
	open: (commands, resource, title, source) => commands.executeCommand(OPEN_DOCS_ARTIFACT_COMMAND_ID, resource.toString(), title, source),
	async export(accessor, resource, title, isCurrent) {
		assertCardResource(accessor, resource);
		await exportDocsCard(accessor.get(IInstantiationService), resource, title, isCurrent);
	},
	async share(accessor, resource, title, isCurrent) {
		assertCardResource(accessor, resource);
		const source = docsCardShareSource(accessor.get(IInstantiationService), resource, title, isCurrent);
		await accessor.get(ICommandService).executeCommand(shareCommand.id, source);
	},
});
