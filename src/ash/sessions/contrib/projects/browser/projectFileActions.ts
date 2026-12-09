import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { isMacintosh, isWeb, isWindows } from '../../../../base/common/platform.js';
import { localize } from '../../../../nls.js';
import { getFlatContextMenuActions } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { MenusRegistry, type IMenuService } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import type { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import type { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { INativeHostService } from '../../../../workbench/common/services.js';
import { Menus } from '../../../browser/menus.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { getMediaOrTextMime } from '../../../../base/common/mime.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IProjectService, type ProjectMaterial, type ProjectSummary } from '../../../../platform/projects/common/projectService.js';
import { projectMaterialFilesScheme } from '../../../../platform/projects/common/projectMaterialFiles.js';
import { IChatListCatalog, type CatalogProjectDetails, type ProjectMaterialRow } from '../../chat/browser/chatListModel.js';
import { IProjectMaterialFileService } from './projectMaterialFileService.js';
import { projectMaterialFile, projectMaterialId } from './projectMaterialFiles.js';

interface ProjectFileOperations {
	readonly rename?: (name: string) => Promise<void>;
	readonly reveal?: () => Promise<URI>;
	readonly destinations?: readonly { readonly id: string; readonly title: string; move(): Promise<void>; }[];
}

export async function confirmProjectFileRemoval(dialogs: IDialogService, names: readonly string[]): Promise<boolean> {
	return (await dialogs.confirm({
		message: names.length === 1
			? localize('projects.confirmRemoveMaterial', 'Remove {0} from this project?', names[0])
			: localize('projects.confirmRemoveFiles', 'Remove {0} files from this project?', names.length),
		primaryButton: localize('projects.confirmRemoveMaterialAction', 'Remove'),
		detail: localize('projects.removeFileDetail', 'This also deletes the copies and unsaved changes stored by Ash for these project files. Original files on disk are kept.'),
		destructive: true,
	})).confirmed;
}

const actions = [
	{ key: 'rename', icon: Lxicon.edit, title: localize('sessions.list.rename', 'Rename') },
	{ key: 'remove', icon: Lxicon.trash, title: localize('projects.delete', 'Delete'), destructive: true },
	{
		key: 'reveal', icon: Lxicon.folder, title: isMacintosh
			? localize({ bundle: 'ash', key: 'files.revealInMac' }, 'Reveal in Finder')
			: isWindows ? localize({ bundle: 'ash', key: 'files.revealInWindows' }, 'Reveal in File Explorer')
				: localize({ bundle: 'ash', key: 'files.revealInLinux' }, 'Open Containing Folder')
	},
] as const;
type FileAction = typeof actions[number]['key'];
type FileMenuTarget = Partial<Record<FileAction, () => void | Promise<void>>>;

CommandsRegistry.registerMany(actions.map(({ key }) => ({
	id: `sessions.projectFile.${key}`,
	handler: (_accessor, target) => {
		const run = (target as FileMenuTarget | undefined)?.[key];
		if (typeof run === 'function') return run();
	},
})));
MenusRegistry.appendMenuItems(actions.map(({ key, ...presentation }, order) => ({
	id: Menus.ProjectFileContext,
	item: { command: { id: `sessions.projectFile.${key}`, ...presentation }, group: 'file', order, when: ContextKeyExpr.has(`projectFile.${key}`) },
})));

export const revealCommand = 'sessions.projectFile.revealResource';
CommandsRegistry.register(revealCommand, async (accessor, reveal) => {
	if (typeof reveal !== 'function') return;
	const nativeHost = accessor.get(INativeHostService);
	const resource = await (reveal as NonNullable<ProjectFileOperations['reveal']>)();
	if (resource?.scheme === 'file' && !resource.authority) await nativeHost.revealFile(resource.fsPath);
});

export function projectFileMenuActions(menus: IMenuService, context: IContextKeyService | undefined, fileActions: FileMenuTarget,
	destinations: ProjectFileOperations['destinations'], run: (operation: () => Promise<void>) => Promise<void>): IAction[] {
	context?.bufferChangeEvents(() => {
		for (const { key } of actions) context.setContext(`projectFile.${key}`, !!fileActions[key]);
	});
	const contributed = getFlatContextMenuActions(menus.getMenuActions(Menus.ProjectFileContext, { arg: fileActions }, context));
	const targets = destinations?.map(({ id, title, move }): IAction => ({
		id: `sessions.projectFile.move.${id}`, label: title, tooltip: title, icon: Lxicon.projects, enabled: true, run: () => run(move),
	}));
	return Separator.join(contributed, targets?.length ? [new SubmenuAction('sessions.projectFile.move',
		localize('sessions.list.moveToProject', 'Move to project'), targets, Lxicon.projects)] : []);
}

/** Resolves file mutations for the material cards against the current project owner. */
export class ProjectFileActions {
	constructor(
		@IProjectService private readonly projectService: IProjectService,
		@IFileService private readonly files: IFileService,
		@IProjectMaterialFileService private readonly projectMaterialFiles: IProjectMaterialFileService,
		@IChatListCatalog private readonly catalogService: IChatListCatalog,
	) { }

	local(projectId: string, material: Extract<ProjectMaterial, { kind: 'file'; }>, destinations: readonly ProjectSummary[]): ProjectFileOperations {
		const id = projectMaterialId(material);
		const key = `local:${projectId}`;
		const read = async () => {
			const project = await this.projectService.read(projectId, 'chat');
			const file = project.materials.find(item => item.kind === 'file' && projectMaterialId(item) === id);
			if (project.archived || file?.kind !== 'file') throw new CancellationError();
			return { project, file };
		};
		return {
			rename: async name => {
				const { project, file } = await read();
				await this.projectService.update(project, project.name, project.description, project.materials.map(item => item === file ? { ...file, name } : item));
			},
			reveal: !isWeb && material.resource.scheme === 'file' && !material.resource.authority ? async () => {
				const { file } = await read();
				using copies = this.projectMaterialFiles.copies(key);
				const managed = await copies?.existing(projectMaterialFile(file));
				return managed && copies ? copies.localResource(managed) : file.resource;
			} : undefined,
			destinations: destinations.filter(target => target.id !== projectId).map(target => ({
				id: target.id, title: target.name,
				move: async () => {
					const { project, file } = await read();
					const destination = await this.projectService.read(target.id, 'chat');
					if (destination.archived) throw new CancellationError();
					const existing = destination.materials.find(item => item.kind !== 'text' && item.resource.toString() === file.resource.toString());
					if (existing && projectMaterialId(existing) !== id) {
						throw new Error(localize('projects.fileAlreadyInProject', 'This file is already in the destination project.'));
					}
					using copies = this.projectMaterialFiles.copies(key);
					using targetCopies = this.projectMaterialFiles.copies(`local:${destination.id}`);
					const material = projectMaterialFile(file);
					const sourceCopy = await copies?.existing(material);
					let replacement: URI | undefined;
					if (sourceCopy && targetCopies) {
						await this.projectMaterialFiles.prepareTransfer(sourceCopy);
						const { bytes } = await this.files.readFileBytes(sourceCopy);
						replacement = await targetCopies.ensure(material, async () => new Blob([new Uint8Array(bytes).buffer]));
						const targetBytes = (await this.files.readFileBytes(replacement)).bytes;
						if (targetBytes.length !== bytes.length || !targetBytes.every((byte, index) => byte === bytes[index])) {
							throw new Error(localize('projects.fileCopyConflict', 'The destination already has a local copy with different contents.'));
						}
					}
					if (!existing) await this.projectService.update(destination, destination.name, destination.description, [...destination.materials, file]);
					try {
						await this.projectService.update(project, project.name, project.description, project.materials.filter(item => item !== file));
						if (copies) await this.projectMaterialFiles.removeCopy(copies, material, replacement);
					} catch (error) { throw incompleteFileTransfer(error); }
				},
			})),
		};
	}


	catalog(details: CatalogProjectDetails, file: ProjectMaterialRow): ProjectFileOperations {
		const source = this.catalogService.sources.find(source => source.snapshot.get().projects?.some(project => project.details?.key === details.key));
		const targets = source?.snapshot.get().projects?.filter(project => !project.archived && project.details?.key !== details.key
			&& project.details?.upload && project.details.data.get()?.canEdit !== false) ?? [];
		const remove = file.remove && (async (replacement?: URI) => {
			await file.remove!();
			using copies = this.projectMaterialFiles.copies(details.key);
			if (copies) await this.projectMaterialFiles.removeCopy(copies, file, replacement);
		});
		const transfer = async (target: CatalogProjectDetails, name: string) => {
			const source = details.data.get();
			if (!remove || !target.upload || !source?.canEdit || !source.materials?.some(item => item.id === file.id)) throw new CancellationError();
			const controller = new AbortController();
			await target.load?.(controller.signal);
			const destination = target.data.get();
			if (!destination?.canEdit) throw new Error(localize('projects.fileDestinationReadOnly', 'The destination project only allows viewing files.'));
			if (destination.materials?.some(item => item.name === name)) {
				throw new Error(localize('projects.fileNameInUse', 'A file with that name already exists in the destination project.'));
			}
			using copies = this.projectMaterialFiles.copies(details.key);
			const resource = await copies?.existing(file);
			if (resource) await this.projectMaterialFiles.prepareTransfer(resource);
			const remote = await file.read?.(controller.signal);
			if (!remote) throw new Error(localize('projects.localFileOffline', 'This project file is unavailable offline.'));
			// PDF edits in the managed copy stay local when the provider file is replaced.
			const local = resource ? await this.readProjectCopy(resource, file.name) : remote;
			using targetCopies = this.projectMaterialFiles.copies(target.key);
			let replacement: URI | undefined;
			await target.upload.addFiles([new File([remote], name, { type: remote.type || getMediaOrTextMime(name) })], async added => {
				replacement = await targetCopies?.ensure(added, async () => local);
			});
			try { await remove(replacement); }
			catch (error) { throw incompleteFileTransfer(error); }
		};
		return {
			rename: remove && details.upload ? name => transfer(details, name) : undefined,
			reveal: !isWeb && (file.read || this.files.hasProvider(URI.from({ scheme: projectMaterialFilesScheme }))) ? async () => {
				using copies = this.projectMaterialFiles.copies(details.key);
				if (!copies) throw new Error(localize('projects.localFileOffline', 'This project file is unavailable offline.'));
				return copies.localResource(await copies.ensure(file, file.read));
			} : undefined,
			destinations: remove ? targets.flatMap(project => project.details ? [{
				id: project.id, title: project.title, move: () => transfer(project.details!, file.name),
			}] : []) : undefined,
		};
	}

	private async readProjectCopy(resource: URI, name: string): Promise<Blob> {
		const { bytes } = await this.files.readFileBytes(resource);
		return new Blob([new Uint8Array(bytes).buffer], { type: getMediaOrTextMime(name) });
	}
}

function incompleteFileTransfer(error: unknown): Error {
	return new Error(localize('projects.fileTransferIncomplete', 'The file was added to the destination. The source could not be fully removed: {0}', toErrorMessage(error)), { cause: error });
}
