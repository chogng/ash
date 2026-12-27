import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { CodeEditorWidget } from '../../../../editor/browser/widget/codeEditor/codeEditorWidget.js';
import { ILanguageService } from '../../../../editor/common/languages/language.js';
import { IModelService } from '../../../../editor/common/services/model.js';
import { localize } from '../../../../nls.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { ProjectTextInput } from './projectTextInput.js';

/** Presents the editor and read-only preview for material text. */
export class ProjectMaterialTextDialog {
	constructor(
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IModelService private readonly models: IModelService,
		@ILanguageService private readonly languages: ILanguageService,
	) { }

	async showPreview(container: HTMLElement, store: DisposableStore, title: string, read: (signal: AbortSignal) => Promise<string>, isCurrent: () => boolean): Promise<void> {
		const controller = new AbortController();
		store.add(toDisposable(() => controller.abort()));
		const host = h(container.ownerDocument, 'div', { className: 'ash-project-text-preview-editor', properties: { hidden: true } });
		const message = h(container.ownerDocument, 'p', { attributes: { role: 'status' } }, localize('projects.loadingTextPreview', 'Loading content…'));
		const dialog = store.add(new Dialog(container, title, [], createWorkbenchDialogOptions({
			extraClasses: ['ash-project-text-preview'],
			layout: 'form',
			disableDefaultAction: true,
			closeOnBackdropClick: true,
			renderBody: body => body.append(message, host),
		}, this.instantiation.getOptional(IHostService))));
		const closed = dialog.show();
		void read(controller.signal).then(text => {
			// A cached file read can finish after its preview has been closed.
			if (store.isDisposed || !isCurrent()) return;
			host.hidden = false;
			const model = store.add(this.models.createModel(text, this.languages.createById('markdown'), undefined, true));
			store.add(this.instantiation.createInstance(CodeEditorWidget, {
				container: host,
				model,
				presentation: 'embedded',
				ariaLabel: localize('projects.textPreviewLabel', 'Project content'),
				readOnly: true,
				domReadOnly: true,
				automaticLayout: true,
				tabFocusMode: true,
				lineNumbers: 'on',
				minimap: { enabled: false },
				folding: false,
				glyphMargin: false,
				renderLineHighlight: 'none',
				wordWrap: 'on',
				scrollBeyondLastLine: false,
				padding: { top: 4, bottom: 4 },
				contributions: [],
			}));
			message.hidden = true;
		}).catch(() => {
			if (!store.isDisposed && isCurrent()) {
				host.hidden = true;
				message.textContent = localize('projects.textPreviewFailed', 'Could not open this content.');
			}
		});
		await closed;
	}

	async showEditor(container: HTMLElement, store: DisposableStore, save: (title: string, content: string) => Promise<void>): Promise<void> {
		const document = container.ownerDocument;
		const titleLabel = h(document, 'label', {}, localize('projects.textTitle', 'Title'));
		const title = store.add(new InputBox(titleLabel, {
			presentation: 'form', placeholder: localize('projects.textTitlePlaceholder', 'Name your content'),
		}));
		title.inputElement.required = true;
		title.inputElement.maxLength = 200;
		const content = store.add(this.instantiation.createInstance(ProjectTextInput, container));
		const feedback = h(document, 'p', { className: 'ash-projects-form-error', attributes: { role: 'alert' } });
		const form = h(document, 'form', { className: 'ash-projects-form' },
			titleLabel,
			content.element,
			feedback);
		const dialog = store.add(new Dialog(container, localize('projects.addTextContent', 'Add text content'),
			[localize('projects.addContent', 'Add Content'), localize('dialog.cancel', 'Cancel')],
			createWorkbenchDialogOptions({
				form, cancelId: 1, modal: false, closeOnBackdropClick: true,
				extraClasses: ['ash-projects-dialog', 'ash-project-text-dialog'],
				confirmDiscard: { dialogService: this.instantiation.get(IDialogService), isDirty: () => !!(title.value || content.value) },
			}, this.instantiation.getOptional(IHostService))));
		const submit = dialog.getButton(0);
		let tooLong = false;
		const updateSubmit = () => {
			const text = content.value;
			const nextTooLong = text.length > 20000;
			if (tooLong !== nextTooLong) {
				tooLong = nextTooLong;
				feedback.textContent = tooLong ? localize('projects.textTooLong', 'Keep the content to 20,000 characters or fewer.') : '';
			}
			submit.enabled = !tooLong && !!title.value.trim() && !!text.trim();
		};
		updateSubmit();
		store.add(title.onDidChange(updateSubmit));
		store.add(content.onDidChange(updateSubmit));
		store.add(addDisposableListener(form, 'submit', async event => {
			event.preventDefault();
			if (dialog.formBusy || !submit.enabled) return;
			dialog.formBusy = true;
			title.readOnly = true;
			content.setReadOnly(true);
			feedback.textContent = '';
			updateSubmit();
			try {
				await save(title.value.trim(), content.value);
				if (!store.isDisposed) dialog.dispose();
			} catch (error) {
				if (store.isDisposed) return;
				dialog.formBusy = false;
				title.readOnly = false;
				content.setReadOnly(false);
				feedback.textContent = toErrorMessage(error);
				updateSubmit();
				submit.focus();
			}
		}));
		const closed = dialog.show();
		title.focus();
		await closed;
	}
}
