import { defaultButtonStyles, defaultCheckboxStyles, defaultDialogStyles, defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import type { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import type { IDialogOptions } from '../../../../base/browser/ui/dialog/dialog.js';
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
	readonly confirmDiscard?: { readonly dialogService: IDialogService; readonly isDirty: () => boolean; };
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
	{ confirmDiscard, ...options }: WorkbenchDialogOptions,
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
		...(confirmDiscard && {
			canClose: async token => {
				const allowed = options.canClose?.(token) ?? true;
				if (!(typeof allowed === 'boolean' ? allowed : await allowed) || token.isCancellationRequested) return false;
				if (!confirmDiscard.isDirty()) return true;
				const message = localize('dialog.discardChangesTitle', 'Discard unsaved changes?');
				const { confirmed } = await confirmDiscard.dialogService.confirm({
					token, custom: true, destructive: true,
					title: message, message,
					detail: localize('dialog.discardChangesDetail', 'Your changes haven’t been saved and will be lost.'),
					primaryButton: localize('dialog.discardChangesButton', 'Discard'),
					cancelButton: localize('dialog.keepEditingButton', 'Keep editing'),
				});
				return confirmed;
			},
		}),
	};
}
