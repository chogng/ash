import './media/chatToolsSettings.css';
import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { CountBadge } from '../../../../base/browser/ui/countBadge/countBadge.js';
import { Switch } from '../../../../base/browser/ui/toggle/toggle.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { defaultButtonStyles, defaultCountBadgeStyles, defaultToggleStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createSettingRow, setSettingRowTitle } from '../../../browser/settingRow.js';
import { disabledChatTools } from '../../../services/chat/common/chatToolScope.js';
import type { ManagementFormField, ManagementFormModel } from '../../../services/management/common/managementForms.js';
import type { SettingsCompositionItem, SettingsCompositionModel } from '../../preferences/browser/settingsTree.js';
import type { SettingsHost, SettingsSearchQuery } from '../../preferences/browser/settingsTreeModels.js';
import { ILanguageModelToolsService, type ILanguageModelToolCatalog, type IToolData, type ToolAuthority, type ToolExposure } from '../common/tools/languageModelToolsService.js';
import { chatToolDescription } from './tools/chatToolDescriptions.js';
import { groupChatTools, toolSourceLabel } from './tools/chatToolGroups.js';

/** Both windows render the same catalog. The host supplies the active connection. */
export abstract class ChatToolsSettingsModel extends Disposable implements SettingsCompositionModel {
	readonly loadForSearch = true;
	private readonly header: ManagementFormModel & { readonly itemId: string; readonly records?: never; };
	private generation = 0;
	private readonly branches = this._register(new DisposableMap<string, ToolBranch>());
	private readonly rows = this._register(new DisposableMap<string, ToolRow>());
	private saving = false;
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly binding = this._register(new DisposableStore());
	private service: ILanguageModelToolsService | undefined;
	private catalog: ILanguageModelToolCatalog | undefined;
	private visible = false;
	private loading = false;
	private error = '';

	protected constructor(private readonly document: Document, private readonly configuration: IConfigurationService, private readonly host: SettingsHost) {
		super();
		const settings = this;
		this.header = {
			itemId: 'chat.tools.catalog', categoryId: 'chat-tools', groupId: null, presentation: 'catalog', showDescription: true,
			get title() { return localize({ bundle: 'ash.settings', key: 'toolCatalog.title' }, 'Registered tools'); },
			get description() { return localize({ bundle: 'ash.settings', key: 'toolCatalog.description' }, 'Changes apply to new messages in all windows. Availability depends on other settings, the session and permissions.'); },
			get help() { return localize({ bundle: 'ash.settings', key: 'toolCatalog.help' }, 'Search by tool name, category or source. Press Enter to expand a group or tool details and Space to toggle a switch. Configure Tools can further limit the current session.'); },
			get ariaBusy() { return settings.loading || settings.saving; },
			get fields() { return settings.fields; },
		};
		this._register(configuration.onDidChangeConfiguration(event => {
			if (this.visible && event.affectsConfiguration(disabledChatTools)) this.changed.fire();
		}));
	}

	protected abstract currentService(): ILanguageModelToolsService | undefined;

	setVisible(visible: boolean): void {
		if (this.visible === visible) return;
		this.visible = visible;
		this.bind();
	}

	protected bind(): void {
		const service = this.visible ? this.currentService() : undefined;
		if (this.service === service) return;
		this.binding.clear();
		this.service = service;
		this.loading = false;
		this.error = '';
		// Own a view for the lifetime of the page, without a single chat's MCP exclusions.
		this.catalog = service?.isAvailable ? this.binding.add(service.createSessionCatalog(undefined)) : undefined;
		if (!this.catalog) {
			this.changed.fire();
			return;
		}
		this.binding.add(this.catalog.onDidChangeTools(() => {
			this.error = '';
			if (!this.loading) this.changed.fire();
		}));
		void this.refresh();
	}

	private async refresh(): Promise<void> {
		const catalog = this.catalog;
		if (!catalog || this.loading) return;
		this.loading = true;
		this.error = '';
		this.changed.fire();
		try {
			await catalog.refresh();
		} catch (error) {
			if (this.catalog !== catalog || this.isDisposed) return;
			this.error = isCancellationError(error) ? '' : localize({ bundle: 'ash.settings', key: 'toolCatalog.failed' }, 'Could not load tools. {0}', String(error));
		}
		if (this.catalog !== catalog || this.isDisposed) return;
		this.loading = false;
		this.changed.fire();
	}

	private get disabled(): ReadonlySet<string> {
		return new Set(this.configuration.getValue<readonly string[]>(disabledChatTools));
	}

	private async setEnabled(ids: readonly string[], enabled: boolean): Promise<void> {
		if (this.saving || !ids.length) return;
		const next = new Set(this.disabled);
		for (const id of ids) {
			if (enabled) next.delete(id);
			else next.add(id);
		}
		const focused = this.document.activeElement;
		const catalog = this.catalog;
		this.saving = true;
		this.error = '';
		this.changed.fire();
		try {
			await this.configuration.updateValue(disabledChatTools, next.size ? [...next].sort() : undefined, ConfigurationTarget.USER_LOCAL);
		} catch (error) {
			if (this.catalog === catalog) this.error = localize({ bundle: 'ash.settings', key: 'toolCatalog.saveFailed' }, 'Could not save tool selection. {0}', String(error));
		} finally {
			this.saving = false;
			if (!this.isDisposed) {
				this.changed.fire();
				if (focused?.isConnected && this.document.activeElement === this.document.body && focused instanceof this.document.defaultView!.HTMLInputElement) focused.focus({ preventScroll: true });
			}
		}
	}

	get fields(): readonly ManagementFormField[] {
		const tools = this.catalog ? [...this.catalog.getAllToolsIncludingDisabled()] : [];
		const disabled = this.disabled;
		const selectable = tools.filter(tool => tool.exposure !== 'hidden');
		const active = selectable.filter(tool => !disabled.has(tool.id)).length;
		const status = !this.catalog ? localize({ bundle: 'ash.settings', key: 'toolCatalog.unavailable' }, 'Connect to an Ash host to see its tools.')
			: this.loading ? localize({ bundle: 'ash.settings', key: 'toolCatalog.loading' }, 'Loading tools…')
				: tools.length ? localize({ bundle: 'ash.settings', key: 'toolCatalog.selected' }, '{0} of {1} tools selected', active, selectable.length)
					: localize({ bundle: 'ash.settings', key: 'toolCatalog.empty' }, 'No tools are registered for this window.');
		return [
			{ id: 'status', kind: 'status', text: this.error || status, error: !!this.error },
			{ id: 'refresh', kind: 'action', presentation: 'heading', label: localize({ bundle: 'ash.settings', key: 'toolCatalog.refresh' }, 'Refresh'), enabled: !!this.catalog && !this.loading, run: () => this.refresh() },
		];
	}

	getItems(query: SettingsSearchQuery): readonly SettingsCompositionItem[] {
		const children: SettingsCompositionItem[] = [];
		const generation = ++this.generation;
		const root: SettingsCompositionItem = { kind: 'form', model: this.header, children };
		const disabled = this.disabled;
		const branch = (id: string, source: boolean, expanded: boolean) => {
			const control = this.branches.get(id) ?? this.branches.set(id, new ToolBranch(this.document, this.host, source, expanded, (ids, value) => this.setEnabled(ids, value)));
			control.generation = generation;
			return control;
		};
		if (this.catalog) {
			const exposure: Record<ToolExposure, string> = {
				direct: localize({ bundle: 'ash.settings', key: 'toolCatalog.direct' }, 'Direct'),
				deferred: localize({ bundle: 'ash.settings', key: 'toolCatalog.deferred' }, 'On demand'),
				modelOnly: localize({ bundle: 'ash.settings', key: 'toolCatalog.modelOnly' }, 'Model only'),
				hidden: localize({ bundle: 'ash.settings', key: 'toolCatalog.hidden' }, 'Hidden'),
			};
			const access: Record<ToolAuthority, string> = {
				directoryRead: localize({ bundle: 'ash.settings', key: 'toolCatalog.read' }, 'Read files in authorized directories'),
				directoryWrite: localize({ bundle: 'ash.settings', key: 'toolCatalog.write' }, 'Write files in authorized directories'),
				processExecution: localize({ bundle: 'ash.settings', key: 'toolCatalog.execute' }, 'Run processes'),
				productService: localize({ bundle: 'ash.settings', key: 'toolCatalog.product' }, 'Use Ash services'),
				providerDefined: localize({ bundle: 'ash.settings', key: 'toolCatalog.provider' }, 'Access defined by the provider'),
			};
			const sets = new Map<string, string[]>();
			for (const set of this.catalog.toolSets.get()) {
				if (set.kind !== 'capability') continue;
				for (const tool of set.getTools()) {
					const ids = sets.get(tool.id) ?? [];
					ids.push(set.id);
					sets.set(tool.id, ids);
				}
			}
			const sections = groupChatTools(this.catalog, true);
			for (const section of sections) {
				const groups: SettingsCompositionItem[] = [];
				for (const group of section.groups) {
					const rows: SettingsCompositionItem[] = [];
					const selectable: string[] = [];
					for (const tool of group.tools) {
						const id = `chat.tools.catalog.${encodeURIComponent(tool.id)}`;
						const source = toolSourceLabel(tool.source, tool.sourceDetails.filter(name => name !== tool.id).join(' › '));
						const metadata = [group.label, source, exposure[tool.exposure], access[tool.authority], ...sets.get(tool.id) ?? []].join(' · ');
						const target = {
							id, title: tool.displayName, description: chatToolDescription(tool),
							keywords: [section.label, group.description, metadata, tool.modelDescription, tool.id, tool.source, tool.category ?? '', tool.exposure],
						};
						if (!query.matches(target)) continue;
						const name = tool.id;
						const row = this.rows.get(id) ?? this.rows.set(id, new ToolRow(this.document, this.host, value => this.setEnabled([name], value)));
						row.generation = generation;
						row.update(tool, target.description, metadata, !disabled.has(tool.id), this.saving);
						rows.push({ kind: 'control', ...target, element: row.element, layout: this.host === 'sessions' ? undefined : 'section' });
						if (tool.exposure !== 'hidden') selectable.push(tool.id);
					}
					if (!rows.length) continue;
					const id = `chat.tools.group.${group.id}`;
					const control = branch(id, false, group === sections[0].groups[0]);
					control.update(group.label, group.description, query, rows.length, selectable, disabled, this.saving);
					groups.push({ kind: 'group', group: { kind: 'group', id, title: group.label, description: group.description }, frame: control, children: rows });
				}
				if (!groups.length) continue;
				const id = `chat.tools.source.${section.id}`;
				const control = branch(id, true, true);
				control.update(section.label, '', query, groups.length, [], disabled, false);
				children.push({ kind: 'group', group: { kind: 'group', id, title: section.label, description: '' }, frame: control, children: groups });
			}
		}
		for (const cache of [this.branches, this.rows]) {
			for (const id of cache.keys()) {
				if (cache.get(id)!.generation !== generation) cache.deleteAndDispose(id);
			}
		}
		return [root];
	}
}

export class WorkbenchChatToolsSettingsModel extends ChatToolsSettingsModel {
	constructor(
		document: Document,
		@IConfigurationService configuration: IConfigurationService,
		@ILanguageModelToolsService private readonly tools: ILanguageModelToolsService,
		@ICommandService private readonly commands: ICommandService,
	) { super(document, configuration, 'workbench'); }

	protected currentService(): ILanguageModelToolsService { return this.tools; }

	override get fields(): readonly ManagementFormField[] {
		return [...super.fields, {
			id: 'browser', kind: 'action', presentation: 'heading', label: localize({ bundle: 'ash.settings', key: 'toolCatalog.browser' }, 'Browser tool settings'),
			enabled: true, run: () => this.commands.executeCommand('workbench.action.openManagement', 'browser'),
		}];
	}
}

/** The Settings tree owns which items are mounted. A search temporarily expands their ancestors. */
class ToolBranch extends Disposable {
	generation = 0;
	readonly outer: HTMLElement;
	readonly items: HTMLElement;
	private readonly button: Button;
	private readonly badge?: CountBadge;
	private readonly toggle?: Switch;
	private readonly description: HTMLElement;
	private readonly count: HTMLElement;
	private ids: readonly string[] = [];
	private query = '';
	private searchExpanded = true;

	constructor(document: Document, host: SettingsHost, source: boolean, private expanded: boolean, setEnabled: (ids: readonly string[], enabled: boolean) => void) {
		super();
		const row = !source && host === 'sessions' ? createSettingRow(document, { toggle: true }) : undefined;
		const header = row?.element ?? h(document, 'div', { className: 'ash-configuration-toggle-setting' });
		header.classList.add('ash-tools-heading');
		this.items = h(document, 'div', { attributes: { id: generateUuid() } });
		if (row) this.items.classList.add('ash-settings-item-list');
		this.outer = h(document, 'section', { className: source ? 'ash-tools-source' : 'ash-tools-group' }, header, this.items);
		this.button = this._register(new Button(row?.copy ?? header, {
			...defaultButtonStyles, presentation: 'quiet', label: '', icon: Lxicon.chevronRight,
			onClick: () => {
				if (this.query) this.searchExpanded = !this.searchExpanded;
				else this.expanded = !this.expanded;
				this.renderExpansion();
			},
		}));
		this.button.element.setAttribute('aria-controls', this.items.id);
		this.description = h(document, 'span', { className: 'ash-tools-description' });
		this.button.element.append(this.description);
		this.count = h(document, 'span', { className: 'ash-tools-count' });
		if (source) {
			this.button.element.append(this.count);
			this.badge = this._register(new CountBadge(this.count, { size: 'small' }, defaultCountBadgeStyles));
		} else {
			if (row) setSettingRowTitle(header, this.button.element);
			(row?.copy ?? header).append(this.count);
			this.toggle = this._register(new Switch(header, { ...defaultToggleStyles, onChange: value => setEnabled(this.ids, value) }));
		}
	}

	update(label: string, description: string, query: SettingsSearchQuery, count: number, ids: readonly string[], disabled: ReadonlySet<string>, saving: boolean): void {
		this.ids = ids;
		const key = query.isEmpty ? '' : query.key;
		if (this.query !== key) this.searchExpanded = true;
		this.query = key;
		if (this.button.label !== label) this.button.label = label;
		this.description.textContent = description;
		this.badge?.setCount(count);
		if (this.toggle) {
			const active = ids.filter(id => !disabled.has(id)).length;
			this.count.textContent = ids.length ? localize({ bundle: 'ash.settings', key: 'toolCatalog.ratio' }, '{0}/{1}', active, ids.length)
				: localize({ bundle: 'ash.settings', key: 'toolCatalog.hidden' }, 'Hidden');
			this.toggle.element.hidden = !ids.length;
			this.toggle.setAriaLabel(localize({ bundle: 'ash.settings', key: 'toolCatalog.groupSwitch' }, 'Select all tools in {0}, {1} of {2} selected', label, active, ids.length));
			this.toggle.checked = active === ids.length;
			this.toggle.enabled = !saving;
		}
		this.renderExpansion();
	}

	private renderExpansion(): void {
		const expanded = this.query ? this.searchExpanded : this.expanded;
		this.button.icon = expanded ? Lxicon.chevronDown : Lxicon.chevronRight;
		this.button.element.setAttribute('aria-expanded', String(expanded));
		this.items.hidden = !expanded;
	}
}

class ToolRow extends Disposable {
	generation = 0;
	readonly element: HTMLElement;
	private readonly title: HTMLElement;
	private readonly description: HTMLElement;
	private readonly metadata: HTMLElement;
	private readonly toggle: Switch;
	private readonly visibility: HTMLElement;

	constructor(document: Document, host: SettingsHost, onChange: (enabled: boolean) => void) {
		super();
		this.title = h(document, 'span', { className: 'ash-tools-name' });
		this.description = h(document, 'span', { className: 'ash-tools-description' });
		this.metadata = h(document, 'div', { className: 'ash-tools-metadata' });
		this.visibility = h(document, 'span', { className: 'ash-tools-count' });
		const summary = h(document, 'summary', {}, this.title, this.description);
		const details = h(document, 'details', {}, summary, this.metadata);
		if (host === 'sessions') {
			const { element, copy } = createSettingRow(document, { toggle: true });
			setSettingRowTitle(element, this.title);
			this.description.classList.add('ash-configuration-setting-description');
			copy.append(details);
			this.element = element;
		} else {
			this.element = h(document, 'div', { className: 'ash-configuration-toggle-setting' }, details);
		}
		this.element.classList.add('ash-tools-row');
		this.element.append(this.visibility);
		this.toggle = this._register(new Switch(this.element, { ...defaultToggleStyles, onChange }));
	}

	update(tool: IToolData, description: string, metadata: string, enabled: boolean, saving: boolean): void {
		this.title.textContent = tool.displayName;
		this.description.textContent = description;
		this.metadata.textContent = description === tool.modelDescription ? metadata : [metadata, tool.modelDescription].join('\n\n');
		const hidden = tool.exposure === 'hidden';
		this.visibility.textContent = hidden ? localize({ bundle: 'ash.settings', key: 'toolCatalog.hidden' }, 'Hidden') : '';
		this.toggle.element.hidden = hidden;
		this.toggle.checked = enabled && !hidden;
		this.toggle.enabled = !saving && !hidden;
		this.toggle.setAriaLabel(localize({ bundle: 'ash.settings', key: 'toolCatalog.switch' }, 'Select {0}', tool.displayName));
	}
}
