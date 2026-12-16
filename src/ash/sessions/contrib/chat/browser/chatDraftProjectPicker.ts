import type { ActionViewItemProvider } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { MenuId, MenusRegistry } from '../../../../platform/actions/common/actions.js';
import { RawContextKey, type IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { AnchorPosition } from '../../../../base/browser/ui/contextview/contextview.js';
import { Separator, type IAction } from '../../../../base/common/actions.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, type IObservable } from '../../../../base/common/observable.js';
import { basename } from '../../../../base/common/resources.js';
import type { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { newProjectLabel, projectFromFolderLabel, promptForLocalProject } from './sessionWorkspaceProjects.js';
import { IProjectService, type ProjectAppearance } from '../../../../platform/projects/common/projectService.js';
import { ChatInputPickerActionViewItem } from '../../../../workbench/contrib/chat/browser/widget/input/chatInputPickerActionItem.js';
import { ChatInputProjectPill } from '../../projects/browser/chatInputProjectPill.js';
import { resolveProjectAppearance } from '../../projects/browser/projectAppearance.js';
import { IProjectsViewService } from '../../projects/browser/projectsViewService.js';

export interface ChatDraftProjectRef {
	readonly source: 'ash' | 'provider';
	readonly id: string;
}

interface ProjectChoice extends ChatDraftProjectRef {
	readonly name: string;
	readonly appearance?: ProjectAppearance;
}

export interface ChatDraftProjectPickerState {
	/** Changes when a menu opened against the previous draft can no longer act. */
	readonly identity: string;
	readonly enabled: boolean;
	readonly project?: ChatDraftProjectRef;
	readonly providerProjects?: readonly Omit<ProjectChoice, 'source'>[];
	readonly attachmentFolder?: URI;
}

export interface ChatDraftProjectPickerSource {
	readonly state: IObservable<ChatDraftProjectPickerState | undefined>;
	setProject(project: ChatDraftProjectRef | undefined): boolean;
	folderActions?(context: { isCurrent(): boolean; focus(): void; selectionChanged(): void; }): IAction[];
}

function selectedProject(projects: IProjectsViewService, state: ChatDraftProjectPickerState): Pick<ProjectChoice, 'name' | 'appearance'> | undefined {
	const project = state.project;
	if (!project) return undefined;
	if (project.source === 'provider') return state.providerProjects?.find(choice => choice.id === project.id);
	const local = projects.state.get().projects.find(choice => choice.id === project.id);
	return local && { name: local.name, appearance: local };
}

const projectPickerId = 'sessions.chat.projectPicker';
const projectVisible = new RawContextKey<boolean>('chatDraftProjectVisible', false);
const projectEnabled = new RawContextKey<boolean>('chatDraftProjectEnabled', false);
MenusRegistry.appendMenuItem(MenuId.ChatInput, {
	command: { id: projectPickerId, title: localize2('sessions.chat.projectPicker.project', 'Project'), icon: Lxicon.projects, precondition: projectEnabled.isEqualTo(true) },
	when: projectVisible.isEqualTo(true), group: 'navigation', order: 2,
});

/** The draft outlives individual view items rebuilt by the input menu. */
export class ChatDraftProjectPicker extends Disposable {
	private item: ChatDraftProjectPickerActionViewItem | undefined;
	readonly actionViewItemProvider: ActionViewItemProvider;

	constructor(
		context: IContextKeyService,
		visible: IObservable<boolean>,
		source: ChatDraftProjectPickerSource,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const shown = projectVisible.bindTo(context);
		const enabled = projectEnabled.bindTo(context);
		this._register(autorun(reader => {
			const state = source.state.read(reader);
			const active = visible.read(reader) && state !== undefined;
			context.bufferChangeEvents(() => {
				shown.set(active);
				enabled.set(active && state.enabled);
			});
		}));
		this.actionViewItemProvider = action => {
			if (action.id !== projectPickerId) return undefined;
			return this.item = instantiation.createInstance(ChatDraftProjectPickerActionViewItem, source);
		};
	}

	getAttachMenuProjectActions(): readonly IAction[] | undefined {
		return this.item?.getAttachMenuProjectActions();
	}
}

class ChatDraftProjectPickerActionViewItem extends ChatInputPickerActionViewItem {
	constructor(
		private readonly source: ChatDraftProjectPickerSource,
		@IProjectsViewService private readonly projects: IProjectsViewService,
		@IInstantiationService instantiation: IInstantiationService,
		@IQuickInputService private readonly input: IQuickInputService,
		@IFileDialogService private readonly files: IFileDialogService,
		@IProjectService private readonly localProjects: IProjectService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		const label = () => source.folderActions
			? localize('sessions.chat.projectPicker.projectOrFolder', 'Project or folder')
			: localize('sessions.chat.projectPicker.project', 'Project');
		const selectedLabel = (name: string) => source.folderActions
			? localize('sessions.chat.projectPicker.projectOrFolderSelected', 'Project or folder: {0}', name)
			: localize('sessions.chat.projectPicker.projectSelected', 'Project: {0}', name);
		super({
			id: projectPickerId,
			get icon() {
				const state = source.state.get();
				return state?.project ? undefined : state?.attachmentFolder ? Lxicon.folder : Lxicon.projects;
			},
			get label() {
				const state = source.state.get();
				const project = state && selectedProject(projects, state)?.name;
				const folder = state?.attachmentFolder;
				const name = folder && (basename(folder) || folder.fsPath);
				return project && name
					? localize('sessions.chat.projectPicker.projectAndFolder', '{0} · {1}', project, name)
					: project ?? name ?? label();
			},
			get tooltip() { return this.label === label() ? label() : selectedLabel(this.label); },
			get enabled() { return source.state.get()?.enabled === true; },
			run: () => this.show(),
		}, {
			actionProvider: { getActions: () => this.getActions() },
			buttonOptions: { size: 'small' },
			tabLeavesPopup: true,
			listOptions: {
				get ariaLabel() { return label(); },
				anchorPosition: AnchorPosition.Below,
				menuIconPlacement: 'leading-with-trailing-check',
				showFilter: true,
				focusFilterOnOpen: true,
				get filterPlaceholder() { return localize('sessions.chat.projectPicker.search', 'Search'); },
			},
		}, instantiation);
	}

	override render(container: HTMLElement): void {
		const clearProject = localize('sessions.chat.projectPicker.clear', 'Clear project');
		const pill = this._register(new ChatInputProjectPill(container, clearProject, () => {
			if (this.action.enabled) this.choose(undefined);
		}));
		super.render(container);
		this.element.classList.add('ash-chat-input-workspace-picker');
		// The composer can mount before the project sidebar loads its catalog.
		const catalog = this.projects.state.get();
		if (!catalog.loading && !catalog.projects.length) void this.projects.reload();
		let previousIdentity: string | undefined;
		this._register(autorun(reader => {
			const state = this.source.state.read(reader);
			const identity = state?.identity;
			if (identity !== previousIdentity || !state?.enabled) this.hide();
			previousIdentity = identity;
			if (!state) return;
			this.projects.state.read(reader);
			container.classList.toggle('icon', !state.project && !state.attachmentFolder);
			pill.update(state.project ? selectedProject(this.projects, state)?.appearance ?? {} : undefined, state.enabled);
			this.updateEnabled();
			this.setTabbable(true);
			this.refreshActionLabel();
		}));
	}

	getAttachMenuProjectActions(): readonly IAction[] | undefined {
		const state = this.source.state.get();
		if (this.isDisposed || !state || !this.action.enabled) return undefined;
		return this.getProjectActions(state, this.draftGuard(state));
	}

	private draftGuard(state: ChatDraftProjectPickerState): () => boolean {
		return () => !this.isDisposed && this.action.enabled && this.source.state.get()?.identity === state.identity;
	}

	private choose(project: ChatDraftProjectRef | undefined): void {
		if (this.source.setProject(project)) this.selectionChanged();
	}

	private selectionChanged(): void {
		status(this.action.tooltip);
		this.focus();
	}

	private getProjectActions(state: ChatDraftProjectPickerState, isCurrent: () => boolean): IAction[] {
		const local = this.projects.state.get().projects.filter(project => !project.archived);
		const choices: readonly ProjectChoice[] = [
			...local.map(project => ({ source: 'ash' as const, id: project.id, name: project.name, appearance: project })),
			...(state.providerProjects ?? []).map(project => ({ source: 'provider' as const, ...project })),
		];
		const existing = choices.map(project => {
			const appearance = resolveProjectAppearance(this.element.ownerDocument, project.appearance);
			return {
				id: `${project.source === 'ash' ? 'ash-project' : 'project'}.${project.id}`,
				label: project.name, tooltip: project.name,
				icon: appearance.icon ?? Lxicon.projects, iconColor: appearance.color,
				enabled: true, checked: state.project?.source === project.source && state.project.id === project.id,
				run: () => {
					if (!isCurrent()) return;
					const available = project.source === 'ash'
						? this.projects.state.get().projects.some(current => current.id === project.id && !current.archived)
						: this.source.state.get()?.providerProjects?.some(current => current.id === project.id);
					if (available) this.choose({ source: project.source, id: project.id });
				},
			};
		});
		const create = (['new', 'folder'] as const).map((choice): IAction => {
			const label = choice === 'new' ? newProjectLabel() : projectFromFolderLabel();
			return {
				id: `ash-project.create.${choice}`, label, tooltip: label, enabled: true, icon: choice === 'new' ? Lxicon.add : Lxicon.newFolder,
				run: async () => {
					if (!isCurrent()) return;
					try {
						const result = await promptForLocalProject(choice, this.localProjects, this.input, this.files, isCurrent);
						if (result && isCurrent()) this.choose({ source: 'ash', id: result.project.id });
					} catch (error) {
						if (!isCancellationError(error)) this.notifications.error(toErrorMessage(error));
					}
				},
			};
		});
		return Separator.join(existing, create);
	}

	private getActions(): readonly IAction[] {
		const state = this.source.state.get();
		if (!state || !this.action.enabled) return [];
		const isCurrent = this.draftGuard(state);
		const folders = this.source.folderActions?.({ isCurrent, focus: () => this.focus(), selectionChanged: () => this.selectionChanged() });
		return Separator.join(this.getProjectActions(state, isCurrent), folders ?? []);
	}
}

export function getChatDraftProjectPickerHelp(): string {
	return localize('sessions.chat.projectPicker.help', 'In a new chat, use the project picker next to the attachment button or choose Add to project in the attachment menu. Use the arrow keys to choose a project and press Enter. Use Tab to reach Clear project and press Enter to remove it from the draft. Sending adds the chat to the selected project.');
}
