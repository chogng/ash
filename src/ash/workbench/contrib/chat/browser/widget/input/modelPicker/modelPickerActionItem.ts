import { ActionViewItem } from '../../../../../../../base/browser/ui/actionbar/actionViewItems.js';
import type { IAction } from '../../../../../../../base/common/actions.js';
import type { Event } from '../../../../../../../base/common/event.js';
import { IInstantiationService } from '../../../../../../../platform/instantiation/common/instantiation.js';
import type { ModelRef } from '../../../../../../services/chat/common/chatService.js';
import type { ModelCatalogEntry, ModelReasoningEffort } from '../../../../../../services/chat/common/modelCatalog.js';
import { ModelPickerWidget } from './modelPickerWidget.js';
import type { ChatInputModelSelectionController } from '../chatInputModelSelectionController.js';

export interface IModelPickerDelegate {
	readonly menuOnly?: false;
	canSelectModel?(): boolean;
	readonly keybindingTarget?: HTMLElement;
	readonly configureInMenu?: boolean;
	readonly useWorkbenchModelManagement?: boolean;
	readonly chatModelSlider?: boolean;
	readonly onDidChangePresentation: Event<void>;
	readonly selection?: ChatInputModelSelectionController;
	getInputLifecycle?(): AbortSignal;
	getModels(): readonly ModelCatalogEntry[];
	readonly getModelNotice?: (model: ModelCatalogEntry) => string | undefined;
	getSelectedModel(): ModelRef | undefined;
	getSelectedModelEntry(): ModelCatalogEntry | undefined;
	getSelectedReasoningEffort(): ModelReasoningEffort | undefined;
	getSelectedPreset?(): string | undefined;
	isAutomaticModel(): boolean;
	getModelsError(): string | undefined;
	selectModel(model: ModelRef): Promise<void>;
	selectPreset?(presetId: string): Promise<void>;
	selectAutomaticModel?(): Promise<void>;
	selectReasoningEffort(effort: ModelReasoningEffort | undefined): Promise<void>;
	openSettings(): Promise<void>;
}

/** A searchable list and task-local effort slider without global preference controls. */
export interface IModelMenuDelegate extends Omit<IModelPickerDelegate, 'menuOnly' | 'chatModelSlider' | 'getModelsError' | 'openSettings'> {
	readonly menuOnly: true;
	readonly chatModelSlider?: false;
	readonly noModelLabel?: string;
	selectModel(model: ModelRef | undefined): Promise<void>;
}

/** Adapts the combined picker to the input toolbar's focus contract. */
export class ModelPickerActionItem extends ActionViewItem {
	private readonly pickerWidget: ModelPickerWidget;

	constructor(action: IAction, delegate: IModelPickerDelegate, @IInstantiationService instantiationService: IInstantiationService) {
		super(action);
		this.pickerWidget = this._register(instantiationService.createInstance(ModelPickerWidget, delegate));
	}

	public override render(container: HTMLElement): void {
		container.classList.add('ash-chat-input-model-selector');
		this.pickerWidget.render(container);
		this.pickerWidget.setEnabled(this.action.enabled);
	}

	public override focus(): void {
		this.pickerWidget.focus();
	}

	public setCompact(compact: boolean): void {
		this.pickerWidget.setCompact(compact);
	}

	public openModelPicker(anchor?: HTMLElement): void {
		this.focus();
		this.pickerWidget.show(anchor, undefined, 'effort');
	}

	public hide(): void { this.pickerWidget.hide(); }

	public override setTabbable(_tabbable: boolean): void {
		// Both picker triggers are page-level Tab stops, independent of ActionBar's current item.
		this.pickerWidget.setEnabled(this.action.enabled);
	}
}
