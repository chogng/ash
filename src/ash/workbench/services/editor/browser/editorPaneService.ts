import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import type { IEditorPane, IWillInstantiateEditorPaneEvent } from '../../../common/editor.js';
import { IEditorPaneService, type IEditorPaneFactory } from '../common/editorPaneService.js';

export class EditorPaneService extends Disposable implements IEditorPaneService {
	declare readonly _serviceBrand: undefined;
	private readonly instantiated = new Set<string>();
	private readonly willInstantiate = this._register(new Emitter<IWillInstantiateEditorPaneEvent>());
	readonly onWillInstantiateEditorPane = this.willInstantiate.event;

	didInstantiateEditorPane(typeId: string): boolean {
		return this.instantiated.has(typeId);
	}

	instantiateEditorPane<T extends IEditorPane, Options>(factory: IEditorPaneFactory<T, Options>, options: Options): T | Promise<T> {
		const typeId = factory.id;
		this.willInstantiate.fire({ typeId });
		const created = factory.create(options);
		return created instanceof Promise ? created.then(pane => this.accept(typeId, pane)) : this.accept(typeId, created);
	}

	private accept<T extends IEditorPane>(typeId: string, pane: T): T {
		if (pane.id !== typeId) {
			pane.dispose();
			throw new TypeError(`Editor pane factory '${typeId}' created '${pane.id}'`);
		}
		this.instantiated.add(typeId);
		return pane;
	}
}

registerSingleton(IEditorPaneService, EditorPaneService, InstantiationType.Delayed);
