import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { getHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { basename, extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import type { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IProjectService, type Project } from '../../../../platform/projects/common/projectService.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionFolderAuthorizationService } from '../../../services/workspace/common/sessionFolderAuthorizationService.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import type { SessionWorkspaceSelection } from '../../../../workbench/services/sessions/common/workspaceSelection.js';
import { ProjectAppearancePicker } from './projectAppearancePicker.js';
import { maxProjectNameLength } from './projectName.js';
import { createProjectFormDialog } from './projectFormDialog.js';

export const CodeProjectEditingFocused = new RawContextKey<boolean>('sessionsCodeProjectEditingFocused', false);

/** Owns the Code project form and its folder selection. */
export class CodeProjectDialog {
	constructor(
		@IProjectService private readonly projects: IProjectService,
		@IFileDialogService private readonly files: IFileDialogService,
		@ICommandService private readonly commands: ICommandService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@ISessionsService private readonly sessions: ISessionsService,
		@ISessionFolderAuthorizationService private readonly folderAuthorization: ISessionFolderAuthorizationService,
	) { }

	async show(container: HTMLElement, store: DisposableStore, editProjectId?: string, prepareFocus?: () => void): Promise<(() => Promise<void>) | undefined> {
		const editing = editProjectId !== undefined;
		let base: Project | undefined;
		if (editing) {
			try {
				base = await this.projects.read(editProjectId);
			} catch (error) {
				if (store.isDisposed) return;
				throw error;
			}
			if (store.isDisposed) return;
		}
		const document = container.ownerDocument;
		const nameLabel = localize('projects.nameLabel', 'What are you working on?');
		const name = h(document, 'input', {
			attributes: { 'aria-label': nameLabel },
			properties: { type: 'text', maxLength: maxProjectNameLength, placeholder: nameLabel, value: base?.name ?? '' },
		});
		const nameField = h(document, 'div', { className: 'ash-project-name ash-sessions-text-field' });
		const appearance = store.add(new ProjectAppearancePicker(container, nameField, Lxicon.folder, base));
		nameField.append(name);
		const feedback = h(document, 'p', { className: 'ash-projects-form-error', attributes: { role: 'alert' } });
		const form = h(document, 'form', { className: 'ash-projects-form' }, nameField);
		if (editing) CodeProjectEditingFocused.bindTo(store.add(this.contextKeys.createScoped(form))).set(true);
		form.id = generateUuid();
		const id = generateUuid();
		const initialMaterials = base?.materials.filter(material => material.kind === 'folder') ?? [];
		const folderKey = (resource: URI) => extUriBiasedIgnorePathCase.getComparisonKey(resource);
		const materials = new Map(initialMaterials.map(material => [folderKey(material.resource), material]));
		const roots = new Map(base?.roots?.map(resource => [folderKey(resource), {
			resource, name: basename(resource) || resource.fsPath,
		}]));
		const sourceFolders = () => new Map<string, { resource: URI; name: string; }>([...materials, ...roots]);
		let primaryKey = base?.primaryFolder ? folderKey(base.primaryFolder) : sourceFolders().keys().next().value;
		const rows = store.add(new DisposableStore());
		const sourceLabel = localize('projects.code.sourceFolders', 'Source folders');
		const list = h(document, 'ul', { className: 'ash-code-project-folder-list', attributes: { 'aria-label': sourceLabel }, properties: { hidden: true } });
		const panel = h(document, 'div', { className: 'ash-code-project-folder-panel' }, list);
		const source = h(document, 'fieldset', { className: 'ash-code-project-source' },
			h(document, 'legend', sourceLabel), panel);
		form.append(source, feedback);
		let picking = false;
		let saving = false;
		let created: { readonly projectId: string; readonly workspace: SessionWorkspaceSelection; readonly navigationRevision: number; } | undefined;
		const add = store.add(new Button(panel, {
			...defaultButtonStyles,
			label: localize('projects.code.addFolder', 'Add folder'),
			icon: Lxicon.newFolder,
			presentation: 'secondary',
			onClick: async () => {
				if (picking || saving) return;
				picking = true;
				feedback.textContent = '';
				updateSubmit();
				try {
					const folders = await this.files.showOpenDialog({
						title: localize('sessions.workspace.browseTitle', 'Choose a folder'),
						canSelectFiles: false, canSelectFolders: true, canSelectMany: true, availableFileSystems: ['file'],
					});
					if (store.isDisposed) return;
					for (const resource of folders ?? []) {
						if (resource.scheme !== 'file' || resource.authority) continue;
						const folderName = basename(resource);
						const key = folderKey(resource);
						if (roots.has(key)) continue;
						materials.set(key, {
							kind: 'folder', resource, name: folderName.trim() ? folderName : resource.fsPath,
						});
					}
					primaryKey ??= sourceFolders().keys().next().value;
					renderFolders();
				} catch {
					if (!store.isDisposed) feedback.textContent = localize('projects.code.pickFailed', 'Could not add folders. Try again.');
				} finally {
					picking = false;
					if (!store.isDisposed) {
						updateSubmit();
						add.focus();
					}
				}
			},
		}));
		function firstFolderName(): string | undefined {
			return materials.values().next().value?.name;
		}

		function renderFolders(focusPrimary = false): void {
			rows.clear();
			list.replaceChildren();
			const folders = sourceFolders();
			list.hidden = folders.size === 0;
			name.placeholder = firstFolderName() ?? nameLabel;
			for (const [key, folder] of folders) {
				const path = folder.resource.fsPath;
				const row = h(document, 'li');
				appendIcon(Lxicon.folder, row);
				const nameLabelElement = h(document, 'span', { className: 'ash-code-project-folder-name' }, folder.name);
				row.append(nameLabelElement);
				rows.add(getHoverDelegate().setupDelayedHover(nameLabelElement, { content: path }));
				const actions = h(document, 'div', { className: 'ash-code-project-folder-actions' });
				row.append(actions);
				list.append(row);
				if (editing && key === primaryKey) {
					actions.append(h(document, 'span', { className: 'ash-code-project-primary-label' }, localize('projects.code.primaryFolder', 'Primary')));
					if (focusPrimary) {
						row.tabIndex = -1;
						row.focus();
					}
				} else if (editing) {
					const makePrimary = rows.add(new Button(actions, {
						...defaultButtonStyles,
						label: localize('projects.code.setPrimaryFolder', 'Make primary'),
						ariaLabel: localize('projects.code.setPrimaryFolderAria', 'Make {0} primary', path),
						presentation: 'secondary',
						onClick: () => {
							primaryKey = key;
							renderFolders(true);
							status(localize('projects.code.primaryFolderSelected', '{0} is the primary folder.', folder.name));
						},
					}));
					makePrimary.element.classList.add('ash-code-project-set-primary');
				}
				if (!materials.has(key) || roots.has(key)) continue;
				const label = localize('projects.code.removeFolder', 'Remove {0}', path);
				rows.add(new Button(actions, {
					...defaultButtonStyles,
					label,
					title: label,
					icon: Lxicon.close,
					iconOnly: true,
					presentation: 'secondary',
					onClick: () => {
						materials.delete(key);
						if (primaryKey === key) {
							primaryKey = sourceFolders().keys().next().value;
						}
						renderFolders();
						updateSubmit();
						add.focus();
					},
				}));
			}
		}
		const actions = h(document, 'div', { className: 'ash-sessions-form-actions' });
		const foldersChanged = (): boolean => {
			const savedFolders = base?.materials.filter(material => material.kind === 'folder') ?? [];
			return materials.size !== savedFolders.length ||
				savedFolders.some(material => !materials.has(extUriBiasedIgnorePathCase.getComparisonKey(material.resource)));
		};
		const primaryChanged = (): boolean => primaryKey !== (base?.primaryFolder
			? folderKey(base.primaryFolder)
			: base?.materials.filter(material => material.kind === 'folder').map(material => folderKey(material.resource))[0] ?? roots.keys().next().value);
		const dialog = store.add(createProjectFormDialog(container, editing
			? localize({ bundle: 'ash.menu', key: 'edit' }, 'Edit')
			: localize('projects.createTitle', 'Create a project'), form, actions, {
			canClose: () => !picking && !saving,
			shouldConfirmDiscard: () => name.value !== (base?.name ?? '') || foldersChanged() || (editing && primaryChanged()) ||
				appearance.appearance.icon !== base?.icon || appearance.appearance.color !== base?.color,
		}));
		store.add(new Button(actions, {
			...defaultButtonStyles,
			label: localize('projects.cancel', 'Cancel'),
			presentation: 'secondary',
			onClick: () => void dialog.requestClose(),
		}));
		const submit = store.add(new Button(actions, {
			...defaultButtonStyles, label: editing ? localize('projects.save', 'Save changes') : localize('projects.create', 'Create'),
			presentation: 'primary', type: 'submit', enabled: false,
		}));
		submit.element.setAttribute('form', form.id);
		function projectName(): string | undefined {
			return name.value.trim() || firstFolderName();
		}

		function updateSubmit(): void {
			submit.enabled = !!projectName() && !picking && !saving;
		}
		store.add(addDisposableListener(name, 'input', updateSubmit));
		store.add(addDisposableListener(form, 'submit', async event => {
			event.preventDefault();
			const title = projectName();
			if (picking || saving || !title) return;
			saving = name.disabled = source.disabled = true;
			appearance.enabled = false;
			feedback.textContent = '';
			updateSubmit();
			try {
				if (base) {
					if (title !== base.name || foldersChanged() || primaryChanged()) {
						const files = base.materials.filter(material => material.kind !== 'folder');
						const primary = primaryKey === undefined ? undefined : sourceFolders().get(primaryKey)?.resource;
						base = await this.projects.update(base, title, base.description, [...files, ...materials.values()], primary);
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
					const folders = [...materials.values()].map(material => material.resource.fsPath);
					const firstFolder = folders[0];
					let workspace: SessionWorkspaceSelection = { type: 'current' };
					if (firstFolder) {
						const controller = new AbortController();
						using cancelOnClose = store.add(toDisposable(() => controller.abort()));
						using navigation = this.sessions.onDidChange(() => {
							if (this.sessions.navigationRevision !== navigationRevision) controller.abort();
						});
						try {
							const accepted = await this.folderAuthorization.authorize(folders, controller.signal, { explicitGrant: true });
							if (!accepted || controller.signal.aborted || this.sessions.navigationRevision !== navigationRevision) return;
						} finally {
							store.delete(cancelOnClose);
						}
						workspace = { type: 'local', root: firstFolder };
					}
					const project = await this.projects.create(id, title, '', [...materials.values()], 'code', appearance.appearance);
					if (!store.isDisposed) created = { projectId: project.id, workspace, navigationRevision };
				}
				if (!store.isDisposed) dialog.dispose();
			} catch (error) {
				if (!store.isDisposed && !isCancellationError(error)) feedback.textContent = toErrorMessage(error);
			} finally {
				if (!store.isDisposed && !dialog.isDisposed) {
					saving = name.disabled = source.disabled = false;
					appearance.enabled = true;
					updateSubmit();
					if (form.isConnected) name.focus();
				}
			}
		}));
		renderFolders();
		updateSubmit();
		prepareFocus?.();
		const closed = dialog.show();
		name.focus();
		await closed;
		if (!created) return;
		const { projectId, workspace, navigationRevision } = created;
		return async () => {
			if (this.sessions.navigationRevision !== navigationRevision) return;
			this.sessions.openNewSession(undefined, { providerId: LOCAL_AGENT_HOST_PROVIDER_ID, projectId, workspace });
			await this.commands.executeCommand('sessions.open.code', 'conversation');
		};
	}
}
