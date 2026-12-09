import { Disposable } from '../../../../base/common/lifecycle.js';
import { constObservable, type IObservable } from '../../../../base/common/observable.js';
import type { MenuId } from '../../../../platform/actions/common/actions.js';
import type { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';

interface ICustomViewOptions {
	readonly id: string;
	/** Restores the workspace beneath this page without dismissing the Custom View. */
	readonly entryCommand?: string;
	/** Navigation shown in the window sidebar while this page is active. */
	readonly sidebarContainerId?: string;
	/** Temporarily hides the window-edge or sidebar-side Activity Bar. */
	readonly hideActivityBarRail?: true;
	/** Temporarily hides the window's workspace mode control. */
	readonly hideWorkspaceModeControl?: true;
	/** Returning to the covered visit reveals it without replaying its open operation. */
	readonly preserveCoveredWorkspace?: true;
	readonly confirmLeave?: () => boolean | Promise<boolean>;
	readonly actions?: { readonly menuId: MenuId; readonly primaryActionId?: string; readonly style?: 'toolbar'; };
	/** Fill the available content area rather than sizing a scrolling document. */
	readonly layout?: 'fill';
	readonly acceptsState?: (state: string) => boolean;
}

export type ICustomViewDescriptor = ICustomViewOptions & (
	{ readonly ctor: SyncDescriptor<AbstractCustomView>; readonly editorInput?: never; }
	| { readonly editorInput: IResourceEditorInput; readonly ctor?: never; }
);

export type ICustomViewPageDescriptor = Extract<ICustomViewDescriptor, { readonly ctor: SyncDescriptor<AbstractCustomView>; }>;

/** The host owns chrome and scrolling; contributed views own only their content and lifetime. */
export abstract class AbstractCustomView extends Disposable {
	abstract readonly title: IObservable<string>;
	readonly description: IObservable<string | undefined> = constObservable(undefined);
	readonly maxWidth: number | undefined = undefined;

	abstract render(container: HTMLElement): void;

	abstract layout(width: number, height: number): void;

	focus(): void { }
}
