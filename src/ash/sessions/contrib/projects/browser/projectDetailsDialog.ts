import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { AnchorAlignment } from '../../../../base/browser/ui/contextview/contextview.js';
import { getHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { equals } from '../../../../base/common/arrays.js';
import { DisposableMap, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { defaultButtonStyles, defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { createProjectFormDialog } from './projectFormDialog.js';
import { maxProjectNameLength } from './projectName.js';
import type { URI } from '../../../../base/common/uri.js';
import { SessionsFormDialogs } from '../../../browser/ui/sessionsFormDialogs.js';
import './media/projectDetails.css';

export interface ProjectDetails {
	readonly name: string;
	readonly description: string;
	readonly sourceFolders: readonly URI[];
	readonly repositoryUrls: readonly string[];
}

export interface ProjectFormTarget {
	save(id: string, details: ProjectDetails): Promise<boolean>;
}

export class ProjectDetailsDialog extends SessionsFormDialogs {
	constructor(
		@IFileDialogService private readonly files: IFileDialogService,
		@IHostService host: IHostService,
	) { super(host); }

	public open(host: HTMLElement, target: ProjectFormTarget, initial?: ProjectDetails & { id: string; }): Promise<boolean> {
		const title = initial ? localize('symphony.editProjectTitle', 'Edit project') : localize('symphony.newProject', 'New project');
		const id = initial?.id ?? generateUuid();
		return this.show(host, title, (form, resources, effects) => {
			const document = form.ownerDocument;
			form.classList.add('ash-project-details-form');
			const nameLabel = h(document, 'label', {}, localize('symphony.projectName', 'Project name'));
			const name = h(document, 'input', {
				properties: {
					type: 'text', maxLength: maxProjectNameLength, value: initial?.name ?? '',
					placeholder: localize('projects.namePlaceholder', 'Name your project'),
				},
			});
			name.id = generateUuid();
			nameLabel.htmlFor = name.id;
			const leadingIcon = h(document, 'span');
			appendIcon(Lxicon.kanban, leadingIcon);
			const nameField = h(document, 'div', { className: 'ash-project-name ash-sessions-text-field' }, leadingIcon, name);
			form.append(h(document, 'div', { className: 'ash-sessions-form-field ash-projects-form' }, nameLabel, nameField));
			const description = resources.add(new InputBox<true>(this.field(form, localize('symphony.projectDescription', 'Project description')), {
				inputBoxStyles: defaultInputBoxStyles, flexibleHeight: true, presentation: 'form',
			}));
			description.inputElement.classList.add('ash-project-details-description-input');
			description.value = initial?.description ?? '';

			const initialRepositoryUrls = initial?.repositoryUrls ?? [];
			const repositories = this.repositoryFields(form, resources, initialRepositoryUrls, effects.changed);

			const { group: folderField, header: folderHeader } = this.projectFormGroup(form, initial ? localize('projects.code.sourceFolders', 'Source folders') : localize('symphony.workingDirectories', 'Local working directories (required)'));
			const removeButtons = resources.add(new DisposableMap<string, Button>());
			const folders = new Map((initial?.sourceFolders ?? []).map(folder => [extUriBiasedIgnorePathCase.getComparisonKey(folder), folder]));
			const folderList = h(document, 'ul', { className: 'ash-project-details-folders' });
			folderField.append(folderList);
			const chooseFolders = localize('symphony.chooseFolders', 'Choose folders');
			const addFolders = localize('symphony.addFolders', 'Add folders');
			const browse = resources.add(new Button(folderHeader, {
				...defaultButtonStyles, label: addFolders, title: addFolders, icon: Lxicon.add, iconOnly: true, presentation: 'secondary',
				onClick: async () => {
					// Browser Quick Input mounts in the dialog containing the focused control.
					browse.focus();
					await effects.browse(async () => {
						const selected = await this.files.showOpenDialog({
							title: chooseFolders, canSelectFiles: false, canSelectFolders: true, canSelectMany: true, availableFileSystems: ['file'],
						});
						if (!form.isConnected || !selected) return;
						for (const folder of selected) folders.set(extUriBiasedIgnorePathCase.getComparisonKey(folder), folder);
						renderFolders();
					});
					if (form.isConnected) browse.focus();
				},
			}));
			function renderFolders(): void {
				removeButtons.clearAndDisposeAll();
				folderList.replaceChildren();
				folderList.hidden = folders.size === 0;
				for (const [key, folder] of folders) {
					const row = h(document, 'li', { className: 'ash-dialog-resource' }, h(document, 'span', folder.fsPath));
					const label = localize('symphony.removeFolder', 'Remove {0}', folder.fsPath);
					removeButtons.set(key, new Button(row, {
						...defaultButtonStyles, label, title: label, icon: Lxicon.close, iconOnly: true, presentation: 'secondary',
						onClick: () => {
							folders.delete(key);
							renderFolders();
							effects.changed();
							browse.focus();
						},
					}));
					folderList.append(row);
				}
			}
			renderFolders();
			const details = (): ProjectDetails => ({
				name: name.value.trim(), description: description.value.trim(), sourceFolders: [...folders.values()],
				repositoryUrls: repositories.urls(),
			});
			const changedDetails = () => name.value !== (initial?.name ?? '') || description.value !== (initial?.description ?? '')
				|| !equals(repositories.urls(), initialRepositoryUrls)
				|| !equals([...folders.values()], initial?.sourceFolders ?? [], (left, right) => extUriBiasedIgnorePathCase.isEqual(left, right));

			return {
				valid: () => !!name.value.trim() && (folders.size > 0 || !!initial) && changedDetails(), dirty: changedDetails,
				primary: {
					label: initial ? localize('symphony.saveProject', 'Save changes') : title,
					run: () => target.save(id, details()),
				},
				onBusyChange: (busy, browsing) => {
					name.disabled = busy;
					description.enabled = !busy;
					repositories.setEnabled(!busy);
					browse.enabled = !busy || browsing;
					for (const [, button] of removeButtons) button.enabled = !busy;
				},
			};
		}, createProjectFormDialog);
	}

	private projectFormGroup(form: HTMLFormElement, title: string) {
		const document = form.ownerDocument;
		const label = h(document, 'span', { attributes: { id: generateUuid() } }, title);
		const heading = h(document, 'div', { className: 'ash-sessions-form-field-heading' }, label);
		const header = h(document, 'div', { className: 'ash-sessions-form-field-header' }, heading);
		const group = h(document, 'div', { className: 'ash-sessions-form-field', attributes: { role: 'group', 'aria-labelledby': label.id } }, header);
		form.append(group);
		return { group, header, heading };
	}

	private repositoryFields(form: HTMLFormElement, resources: DisposableStore, initialUrls: readonly string[], changed: () => void) {
		const document = form.ownerDocument;
		const { group, header, heading } = this.projectFormGroup(form, localize('symphony.repositoryUrls', 'Repository URLs'));
		const fields = h(document, 'div', { className: 'ash-sessions-form-field' });
		const hintText = localize('symphony.repositoryUrlsHint', 'Ash saves these addresses without cloning the repositories.');
		const hint = h(document, 'span', { attributes: { id: generateUuid() }, properties: { hidden: true } }, hintText);
		group.append(fields, hint);
		const help = resources.add(new Button(heading, {
			...defaultButtonStyles, label: localize('symphony.repositoryUrlsHelp', 'About repository URLs'),
			icon: Lxicon.question, iconOnly: true, presentation: 'secondary', onClick: () => helpHover.show(),
		}));
		help.element.setAttribute('aria-description', hintText);
		const helpHover = resources.add(getHoverDelegate().setupHover({
			target: help.element, content: hintText, anchorAlignment: AnchorAlignment.Left,
		}));

		const rows: { input: InputBox; remove: Button; }[] = [];
		const addLabel = localize('symphony.addRepositoryUrl', 'Add repository URL');
		const add = resources.add(new Button(header, {
			...defaultButtonStyles, label: addLabel, title: addLabel, icon: Lxicon.add, iconOnly: true, presentation: 'secondary',
			onClick: () => {
				const input = appendRow('');
				updateRows();
				input.focus();
			},
		}));
		function updateRows(): void {
			rows.forEach(({ input, remove }, index) => {
				input.inputElement.setAttribute('aria-label', localize('symphony.repositoryUrlEntry', 'Repository URL {0}', index + 1));
				remove.label = localize('symphony.removeRepositoryUrl', 'Remove repository URL {0}', index + 1);
				remove.setTitle(remove.label);
				remove.hidden = rows.length === 1;
			});
		}
		function appendRow(value: string): InputBox {
			const store = resources.add(new DisposableStore());
			const row = h(document, 'div', { className: 'ash-project-repository-row' });
			fields.append(row);
			store.add(toDisposable(() => row.remove()));
			const input = store.add(new InputBox(row, {
				inputBoxStyles: defaultInputBoxStyles, placeholder: 'https://github.com/owner/repo', presentation: 'form',
			}));
			input.value = value;
			input.inputElement.spellcheck = false;
			input.inputElement.inputMode = 'url';
			input.inputElement.setAttribute('aria-describedby', hint.id);
			const remove = store.add(new Button(row, {
				...defaultButtonStyles, label: '', icon: Lxicon.close, iconOnly: true, presentation: 'secondary',
				onClick: () => {
					const index = rows.findIndex(entry => entry.input === input);
					rows.splice(index, 1);
					resources.delete(store);
					store.dispose();
					updateRows();
					changed();
					(rows[index] ?? rows.at(-1))?.input.focus();
				},
			}));
			rows.push({ input, remove });
			return input;
		}
		for (const url of initialUrls.length ? initialUrls : ['']) appendRow(url);
		updateRows();
		return {
			urls: () => [...new Set(rows.map(({ input }) => input.value.trim()).filter(Boolean))],
			setEnabled: (enabled: boolean) => {
				add.enabled = enabled;
				for (const { input, remove } of rows) input.enabled = remove.enabled = enabled;
			},
		};
	}

}
