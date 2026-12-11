import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { SelectBox } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import type { SymphonyProjectRecord } from '../../../../platform/symphony/common/symphonyService.js';
import type { SymphonySubmitMode, SymphonyTaskTarget } from '../../../../platform/symphony/common/symphonyService.js';
import { defaultButtonStyles, defaultInputBoxStyles, defaultSelectBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import type { ISymphonyService } from './symphonyService.js';

export class SymphonyDialogs extends Disposable {
	private readonly active = this._register(new MutableDisposable<DisposableStore>());

	constructor(private readonly symphony: ISymphonyService, private readonly files: IFileDialogService) { super(); }

	public newProject(host: HTMLElement, create: (id: string, name: string) => Promise<boolean>): Promise<boolean> {
		const label = localize('symphony.newProject', 'New project');
		const id = generateUuid();
		return this.projectForm(host, label, '', label, name => create(id, name));
	}

	public editProject(host: HTMLElement, project: SymphonyProjectRecord): Promise<boolean> {
		return this.projectForm(host, localize('symphony.editProjectTitle', 'Edit project'), project.name,
			localize('symphony.saveProject', 'Save changes'), name => this.symphony.renameProject(project, name));
	}

	private projectForm(host: HTMLElement, title: string, initialName: string, submitLabel: string, submit: (name: string) => Promise<boolean>): Promise<boolean> {
		return this.show(host, title, (form, resources) => {
			const name = resources.add(new InputBox(this.field(form, localize('symphony.projectName', 'Project name')), {
				inputBoxStyles: defaultInputBoxStyles, presentation: 'field',
			}));
			name.value = initialName;
			name.inputElement.maxLength = 200;
			return {
				valid: () => !!name.value.trim() && name.value.trim() !== initialName, dirty: () => name.value !== initialName,
				primary: { label: submitLabel, run: () => submit(name.value.trim()) },
				onBusyChange: busy => { name.enabled = !busy; },
			};
		});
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

	private field(form: HTMLFormElement, title: string): HTMLLabelElement {
		const label = h(form.ownerDocument, 'label', { className: 'ash-symphony-field' }, h(form.ownerDocument, 'span', {}, title));
		form.append(label);
		return label;
	}

	private async show(host: HTMLElement, title: string, render: (form: HTMLFormElement, resources: DisposableStore, effects: { browse(action: () => Promise<void>): void; changed(): void; }) => {
		valid(): boolean;
		dirty(): boolean;
		primary: { label: string; run(): Promise<boolean>; };
		secondary?: { label: string; run(): Promise<boolean>; };
		onBusyChange?(busy: boolean): void;
	}): Promise<boolean> {
		if (this.isDisposed || this.active.value || this.symphony.state.get().loading) return false;
		const resources = new DisposableStore();
		this.active.value = resources;
		const document = host.ownerDocument;
		const symphony = this.symphony;
		const form = h(document, 'form', { className: 'ash-symphony-form', attributes: { id: generateUuid() } });
		const actions = h(document, 'div', { className: 'ash-sessions-form-actions' });
		const error = h(document, 'p', { className: 'ash-symphony-error', attributes: { role: 'status' } });
		let busy = false;
		let saved = false;
		const content = render(form, resources, {
			browse: action => { void perform(async () => { await action(); return false; }, false); },
			changed: () => update(),
		});
		form.append(error);
		const dialog = resources.add(new Dialog(host, title, [], createWorkbenchDialogOptions({
			extraClasses: ['ash-symphony-dialog'], layout: 'form', disableDefaultAction: true,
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
			content.onBusyChange?.(busy);
		};
		async function perform(action: () => Promise<boolean>, submit = true): Promise<void> {
			if (busy || (submit && !content.valid())) return;
			busy = true;
			error.textContent = '';
			update();
			try {
				saved = await action();
				if (submit && !saved) error.textContent = symphony.state.get().error ?? '';
			}
			catch (cause) { error.textContent = String(cause); }
			finally { busy = false; }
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
