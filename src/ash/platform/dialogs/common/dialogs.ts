import type { CancellationToken } from '../../../base/common/cancellation.js';
import {
	createServiceIdentifier,
} from '../../instantiation/common/instantiation.js';
import type { URI } from '../../../base/common/uri.js';
import type { Event } from '../../../base/common/event.js';
import { localize } from '../../../nls.js';

/** Visual severity used by a modal message dialog. */
export enum DialogSeverity {
	Info = 'info',
	Warning = 'warning',
	Error = 'error',
}

/** Content shared by message and confirmation dialogs. */
export interface IDialogOptions {
	/** Dismiss the pending dialog as cancelled when its request expires. */
	readonly token?: CancellationToken;
	readonly title?: string;
	readonly message: string;
	readonly detail?: string;
	/** Presents a URL or path as a distinct, selectable block in browser dialogs. */
	readonly detailPresentation?: 'resource';
	/** Use the themed workbench dialog even when the host supports native dialogs. */
	readonly custom?: boolean;
	readonly checkbox?: { readonly label: string; readonly checked?: boolean; };
}

export interface IDialogInput {
	readonly type?: 'text' | 'password';
	readonly placeholder?: string;
	readonly value?: string;
}

export interface IInputDialogOptions extends IDialogOptions {
	readonly inputs: readonly IDialogInput[];
	readonly primaryButton?: string;
	readonly cancelButton?: string;
}

export interface IInputDialogResult {
	readonly confirmed: boolean;
	readonly values?: readonly string[];
	readonly checkboxChecked?: boolean;
}

export interface IConfirmationDialogResult {
	readonly confirmed: boolean;
	readonly checkboxChecked?: boolean;
}

/** Options for a modal message that has one dismiss button. */
export interface IMessageDialogOptions extends IDialogOptions {
	readonly severity: DialogSeverity;
	readonly primaryButton?: string;
}

/** Options for a modal question with explicit confirm and cancel actions. */
export interface IConfirmationDialogOptions extends IDialogOptions {
	readonly primaryButton?: string;
	readonly cancelButton?: string;
	readonly destructive?: boolean;
}

/** Options for a modal decision with save, discard, and cancel-style outcomes. */
export interface IPromptDialogOptions extends IDialogOptions {
	readonly primaryButton: string;
	readonly secondaryButton: string;
	readonly cancelButton?: string;
}

export interface IActionPromptButton<T> {
	readonly label: string;
	run(checkbox: { readonly checkboxChecked?: boolean; }): T | Promise<T>;
}

export interface IActionPromptOptions<T> extends IDialogOptions {
	readonly severity?: DialogSeverity;
	readonly buttons?: readonly IActionPromptButton<T>[];
	readonly cancelButton?: string | IActionPromptButton<T>;
}

export interface IActionPromptResult<T> {
	readonly result?: T;
	readonly checkboxChecked?: boolean;
}

/** Requests understood by a host-specific dialog handler. */
export type DialogRequest =
	| ({
		readonly kind: 'message';
	} & IMessageDialogOptions)
	| ({
		readonly kind: 'confirmation';
	} & IConfirmationDialogOptions)
	| ({
		readonly kind: 'prompt';
	} & IPromptDialogOptions)
	| ({
		readonly kind: 'choice';
		readonly severity?: DialogSeverity;
		readonly buttons: readonly string[];
		readonly cancelButton: string;
	} & IDialogOptions)
	| ({
		readonly kind: 'input';
	} & IInputDialogOptions);

/** Result returned by a host-specific dialog handler. */
export enum DialogResult {
	Primary = 'primary',
	Secondary = 'secondary',
	Cancel = 'cancel',
}

export interface IDialogOutcome {
	readonly button: DialogResult;
	readonly buttonIndex?: number;
	readonly values?: readonly string[];
	readonly checkboxChecked?: boolean;
}

/** Builds buttons in logical result order, independent of host presentation. */
export function getDialogButtons(request: DialogRequest): { buttons: string[]; cancelId: number; } {
	if (request.kind === 'choice') {
		return { buttons: [...request.buttons, request.cancelButton], cancelId: request.buttons.length };
	}

	const buttons = [request.primaryButton ?? (request.kind === 'confirmation'
		? localize('dialog.confirm', 'Confirm')
		: localize('dialog.ok', 'OK'))];
	if (request.kind === 'message') {
		return { buttons, cancelId: -1 };
	}
	if (request.kind === 'prompt') {
		buttons.push(request.secondaryButton);
	}
	buttons.push(request.cancelButton ?? localize('dialog.cancel', 'Cancel'));
	return { buttons, cancelId: buttons.length - 1 };
}

export function getDialogOutcome(request: DialogRequest, buttonIndex: number, cancelId: number, checkboxChecked: boolean | undefined): IDialogOutcome {
	if (buttonIndex === cancelId) {
		return { button: DialogResult.Cancel, checkboxChecked };
	}
	if (request.kind === 'choice') {
		return { button: DialogResult.Primary, buttonIndex, checkboxChecked };
	}
	return { button: buttonIndex === 0 ? DialogResult.Primary : DialogResult.Secondary, checkboxChecked };
}

/**
 * Presents one dialog using the active host UI.
 *
 * Implementations must observe `signal` and settle as cancelled after abort.
 */
export interface IDialogHandler {
	readonly _serviceBrand: undefined;
	showDialog(
		request: DialogRequest,
		signal: AbortSignal,
	): Promise<IDialogOutcome>;
}

/** Window-scoped access to modal workbench dialogs. */
export interface IDialogService {
	readonly _serviceBrand: undefined;
	readonly onWillShowDialog: Event<void>;
	readonly onDidShowDialog: Event<void>;
	info(message: string, detail?: string): Promise<void>;
	warn(message: string, detail?: string): Promise<void>;
	error(message: string, detail?: string): Promise<void>;
	confirm(options: IConfirmationDialogOptions): Promise<IConfirmationDialogResult>;
	prompt<T>(options: IActionPromptOptions<T>): Promise<IActionPromptResult<T>>;
	input(options: IInputDialogOptions): Promise<IInputDialogResult>;
	about(additionalDetails?: readonly string[]): Promise<void>;
}

export const IDialogService =
	createServiceIdentifier<IDialogService>('dialogService');

/** Selects a file path for an editor Save As operation. */
export interface IFileDialogService {
	readonly _serviceBrand: undefined;
	pickFolderAndOpen(options?: IPickAndOpenOptions): Promise<void>;
	pickWorkspaceAndOpen(options?: IPickAndOpenOptions): Promise<void>;
	pickFileToSave(defaultUri: URI): Promise<URI | undefined>;
	showSaveConfirm(fileNamesOrResources: readonly (string | URI)[], options?: ISaveConfirmOptions): Promise<ConfirmResult>;
	showSaveDialog(options: ISaveDialogOptions): Promise<URI | undefined>;
	showOpenDialog(options: IOpenDialogOptions): Promise<readonly URI[] | undefined>;
}

export interface IPickAndOpenOptions {
	readonly forceNewWindow?: boolean;
	readonly defaultUri?: URI;
}

export interface ISaveConfirmOptions {
	readonly detail?: string;
}

export enum ConfirmResult {
	SAVE,
	DONT_SAVE,
	CANCEL,
}

export interface FileFilter {
	readonly name: string;
	readonly extensions: readonly string[];
}

export interface ISaveDialogOptions {
	readonly title?: string;
	readonly defaultUri?: URI;
	readonly filters?: readonly FileFilter[];
	readonly saveLabel?: string;
	readonly availableFileSystems?: readonly string[];
}

export interface IOpenDialogOptions {
	readonly title?: string;
	readonly defaultUri?: URI;
	readonly openLabel?: string;
	readonly canSelectFiles?: boolean;
	readonly canSelectFolders?: boolean;
	readonly canSelectMany?: boolean;
	readonly filters?: readonly FileFilter[];
	readonly availableFileSystems?: readonly string[];
}

export const IFileDialogService =
	createServiceIdentifier<IFileDialogService>('fileDialogService');
