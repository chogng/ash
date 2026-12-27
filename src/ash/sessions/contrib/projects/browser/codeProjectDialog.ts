import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { equals } from '../../../../base/common/arrays.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IProjectService, type Project } from '../../../../platform/projects/common/projectService.js';
import { defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import type { SessionWorkspaceSelection } from '../../../../workbench/services/sessions/common/workspaceSelection.js';
import { createProjectFoldersField } from './projectFoldersField.js';
import { createProjectRepositories } from './projectRepositories.js';
import { ProjectAppearancePicker } from './projectAppearancePicker.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { createProjectNameInput } from './projectForm.js';

export const CodeProjectEditingFocused = new RawContextKey<boolean>('sessionsCodeProjectEditingFocused', false);

export interface CreatedCodeProject {
	readonly projectId: string;
	readonly workspace: SessionWorkspaceSelection;
	readonly navigationRevision: number;
}

/** Owns the Code project form and its folder selection. */
export class CodeProjectDialog {
	constructor(
		@IProjectService private readonly projects: IProjectService,
		@IInstantiationService private readonly services: IInstantiationService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@ISessionsService private readonly sessions: ISessionsService,
		@IHostService private readonly hostService: IHostService,
	) { }

	async show(container: HTMLElement, store: DisposableStore, editProjectId?: string, prepareFocus?: () => void, isCurrent?: () => boolean): Promise<CreatedCodeProject | undefined> {
		const editing = editProjectId !== undefined;
		let base: Project | undefined;
		if (editing) {
			try {
				base = await this.projects.read(editProjectId, 'code');
			} catch (error) {
				if (store.isDisposed) return;
				throw error;
			}
			if (store.isDisposed) return;
		}
		const document = container.ownerDocument;
		const form = h(document, 'form', { className: 'ash-projects-form ash-project-details-form' });
		const nameGroup = h(document, 'div', { className: 'ash-project-form-field' });
		form.append(nameGroup);
		const name = store.add(createProjectNameInput(nameGroup, base?.name ?? ''));
		const appearance = store.add(new ProjectAppearancePicker(container, name.element, Lxicon.folder, base));
		const feedback = h(document, 'p', { className: 'ash-projects-form-error', attributes: { role: 'alert' } });
		if (editing) CodeProjectEditingFocused.bindTo(store.add(this.contextKeys.createScoped(form))).set(true);
		const id = generateUuid();
		const descriptionLabel = h(document, 'label', {}, localize('symphony.projectDescription', 'Project description'));
		form.append(descriptionLabel);
		const description = store.add(new InputBox(descriptionLabel, {
			inputBoxStyles: defaultInputBoxStyles, flexibleHeight: true, multiline: { sizing: 'fixed' }, presentation: 'form',
		}));
		description.value = base?.description ?? '';
		const folders = createProjectFoldersField(this.services, store, name, feedback, 'code', updateSubmit, base);
		form.append(folders.element);
		const repositories = createProjectRepositories(form, store, base?.repositoryUrls ?? []);
		form.append(feedback);
		let created: CreatedCodeProject | undefined;
		const detailsChanged = () => name.value !== (base?.name ?? '') || description.value !== (base?.description ?? '')
			|| folders.changedSince(base) || !equals(repositories.urls(), base?.repositoryUrls ?? []);
		const dialog = store.add(new Dialog(container, editing
			? localize({ bundle: 'ash.menu', key: 'edit' }, 'Edit')
			: localize('projects.createTitle', 'Create a project'),
			[editing ? localize('projects.save', 'Save changes') : localize('projects.create', 'Create'), localize('dialog.cancel', 'Cancel')],
			createWorkbenchDialogOptions({
				form, cancelId: 1, modal: false, closeOnBackdropClick: true,
				extraClasses: ['ash-projects-dialog'],
				canClose: () => !folders.picking,
				confirmDiscard: {
					dialogService: this.services.get(IDialogService),
					isDirty: () => detailsChanged() ||
						appearance.appearance.icon !== base?.icon || appearance.appearance.color !== base?.color,
				},
			}, this.hostService)));
		const submit = dialog.getButton(0);
		function updateSubmit(): void {
			submit.enabled = (!editing || !!name.value.trim()) && !folders.picking && !dialog.formBusy;
		}
		store.add(name.onDidChange(updateSubmit));
		store.add(addDisposableListener(form, 'submit', async event => {
			event.preventDefault();
			const title = name.value.trim();
			if (folders.picking || dialog.formBusy || (editing && !title)) return;
			dialog.formBusy = folders.element.disabled = true;
			description.enabled = false;
			repositories.setEnabled(false);
			name.enabled = false;
			appearance.enabled = false;
			feedback.textContent = '';
			updateSubmit();
			try {
				if (base) {
					if (detailsChanged()) {
						const files = base.materials.filter(material => material.kind !== 'folder');
						base = await this.projects.update(base, title, description.value.trim(), [...files, ...folders.materials], folders.primary, repositories.urls());
					}
					// Keep each committed revision so a retry only saves the remaining draft fields.
					const draft = appearance.appearance;
					for (const field of ['icon', 'color'] as const) {
						if (base[field] !== draft[field]) {
							base = await this.projects.setAppearance(base, field, draft[field]);
						}
					}
				} else {
					const navigationRevision = this.sessions.navigationRevision;
					const controller = new AbortController();
					using cancelOnClose = store.add(toDisposable(() => controller.abort()));
					using navigation = this.sessions.onDidChange(() => {
						if (this.sessions.navigationRevision !== navigationRevision) controller.abort();
					});
					try {
						if (isCurrent && !isCurrent()) { dialog.dispose(); return; }
						const draft = await folders.prepare(id, controller.signal);
						if (!draft || controller.signal.aborted) return;
						if (isCurrent && !isCurrent()) { dialog.dispose(); return; }
						const project = await this.projects.create(id, draft.name, description.value.trim(), draft.materials, 'code', appearance.appearance, repositories.urls());
						const root = (project.primaryFolder ?? draft.materials[0]?.resource)?.fsPath;
						const workspace: SessionWorkspaceSelection = root ? { type: 'local', root } : { type: 'current' };
						if (!store.isDisposed) created = { projectId: project.id, workspace, navigationRevision };
					} finally {
						store.delete(cancelOnClose);
					}
				}
				if (!store.isDisposed) dialog.dispose();
			} catch (error) {
				if (!store.isDisposed && !isCancellationError(error)) feedback.textContent = toErrorMessage(error);
			} finally {
				if (!store.isDisposed && !dialog.isDisposed) {
					dialog.formBusy = folders.element.disabled = false;
					description.enabled = true;
					repositories.setEnabled(true);
					name.enabled = true;
					appearance.enabled = true;
					updateSubmit();
					if (form.isConnected) name.focus();
				}
			}
		}));
		updateSubmit();
		prepareFocus?.();
		const closed = dialog.show();
		name.focus();
		await closed;
		return created;
	}
}
