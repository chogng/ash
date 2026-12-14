import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { CodeEditorWidget } from '../../../../editor/browser/widget/codeEditor/codeEditorWidget.js';
import { ILanguageService } from '../../../../editor/common/languages/language.js';
import { IModelService } from '../../../../editor/common/services/model.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { ProjectTextInput } from './projectTextInput.js';
import { createProjectFormDialog } from './projectFormDialog.js';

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
		})));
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
		const title = h(document, 'input', {
			className: 'ash-sessions-text-field',
			properties: { type: 'text', required: true, maxLength: 200, placeholder: localize('projects.textTitlePlaceholder', 'Name your content') },
		});
		const content = store.add(this.instantiation.createInstance(ProjectTextInput, container));
		const feedback = h(document, 'p', { className: 'ash-projects-form-error', attributes: { role: 'alert' } });
		const form = h(document, 'form', { className: 'ash-projects-form' },
			h(document, 'label', {}, localize('projects.textTitle', 'Title'), title),
			content.element,
			feedback);
		form.id = generateUuid();
		const actions = h(document, 'div', { className: 'ash-sessions-form-actions' });
		let saving = false;
		const dialog = store.add(createProjectFormDialog(
			container, localize('projects.addTextContent', 'Add text content'), form, actions, {
			textContent: true,
			canClose: () => !saving,
			shouldConfirmDiscard: () => !!(title.value || content.value),
		},
		));
		const cancel = store.add(new Button(actions, {
			...defaultButtonStyles,
			label: localize('projects.cancel', 'Cancel'),
			presentation: 'secondary',
			onClick: () => void dialog.requestClose(),
		}));
		const submit = store.add(new Button(actions, {
			...defaultButtonStyles,
			label: localize('projects.addContent', 'Add Content'),
			presentation: 'primary',
			type: 'submit',
			enabled: false,
		}));
		submit.element.setAttribute('form', form.id);
		let tooLong = false;
		const updateSubmit = () => {
			const text = content.value;
			const nextTooLong = text.length > 20000;
			if (tooLong !== nextTooLong) {
				tooLong = nextTooLong;
				feedback.textContent = tooLong ? localize('projects.textTooLong', 'Keep the content to 20,000 characters or fewer.') : '';
			}
			submit.enabled = !saving && !tooLong && !!title.value.trim() && !!text.trim();
		};
		store.add(addDisposableListener(form, 'input', updateSubmit));
		store.add(content.onDidChange(updateSubmit));
		store.add(addDisposableListener(form, 'submit', async event => {
			event.preventDefault();
			if (!submit.enabled) return;
			saving = true;
			title.readOnly = true;
			content.setReadOnly(true);
			cancel.enabled = false;
			feedback.textContent = '';
			form.setAttribute('aria-busy', 'true');
			updateSubmit();
			try {
				await save(title.value.trim(), content.value);
				if (!store.isDisposed) dialog.dispose();
			} catch (error) {
				if (store.isDisposed) return;
				saving = false;
				title.readOnly = false;
				content.setReadOnly(false);
				cancel.enabled = true;
				form.removeAttribute('aria-busy');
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
