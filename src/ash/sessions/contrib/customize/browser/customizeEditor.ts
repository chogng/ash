import type { IDimension } from '../../../../base/browser/dom.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../../workbench/browser/parts/editor/editorPane.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { CustomizeWidget } from './customizeWidget.js';

/** Hosts the retained Customize widget in the Agent Window editor area. */
export class CustomizeEditorPane extends EditorPane {
	public readonly id = 'sessions.editor.customize';
	public readonly showEditorTab = false;
	private currentWidget: CustomizeWidget | undefined;
	public get widget(): CustomizeWidget | undefined { return this.currentWidget; }

	constructor(
		private readonly installedVersionsSectionId: string,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IThemeService theme: IThemeService,
		@IStorageService storage: IStorageService,
	) {
		super('sessions.editor.customize', theme, storage);
	}

	public override create(parent: HTMLElement): void {
		super.create(parent);
		this.currentWidget = this._register(this.instantiation.createInstance(CustomizeWidget, this.installedVersionsSectionId));
		this.currentWidget.create(parent);
	}

	public override async setInput(_input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		signal.throwIfAborted();
	}

	public override clearInput(): void { this.currentWidget?.clearInput(); }
	public override focus(): void { this.currentWidget?.focus(); }
	public override layout(dimension: IDimension): void { this.currentWidget?.layout(dimension); }

	public override setVisible(visible: boolean): void {
		super.setVisible(visible);
		this.currentWidget?.setVisible(visible);
	}
}
