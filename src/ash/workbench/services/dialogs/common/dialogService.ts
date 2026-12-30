import { Disposable } from '../../../../base/common/lifecycle.js';
import type { Event } from '../../../../base/common/event.js';
import { localize } from '../../../../nls.js';
import {
	type IConfirmationDialogOptions,
	type IConfirmationDialogResult,
	type IActionPromptOptions,
	type IActionPromptResult,
	IDialogService,
	type IInputDialogOptions,
	type IInputDialogResult,
	DialogResult,
	DialogSeverity,
} from '../../../../platform/dialogs/common/dialogs.js';
import { DialogsModel } from '../../../common/dialogs.js';
import packageMetadata from '../../../../../../package.json' with { type: 'json' };
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';

/**
 * Maps the platform dialog API onto the workbench-owned dialog model.
 */
export class DialogService extends Disposable
	implements IDialogService {
	declare readonly _serviceBrand: undefined;
	readonly model = this._register(new DialogsModel());
	readonly onWillShowDialog: Event<void> = (listener, thisArgs, disposables) =>
		this.model.onWillShowDialog(() => listener.call(thisArgs, undefined), undefined, disposables);
	readonly onDidShowDialog: Event<void> = (listener, thisArgs, disposables) =>
		this.model.onDidCloseDialog(() => listener.call(thisArgs, undefined), undefined, disposables);

	async info(message: string, detail?: string): Promise<void> {
		await this.prompt({ severity: DialogSeverity.Info, message, detail });
	}

	async warn(message: string, detail?: string): Promise<void> {
		await this.prompt({ severity: DialogSeverity.Warning, message, detail });
	}

	async error(message: string, detail?: string): Promise<void> {
		await this.prompt({ severity: DialogSeverity.Error, message, detail });
	}

	async confirm(options: IConfirmationDialogOptions): Promise<IConfirmationDialogResult> {
		const handle = this.model.show({
			kind: 'confirmation',
			...options,
			title: options.title ?? localize('dialog.confirm', 'Confirm'),
			primaryButton: options.primaryButton ?? localize('dialog.confirm', 'Confirm'),
			cancelButton: options.cancelButton ?? localize('dialog.cancel', 'Cancel'),
		});
		const result = await handle.result;
		return { confirmed: result.button === DialogResult.Primary, checkboxChecked: result.checkboxChecked };
	}

	async prompt<T>({ buttons = [], cancelButton, ...options }: IActionPromptOptions<T>): Promise<IActionPromptResult<T>> {
		if (!buttons.length && cancelButton === undefined) {
			const severity = options.severity ?? DialogSeverity.Info;
			const result = await this.model.show({
				kind: 'message',
				...options,
				severity,
				title: options.title ?? messageTitle(severity),
				primaryButton: localize('dialog.ok', 'OK'),
			}).result;
			return { checkboxChecked: result.checkboxChecked };
		}

		const result = await this.model.show({
			kind: 'choice',
			token: options.token,
			message: options.message,
			custom: options.custom,
			title: options.title ?? localize('dialog.confirm', 'Confirm'),
			detail: options.detail,
			...(options.detailPresentation && { detailPresentation: options.detailPresentation }),
			severity: options.severity,
			checkbox: options.checkbox,
			buttons: buttons.map(button => button.label),
			cancelButton: typeof cancelButton === 'object'
				? cancelButton.label : cancelButton ?? localize('dialog.cancel', 'Cancel'),
		}).result;
		const checkbox = { checkboxChecked: result.checkboxChecked };
		const action = result.buttonIndex === undefined
			? typeof cancelButton === 'object' ? cancelButton : undefined
			: buttons[result.buttonIndex];
		return { result: action ? await action.run(checkbox) : undefined, ...checkbox };
	}

	async input(options: IInputDialogOptions): Promise<IInputDialogResult> {
		const result = await this.model.show({
			kind: 'input',
			...options,
			primaryButton: options.primaryButton ?? localize('dialog.ok', 'OK'),
			cancelButton: options.cancelButton ?? localize('dialog.cancel', 'Cancel'),
		}).result;
		return {
			confirmed: result.button === DialogResult.Primary,
			values: result.values,
			checkboxChecked: result.checkboxChecked,
		};
	}

	async about(additionalDetails: readonly string[] = []): Promise<void> {
		await this.prompt({
			severity: DialogSeverity.Info,
			title: localize('dialog.aboutTitle', 'About Ash'),
			message: 'Ash',
			detail: [localize('dialog.aboutVersion', 'Version {0}', packageMetadata.version), ...additionalDetails].join('\n'),
		});
	}
}

registerSingleton(IDialogService, DialogService, InstantiationType.Delayed);

function messageTitle(severity: DialogSeverity): string {
	switch (severity) {
		case DialogSeverity.Warning:
			return localize('dialog.warning', 'Warning');
		case DialogSeverity.Error:
			return localize('dialog.error', 'Error');
		default:
			return localize('dialog.information', 'Information');
	}
}
