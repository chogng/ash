import './media/managementEditor.css';
import type { IDimension } from '../../../../base/browser/dom.js';
import { h } from '../../../../base/browser/dom.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { ScrollableElement } from '../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { IAgentCapabilitiesService } from '../../../../platform/agentCapabilities/common/agentCapabilitiesService.js';
import { IAgentExecutionSettingsService } from '../../../../platform/agentHost/common/agentExecutionSettingsService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IWorkspaceTrustApi } from '../../../../platform/workspace/common/workspaceTrust.js';
import { localize } from '../../../../nls.js';
import { CLOSE_EDITOR_COMMAND_ID } from '../../../browser/parts/editor/editorCommands.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import type { IResourceEditorInput } from '../../../common/editor.js';
import { ILocalizationService } from '../../../services/localization/common/localizationService.js';
import type { ISetting } from '../../../services/preferences/common/preferences.js';
import { IAppServerRemoteAgentService } from '../../../services/remote/common/appServerRemoteAgentService.js';
import { AgentTaskModelSettingsModel } from '../../chat/browser/agentTaskModelSettingsModel.js';
import { GitHubSettingsModel } from '../../github/browser/githubSettingsModel.js';
import { TraceSettingsModel } from '../../trace/browser/traceSettingsModel.js';
import { AgentCapabilitiesSettings } from './agentCapabilitiesSettings.js';
import { AgentRolesSettingsRenderer } from './agentRolesSettingsRenderer.js';
import { DictationSettingsRenderer } from './dictationSettingsRenderer.js';
import { LanguageServerSettingsRenderer } from './languageServerSettingsRenderer.js';
import { MemorySettingsRenderer } from './memorySettingsRenderer.js';
import { NetworkSettingsRenderer } from './networkSettingsRenderer.js';
import { SandboxSettingsModel } from './sandboxSettingsModel.js';
import { ScreenshotSettingsRenderer } from './screenshotSettingsRenderer.js';
import { createContributedManagementSections, ManagementFormRenderer } from './managementFormRenderer.js';
import { SettingsRenderer, type SettingsPageRenderer } from './settingsRenderers.js';
import { SettingsTreeModel, type SettingsSectionReference } from './settingsTreeModels.js';
import { SettingsCategories } from './settingsLayout.js';

export const managementEditorScheme = 'ash-management';

export function managementEditorInput(section: string, parameters?: Record<string, string>): IResourceEditorInput {
	const descriptor = SettingsCategories.find(candidate => candidate.id === (section === 'dictation' ? 'voice-input' : section));
	return {
		resource: URI.from({ scheme: managementEditorScheme, path: '/' + section, query: new URLSearchParams(parameters).toString() }),
		label: descriptor?.label ?? section,
		readOnly: true,
		showBreadcrumbs: false,
	};
}

/** Standalone host for service-owned management operations. */
export class ManagementEditor extends EditorPane {
	static readonly ID = 'workbench.editor.management';
	readonly id = ManagementEditor.ID;
	private readonly current = this._register(new MutableDisposable<DisposableStore>());
	private pages: readonly SettingsPageRenderer[] = [];
	private capabilities: AgentCapabilitiesSettings | undefined;
	private content!: HTMLElement;
	private scrollable!: ScrollableElement;
	private visible = false;

	constructor(
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@ICommandService private readonly commands: ICommandService,
		@IThemeService theme: IThemeService,
		@IStorageService storage: IStorageService,
	) {
		super(ManagementEditor.ID, theme, storage);
	}

	override create(container: HTMLElement): void {
		super.create(container);
		this.content = h(container.ownerDocument, 'div', { className: 'ash-settings-management-content' });
		this.scrollable = this._register(new ScrollableElement(container, { horizontal: 'hidden', vertical: 'auto' }));
		this.scrollable.append(this.content);
		container.append(this.scrollable.element);
	}

	override async setInput(input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		signal.throwIfAborted();
		this.clearInput();
		const section = input.resource.path.slice(1);
		const resources = this.current.value = new DisposableStore();
		const instantiation = this.instantiation;
		const add = <T extends SettingsPageRenderer>(page: T): T => resources.add(page);
		const accessibleForm = (
			model: ConstructorParameters<typeof ManagementFormRenderer>[1],
			provider = AccessibleViewProviderId.SessionsSettings,
			verbosity = AccessibilityVerbositySettingId.SessionsSettings,
		): SettingsPageRenderer => add(instantiation.createInstance(ManagementFormRenderer, this.content, model, provider, verbosity));
		const close = async () => { await this.commands.executeCommand(CLOSE_EDITOR_COMMAND_ID); };
		const pages: SettingsPageRenderer[] = [...createContributedManagementSections(instantiation, resources, this.content, 'workbench', undefined, section)];
		switch (section) {
			case 'agents':
				pages.push(add(instantiation.createInstance(AgentRolesSettingsRenderer, this.content)));
				pages.push(accessibleForm(resources.add(instantiation.createInstance(AgentTaskModelSettingsModel, 'commitMessageModel')), AccessibleViewProviderId.ChatModelConfiguration, AccessibilityVerbositySettingId.ChatModelConfiguration));
				break;
			case 'dictation':
				pages.push(add(instantiation.createInstance(DictationSettingsRenderer, this.content, { showGroupHeader: true })));
				break;
			case 'editor-language': {
				const servers = add(instantiation.createInstance(LanguageServerSettingsRenderer, this.content));
				servers.setInput(input);
				pages.push(servers);
				break;
			}
			case 'memory':
				pages.push(add(instantiation.createInstance(MemorySettingsRenderer, this.content, () => 'code', close, undefined)));
				break;
			case 'network':
				pages.push(add(instantiation.createInstance(NetworkSettingsRenderer, this.content)));
				break;
			case 'sandbox':
				pages.push(accessibleForm(resources.add(instantiation.createInstance(SandboxSettingsModel)), AccessibleViewProviderId.SandboxSettings, AccessibilityVerbositySettingId.SandboxSettings));
				break;
			case 'screenshot':
				pages.push(add(instantiation.createInstance(ScreenshotSettingsRenderer, this.content)));
				break;
			case 'github':
				pages.push(accessibleForm(resources.add(instantiation.createInstance(GitHubSettingsModel, close)), AccessibleViewProviderId.GitHubSettings, AccessibilityVerbositySettingId.GitHubSettings));
				break;
			case 'execution-trace':
				pages.push(accessibleForm(resources.add(instantiation.createInstance(TraceSettingsModel)), AccessibleViewProviderId.TraceSettings, AccessibilityVerbositySettingId.TraceSettings));
				break;
		}
		this.pages = pages;

		const renderer = resources.add(instantiation.createInstance(SettingsRenderer, this.content, {}));
		resources.add(renderer.registerPages(pages));
		const model = resources.add(new SettingsTreeModel<ISetting | SettingsSectionReference>());
		resources.add(renderer.createTree(this.content, {
			model, rootClassName: 'ash-management-tree', groupClassName: 'ash-settings-content-group',
			groupDescriptionClassName: 'ash-settings-group-description', itemsClassName: 'ash-configuration-settings-list',
			presentation: 'outlined',
		}));
		const render = () => { model.setChildren(pages.flatMap(page => page.getNodes())); this.scrollable.layout(); };
		for (const page of pages) resources.add(page.onDidChange(render));
		render();
		for (const page of pages) page.setVisible(this.visible);
		if (section === 'sandbox') {
			this.capabilities = resources.add(instantiation.invokeFunction(accessor => new AgentCapabilitiesSettings(
				this.content, accessor.get(IAgentCapabilitiesService), accessor.get(IAppServerRemoteAgentService),
				accessor.get(IWorkspaceTrustApi), accessor.get(ILocalizationService), accessor.get(IAgentExecutionSettingsService),
			)));
			this.capabilities.setView(this.visible ? 'sandbox' : undefined);
		}
		if (!pages.length) this.content.append(h(this.content.ownerDocument, 'p', {}, localize({ bundle: 'ash.settings', key: 'management.unavailable' }, 'This management view is unavailable.')));
	}

	override clearInput(): void {
		for (const page of this.pages) page.setVisible(false);
		this.pages = [];
		this.capabilities = undefined;
		this.current.clear();
		this.content?.replaceChildren();
	}

	override setVisible(visible: boolean): void {
		super.setVisible(visible);
		this.visible = visible;
		for (const page of this.pages) page.setVisible(visible);
		this.capabilities?.setView(visible ? 'sandbox' : undefined);
	}

	override layout(dimension: IDimension): void {
		this.scrollable.element.style.height = `${dimension.height}px`;
		this.scrollable.layout();
	}
	override focus(): void {
		// Reopening the current modal focuses it without replacing its editor input.
		for (const page of this.pages) {
			if (page instanceof MemorySettingsRenderer) page.setVisible(true);
		}
		this.content.querySelector<HTMLElement>('input, button, [tabindex="0"]')?.focus();
	}
}
