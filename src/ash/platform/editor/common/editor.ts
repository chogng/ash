import type { IDisposable } from '../../../base/common/lifecycle.js';
import type { URI } from '../../../base/common/uri.js';

/** Lifecycle shared by editor models whose backing data resolves asynchronously. */
export interface IResolvableEditorModel extends IDisposable {
	resolve(): Promise<void>;
	isResolved(): boolean;
}

export function isResolvedEditorModel(model: IDisposable | undefined | null): model is IResolvableEditorModel {
	const candidate = model as IResolvableEditorModel | undefined | null;
	return typeof candidate?.resolve === 'function' && typeof candidate.isResolved === 'function';
}

/** Editor activation preferences shared by resource-navigation surfaces. */
export interface IEditorOptions {
	/** Re-resolves an existing input when the caller changes its content selection. */
	readonly forceReload?: boolean;
	/** Keeps the opened resource as a durable tab instead of a replaceable preview. */
	readonly pinned?: boolean;
	/** Reveals an existing tab in its group before opening another copy. */
	readonly revealIfOpened?: boolean;
	/** Validated resource-specific destination. Never part of the editor or working-copy identity. */
	readonly resourceFragment?: string;
	/** Leaves DOM focus with the navigation surface that requested the open. */
	readonly preserveFocus?: boolean;
	/** The caller owns reporting the failure; the editor must not display it. */
	readonly ignoreError?: boolean;
	readonly source?: EditorOpenSource;
	/** Presentation options used only when opening in the modal editor group. */
	readonly modal?: IModalEditorPartOptions;
}

/** Modal behavior that belongs to an editor input across opening requests. */
export interface IModalEditorOptions {
	readonly canMoveToEditorArea?: boolean;
}

export interface IModalEditorPartOptions {
	/** Preserve the invoking window across asynchronous work. Defaults to the active window. */
	readonly windowId?: number;
	/** Keep the current page mounted when it opens a modal editor and restore it on close. */
	readonly retainOnOpen?: boolean;
	/** Preferred outer size; the modal host constrains it to the available viewport. */
	readonly size?: { readonly width: number; readonly height: number; };
}

export const enum EditorOpenSource {
	API,
	USER,
}

export const enum TextEditorSelectionSource {
	PROGRAMMATIC = 'api',
	NAVIGATION = 'code.navigation',
	JUMP = 'code.jump',
}

export interface ITextEditorOptions extends IEditorOptions {
	readonly selectionSource?: TextEditorSelectionSource | string;
	readonly selection?: ITextEditorSelection;
}

export interface ITextEditorSelection {
	readonly startLineNumber: number;
	readonly startColumn: number;
	readonly endLineNumber?: number;
	readonly endColumn?: number;
}

export interface ITextResourceEditorInput {
	readonly resource: URI;
	readonly options?: ITextEditorOptions;
}
