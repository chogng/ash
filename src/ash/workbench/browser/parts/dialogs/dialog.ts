import { defaultButtonStyles, defaultCheckboxStyles, defaultDialogStyles, defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { Dialog, type IDialogOptions } from '../../../../base/browser/ui/dialog/dialog.js';
import { localize } from '../../../../nls.js';
import type { IHostService } from '../../../services/host/browser/host.js';

export type WorkbenchDialogHost = Pick<IHostService, 'setWindowDimmed'>;

const activeDimmedOverlays = new WeakMap<Window, number>();

/** Tracks stacked dimmed overlays per window so closing an inner dialog keeps outer dimming active. */
export function updateWindowDimmingOverlay(hostService: WorkbenchDialogHost, targetWindow: Window, visible: boolean): void {
	const previous = activeDimmedOverlays.get(targetWindow) ?? 0;
	const next = visible ? previous + 1 : Math.max(0, previous - 1);
	if (next === 0) activeDimmedOverlays.delete(targetWindow);
	else activeDimmedOverlays.set(targetWindow, next);
	if ((previous === 0) !== (next === 0)) {
		void Promise.resolve(hostService.setWindowDimmed(targetWindow, next > 0)).catch(error => {
			console.error('Failed to update window controls', error);
		});
	}
}

interface WorkbenchDialogOptions extends Partial<IDialogOptions> {
	readonly shouldConfirmDiscard?: () => boolean;
}

export const enum FormDialogButton {
	Submit,
	Cancel,
	Secondary,
}

export interface WorkbenchFormDialogOptions extends Pick<WorkbenchDialogOptions, 'extraClasses' | 'modal' | 'disableCloseButton' | 'closeOnBackdropClick' | 'canClose' | 'shouldConfirmDiscard' | 'renderFooter'> {
	readonly primaryButton: string;
	readonly secondaryButton?: { readonly label: string; readonly run: () => void; };
}

/** The caller owns the form's submit handler and disposes the dialog after a successful save. */
export function createWorkbenchFormDialog(container: HTMLElement, title: string, form: HTMLFormElement,
	{ primaryButton, secondaryButton, ...options }: WorkbenchFormDialogOptions,
	hostService: WorkbenchDialogHost | undefined,
): Dialog {
	const labels = [primaryButton, localize('dialog.cancel', 'Cancel')];
	if (secondaryButton) labels.push(secondaryButton.label);
	return new Dialog(container, title, labels, createWorkbenchDialogOptions({
		form,
		cancelId: FormDialogButton.Cancel,
		buttonOptions: secondaryButton ? [undefined, undefined, { run: secondaryButton.run }] : undefined,
		...options,
	}, hostService));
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

export function createWorkbenchDialogOptions(
	{ shouldConfirmDiscard, ...options }: WorkbenchDialogOptions,
	hostService: WorkbenchDialogHost | undefined,
): IDialogOptions {
	return {
		buttonStyles: defaultButtonStyles,
		checkboxStyles: defaultCheckboxStyles,
		inputBoxStyles: defaultInputBoxStyles,
		dialogStyles: defaultDialogStyles,
		...(hostService && {
			onVisibilityChange: (targetWindow, visible) => updateWindowDimmingOverlay(hostService, targetWindow, visible),
		}),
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
