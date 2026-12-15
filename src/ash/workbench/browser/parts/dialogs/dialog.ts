import { defaultButtonStyles, defaultCheckboxStyles, defaultDialogStyles, defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { Dialog, type IDialogOptions } from '../../../../base/browser/ui/dialog/dialog.js';
import { localize } from '../../../../nls.js';

interface WorkbenchDialogOptions extends Partial<IDialogOptions> {
	readonly shouldConfirmDiscard?: () => boolean;
}

export const enum FormDialogButton {
	Submit,
	Cancel,
	Secondary,
}

export interface WorkbenchFormDialogOptions extends Pick<WorkbenchDialogOptions, 'extraClasses' | 'modal' | 'closeOnBackdropClick' | 'canClose' | 'shouldConfirmDiscard' | 'renderFooter'> {
	readonly primaryButton: string;
	readonly secondaryButton?: { readonly label: string; readonly run: () => void; };
}

/** The caller owns the form's submit handler and disposes the dialog after a successful save. */
export function createWorkbenchFormDialog(container: HTMLElement, title: string, form: HTMLFormElement,
	{ primaryButton, secondaryButton, ...options }: WorkbenchFormDialogOptions,
): Dialog {
	const labels = [primaryButton, localize('dialog.cancel', 'Cancel')];
	if (secondaryButton) labels.push(secondaryButton.label);
	return new Dialog(container, title, labels, createWorkbenchDialogOptions({
		form,
		cancelId: FormDialogButton.Cancel,
		buttonOptions: secondaryButton ? [undefined, undefined, { run: secondaryButton.run }] : undefined,
		...options,
	}));
}

/** Standard form presentation for confirmations in the Agents window. */
export function workbenchFormConfirmationPresentation(
	destructive = false, extraClasses: readonly string[] = [],
): Pick<IDialogOptions, 'layout' | 'focusCancelButton' | 'extraClasses'> {
	return {
		layout: 'form',
		focusCancelButton: true,
		extraClasses: [...extraClasses, destructive ? 'ash-dialog-destructive-confirmation' : 'ash-dialog-form-confirmation'],
	};
}

export function createWorkbenchDialogOptions({ shouldConfirmDiscard, ...options }: WorkbenchDialogOptions): IDialogOptions {
	return {
		buttonStyles: defaultButtonStyles,
		checkboxStyles: defaultCheckboxStyles,
		inputBoxStyles: defaultInputBoxStyles,
		dialogStyles: defaultDialogStyles,
		...options,
		...(shouldConfirmDiscard && {
			confirmClose: {
				shouldConfirm: shouldConfirmDiscard,
				message: localize('dialog.discardChangesTitle', 'Discard unsaved changes?'),
				detail: localize('dialog.discardChangesDetail', 'Your changes haven’t been saved and will be lost.'),
				confirmButton: localize('dialog.discardChangesButton', 'Discard'),
				cancelButton: localize('dialog.keepEditingButton', 'Keep editing'),
				confirmPresentation: 'danger',
			},
		}),
	};
}
