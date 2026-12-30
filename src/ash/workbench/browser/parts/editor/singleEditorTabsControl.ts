import type { IResourceEditorInput } from '../../../common/editor.js';
import './media/singleeditortabscontrol.css';
import type { EditorTabDescriptor, EditorTabsDelegate } from './editorTabsControl.js';
import { editorInputKey } from './editorTabsControl.js';
import { MultiEditorTabsControl } from './multiEditorTabsControl.js';

import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IResourceLabelService } from '../../labels.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import type { EditorGroupModel } from '../../../common/editor/editorGroupModel.js';
import { ICustomEditorLabelService } from '../../../services/editor/common/customEditorLabelService.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';

/** Presents only the active editor while retaining the normal tab interactions. */
export class SingleEditorTabsControl extends MultiEditorTabsControl {
	constructor(
		container: HTMLElement,
		delegate: EditorTabsDelegate,
		model: EditorGroupModel,
		@IResourceLabelService resourceLabels: IResourceLabelService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@ICustomEditorLabelService customLabels: ICustomEditorLabelService,
		@ILabelService labelService: ILabelService,
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super(container, delegate, model, resourceLabels, configurationService, contextKeyService, customLabels, labelService, workspaceContextService, instantiationService);
		this.domNode.classList.add('ash-single-editor-tabs-control');
	}

	override setEditors(editors: readonly EditorTabDescriptor[], activeInput: IResourceEditorInput | undefined, selectedIds?: ReadonlySet<string>): void {
		const active = activeInput
			? editors.find(editor => editorInputKey(editor.input) === editorInputKey(activeInput))
			: undefined;
		super.setEditors(active ? [active] : [], activeInput, selectedIds);
	}
}
