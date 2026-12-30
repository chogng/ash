import type { Event } from '../../../../base/common/event.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { IEditorPane, IWillInstantiateEditorPaneEvent } from '../../../common/editor.js';

export const IEditorPaneService = createServiceIdentifier<IEditorPaneService>('editorPaneService');

export interface IEditorPaneFactory<T extends IEditorPane, Options> {
	readonly id: string;
	create(options: Options): T | Promise<T>;
}

/** Tracks pane construction in one workbench, including its auxiliary editor groups. */
export interface IEditorPaneService {
	readonly _serviceBrand: undefined;
	readonly onWillInstantiateEditorPane: Event<IWillInstantiateEditorPaneEvent>;
	didInstantiateEditorPane(typeId: string): boolean;

	/** Retains the factory's synchronous or asynchronous creation contract. */
	instantiateEditorPane<T extends IEditorPane, Options>(factory: IEditorPaneFactory<T, Options>, options: Options): T | Promise<T>;
}
