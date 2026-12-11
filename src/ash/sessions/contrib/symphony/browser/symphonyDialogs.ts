import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { AnchorAlignment } from '../../../../base/browser/ui/contextview/contextview.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { getHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { SelectBox } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { equals } from '../../../../base/common/arrays.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import type { SymphonyProjectDetails, SymphonyProjectRecord, SymphonySubmitMode, SymphonyTaskTarget } from '../../../../platform/symphony/common/symphonyService.js';
import { defaultButtonStyles, defaultInputBoxStyles, defaultSelectBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import type { ISymphonyService } from './symphonyService.js';

export class SymphonyDialogs extends Disposable {
	private readonly active = this._register(new MutableDisposable<DisposableStore>());

	constructor(private readonly symphony: ISymphonyService, private readonly files: IFileDialogService) { super(); }

	public newProject(host: HTMLElement, create: (id: string, details: SymphonyProjectDetails) => Promise<boolean>): Promise<boolean> {
		const label = localize('symphony.newProject', 'New project');
		const id = generateUuid();
		return this.projectForm(host, label, undefined, label, details => create(id, details));
	}

	public editProject(host: HTMLElement, project: SymphonyProjectRecord): Promise<boolean> {
		return this.projectForm(host, localize('symphony.editProjectTitle', 'Edit project'), project,
			localize('symphony.saveProject', 'Save changes'), details => this.symphony.editProject(project, details));
	}

	private projectForm(host: HTMLElement, title: string, initial: SymphonyProjectDetails | undefined, submitLabel: string, submit: (details: SymphonyProjectDetails) => Promise<boolean>): Promise<boolean> {
		return this.show(host, title, (form, resources, effects) => {
			const document = form.ownerDocument;
			const name = resources.add(new InputBox(this.field(form, localize('symphony.projectName', 'Project name')), {
				inputBoxStyles: defaultInputBoxStyles, presentation: 'field',
			}));
			name.value = initial?.name ?? '';
			name.inputElement.maxLength = 200;
			const description = resources.add(new InputBox<true>(this.field(form, localize('symphony.projectDescription', 'Project description')), {
				inputBoxStyles: defaultInputBoxStyles, flexibleHeight: true, presentation: 'field',
			}));
			description.inputElement.classList.add('ash-symphony-project-description-input');
			description.value = initial?.description ?? '';

			const initialRepositoryUrls = initial?.repositoryUrls ?? [];
			const repositories = this.repositoryFields(form, resources, initialRepositoryUrls, effects.changed);

			const { group: folderField, header: folderHeader } = this.projectFormGroup(form, localize('symphony.workingDirectories', 'Local working directories'));
			const removeButtons = resources.add(new DisposableMap<string, Button>());
			const folders = new Map((initial?.sourceFolders ?? []).map(folder => [extUriBiasedIgnorePathCase.getComparisonKey(folder), folder]));
			const folderList = h(document, 'ul', { className: 'ash-symphony-project-folders' });
			folderField.append(folderList);
			const chooseFolders = localize('symphony.chooseFolders', 'Choose folders');
			const addFolders = localize('symphony.addFolders', 'Add folders');
			const browse = resources.add(new Button(folderHeader, {
				...defaultButtonStyles, label: addFolders, title: addFolders, icon: Lxicon.add, iconOnly: true, presentation: 'quiet',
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
						...defaultButtonStyles, label, title: label, icon: Lxicon.close, iconOnly: true, presentation: 'quiet',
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
			const details = (): SymphonyProjectDetails => ({
				name: name.value.trim(), description: description.value.trim(), sourceFolders: [...folders.values()],
				repositoryUrls: repositories.urls(),
			});
			const dirty = () => name.value !== (initial?.name ?? '') || description.value !== (initial?.description ?? '')
				|| !equals(repositories.urls(), initialRepositoryUrls)
				|| !equals([...folders.values()], initial?.sourceFolders ?? [], (left, right) => extUriBiasedIgnorePathCase.isEqual(left, right));
			return {
				valid: () => !!name.value.trim() && dirty(), dirty,
				primary: { label: submitLabel, run: () => submit(details()) },
				onBusyChange: (busy, browsing) => {
					name.enabled = description.enabled = !busy;
					repositories.setEnabled(!busy);
					browse.enabled = !busy || browsing;
					for (const [, button] of removeButtons) button.enabled = !busy;
				},
			};
		}, { modal: false, closeOnBackdropClick: true });
	}

	private projectFormGroup(form: HTMLFormElement, title: string) {
		const document = form.ownerDocument;
		const label = h(document, 'span', { attributes: { id: generateUuid() } }, title);
		const heading = h(document, 'div', { className: 'ash-symphony-field-heading' }, label);
		const header = h(document, 'div', { className: 'ash-symphony-field-header' }, heading);
		const group = h(document, 'div', { className: 'ash-symphony-field', attributes: { role: 'group', 'aria-labelledby': label.id } }, header);
		form.append(group);
		return { group, header, heading };
	}

	private repositoryFields(form: HTMLFormElement, resources: DisposableStore, initialUrls: readonly string[], changed: () => void) {
		const document = form.ownerDocument;
		const { group, header, heading } = this.projectFormGroup(form, localize('symphony.repositoryUrls', 'Repository URLs'));
		const fields = h(document, 'div', { className: 'ash-symphony-field' });
		const hintText = localize('symphony.repositoryUrlsHint', 'Ash saves these addresses without cloning the repositories.');
		const hint = h(document, 'span', { attributes: { id: generateUuid() }, properties: { hidden: true } }, hintText);
		group.append(fields, hint);
		const help = resources.add(new Button(heading, {
			...defaultButtonStyles, label: localize('symphony.repositoryUrlsHelp', 'About repository URLs'),
			icon: Lxicon.question, iconOnly: true, presentation: 'quiet', onClick: () => helpHover.show(),
		}));
		help.element.setAttribute('aria-description', hintText);
		const helpHover = resources.add(getHoverDelegate().setupHover({
			target: help.element, content: hintText, anchorAlignment: AnchorAlignment.Left,
		}));

		const rows: { input: InputBox; remove: Button; }[] = [];
		const addLabel = localize('symphony.addRepositoryUrl', 'Add repository URL');
		const add = resources.add(new Button(header, {
			...defaultButtonStyles, label: addLabel, title: addLabel, icon: Lxicon.add, iconOnly: true, presentation: 'quiet',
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
			const row = h(document, 'div', { className: 'ash-symphony-repository-row' });
			fields.append(row);
			store.add(toDisposable(() => row.remove()));
			const input = store.add(new InputBox(row, {
				inputBoxStyles: defaultInputBoxStyles, placeholder: 'https://github.com/owner/repo', presentation: 'field',
			}));
			input.value = value;
			input.inputElement.spellcheck = false;
			input.inputElement.inputMode = 'url';
			input.inputElement.setAttribute('aria-describedby', hint.id);
			const remove = store.add(new Button(row, {
				...defaultButtonStyles, label: '', icon: Lxicon.close, iconOnly: true, presentation: 'quiet',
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

	public importWorkflow(host: HTMLElement, project?: SymphonyProjectRecord): Promise<boolean> {
		const title = localize('symphony.importWorkflow', 'Import workflow');
		return this.show(host, title, (form, resources, run) => {
			const document = form.ownerDocument;
			const source = resources.add(new InputBox(this.field(form, localize('symphony.workflowPath', 'Workflow file')), {
				inputBoxStyles: defaultInputBoxStyles, placeholder: localize('symphony.workflowPlaceholder', '/project/WORKFLOW.md'), presentation: 'field',
			}));
			const browse = resources.add(new Button(form, {
				...defaultButtonStyles, label: localize('symphony.chooseFile', 'Choose file'), presentation: 'secondary',
				onClick: () => run.browse(async () => {
					const uris = await this.files.showOpenDialog({ title, canSelectFiles: true, canSelectFolders: false, canSelectMany: false, filters: [{ name: 'Markdown', extensions: ['md'] }] });
					if (form.isConnected && uris?.[0]) source.value = uris[0].fsPath;
				}),
			}));
			const hint = h(document, 'p', { className: 'ash-symphony-muted' }, localize('symphony.workflowImportHint', 'Choose a Markdown workflow file or enter its path on the App Server host.'));
			form.append(hint);
			if (project) {
				form.append(h(document, 'p', { className: 'ash-symphony-muted' },
					localize('symphony.workflowFolderHint', 'The folder containing the workflow will be a source folder of {0}.', project.name)));
			}
			return {
				valid: () => !!source.value.trim(), dirty: () => !!source.value,
				primary: { label: title, run: () => this.symphony.configure(source.value.trim(), project?.id) },
				onBusyChange: busy => { browse.enabled = source.enabled = !busy; },
			};
		});
	}

	public newIssue(host: HTMLElement, target: { workflows: readonly { id: string; label: string; }[]; defaultWorkflowLabel: string; defaultDirectory: string; projectRecord?: SymphonyProjectRecord; }): Promise<boolean> {
		return this.show(host, localize('symphony.newIssue', 'New issue'), (form, resources, effects) => {
			const title = resources.add(new InputBox(this.field(form, localize('symphony.issueTitle', 'Issue title')), {
				inputBoxStyles: defaultInputBoxStyles, presentation: 'field',
			}));
			const instructions = resources.add(new InputBox<true>(this.field(form, localize('symphony.issueDescription', 'Issue description')), {
				inputBoxStyles: defaultInputBoxStyles, flexibleHeight: true, presentation: 'field',
			}));
			let directory: InputBox | undefined;
			let directoryLabel: HTMLLabelElement | undefined;
			let browse: Button | undefined;
			const allowFolder = !target.projectRecord || !target.workflows.length;
			const options = target.workflows.map(({ id, label }) => ({ value: id, label }));
			if (allowFolder) options.unshift({ value: '', label: target.defaultWorkflowLabel });
			const initial = options[0];
			let workflow: SelectBox | undefined;
			if (options.length > 1) {
				const label = localize('symphony.workflow', 'Workflow');
				const field = h(form.ownerDocument, 'div', { className: 'ash-symphony-field' }, h(form.ownerDocument, 'span', {}, label));
				form.append(field);
				workflow = resources.add(new SelectBox(field, { ariaLabel: label, presentation: 'field', options }, defaultSelectBoxStyles));
			}
			if (allowFolder) {
				directoryLabel = this.field(form, localize('symphony.executionFolder', 'Execution folder'));
				directory = resources.add(new InputBox(directoryLabel, {
					inputBoxStyles: defaultInputBoxStyles, presentation: 'field',
				}));
				directory.value = target.defaultDirectory;
				if (target.projectRecord) {
					form.append(h(form.ownerDocument, 'p', { className: 'ash-symphony-muted' },
						localize('symphony.projectFolderHint', 'The execution folder will be a source folder of {0}.', target.projectRecord.name)));
				}
				const field = directory;
				const chooseFolder = localize('symphony.chooseFolder', 'Choose folder');
				browse = resources.add(new Button(form, {
					...defaultButtonStyles, label: chooseFolder, presentation: 'secondary',
					onClick: () => effects.browse(async () => {
						const folders = await this.files.showOpenDialog({ title: chooseFolder, canSelectFiles: false, canSelectFolders: true, canSelectMany: false });
						if (form.isConnected && folders?.[0]) field.value = folders[0].fsPath;
					}),
				}));
			}
			if (workflow) {
				resources.add(workflow.onDidSelect(({ value }) => {
					if (directoryLabel && browse) directoryLabel.hidden = browse.hidden = !!value;
					effects.changed();
				}));
			} else {
				form.append(h(form.ownerDocument, 'p', { className: 'ash-symphony-muted' }, localize('symphony.taskWorkflow', 'Workflow: {0}', initial.label)));
			}
			const selectedWorkflow = () => workflow?.value ?? initial.value;
			const submit = (mode: SymphonySubmitMode) => {
				const workflowId = selectedWorkflow();
				const destination: SymphonyTaskTarget = workflowId ? { workflowId } : { directory: directory?.value.trim() ?? '' };
				return this.symphony.submit(destination, title.value.trim(), instructions.value, mode, target.projectRecord?.id);
			};
			return {
				valid: () => !!title.value.trim() && (!!selectedWorkflow() || !!directory?.value.trim()),
				dirty: () => !!title.value || !!instructions.value || (!!directory && directory.value !== target.defaultDirectory) || selectedWorkflow() !== initial.value,
				primary: { label: localize('symphony.addToBacklog', 'Add to backlog'), run: () => submit('backlog') },
				secondary: { label: localize('symphony.createAndDispatch', 'Create and dispatch'), run: () => submit('queue') },
				onBusyChange: busy => {
					if (browse && directory) browse.enabled = directory.enabled = !busy;
					if (workflow) workflow.enabled = !busy;
				},
			};
		});
	}

	private field(container: HTMLElement, title: string): HTMLLabelElement {
		const document = container.ownerDocument;
		const label = h(document, 'label', { className: 'ash-symphony-field' }, h(document, 'span', {}, title));
		container.append(label);
		return label;
	}

	private async show(host: HTMLElement, title: string, render: (form: HTMLFormElement, resources: DisposableStore, effects: { browse(action: () => Promise<void>): Promise<void>; changed(): void; }) => {
		valid(): boolean;
		dirty(): boolean;
		primary: { label: string; run(): Promise<boolean>; };
		secondary?: { label: string; run(): Promise<boolean>; };
		onBusyChange?(busy: boolean, browsing: boolean): void;
	}, options?: { modal: false; closeOnBackdropClick: true; }): Promise<boolean> {
		if (this.isDisposed || this.active.value || this.symphony.state.get().loading) return false;
		const resources = new DisposableStore();
		this.active.value = resources;
		const document = host.ownerDocument;
		const symphony = this.symphony;
		const form = h(document, 'form', { className: 'ash-symphony-form', attributes: { id: generateUuid() } });
		const actions = h(document, 'div', { className: 'ash-sessions-form-actions' });
		const error = h(document, 'p', { className: 'ash-symphony-error', attributes: { role: 'status' } });
		let busy: 'browse' | 'submit' | undefined;
		let saved = false;
		const content = render(form, resources, {
			browse: action => perform(async () => { await action(); return false; }, false),
			changed: () => update(),
		});
		form.append(error);
		const dialog = resources.add(new Dialog(host, title, [], createWorkbenchDialogOptions({
			extraClasses: ['ash-symphony-dialog'], layout: 'form', disableDefaultAction: true,
			...options,
			canClose: () => !busy, shouldConfirmDiscard: () => !saved && content.dirty(),
			renderBody: body => body.append(form), renderFooter: footer => footer.append(actions),
		})));
		const cancel = resources.add(new Button(actions, {
			...defaultButtonStyles, label: localize('symphony.cancel', 'Cancel'), presentation: 'secondary', onClick: () => dialog.requestClose(),
		}));
		const secondary = content.secondary;
		const dispatch = secondary && resources.add(new Button(actions, {
			...defaultButtonStyles, label: secondary.label, presentation: 'secondary', onClick: () => perform(secondary.run),
		}));
		const primary = resources.add(new Button(actions, { ...defaultButtonStyles, label: content.primary.label, type: 'submit', presentation: 'primary' }));
		primary.element.setAttribute('form', form.id);
		const update = () => {
			cancel.enabled = !busy;
			primary.enabled = !busy && content.valid();
			if (dispatch) dispatch.enabled = primary.enabled;
			content.onBusyChange?.(!!busy, busy === 'browse');
		};
		async function perform(action: () => Promise<boolean>, submit = true): Promise<void> {
			if (busy || (submit && !content.valid())) return;
			busy = submit ? 'submit' : 'browse';
			error.textContent = '';
			update();
			try {
				saved = await action();
				if (submit && !saved) error.textContent = symphony.state.get().error ?? '';
			}
			catch (cause) { error.textContent = String(cause); }
			finally { busy = undefined; }
			if (!form.isConnected) return;
			update();
			if (saved) await dialog.requestClose();
		}
		resources.add(addDisposableListener(form, 'input', update));
		resources.add(addDisposableListener(form, 'submit', event => { event.preventDefault(); void perform(content.primary.run); }));
		update();
		try { await dialog.show(); return saved; }
		finally { this.active.clear(); }
	}
}
