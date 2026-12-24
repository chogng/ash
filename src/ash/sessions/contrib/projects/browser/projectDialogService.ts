import { getActiveElement } from '../../../../base/browser/dom.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, type IReader } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { createServiceIdentifier, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IMemoriesService } from '../../../../platform/memories/common/memoriesService.js';
import { basename } from '../../../../base/common/resources.js';
import { ProjectDetailsDialog } from './projectDetailsDialog.js';
import { IProjectsViewService } from '../../../../workbench/contrib/sessions/browser/projects/projectsView.js';
import { IProjectService, type ProjectMaterial, type Project } from '../../../../platform/projects/common/projectService.js';
import { ProjectBotsDialog } from '../../projectRoster/browser/projectBotsDialog.js';
import type { CatalogProjectCreator } from '../../../../workbench/contrib/sessions/browser/views/sessionsCatalogList.js';
import { ChatProjectDialog } from './chatProjectDialog.js';
import { CodeProjectDialog, type CreatedCodeProject } from './codeProjectDialog.js';
import { ProjectMaterialTextDialog } from './projectMaterialTextDialog.js';
import { ProjectMemoryDialog, type ProjectMemoryTarget } from './projectMemoryDialog.js';
import type { ChatProjectEdit, CreatedLocalProject } from '../../../../workbench/contrib/sessions/browser/projects/projectsActions.js';

interface CodeProjectEdit {
	readonly id: string;
	readonly restoreFocus: () => void;
}

export interface IProjectDialogService {
	showLocalChatProjectDialog(owner: HTMLElement, isCurrent: () => boolean): Promise<CreatedLocalProject | undefined>;
	showChatProjectDialog(owner: HTMLElement, restoreFocus: () => void, edit?: ChatProjectEdit, creator?: CatalogProjectCreator): void;
	showProjectMemories(owner: HTMLElement, target: ProjectMemoryTarget, isCurrent: (reader?: IReader) => boolean, restoreFocus: () => void): void;
	showAddTextDialog(owner: HTMLElement, restoreFocus: () => void, save: (title: string, content: string) => Promise<void>): void;
	showTextPreview(owner: HTMLElement, title: string, read: (signal: AbortSignal) => Promise<string>, isCurrent: (reader?: IReader) => boolean, restoreFocus: () => void): void;
	showCatalogProjectDialog(owner: HTMLElement, initial?: Project): Promise<void>;
	showCodeProjectDialog(owner: HTMLElement, edit?: CodeProjectEdit, isCurrent?: () => boolean): Promise<CreatedCodeProject | undefined>;
	showCodeProjectBotsDialog(owner: HTMLElement, target: CodeProjectEdit): Promise<void>;
	close(owner: HTMLElement): void;
}

export const IProjectDialogService = createServiceIdentifier<IProjectDialogService>('projectDialogService');

interface ActiveProjectDialog extends IDisposable {
	readonly owner: HTMLElement;
	readonly store: DisposableStore;
}

/** Hosts one project dialog at a time and restores its owner's focus. */
export class ProjectDialogService extends Disposable implements IProjectDialogService {
	private readonly active = this._register(new MutableDisposable<ActiveProjectDialog>());

	private readonly memoryHost: { readonly readEnabled: () => Promise<boolean>; readonly records: IMemoriesService; } | undefined;

	constructor(
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IProjectService private readonly projects: IProjectService,
	) {
		super();
		const records = instantiation.getOptional(IMemoriesService);
		if (records) this.memoryHost = { records, readEnabled: async () => (await records.readModelMemoryEnabled()).chat };
	}

	async showLocalChatProjectDialog(owner: HTMLElement, isCurrent: () => boolean): Promise<CreatedLocalProject | undefined> {
		const result = await this.open(owner, store => this.instantiation.createInstance(ChatProjectDialog, this.memoryHost?.readEnabled, this.memoryHost?.records)
			.show(owner, store, undefined, undefined, isCurrent));
		return result?.created;
	}

	close(owner: HTMLElement): void {
		if (this.active.value?.owner === owner) this.active.clear();
	}

	showChatProjectDialog(owner: HTMLElement, restoreFocus: () => void, edit?: ChatProjectEdit, creator?: CatalogProjectCreator): void {
		const previousFocus = getActiveElement(owner.ownerDocument);
		void this.open(owner,
			store => this.instantiation.createInstance(ChatProjectDialog, this.memoryHost?.readEnabled, this.memoryHost?.records).show(owner, store, edit, creator),
			({ didSave }) => {
				// A save attempt can replace the trigger. A resize can hide its sidebar.
				if (didSave || !previousFocus?.isConnected || !previousFocus.getClientRects().length) restoreFocus();
			},
		).catch(onUnexpectedError);
	}

	showProjectMemories(owner: HTMLElement, target: ProjectMemoryTarget, isCurrent: (reader?: IReader) => boolean, restoreFocus: () => void): void {
		void this.open(owner, store => store.add(this.instantiation.createInstance(ProjectMemoryDialog, owner, target, this.memoryHost?.records, false)).show(),
			restoreFocus, isCurrent).catch(onUnexpectedError);
	}

	showAddTextDialog(owner: HTMLElement, restoreFocus: () => void, save: (title: string, content: string) => Promise<void>): void {
		void this.open(owner, store => this.instantiation.createInstance(ProjectMaterialTextDialog).showEditor(owner, store, save),
			restoreFocus).catch(onUnexpectedError);
	}

	showTextPreview(owner: HTMLElement, title: string, read: (signal: AbortSignal) => Promise<string>, isCurrent: (reader?: IReader) => boolean, restoreFocus: () => void): void {
		void this.open(owner, store => this.instantiation.createInstance(ProjectMaterialTextDialog).showPreview(owner, store, title, read, isCurrent),
			restoreFocus, isCurrent).catch(onUnexpectedError);
	}

	async showCatalogProjectDialog(owner: HTMLElement, initial?: Project): Promise<void> {
		await this.open(owner, store => {
			const view = this.instantiation.get(IProjectsViewService);
			return store.add(this.instantiation.createInstance(ProjectDetailsDialog)).open(owner, {
				save: async (id, details) => {
					const materials: ProjectMaterial[] = details.sourceFolders.map(resource => ({
						kind: 'folder', name: basename(resource) || resource.fsPath, resource,
					}));
					if (initial) {
						const retained = initial.materials.filter(item => item.kind !== 'folder');
						await this.projects.update(initial, details.name, details.description, [...retained, ...materials], undefined, details.repositoryUrls);
						await view.reload();
						return true;
					}
					await this.projects.create(id, details.name, details.description, materials, 'code', undefined, details.repositoryUrls);
					await view.reload();
					return true;
				},
			}, initial && {
				id: initial.id, name: initial.name, description: initial.description, repositoryUrls: initial.repositoryUrls ?? [],
				sourceFolders: initial.materials.flatMap(item => item.kind === 'folder' ? [item.resource] : []),
			});
		});
	}

	showCodeProjectDialog(owner: HTMLElement, edit?: CodeProjectEdit, isCurrent?: () => boolean): Promise<CreatedCodeProject | undefined> {
		return this.open(owner, store => this.instantiation.createInstance(CodeProjectDialog).show(owner, store, edit?.id, edit?.restoreFocus, isCurrent));
	}

	async showCodeProjectBotsDialog(owner: HTMLElement, { id, restoreFocus }: CodeProjectEdit): Promise<void> {
		await this.open(owner, store => {
			const dialog = this.instantiation.createInstance(ProjectBotsDialog);
			restoreFocus();
			return dialog.show(owner, store, id, {
				read: async projectId => {
					const project = await this.projects.read(projectId);
					const readOnlyReason = project.archived ? localize('sessions.projectBots.projectArchived', 'Restore the project to manage its Bots.') : undefined;
					return { name: project.name, defaultTeamId: project.defaultTeamId, readOnlyReason };
				},
				ensureDefaultTeam: this.projects.ensureDefaultTeam?.bind(this.projects),
				removeBot: this.projects.removeBot?.bind(this.projects),
			});
		});
	}

	private async open<T>(owner: HTMLElement, show: (store: DisposableStore) => Promise<T>,
		restoreFocus?: (result: T) => void, isCurrent?: (reader?: IReader) => boolean,
	): Promise<T | undefined> {
		if (this.isDisposed || this.active.value || isCurrent?.() === false) return;
		const store = new DisposableStore();
		const active = Object.assign(toDisposable(() => store.dispose()), { owner, store });
		this.active.value = active;
		try {
			if (isCurrent) store.add(autorun(reader => {
				if (!isCurrent(reader) && this.active.value === active) this.active.clear();
			}));
			if (store.isDisposed) return;
			const result = await show(store);
			if (this.active.value !== active) return;
			this.active.clear();
			restoreFocus?.(result);
			return result;
		} finally {
			if (this.active.value === active) this.active.clear();
		}
	}
}
