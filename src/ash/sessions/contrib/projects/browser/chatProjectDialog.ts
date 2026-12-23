import { addDisposableListener, getActiveElement, getWindow, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { getHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { SelectBox } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, type IReader } from '../../../../base/common/observable.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { basename } from '../../../../base/common/resources.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { EditorCoreCommandId } from '../../../../editor/browser/coreCommands.js';
import { EditorContributionInstantiation } from '../../../../editor/browser/editorExtensions.js';
import { CodeEditorWidget } from '../../../../editor/browser/widget/codeEditor/codeEditorWidget.js';
import { TextModelChangeReason } from '../../../../editor/common/core/textChange.js';
import { ILanguageService } from '../../../../editor/common/languages/language.js';
import { EndOfLinePreference } from '../../../../editor/common/model.js';
import { IModelService } from '../../../../editor/common/services/model.js';
import { PlaceholderTextContribution } from '../../../../editor/contrib/placeholderText/browser/placeholderTextContribution.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { IMemoriesService } from '../../../../platform/memories/common/memoriesService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IProjectService, type Project, type ProjectAppearance, type ProjectMaterial } from '../../../../platform/projects/common/projectService.js';
import { defaultButtonStyles, defaultSelectBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { FormDialogButton } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { OPEN_MEMORIES_COMMAND_ID } from '../../../../workbench/contrib/memories/browser/memorySettings.js';
import { IChatListCatalog, IChatWorkspaceListModel } from '../../chat/browser/chatListModel.js';
import type { CatalogProjectCreator, CatalogProjectMemoryMode } from '../../sessions/browser/views/sessionsCatalogList.js';
import { ProjectMemoryDialog } from './projectMemoryDialog.js';
import { ProjectAppearancePicker } from './projectAppearancePicker.js';
import type { ChatProjectEdit, CreatedLocalProject } from './projectsActions.js';
import { IProjectsViewService } from './projectsViewService.js';
import { maxProjectNameLength, projectNameLabel } from './projectName.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { createProjectFormDialog } from './projectFormDialog.js';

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
		@IModelService private readonly models: IModelService,
		@ILanguageService private readonly languages: ILanguageService,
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
		const nameLabel = h(document, 'label', {}, appearanceEdit
			? projectNameLabel()
			: localize('projects.nameLabel', 'What are you working on?'));
		const name = h(document, 'input', {
			properties: {
				type: 'text',
				value: project?.name ?? conversation?.details.name ?? appearanceEdit?.title ?? '',
				readOnly: !!appearanceEdit,
				required: true,
				maxLength: maxProjectNameLength,
				placeholder: localize('projects.namePlaceholder', 'Name your project'),
			},
		});
		name.id = generateUuid();
		nameLabel.htmlFor = name.id;
		const nameField = h(document, 'div', { className: 'ash-project-name ash-text-field' });
		const appearance = !instructionsOnly && (!edit || savedAppearance)
			? store.add(new ProjectAppearancePicker(container, nameField, Lxicon.projects, savedAppearance))
			: undefined;
		const appearanceChanged = () => appearance?.appearance.icon !== savedAppearance?.icon || appearance?.appearance.color !== savedAppearance?.color;
		if (!appearance) {
			const leadingIcon = h(document, 'span', { attributes: { 'aria-hidden': 'true' } });
			appendIcon(Lxicon.projects, leadingIcon);
			nameField.append(leadingIcon);
		}
		nameField.append(name);
		const nameGroup = h(document, 'div', { className: 'ash-project-form-field' },
			nameLabel, nameField);
		const instructionsLabel = localize('projects.instructions', 'Instructions');
		const instructionsTitle = h(document, 'label', {}, instructionsLabel);
		const instructionsViewport = h(document, 'div', { className: 'ash-sessions-editor-viewport' });
		const instructionsHost = h(document, 'div', { className: 'ash-project-instructions-editor ash-text-field ash-sessions-editor-field ash-input-box-instructions' }, instructionsViewport);
		const instructionsError = h(document, 'p', { className: 'ash-projects-form-error', attributes: { role: 'alert' } });
		instructionsError.id = generateUuid();
		const instructionsField = h(document, 'div', { className: 'ash-project-form-field' },
			instructionsOnly ? undefined : instructionsTitle, instructionsHost, instructionsError);
		const instructionsModel = store.add(this.models.createModel(
			project?.description ?? conversation?.details.description ?? '',
			this.languages.createById('markdown'), undefined, true,
		));
		const instructionsValue = () => instructionsModel.getValue(EndOfLinePreference.LF);
		const instructionsTooLong = () => instructionsModel.getValueLength(EndOfLinePreference.LF) > 20000;
		const initialName = name.value;
		const initialDescription = instructionsValue();
		let materials = [...(project?.materials ?? [])];
		let base = project;
		const instructionsChanged = () => instructionsValue() !== (base?.description ?? initialDescription).replace(/\r\n?/g, '\n');
		let needsMerge = false;
		const unresolved = new Set<'name' | 'instructions'>();
		const mergeControls = store.add(new DisposableStore());
		let chosenFolder: Extract<ProjectMaterial, { kind: 'folder'; }> | undefined;
		let pickingFolder = false;
		const folderRow = h(document, 'div', { className: 'ash-projects-folder-choice' });
		const locationRow = h(document, 'div', { className: 'ash-project-location' }, folderRow);
		const feedback = h(document, 'p', { className: 'ash-projects-form-error', attributes: { role: 'alert' } });
		const folder = store.add(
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
							folder.label = basename(resource);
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
		);
		const projectMemory = edit && !instructionsOnly ? this.createProjectMemoryButton(container, locationRow, edit, store) : undefined;
		if (conversation || appearanceEdit) folderRow.hidden = true;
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
		if (intro) {
			intro.id = generateUuid();
			form.append(intro, instructionsField);
		} else {
			form.append(nameGroup);
			if (!appearanceEdit) form.append(instructionsField);
			if (!folderRow.hidden || projectMemory) form.append(locationRow);
			if (memoryField) form.append(memoryField);
		}
		form.append(feedback, conflicts);
		let didSave = false;
		const dialog = store.add(
			createProjectFormDialog(
				container,
				instructionsOnly ? localize('projects.setInstructions', 'Set project instructions')
					: edit ? localize({ bundle: 'ash.menu', key: 'edit' }, 'Edit')
						: localize('projects.createTitle', 'Create a project'),
				form,
				{
					extraClasses: [
						...(instructionsOnly ? ['ash-project-instructions-dialog'] : []),
						...(hasCreationDetails ? ['ash-project-creation-dialog'] : []),
					],
					primaryButton: instructionsOnly ? localize('projects.saveInstructions', 'Save instructions')
						: edit ? localize('projects.save', 'Save changes') : localize('projects.create', 'Create'),
					secondaryButton: { label: localize('projects.reloadMerge', 'Reload and merge'), run: () => void reloadAndMerge() },
					renderFooter: readMemory ? footer => { memory = this.createMemoryButton(footer, readMemory, store); } : undefined,
					canClose: () => !name.disabled && !pickingFolder,
					shouldConfirmDiscard: () => name.value !== (base?.name ?? initialName) ||
						instructionsChanged() ||
						!!chosenFolder || appearanceChanged() || memoryModeChanged() || unresolved.size > 0,
				},
				this.instantiation.getOptional(IHostService),
			),
		);
		const style = getWindow(container).getComputedStyle(container);
		const fontSize = Number.parseFloat(style.fontSize);
		const instructionsEditor = appearanceEdit ? undefined : store.add(this.instantiation.createInstance(CodeEditorWidget, {
			container: instructionsViewport,
			model: instructionsModel,
			presentation: 'embedded',
			ariaLabel: instructionsLabel,
			placeholder: localize('projects.instructionsPlaceholder', 'For example, use concise explanations and include examples where helpful.'),
			fontFamily: style.fontFamily,
			fontSize,
			lineHeight: Math.round(fontSize * 1.5),
			automaticLayout: true,
			tabFocusMode: true,
			multiCursorLimit: 1,
			lineDecorationsWidth: 0,
			folding: false,
			glyphMargin: false,
			overviewRulerLanes: 0,
			wordWrap: 'on',
			scrollBeyondLastLine: false,
			padding: { top: 12, bottom: 12 },
			contributionIds: [EditorCoreCommandId.selectAll, 'editor.contrib.codeServices'],
			contributions: [{ id: PlaceholderTextContribution.ID, ctor: PlaceholderTextContribution, instantiation: EditorContributionInstantiation.Eager }],
		}));
		const instructionsInput = instructionsEditor?.controller.textArea ?? instructionsEditor?.controller.element;
		if (instructionsInput) {
			instructionsInput.id = generateUuid();
			instructionsTitle.htmlFor = instructionsInput.id;
			instructionsInput.setAttribute('aria-describedby', intro ? `${intro.id} ${instructionsError.id}` : instructionsError.id);
		}
		const setInstructionsReadOnly = (readOnly: boolean) => {
			instructionsEditor?.updateOptions({ readOnly, domReadOnly: readOnly, tabIndex: readOnly ? -1 : 0 });
		};
		const focusDraft = () => (instructionsOnly ? instructionsEditor : name)?.focus();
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
				folderRow.hidden = !!selected;
				if (memory) memory.hidden = !!selected;
				if (memoryField) memoryField.hidden = !selected?.supportsMemoryMode;
				const hint = selected?.description ?? localize('projects.localCreationDescription', 'Saved locally in Ash.');
				help.element.setAttribute('aria-description', hint);
				sourceHover.update(hint);
			};
			store.add(sourceChoice.onDidSelect(updateSource));
			updateSource();
		}
		const submit = dialog.getButton(FormDialogButton.Submit);
		const reload = dialog.getButton(FormDialogButton.Secondary);
		reload.hidden = true;
		const updateSubmit = () => {
			const tooLong = instructionsTooLong();
			const message = tooLong ? localize('projects.textTooLong', 'Keep the content to 20,000 characters or fewer.') : '';
			if (instructionsError.textContent !== message) {
				instructionsError.textContent = message;
				if (tooLong) instructionsInput?.setAttribute('aria-invalid', 'true');
				else instructionsInput?.removeAttribute('aria-invalid');
			}
			submit.enabled = !name.disabled && !tooLong && !needsMerge && unresolved.size === 0 &&
				(instructionsOnly ? instructionsChanged() : !!name.value.trim());
		};
		store.add(addDisposableListener(name, 'input', updateSubmit));
		store.add(instructionsModel.onDidChangeContent(updateSubmit));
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
			const read = field === 'name' ? () => name.value : instructionsValue;
			const write = (value: string) => {
				if (field === 'name') name.value = value;
				else instructionsModel.setValue(value);
			};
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
			mergeControls.add(field === 'name'
				? addDisposableListener(name, 'input', keepEditedDraft)
				: instructionsModel.onDidChangeContent(event => {
					// Switching the merge choice replaces the model without changing the stored draft.
					if (event.reason !== TextModelChangeReason.Reset) keepEditedDraft();
				}));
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
			name.disabled = true;
			setInstructionsReadOnly(true);
			folder.enabled = false;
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
			name.disabled = false;
			setInstructionsReadOnly(false);
			folder.enabled = true;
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
					name.disabled || pickingFolder || instructionsTooLong() || (instructionsOnly ? !instructionsChanged() : !name.value.trim()) ||
					(!remote && this.chatProjects.state.get().busy) ||
					needsMerge ||
					unresolved.size ||
					offerMerge()
				) {
					return;
				}
				dialog.formBusy = true;
				feedback.textContent = '';
				name.disabled = true;
				setInstructionsReadOnly(true);
				folder.enabled = false;
				locationRow.inert = true;
				if (sourceChoice) sourceChoice.enabled = false;
				if (memory) memory.enabled = false;
				if (memoryChoice) memoryChoice.enabled = false;
				if (appearance) appearance.enabled = false;
				const details = instructionsOnly
					? { name: name.value, description: instructionsValue() }
					: { name: name.value.trim(), description: instructionsValue().trim(), memoryMode: memoryMode() };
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
						if (!base) return this.chatProjects.create(id, details.name, details.description, materials, appearance?.appearance, !isSelectionCurrent);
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
						name.disabled = false;
						setInstructionsReadOnly(false);
						folder.enabled = true;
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
