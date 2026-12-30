import { Emitter, type Event } from '../../base/common/event.js';
import { Disposable, type IDisposable, toDisposable } from '../../base/common/lifecycle.js';
import {
	type DialogRequest,
	DialogResult,
	type IDialogHandler,
	type IDialogOutcome,
} from '../../platform/dialogs/common/dialogs.js';
import {
	createServiceIdentifier,
} from '../../platform/instantiation/common/instantiation.js';

/** One dialog exposed to a workbench dialog renderer. */
export interface IDialogViewItem {
	readonly request: DialogRequest;

	close(result: IDialogOutcome): void;
	cancel(): void;
	fail(error: unknown): void;
}

/** Handle returned to the caller that enqueued a dialog. */
export interface IDialogHandle {
	readonly item: IDialogViewItem;
	readonly result: Promise<IDialogOutcome>;
}

/** Change emitted after one dialog leaves the model. */
export type IDialogCloseEvent =
	| {
		readonly kind: 'result';
		readonly item: IDialogViewItem;
		readonly result: IDialogOutcome;
	}
	| {
		readonly kind: 'error';
		readonly item: IDialogViewItem;
		readonly error: unknown;
	};

/**
 * Window-scoped dialog queue shared between dialog services and renderers.
 */
export interface IDialogsModel {
	readonly _serviceBrand: undefined;
	readonly onWillShowDialog: Event<IDialogViewItem>;
	readonly onDidCloseDialog: Event<IDialogCloseEvent>;
	readonly dialogs: readonly IDialogViewItem[];

	show(request: DialogRequest): IDialogHandle;
}

/** Window-scoped dialog model owned by the workbench dialog service. */
export const IDialogsModel =
	createServiceIdentifier<IDialogsModel>('dialogsModel');

/** Host-specific dialog renderer consumed by the dialog contribution. */
export const IWorkbenchDialogHandler =
	createServiceIdentifier<IDialogHandler>('workbenchDialogHandler');

/**
 * Owns pending workbench dialogs without depending on browser presentation.
 */
export class DialogsModel
	extends Disposable
	implements IDialogsModel {
	declare readonly _serviceBrand: undefined;
	private readonly _onWillShowDialog =
		this._register(new Emitter<IDialogViewItem>());
	private readonly _onDidCloseDialog =
		this._register(new Emitter<IDialogCloseEvent>());
	private readonly _dialogs: IDialogViewItem[] = [];

	readonly onWillShowDialog = this._onWillShowDialog.event;
	readonly onDidCloseDialog = this._onDidCloseDialog.event;

	constructor() {
		super();
		this._register(toDisposable(() => {
			for (const item of [...this._dialogs]) item.cancel();
		}));
	}

	get dialogs(): readonly IDialogViewItem[] {
		return [...this._dialogs];
	}

	show({ token, ...request }: DialogRequest): IDialogHandle {
		if (this.isDisposed) {
			throw new ReferenceError('DialogsModel is already disposed');
		}

		let resolveResult!: (result: IDialogOutcome) => void;
		let rejectResult!: (error: unknown) => void;
		const result = new Promise<IDialogOutcome>((resolve, reject) => {
			resolveResult = resolve;
			rejectResult = reject;
		});
		let settled = false;
		let cancellation: IDisposable | undefined;

		const item: IDialogViewItem = {
			request,
			close: (dialogResult) => {
				if (settled) return;
				settled = true;
				cancellation?.dispose();
				this.remove(item);
				resolveResult(dialogResult);
				this._onDidCloseDialog.fire({
					kind: 'result',
					item,
					result: dialogResult,
				});
			},
			cancel: () => item.close({ button: DialogResult.Cancel }),
			fail: (error) => {
				if (settled) return;
				settled = true;
				cancellation?.dispose();
				this.remove(item);
				rejectResult(error);
				this._onDidCloseDialog.fire({ kind: 'error', item, error });
			},
		};
		// Retire queued requests immediately and keep the token out of host IPC.
		if (token?.isCancellationRequested) {
			settled = true;
			resolveResult({ button: DialogResult.Cancel });
			return { item, result };
		}
		cancellation = token?.onCancellationRequested(item.cancel);
		this._dialogs.push(item);
		this._onWillShowDialog.fire(item);
		return { item, result };
	}

	private remove(item: IDialogViewItem): void {
		const index = this._dialogs.indexOf(item);
		if (index >= 0) this._dialogs.splice(index, 1);
	}
}
