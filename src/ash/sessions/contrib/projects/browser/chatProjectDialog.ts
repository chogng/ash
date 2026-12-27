import { addDisposableListener, getActiveElement, h } from '../../../../base/browser/dom.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { getHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { SelectBox } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, type IReader } from '../../../../base/common/observable.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { basename } from '../../../../base/common/resources.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IDialogService, IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { IMemoriesService } from '../../../../platform/memories/common/memoriesService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IProjectService, type Project, type ProjectAppearance, type ProjectMaterial } from '../../../../platform/projects/common/projectService.js';
import { defaultButtonStyles, defaultInputBoxStyles, defaultSelectBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { OPEN_MEMORIES_COMMAND_ID } from '../../../../workbench/contrib/memories/browser/memorySettings.js';
import { IChatListCatalog, IChatWorkspaceListModel } from '../../../../workbench/contrib/sessions/browser/chat/chatListModel.js';
import type { CatalogProjectCreator, CatalogProjectMemoryMode } from '../../../../workbench/contrib/sessions/browser/views/sessionsCatalogList.js';
import { ProjectMemoryDialog } from './projectMemoryDialog.js';
import { ProjectAppearancePicker } from './projectAppearancePicker.js';
import type { ChatProjectEdit, CreatedLocalProject } from '../../../../workbench/contrib/sessions/browser/projects/projectsActions.js';
import { IProjectsViewService } from '../../../../workbench/contrib/sessions/browser/projects/projectsView.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { createProjectFoldersField } from './projectFoldersField.js';
import { createProjectRepositories } from './projectRepositories.js';
import { createProjectNameInput } from './projectForm.js';

function projectMemoryOptions() {
	return [
		{ value: 'default', label: localize('projects.defaultMemory', 'Default memory'), description: localize('projects.defaultMemoryDescription', 'Uses your account’s memory settings.') },
		{ value: 'projectOnly', label: localize('projects.projectOnlyMemory', 'Project-only memory'), description: localize('projects.projectOnlyMemoryDescription', 'References chats only within this project.') },
	] satisfies readonly { value: CatalogProjectMemoryMode; label: string; description: string; }[];
}

/** Owns one Chat project form and its draft and save flow. */
export class ChatProjectDialog {
	constructor(
		private readonly readMemoryEnabled: (() => Promise<boolean>) | undefined,
		private readonly memories: IMemoriesService | undefined,
		@IChatWorkspaceListModel private readonly chatList: IChatWorkspaceListModel,
		@IProjectsViewService private readonly chatProjects: IProjectsViewService,
		@IProjectService private readonly projects: IProjectService,
		@IFileDialogService private readonly files: IFileDialogService,
		@IChatListCatalog private readonly catalog: IChatListCatalog,
		@INotificationService private readonly notifications: INotificationService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@ICommandService private readonly commands: ICommandService,
	) { }

	private createProjectMemoryButton(owner: HTMLElement, row: HTMLElement, edit: ChatProjectEdit, store: DisposableStore): Button | undefined {
		const id = 'project' in edit ? edit.project.id : edit.catalogId;
		const current = (reader?: IReader) => this.chatList.snapshot.read(reader).sections
			.flatMap(section => section.projects).find(project => project.key === id);
		const project = current();
		if (!project || !project.localProject && !project.memory?.editMemory) return undefined;
		const child = store.add(new MutableDisposable<ProjectMemoryDialog>());
		const button = store.add(new Button(row, {
			...defaultButtonStyles,
			presentation: 'secondary',
			label: localize('projects.projectMemories', 'Project memory'),
			icon: Lxicon.memory,
			onClick: async () => {
				if (child.value) return;
				const target = project.localProject ? { localProjectId: project.localProject.id } : { editMemory: project.memory?.editMemory };
				const dialog = child.value = this.instantiation.createInstance(ProjectMemoryDialog, owner, target, this.memories, true);
				try {
					await dialog.show();
				} finally {
					if (child.value === dialog) child.clear();
				}
			},
		}));
		button.element.setAttribute('aria-haspopup', 'dialog');
		store.add(autorun(reader => {
			const latest = current(reader);
			button.enabled = !!latest && latest.localProject?.id === project.localProject?.id && latest.memory?.key === project.memory?.key;
			if (!button.enabled) child.clear();
		}));
		return button;
	}

	private createMemoryButton(container: HTMLElement, readEnabled: () => Promise<boolean>, store: DisposableStore): Button {
		const openSettings = localize('projects.openMemorySettings', 'Open memory settings');
		let readVersion = 0;
		const updateMemory = async () => {
			const version = ++readVersion;
			const enabled = await readEnabled().catch(() => undefined);
			if (store.isDisposed || version !== readVersion) return;
			button.label = enabled === undefined ? openSettings : enabled
				? localize('projects.memoryOn', 'Memory is on')
				: localize('projects.memoryOff', 'Memory is off');
		};
		const button = store.add(new Button(container, {
			presentation: 'secondary',
			label: openSettings,
			title: openSettings,
			icon: Lxicon.memory,
			size: 'small',
			onClick: () => {
				void this.commands.executeCommand(OPEN_MEMORIES_COMMAND_ID)
					.then(updateMemory, error => this.notifications.error(toErrorMessage(error)));
			},
		}));
		button.element.classList.add('ash-project-memory');
		button.element.setAttribute('aria-description', openSettings);
		void updateMemory();
		return button;
	}

	private async saveProjectAppearance(project: Project, appearance: ProjectAppearance): Promise<Project> {
		for (const field of ['icon', 'color'] as const) {
			if (project[field] === appearance[field]) continue;
			await this.projects.setAppearance(project, field, appearance[field]);
			project = await this.projects.read(project.id);
		}
		return project;
	}

	async show(container: HTMLElement, store: DisposableStore, edit?: ChatProjectEdit, creator?: CatalogProjectCreator, isSelectionCurrent?: () => boolean): Promise<{ didSave: boolean; created?: CreatedLocalProject; }> {
		const document = container.ownerDocument;
		const project = edit && 'project' in edit ? edit.project : undefined;
		const conversation = edit && 'conversation' in edit ? edit.conversation : undefined;
		const appearanceEdit = edit && 'title' in edit ? edit : undefined;
		const instructionsOnly = edit && 'instructionsOnly' in edit && edit.instructionsOnly;
		const catalogAppearance = edit && 'appearance' in edit ? edit.appearance : undefined;
		const savedAppearance = catalogAppearance ?? project;
		const form = h(document, 'form', { className: 'ash-projects-form' });
		const nameGroup = h(document, 'div', { className: 'ash-project-form-field' });
		const nameBox = store.add(createProjectNameInput(nameGroup,
			project?.name ?? conversation?.details.name ?? appearanceEdit?.title ?? '', !!appearanceEdit));
		const name = nameBox.inputElement;
		name.required = !!edit || !!creator;
		const appearance = !instructionsOnly && (!edit || savedAppearance)
			? store.add(new ProjectAppearancePicker(container, nameBox.element, Lxicon.projects, savedAppearance))
			: undefined;
		const appearanceChanged = () => appearance?.appearance.icon !== savedAppearance?.icon || appearance?.appearance.color !== savedAppearance?.color;
		if (!appearance) {
			const leadingIcon = h(document, 'span', { attributes: { 'aria-hidden': 'true' } });
			appendIcon(Lxicon.projects, leadingIcon);
			nameBox.element.prepend(leadingIcon);
		}
		const instructionsLabel = localize('projects.instructions', 'Instructions');
		const instructionsTitle = h(document, 'label', {}, instructionsLabel);
		const instructionsField = h(document, 'div', { className: 'ash-project-form-field' },
			instructionsOnly ? undefined : instructionsTitle);
		const instructions = store.add(new InputBox(instructionsField, {
			presentation: 'form', inputBoxStyles: defaultInputBoxStyles,
			flexibleHeight: true, multiline: { sizing: 'fixed', variant: 'instructions' },
			ariaLabel: instructionsLabel,
			placeholder: localize('projects.instructionsPlaceholder', 'For example, use concise explanations and include examples where helpful.'),
		}));
		const instructionsInput = instructions.inputElement;
		instructionsInput.id = generateUuid();
		instructionsTitle.htmlFor = instructionsInput.id;
		const instructionsError = h(document, 'p', { className: 'ash-projects-form-error', attributes: { role: 'alert' } });
		instructionsError.id = generateUuid();
		instructionsField.append(instructionsError);
		instructions.value = project?.description ?? conversation?.details.description ?? '';
		const instructionsTooLong = () => instructions.value.length > 20000;
		const initialName = name.value;
		const initialDescription = instructions.value;
		let materials = [...(project?.materials ?? [])];
		let base = project;
		const instructionsChanged = () => instructions.value !== (base?.description ?? initialDescription).replace(/\r\n?/g, '\n');
		let needsMerge = false;
		const unresolved = new Set<'name' | 'instructions'>();
		const mergeControls = store.add(new DisposableStore());
		let chosenFolder: Extract<ProjectMaterial, { kind: 'folder'; }> | undefined;
		let pickingFolder = false;
		const folderRow = h(document, 'div', { className: 'ash-projects-folder-choice' });
		const locationRow = h(document, 'div', { className: 'ash-project-location' }, folderRow);
		const feedback = h(document, 'p', { className: 'ash-projects-form-error', attributes: { role: 'alert' } });
		const folders = !edit && !creator ? createProjectFoldersField(this.instantiation, store, nameBox, feedback, 'chat', () => updateSubmit()) : undefined;
		const folder = project && !instructionsOnly ? store.add(
			new Button(folderRow, {
				...defaultButtonStyles,
				presentation: 'secondary',
				label: localize('projects.useFolder', 'Use a folder'),
				icon: Lxicon.newFolder,
				title: localize(
					'projects.useFolderTooltip',
					'Ash can work in this folder when you use the project from this computer.',
				),
				onClick: () => {
					if (pickingFolder) return;
					pickingFolder = true;
					void this.files
						.showOpenDialog({ canSelectFiles: false, canSelectFolders: true })
						.then(resources => {
							if (store.isDisposed || !resources?.[0]) {
								return;
							}
							const resource = resources[0];
							if (chosenFolder) {
								materials.splice(materials.indexOf(chosenFolder), 1);
								chosenFolder = undefined;
							}
							if (!materials.some(item => item.kind !== 'text' && item.resource.toString() === resource.toString())) {
								chosenFolder = { resource, name: basename(resource), kind: 'folder' };
								materials.push(chosenFolder);
							}
							if (folder) folder.label = basename(resource);
						})
						.catch(() => {
							if (!store.isDisposed) {
								feedback.textContent = localize(
									'projects.pickFailed',
									'Could not add these materials. Try again.',
								);
							}
						})
						.finally(() => { pickingFolder = false; });
				},
			}),
		) : undefined;
		const projectMemory = edit && !instructionsOnly ? this.createProjectMemoryButton(container, locationRow, edit, store) : undefined;
		folderRow.hidden = !folder;
		const catalogCreators = edit || isSelectionCurrent ? [] : creator ? [creator] : this.catalog.sources.flatMap(source => {
			const available = source.snapshot.get().projectCreator;
			return available ? [available] : [];
		});
		const sourceControls = h(document, 'div', { className: 'ash-project-source-controls' });
		const readMemory = !edit && !creator ? this.readMemoryEnabled : undefined;
		const initialMemoryMode = !instructionsOnly ? conversation?.details.memoryMode : undefined;
		const memoryLabel = localize('projects.memoryMode', 'Project memory');
		const memoryField = initialMemoryMode || catalogCreators.some(source => source.supportsMemoryMode)
			? h(document, 'div', { className: 'ash-project-form-field', properties: { hidden: !initialMemoryMode } }, h(document, 'span', {}, memoryLabel))
			: undefined;
		const memoryMode = (): CatalogProjectMemoryMode | undefined => {
			if (memoryField?.hidden !== false) return undefined;
			const value = memoryChoice?.value;
			return value === 'default' || value === 'projectOnly' ? value : undefined;
		};
		const memoryModeChanged = () => {
			const mode = memoryMode();
			return mode !== undefined && mode !== (initialMemoryMode ?? 'default');
		};
		if (catalogCreators.length) locationRow.append(sourceControls);
		const hasCreationDetails = catalogCreators.length > 0 || !!readMemory;
		let memory: Button | undefined;
		const conflicts = h(document, 'div', { className: 'ash-projects-conflicts', properties: { hidden: true } });
		const intro = instructionsOnly ? h(document, 'p', { className: 'ash-project-instructions-intro' },
			localize('projects.instructionsIntro', 'Write the instructions and background for this project.')) : undefined;
		let repositories: ReturnType<typeof createProjectRepositories> | undefined;
		if (intro) {
			intro.id = generateUuid();
			form.append(intro, instructionsField);
		} else {
			form.append(nameGroup);
			if (!appearanceEdit) form.append(instructionsField);
			if (folders) {
				form.append(folders.element);
				repositories = createProjectRepositories(form, store, []);
			}
			if (folder || projectMemory || catalogCreators.length) form.append(locationRow);
			if (memoryField) form.append(memoryField);
		}
		form.append(feedback, conflicts);
		let didSave = false;
		const dialog = store.add(
			new Dialog(
				container,
				instructionsOnly ? localize('projects.setInstructions', 'Set project instructions')
					: edit ? localize({ bundle: 'ash.menu', key: 'edit' }, 'Edit')
						: localize('projects.createTitle', 'Create a project'),
				[
					instructionsOnly ? localize('projects.saveInstructions', 'Save instructions')
						: edit ? localize('projects.save', 'Save changes') : localize('projects.create', 'Create'),
					localize('dialog.cancel', 'Cancel'),
					localize('projects.reloadMerge', 'Reload and merge'),
				],
				createWorkbenchDialogOptions({
					form, cancelId: 1, modal: false, closeOnBackdropClick: true,
					buttonOptions: [undefined, undefined, { run: () => void reloadAndMerge() }],
					extraClasses: [
						'ash-projects-dialog',
						...(instructionsOnly ? ['ash-project-instructions-dialog'] : []),
						...(hasCreationDetails ? ['ash-project-creation-dialog'] : []),
					],
					renderFooter: readMemory ? footer => { memory = this.createMemoryButton(footer, readMemory, store); } : undefined,
					canClose: () => !name.disabled && !pickingFolder && !folders?.picking,
					confirmDiscard: {
						dialogService: this.instantiation.get(IDialogService),
						isDirty: () => name.value !== (base?.name ?? initialName) || instructionsChanged() ||
							!!chosenFolder || !!folders?.changedSince() || !!repositories?.urls().length || appearanceChanged() || memoryModeChanged() || unresolved.size > 0,
					},
				}, this.instantiation.getOptional(IHostService)),
			),
		);
		instructionsInput.setAttribute('aria-describedby', intro ? `${intro.id} ${instructionsError.id}` : instructionsError.id);
		const setInstructionsReadOnly = (readOnly: boolean) => {
			instructions.readOnly = readOnly;
			instructionsInput.tabIndex = readOnly ? -1 : 0;
		};
		const focusDraft = () => (instructionsOnly ? instructions : nameBox).focus();
		// The shared dropdown and hover stay inside the dialog's top layer.
		const sourceChoice = catalogCreators.length ? store.add(new SelectBox(sourceControls, {
			options: [
				...(creator ? [] : [{ value: 'ash', label: 'Ash' }]),
				...catalogCreators.map((source, index) => ({ value: String(index), label: source.label })),
			],
			ariaLabel: localize('projects.source', 'Project source'),
			presentation: 'field',
		}, defaultSelectBoxStyles)) : undefined;
		const selectedCreator = () => creator ?? (sourceChoice ? catalogCreators[sourceChoice.selectedIndex - 1] : undefined);
		const memoryChoice = memoryField ? store.add(new SelectBox(memoryField, {
			options: projectMemoryOptions(),
			selectedValue: initialMemoryMode ?? 'default',
			ariaLabel: memoryLabel,
			presentation: 'field',
		}, defaultSelectBoxStyles)) : undefined;
		if (sourceChoice) {
			sourceChoice.enabled = !creator;
			const helpLabel = localize('projects.sourceHelp', 'About the project source');
			const help = store.add(new Button(sourceControls, {
				presentation: 'secondary',
				label: helpLabel,
				icon: Lxicon.question,
				iconOnly: true,
				onClick: () => sourceHover.show(true),
			}));
			const sourceHover = store.add(getHoverDelegate().setupHover({
				target: help.element,
				content: undefined,
			}));
			const updateSource = () => {
				const selected = selectedCreator();
				name.required = !!selected;
				folders?.setVisible(!selected);
				if (repositories) repositories.element.hidden = !!selected;
				if (selected) nameBox.placeholder = localize('projects.namePlaceholder', 'Name your project');
				if (memory) memory.hidden = !!selected;
				if (memoryField) memoryField.hidden = !selected?.supportsMemoryMode;
				const hint = selected?.description ?? localize('projects.localCreationDescription', 'Saved locally in Ash.');
				help.element.setAttribute('aria-description', hint);
				sourceHover.update(hint);
			};
			store.add(sourceChoice.onDidSelect(updateSource));
			updateSource();
		}
		const submit = dialog.getButton(0);
		const reload = dialog.getButton(2);
		reload.hidden = true;
		const validName = () => instructionsOnly ? instructionsChanged() : !name.required || !!name.value.trim();
		const updateSubmit = () => {
			const tooLong = instructionsTooLong();
			const message = tooLong ? localize('projects.textTooLong', 'Keep the content to 20,000 characters or fewer.') : '';
			if (instructionsError.textContent !== message) {
				instructionsError.textContent = message;
				if (tooLong) instructionsInput.setAttribute('aria-invalid', 'true');
				else instructionsInput.removeAttribute('aria-invalid');
			}
			submit.enabled = !name.disabled && !folders?.picking && !tooLong && !needsMerge && unresolved.size === 0 && validName();
		};
		if (sourceChoice) store.add(sourceChoice.onDidSelect(updateSubmit));
		store.add(nameBox.onDidChange(updateSubmit));
		store.add(instructions.onDidChange(updateSubmit));
		updateSubmit();
		const offerMerge = (): boolean => {
			const latest = this.chatProjects.state.get().projects.find(item => item.id === base?.id);
			if (!base || !latest || latest.revision === base.revision) {
				return false;
			}
			needsMerge = true;
			feedback.textContent = localize(
				'projects.editConflict',
				'This project changed in another window. Reload and merge to keep your draft and include the saved changes.',
			);
			reload.hidden = false;
			updateSubmit();
			reload.focus();
			return true;
		};
		const mergeField = (
			field: 'name' | 'instructions',
			previous: string,
			saved: string,
			label: string,
		): void => {
			const fieldBox = field === 'name' ? nameBox : instructions;
			const read = () => fieldBox.value;
			const write = (value: string) => { fieldBox.value = value; };
			let draft = read();
			const value = instructionsOnly ? draft : draft.trim();
			const normalize = (text: string) => field === 'instructions' ? text.replace(/\r\n?/g, '\n') : text;
			if (value === normalize(previous) || value === normalize(saved)) {
				write(saved);
				return;
			}
			if (saved === previous) {
				return;
			}
			unresolved.add(field);
			const choiceLabel = h(document, 'label', {}, label);
			const choice = h(
				document,
				'select',
				{ attributes: { 'aria-label': label } },
				h(
					document,
					'option',
					{ properties: { value: '' } },
					localize('projects.chooseValue', 'Choose which value to keep'),
				),
				h(document, 'option', { properties: { value: 'draft' } }, localize('projects.keepDraft', 'Keep draft')),
				h(
					document,
					'option',
					{ properties: { value: 'saved' } },
					localize('projects.useSaved', 'Use saved value'),
				),
			);
			choiceLabel.append(
				h(
					document,
					'span',
					{ properties: { tabIndex: 0 } },
					localize('projects.savedValue', 'Saved value: {0}', saved),
				),
				choice,
			);
			conflicts.append(choiceLabel);
			const keepEditedDraft = () => {
				draft = read();
				choice.value = 'draft';
				unresolved.delete(field);
				updateSubmit();
			};
			mergeControls.add(addDisposableListener(fieldBox.inputElement, 'input', keepEditedDraft));
			mergeControls.add(
				addDisposableListener(choice, 'change', () => {
					if (!choice.value) {
						unresolved.add(field);
					} else {
						write(choice.value === 'saved' ? saved : draft);
						unresolved.delete(field);
					}
					updateSubmit();
				}),
			);
		};
		const reloadAndMerge = async (): Promise<void> => {
			if (!base || this.chatProjects.state.get().busy) {
				return;
			}
			reload.enabled = false;
			nameBox.enabled = false;
			setInstructionsReadOnly(true);
			if (folder) folder.enabled = false;
			locationRow.inert = true;
			await this.chatProjects.reload();
			if (store.isDisposed) {
				return;
			}
			const latest = await this.chatProjects.readProject(base.id);
			if (store.isDisposed) {
				return;
			}
			const state = this.chatProjects.state.get();
			if (state.message || latest?.id !== base.id) {
				feedback.textContent =
					state.message ?? localize('projects.loadFailed', 'Could not load projects. Try again.');
			} else {
				mergeControls.clear();
				conflicts.replaceChildren();
				unresolved.clear();
				mergeField(
					'name',
					base.name,
					latest.name,
					localize('projects.nameConflict', 'The project name changed in both versions.'),
				);
				mergeField(
					'instructions',
					base.description,
					latest.description,
					localize('projects.descriptionConflict', 'The project instructions changed in both versions.'),
				);
				// The dialog only adds a folder. Start with the latest materials so a
				// concurrent addition or removal cannot be undone by the old draft.
				materials = [...latest.materials];
				if (
					chosenFolder &&
					!materials.some(item => item.kind !== 'text' && item.resource.toString() === chosenFolder!.resource.toString())
				) {
					materials.push(chosenFolder);
				} else {
					chosenFolder = undefined;
				}
				base = latest;
				needsMerge = false;
				reload.hidden = true;
				conflicts.hidden = unresolved.size === 0;
				feedback.textContent = unresolved.size
					? localize(
						'projects.resolveConflict',
						'Your draft is preserved. Choose which value to keep for each conflict before saving.',
					)
					: localize(
						'projects.merged',
						'Saved changes and materials have been merged with your draft. Review and save the project.',
					);
			}
			reload.enabled = true;
			nameBox.enabled = true;
			setInstructionsReadOnly(false);
			if (folder) folder.enabled = true;
			locationRow.inert = false;
			updateSubmit();
			const conflict = conflicts.querySelector('select');
			if (conflict) conflict.focus();
			else focusDraft();
		};
		const id = generateUuid();
		store.add(
			addDisposableListener(form, 'submit', event => {
				event.preventDefault();
				if (isSelectionCurrent && !isSelectionCurrent()) { dialog.dispose(); return; }
				if (appearanceEdit && appearance) {
					try {
						appearanceEdit.appearance.save(appearance.appearance);
						didSave = true;
						dialog.dispose();
					} catch (error) {
						feedback.textContent = toErrorMessage(error);
					}
					return;
				}
				const remote = selectedCreator();
				if (
					name.disabled || pickingFolder || folders?.picking || instructionsTooLong() || !validName() ||
					(!remote && this.chatProjects.state.get().busy) ||
					needsMerge ||
					unresolved.size ||
					offerMerge()
				) {
					return;
				}
				dialog.formBusy = true;
				feedback.textContent = '';
				nameBox.enabled = false;
				setInstructionsReadOnly(true);
				if (folder) folder.enabled = false;
				if (folders) folders.element.disabled = true;
				repositories?.setEnabled(false);
				locationRow.inert = true;
				if (sourceChoice) sourceChoice.enabled = false;
				if (memory) memory.enabled = false;
				if (memoryChoice) memoryChoice.enabled = false;
				if (appearance) appearance.enabled = false;
				const details = instructionsOnly
					? { name: name.value, description: instructions.value }
					: { name: name.value.trim(), description: instructions.value.trim(), memoryMode: memoryMode() };
				let creationWarning: string | undefined;
				const save = async (): Promise<boolean> => {
					try {
						if (conversation) {
							if (details.name !== initialName || details.description !== initialDescription || memoryModeChanged()) await conversation.save(details);
							if (catalogAppearance && appearance && appearanceChanged()) catalogAppearance.save(appearance.appearance);
							return true;
						}
						if (remote) {
							const { id, preferenceKey, warning } = await remote.create(details);
							if (preferenceKey && appearance && appearanceChanged()) {
								this.chatProjects.getCatalogProjectAppearance(preferenceKey).save(appearance.appearance);
							}
							if (!creator && !store.isDisposed) this.chatProjects.openConversationProject(id);
							creationWarning = warning;
							return true;
						}
						if (!base) {
							const controller = new AbortController();
							using cancel = store.add(toDisposable(() => controller.abort()));
							try {
								const draft = await folders?.prepare(id, controller.signal);
								if (!draft || controller.signal.aborted || (isSelectionCurrent && !isSelectionCurrent())) return false;
								return await this.chatProjects.create(id, draft.name, details.description, draft.materials, appearance?.appearance, !isSelectionCurrent, repositories?.urls());
							} finally {
								store.delete(cancel);
							}
						}
						if ((details.name !== base.name || details.description !== base.description || chosenFolder)
							&& !await this.chatProjects.update(base, details.name, details.description, materials)) return false;
						if (appearance && appearanceChanged()) {
							base = await this.projects.read(base.id);
							base = await this.saveProjectAppearance(base, appearance.appearance);
						}
						return true;
					} catch (error) {
						if (!store.isDisposed) feedback.textContent = toErrorMessage(error);
						return false;
					}
				};
				const result = save();
				void result.then(saved => {
					if (store.isDisposed) {
						return;
					}
					if (saved) {
						didSave = true;
						dialog.dispose();
						if (creationWarning) this.notifications.warn(creationWarning);
					} else {
						const message = this.chatProjects.state.get().message;
						if (!conversation && !remote && message && !feedback.textContent) feedback.textContent = message;
						dialog.formBusy = false;
						nameBox.enabled = true;
						setInstructionsReadOnly(false);
						if (folder) folder.enabled = true;
						if (folders) folders.element.disabled = false;
						repositories?.setEnabled(true);
						locationRow.inert = false;
						if (sourceChoice) sourceChoice.enabled = !creator;
						if (memory) memory.enabled = true;
						if (memoryChoice) memoryChoice.enabled = true;
						if (appearance) appearance.enabled = true;
						updateSubmit();
						if (!offerMerge() && getActiveElement(document) === document.body) focusDraft();
					}
				});
			}),
		);
		const closed = dialog.show();
		if (appearanceEdit) appearance?.focus();
		else focusDraft();
		await closed;
		return { didSave, created: didSave && isSelectionCurrent ? { projectId: id } : undefined };
	}
}
