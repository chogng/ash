import type { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { createWorkbenchFormDialog, type WorkbenchDialogHost, type WorkbenchFormDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import './media/projectForm.css';

export function createProjectFormDialog(
	container: HTMLElement, title: string, form: HTMLFormElement, options: WorkbenchFormDialogOptions,
	hostService: WorkbenchDialogHost | undefined,
): Dialog {
	return createWorkbenchFormDialog(container, title, form, {
		modal: false,
		closeOnBackdropClick: true,
		...options,
		extraClasses: ['ash-projects-dialog', ...(options.extraClasses ?? [])],
	}, hostService);
}
