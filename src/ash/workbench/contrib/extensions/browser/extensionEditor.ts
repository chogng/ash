import type { IDimension } from '../../../../base/browser/dom.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { ExtensionUiTarget, OPEN_INSTALLED_EXTENSIONS_COMMAND_ID } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import type { IResourceEditorInput } from '../../../common/editor.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import type { EditorInput } from '../../../common/editor/editorInput.js';
import { extensionDetailRegistry } from './extensionDetails.js';
import { ExtensionDetailWidget } from './extensionDetailWidget.js';
import './media/extensionEditor.css';

/** The editor group owns its input and opens related resources in the Workbench. */
export class ExtensionEditor extends EditorPane {
	public readonly id = 'ash.extensions.editor';
	private details!: ExtensionDetailWidget;

	constructor(
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IEditorService private readonly editors: IEditorService,
		@ICommandService private readonly commands: ICommandService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IThemeService theme: IThemeService,
		@IStorageService storage: IStorageService,
	) {
		super('ash.extensions.editor', theme, storage);
	}

	public override create(container: HTMLElement): void {
		this.details = this._register(this.instantiation.createInstance(ExtensionDetailWidget, container, {
			target: ExtensionUiTarget.IDE,
			get tabLabel() { return localize({ bundle: 'ash.extensions', key: 'detailTabs' }, 'Extension details'); },
			get loading() { return localize({ bundle: 'ash.extensions', key: 'loading' }, 'Loading Extensions…'); },
			get help() { return localize({ bundle: 'ash.extensions', key: 'detailsHelp' }, 'These are the selected plugin, skill, service account or MCP server details. The header contains identity, publisher and actions. Use Tab to reach the tabs, then Left and Right to move and Enter to select. The first tab shows a summary or README. Other tabs show features, permissions, tools or skill instructions and diagnostics. In Permissions, use the arrow button on a tool row to show or hide its name, inputs and raw schema. In the Skills tab, press Enter on a skill to open its details and manage it separately. Additional information moves below the content in a narrow editor. Open package opens the owning package for installation and permissions. The switch at the right of the header identity enables or disables the selected resource. Press Space to toggle it. For a service account, the switch connects or disconnects while preserving authorization and credentials. Service account details offer sign-in, API token connection, disconnect or sign-out according to the service. Associated MCP status appears in the account details; Open MCP server details shows its tools and diagnostics. Disconnect keeps the package installed. MCP server details show runtime status and diagnostics, with Edit, Connect, Disconnect and Remove for independent servers; the header switch controls saved enablement. Enablement is saved; connection actions control the running instance. Operations refresh the owning service state. Escape cancels a dialog.'); },
			getHint: () => this.configuration.getValue<boolean>(AccessibilityVerbositySettingId.Extensions)
				? localize({ bundle: 'ash.extensions', key: 'focusHint' }, 'Extensions. Use Tab to navigate and Alt+F1 for help.') : undefined,
			open: async (input: EditorInput) => { await this.editors.openEditor(input); },
			openInstalledVersions: async (query: string) => { await this.commands.executeCommand(OPEN_INSTALLED_EXTENSIONS_COMMAND_ID, { query }); },
		}));
		super.create(this.details.element);
	}

	public async setInput(input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		if (!extensionDetailRegistry.supports(input)) { throw new TypeError('Unsupported Extensions editor input'); }
		await this.details.setInput(input, signal);
	}

	public clearInput(): void { this.details.clearInput(); }
	public layout(dimension: IDimension): void { this.details.layout(dimension.width); }
	public focus(): void { this.details.focus(); }

	public override setVisible(visible: boolean): void {
		super.setVisible(visible);
		this.details?.setVisible(visible);
	}
}
