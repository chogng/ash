import './media/chatManagementEditor.css';
import type { IDimension } from '../../../../../base/browser/dom.js';
import { ScrollableElement } from '../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService, IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { BrowserContextMenuService } from '../../../../../platform/contextview/browser/contextMenuService.js';
import { BrowserContextViewService } from '../../../../../platform/contextview/browser/contextViewService.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../../browser/parts/editor/editorPane.js';
import type { IResourceEditorInput } from '../../../../common/editor.js';
import { IsSessionsWindowContext } from '../../../../common/contextkeys.js';
import type { ISetting } from '../../../../services/preferences/common/preferences.js';
import { ModelSettingsRenderer } from './modelSettingsRenderer.js';
import { SettingsRenderer } from '../../../preferences/browser/settingsRenderers.js';
import { SettingsTreeModel, type SettingsSectionReference } from '../../../preferences/browser/settingsTreeModels.js';

export class ModelsManagementEditor extends EditorPane {
	static readonly ID = 'workbench.editor.modelsManagement';
	readonly id = ModelsManagementEditor.ID;
	private models!: ModelSettingsRenderer;
	private scrollable!: ScrollableElement;

	constructor(
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IThemeService theme: IThemeService,
		@IStorageService storage: IStorageService,
	) {
		super(ModelsManagementEditor.ID, theme, storage);
	}

	override create(container: HTMLElement): void {
		super.create(container);
		const area = container.ownerDocument.createElement('div');
		area.className = 'ash-models-management-editor';
		this.scrollable = this._register(new ScrollableElement(container, { direction: 'vertical' }));
		this.scrollable.append(area);
		const views = this._register(new BrowserContextViewService(container));
		const services = this._register(this.instantiation.createChild(new ServiceCollection([IContextViewService, views])));
		services.registerInstance(IContextMenuService, this._register(services.createInstance(BrowserContextMenuService)));
		this.models = this._register(services.createInstance(ModelSettingsRenderer, {
			container: area, showSubscriptions: !this.contextKeys.getValue(IsSessionsWindowContext.key),
		}));
		const renderer = this._register(services.createInstance(SettingsRenderer, area, {}));
		this._register(renderer.registerPages([this.models]));
		const model = this._register(new SettingsTreeModel<ISetting | SettingsSectionReference>());
		this._register(renderer.createTree(area, {
			model, rootClassName: 'ash-models-management-tree', groupClassName: 'ash-settings-group',
			groupDescriptionClassName: 'ash-settings-group-description', itemsClassName: 'ash-settings-group-items', presentation: 'outlined',
		}));
		const render = () => { model.setChildren(this.models.getNodes()); this.scrollable.layout(); };
		this._register(this.models.onDidChange(render));
		render();
	}

	override async setInput(_input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		signal.throwIfAborted();
		this.models.setVisible(true);
	}

	override clearInput(): void { this.models.setVisible(false); }
	override setVisible(visible: boolean): void { super.setVisible(visible); this.models?.setVisible(visible); }
	override layout(dimension: IDimension): void {
		this.scrollable.element.style.width = `${dimension.width}px`;
		this.scrollable.element.style.height = `${dimension.height}px`;
		this.scrollable.layout();
	}
	override focus(): void { this.models.sectionSearch.focus(); }

	search(query: string): void {
		this.models.sectionSearch.search(query);
		this.focus();
	}
}
