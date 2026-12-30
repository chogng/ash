import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { Disposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { constObservable, type IObservable, type ITransaction } from '../../../../base/common/observable.js';
import type { MenuId } from '../../../../platform/actions/common/actions.js';
import type { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import type { IResourceEditorInput } from '../../../common/editor.js';

interface ICustomViewOptions {
	readonly id: string;
	/** Restores the workspace beneath this page without dismissing the Custom View. */
	readonly entryCommand?: string;
	/** Navigation shown in the window sidebar while this page is active. */
	readonly sidebarContainerId?: string;
	/** Temporarily hides the window mode control. */
	readonly hideWindowModeControl?: true;
	/** Returning to the covered visit reveals it without replaying its open operation. */
	readonly preserveCoveredWorkspace?: true;
	readonly confirmLeave?: () => boolean | Promise<boolean>;
	readonly actions?: { readonly menuId: MenuId; readonly primaryActionId?: string; readonly style?: 'toolbar'; };
	readonly layout?: 'fill' | 'catalog';
	readonly scrollHeader?: boolean;
	readonly activityContext?: string;
	readonly acceptsState?: (state: string) => boolean;
}

export type ICustomViewDescriptor = ICustomViewOptions & (
	{ readonly ctor: SyncDescriptor<AbstractCustomView>; readonly editorInput?: never; }
	| { readonly editorInput: IResourceEditorInput; readonly ctor?: never; }
);

export type ICustomViewPageDescriptor = Extract<ICustomViewDescriptor, { readonly ctor: SyncDescriptor<AbstractCustomView>; }>;

/** The grid owns these elements for the lifetime of a mounted view. */
export interface ICustomViewElements {
	readonly root: HTMLElement;
	readonly toolbar: HTMLElement;
	readonly scroll: HTMLElement;
	readonly viewport: HTMLElement;
}

/** The host owns chrome and scrolling; contributed views own only their content and lifetime. */
export abstract class AbstractCustomView extends Disposable {
	abstract readonly title: IObservable<string>;
	readonly description: IObservable<string | undefined> = constObservable(undefined);
	readonly maxWidth: number | undefined = undefined;

	abstract render(container: HTMLElement, elements: ICustomViewElements): void;

	abstract layout(width: number, height: number): void;

	focus(): void { }
}

export interface ICustomViewOpenRequest {
	readonly preserveFocus?: boolean;
	readonly descriptor: ICustomViewDescriptor;
	readonly source: 'explicit' | 'history' | 'restore';
	readonly state?: string;
	readonly restorable?: false;
}

export interface ICustomViewOpenOptions {
	readonly preserveFocus?: boolean;
	readonly source?: 'history' | 'restore';
	readonly state?: string;
}

export interface ICustomViewService {
	readonly _serviceBrand: undefined;
	readonly activeCustomView: IObservable<ICustomViewDescriptor | undefined>;
	readonly activeCustomViewOpen: IObservable<ICustomViewOpenRequest | undefined>;
	registerCustomView(descriptor: ICustomViewDescriptor, options?: { readonly restore?: boolean; }): IDisposable;
	showCustomView(id: string, options?: ICustomViewOpenOptions): void;
	hideCustomView(tx?: ITransaction): void;
}

export const ICustomViewService = createServiceIdentifier<ICustomViewService>('customViewService');
