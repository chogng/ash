import type { IResourceEditorInput } from '../../../common/editor.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { EditorTabsControl, type EditorTabDescriptor, type EditorTabsDelegate } from './editorTabsControl.js';
import { MultiEditorTabsControl } from './multiEditorTabsControl.js';
import type { EditorGroupModel } from '../../../common/editor/editorGroupModel.js';
import { StickyEditorGroupModel, UnstickyEditorGroupModel } from '../../../common/editor/filteredEditorGroupModel.js';

import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';

/** Keeps sticky editors above ordinary editors while both rows share one group. */
export class MultiRowEditorControl extends EditorTabsControl {
	private readonly rowsEmitter = this._register(new Emitter<void>());
	readonly onDidChangeRows: Event<void> = this.rowsEmitter.event;
	private readonly stickyRow: MultiEditorTabsControl;
	private readonly ordinaryRow: MultiEditorTabsControl;
	private currentRows = 1;
	private readonly stickyModel: StickyEditorGroupModel;
	private readonly ordinaryModel: UnstickyEditorGroupModel;

	constructor(container: HTMLElement, delegate: EditorTabsDelegate, model: EditorGroupModel, @IInstantiationService instantiationService: IInstantiationService) {
		super(container);
		this.stickyModel = new StickyEditorGroupModel(model);
		this.ordinaryModel = new UnstickyEditorGroupModel(model);
		this.domNode.classList.add('ash-multi-row-editor-tabs-control');
		this.stickyRow = this._register(instantiationService.createInstance(MultiEditorTabsControl, this.domNode, delegate, model));
		this.stickyRow.domNode.classList.add('ash-sticky-editor-tabs-row');
		this.ordinaryRow = this._register(instantiationService.createInstance(MultiEditorTabsControl, this.domNode, delegate, model));
		this.ordinaryRow.domNode.classList.add('ash-ordinary-editor-tabs-row');
		this.stickyRow.domNode.hidden = true;
		this.ordinaryRow.domNode.hidden = true;
	}

	override updateWorkingCopy(editor: EditorTabDescriptor): void {
		(editor.sticky ? this.stickyRow : this.ordinaryRow).updateWorkingCopy(editor);
	}

	get rowCount(): number {
		return this.currentRows;
	}

	setEditors(editors: readonly EditorTabDescriptor[], activeInput: IResourceEditorInput | undefined, selectedIds?: ReadonlySet<string>): void {
		const descriptors = new Map(editors.map(editor => [editor.input, editor]));
		const visibleTabs = (inputs: readonly IResourceEditorInput[]) => inputs.map(input => descriptors.get(input)).filter(tab => tab !== undefined);
		const sticky = visibleTabs(this.stickyModel.getEditors());
		const ordinary = visibleTabs(this.ordinaryModel.getEditors());
		this.stickyRow.setEditors(sticky, activeInput, selectedIds);
		this.ordinaryRow.setEditors(ordinary, activeInput, selectedIds);
		this.stickyRow.domNode.hidden = sticky.length === 0;
		this.ordinaryRow.domNode.hidden = ordinary.length === 0;
		const rows = sticky.length > 0 && ordinary.length > 0 ? 2 : 1;
		if (rows !== this.currentRows) {
			this.currentRows = rows;
			this.stickyRow.setConnectedToContent(rows === 1);
			this.rowsEmitter.fire();
		}
	}

}
