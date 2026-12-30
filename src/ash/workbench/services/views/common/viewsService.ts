import type { Event } from '../../../../base/common/event.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import type { IProgressIndicator } from '../../../../platform/progress/common/progress.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { IPaneComposite } from '../../../common/panecomposite.js';
import type { IView, IViewContainerDescriptor, IViewDescriptor, IViewPaneContainer, ViewContainerLocation } from '../../../common/views.js';

/** Window-scoped access to registered views and their retained container instances. */
export interface IViewsService {
	readonly _serviceBrand: undefined;
	/** Routes a view open to a host that creates the view on first use. */
	registerViewOpener(id: string, open: () => Promise<void>): IDisposable;
	/** Borrow a retained View hosted by an editor group. Its host owns creation, placement and disposal. */
	registerView(view: IView & {
		readonly onDidFocus: Event<void>;
		readonly onDidBlur: Event<void>;
		readonly onDidChangeBodyVisibility: Event<boolean>;
	}, descriptor: IViewDescriptor, open: () => Promise<void>, close: () => void): IDisposable;
	readonly onDidChangeViewContainerVisibility: Event<{ id: string; visible: boolean; location: ViewContainerLocation; }>;
	readonly onDidChangeViewVisibility: Event<{ id: string; visible: boolean; }>;
	readonly onDidChangeFocusedView: Event<void>;

	isViewContainerVisible(id: string): boolean;
	isViewContainerActive(id: string): boolean;
	openViewContainer(id: string, focus?: boolean): Promise<IPaneComposite | null>;
	closeViewContainer(id: string): void;
	getVisibleViewContainer(location: ViewContainerLocation): IViewContainerDescriptor | null;
	getActiveViewPaneContainerWithId(id: string): IViewPaneContainer | null;
	getFocusedView(): IViewDescriptor | null;
	getFocusedViewName(): string;

	isViewVisible(id: string): boolean;
	openView<T extends IView>(id: string, focus?: boolean): Promise<T | null>;
	closeView(id: string): void;
	getActiveViewWithId<T extends IView>(id: string): T | null;
	/** An embedded consumer can create a registered view without opening its container. */
	getViewWithId<T extends IView>(id: string, options?: { readonly create?: boolean; }): T | null;
	getViewProgressIndicator(id: string): IProgressIndicator | undefined;
	focusView(id: string): Promise<boolean>;
}

export const IViewsService = createServiceIdentifier<IViewsService>('viewsService');
