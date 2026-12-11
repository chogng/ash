import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import type { SymphonySubmitMode, SymphonyTaskTarget } from '../../../../platform/symphony/common/symphonyService.js';
import { defaultButtonStyles, defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import type { ISymphonyService } from './symphonyService.js';

export class SymphonyDialogs extends Disposable {
	private readonly active = this._register(new MutableDisposable<DisposableStore>());

	constructor(private readonly symphony: ISymphonyService, private readonly files: IFileDialogService) { super(); }

	public importWorkflow(host: HTMLElement): Promise<boolean> {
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
			return {
				valid: () => !!source.value.trim(), dirty: () => !!source.value,
				primary: { label: title, run: () => this.symphony.configure(source.value.trim()) },
				onBusyChange: busy => { browse.enabled = source.enabled = !busy; },
			};
		});
	}

	public newIssue(host: HTMLElement, target: { workflowId: string | undefined; workflowLabel: string; defaultDirectory: string; }): Promise<boolean> {
		return this.show(host, localize('symphony.newIssue', 'New issue'), (form, resources, effects) => {
			const title = resources.add(new InputBox(this.field(form, localize('symphony.issueTitle', 'Issue title')), {
				inputBoxStyles: defaultInputBoxStyles, presentation: 'field',
			}));
			const instructions = resources.add(new InputBox<true>(this.field(form, localize('symphony.issueDescription', 'Issue description')), {
				inputBoxStyles: defaultInputBoxStyles, flexibleHeight: true, presentation: 'field',
			}));
			let directory: InputBox | undefined;
			let browse: Button | undefined;
			if (!target.workflowId) {
				directory = resources.add(new InputBox(this.field(form, localize('symphony.executionFolder', 'Execution folder')), {
					inputBoxStyles: defaultInputBoxStyles, presentation: 'field',
				}));
				directory.value = target.defaultDirectory;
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
			form.append(h(form.ownerDocument, 'p', { className: 'ash-symphony-muted' }, localize('symphony.taskWorkflow', 'Workflow: {0}', target.workflowLabel)));
			const submit = (mode: SymphonySubmitMode) => {
				const destination: SymphonyTaskTarget = target.workflowId ? { workflowId: target.workflowId } : { directory: directory?.value.trim() ?? '' };
				return this.symphony.submit(destination, title.value.trim(), instructions.value, mode);
			};
			return {
				valid: () => !!title.value.trim() && (!!target.workflowId || !!directory?.value.trim()),
				dirty: () => !!title.value || !!instructions.value || (!!directory && directory.value !== target.defaultDirectory),
				primary: { label: localize('symphony.addToBacklog', 'Add to backlog'), run: () => submit('backlog') },
				secondary: { label: localize('symphony.createAndDispatch', 'Create and dispatch'), run: () => submit('queue') },
				onBusyChange: busy => { if (browse && directory) browse.enabled = directory.enabled = !busy; },
			};
		});
	}

	private field(form: HTMLFormElement, title: string): HTMLLabelElement {
		const label = h(form.ownerDocument, 'label', { className: 'ash-symphony-field' }, h(form.ownerDocument, 'span', {}, title));
		form.append(label);
		return label;
	}

	private async show(host: HTMLElement, title: string, render: (form: HTMLFormElement, resources: DisposableStore, effects: { browse(action: () => Promise<void>): void; }) => {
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
