import type { IDimension } from '../../../../../base/browser/dom.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../../browser/parts/editor/editorPane.js';
import type { IResourceEditorInput } from '../../../../common/editor.js';
import { AI_CUSTOMIZATION_MANAGEMENT_EDITOR_ID } from './aiCustomizationManagement.js';
import { HooksManagementWidget } from './hooksManagementWidget.js';

/** Editor host for the same Hooks management controls used in Settings. */
export class AICustomizationManagementEditor extends EditorPane {
	public readonly id = AI_CUSTOMIZATION_MANAGEMENT_EDITOR_ID;
	private widget!: HooksManagementWidget;

	constructor(
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IThemeService theme: IThemeService,
		@IStorageService storage: IStorageService,
	) {
		super(AI_CUSTOMIZATION_MANAGEMENT_EDITOR_ID, theme, storage);
	}

	public override create(container: HTMLElement): void {
		this.widget = this._register(this.instantiation.createInstance(HooksManagementWidget, container, {}));
		super.create(this.widget.domNode);
	}

	public override async setInput(_input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		signal.throwIfAborted();
	}

	public override clearInput(): void { this.widget.clear(); }

	public override layout(dimension: IDimension): void {
		this.widget.domNode.style.width = `${dimension.width}px`;
		this.widget.domNode.style.height = `${dimension.height}px`;
	}

	public override focus(): void { this.widget.focus(); }

	public override setVisible(visible: boolean): void {
		super.setVisible(visible);
		this.widget.setVisible(visible);
	}
}
