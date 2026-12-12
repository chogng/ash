import { CancellationError } from '../../../../base/common/errors.js';
import { combinedDisposable, Disposable } from '../../../../base/common/lifecycle.js';
import { observableFromEvent, type IObservable } from '../../../../base/common/observable.js';
import { extname } from '../../../../base/common/path.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { projectMaterialFilesLocation, projectMaterialFilesScheme, resolveProjectMaterialFilesDirectory, type ProjectMaterialFilesConfiguration, type ProjectMaterialFilesDirectory } from '../../../../platform/projects/common/projectMaterialFiles.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import type { IEditorIdentifier } from '../../../../workbench/common/editor.js';
import { IWorkbenchEnvironmentService } from '../../../../workbench/services/environment/common/environmentService.js';
import { IHistoryService } from '../../../../workbench/services/history/common/history.js';
import { retireDocumentConversation } from '../../chat/browser/documentConversation.js';
import { IPdfWorkingCopyService } from '../../pdf/browser/pdfWorkingCopyService.js';
import { ProjectMaterialFileOperations, ProjectMaterialFiles } from './projectMaterialFiles.js';

export const IProjectMaterialFileService = createServiceIdentifier<IProjectMaterialFileService>('projectMaterialFileService');
export interface IProjectMaterialFileService {
	readonly directory: IObservable<ProjectMaterialFilesDirectory | undefined>;
	copies(key: string, directory?: ProjectMaterialFilesDirectory): ProjectMaterialFiles | undefined;
	removeCopy(copies: ProjectMaterialFiles, file: { readonly id: string; readonly name: string; }, replacement?: URI): Promise<void>;
	readCopyForTransfer(copies: ProjectMaterialFiles, file: { readonly id: string; readonly name: string; }): Promise<Uint8Array | undefined>;
}

export class ProjectMaterialFileService extends Disposable implements IProjectMaterialFileService {
	readonly directory: IObservable<ProjectMaterialFilesDirectory | undefined>;
	private readonly operations: ProjectMaterialFileOperations;

	constructor(
		@IFileService private readonly files: IFileService,
		@IWorkbenchEnvironmentService environment: IWorkbenchEnvironmentService,
		@IConfigurationService configuration: IConfigurationService,
		@IEditorPart private readonly editors: IEditorPart,
		@IPdfWorkingCopyService private readonly pdfWorkingCopies: IPdfWorkingCopyService,
		@IHistoryService private readonly history: IHistoryService,
		@IStorageService private readonly storage: IStorageService,
	) {
		super();
		this.operations = this._register(new ProjectMaterialFileOperations(files));
		this.directory = observableFromEvent(this, listener => combinedDisposable(
			configuration.onDidChangeConfiguration(event => {
				if (event.affectsConfiguration(projectMaterialFilesLocation)) listener(undefined);
			}),
			files.onDidChangeFileSystemProviderRegistrations(event => {
				if (event.scheme === projectMaterialFilesScheme) listener(undefined);
			}),
		), () => {
			const profile = environment.userRoamingDataHome;
			return profile && files.hasProvider(URI.from({ scheme: projectMaterialFilesScheme }))
				? resolveProjectMaterialFilesDirectory(profile, configuration.getValue<ProjectMaterialFilesConfiguration>(projectMaterialFilesLocation)) : undefined;
		});
	}

	public copies(key: string, directory = this.directory.get()): ProjectMaterialFiles | undefined {
		return directory ? new ProjectMaterialFiles(this.operations, directory, key) : undefined;
	}

	public removeCopy(copies: ProjectMaterialFiles, file: { readonly id: string; readonly name: string; }, replacement?: URI): Promise<void> {
		return copies.remove(file, async resource => {
			const editors = this.editorsFor(resource);
			if (editors.length) await this.editors.closeAllEditors({ skipConfirmation: true, reason: 'reset' }, editors);
			this.history.remove(resource);
			if (extname(resource.path).toLowerCase() === '.pdf') {
				await this.pdfWorkingCopies.discardBackup(resource);
				retireDocumentConversation(this.storage, resource, replacement);
			}
		});
	}

	public readCopyForTransfer(copies: ProjectMaterialFiles, file: { readonly id: string; readonly name: string; }): Promise<Uint8Array | undefined> {
		return copies.read(file, async resource => {
			await this.prepareTransfer(resource);
			return (await this.files.readFileBytes(resource)).bytes;
		});
	}

	private async prepareTransfer(resource: URI): Promise<void> {
		const editors = this.editorsFor(resource);
		if (editors.length && !await this.editors.closeAllEditors({ reason: 'reset' }, editors)) throw new CancellationError();
		if (!editors.length && extname(resource.path).toLowerCase() === '.pdf' && await this.pdfWorkingCopies.backups.resolve(resource)) {
			throw new Error(localize('projects.fileTransferPendingDraft', 'Open the PDF and resolve its unsaved changes before moving or renaming it.'));
		}
	}

	private editorsFor(resource: URI): IEditorIdentifier[] {
		const matches = (input: { readonly resource: URI; }) => input.resource.toString() === resource.toString();
		const editors = this.editors.groups.flatMap(group => group.inputs.filter(matches).map(editor => ({ editor, groupId: group.id })));
		const modal = this.editors.isModalEditorVisible ? this.editors.activeInput : undefined;
		if (modal && matches(modal)) editors.push({ editor: modal, groupId: -1 });
		return editors;
	}
}
