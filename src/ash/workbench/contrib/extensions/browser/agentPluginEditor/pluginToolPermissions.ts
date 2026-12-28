import { addDisposableListener, h } from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { AnchorAlignment } from '../../../../../base/browser/ui/contextview/contextview.js';
import { appendIcon, getWindowIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import { SegmentedControl, type SegmentedControlItem } from '../../../../../base/browser/ui/segmentedControl/segmentedControl.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { autorun } from '../../../../../base/common/observable.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IExtensionManagementService, type ExtensionsBuiltInProviders, type PluginTool, type PluginToolDetails, type PluginToolPermission } from '../../../../../platform/extensionManagement/common/extensionManagementService.js';
import { IHoverService } from '../../../../../platform/hover/browser/hoverService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import type { ExtensionFeatureContext } from '../extensionFeatures.js';
import type { BuiltInAgentPlugin, PluginToolModel } from './agentPluginItems.js';

/** The server returns the entire group in one revision. Keep the focused controls mounted across saves. */
export class PluginToolPermissions extends Disposable {
	private readonly choices: readonly SegmentedControlItem<PluginToolPermission>[];
	private readonly controls = new Map<string, SegmentedControl<PluginToolPermission>>();
	private readonly groups = new Map<boolean, Button>();
	private readonly root: HTMLElement;
	private saving = false;

	constructor(
		parent: HTMLElement,
		private readonly backend: PluginToolModel,
		private readonly plugin: Pick<BuiltInAgentPlugin, 'tools' | 'inputDescriptions'> | undefined,
		private readonly context: Pick<ExtensionFeatureContext, 'refresh' | 'isCurrent'>,
		@IExtensionManagementService private readonly extensions: IExtensionManagementService,
		@IContextMenuService private readonly menus: IContextMenuService,
		@IHoverService private readonly hovers: IHoverService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
		const doc = parent.ownerDocument;
		this.choices = [
			{ id: 'allow', label: localize({ bundle: 'ash.extensions', key: 'toolAllow' }, 'Always allow'), icon: Lxicon.pass },
			{ id: 'ask', label: localize({ bundle: 'ash.extensions', key: 'toolAsk' }, 'Ask every time'), icon: getWindowIcon(doc, Lxicon.askPermission, Lxicon.askPermissionLarge) },
			{ id: 'deny', label: localize({ bundle: 'ash.extensions', key: 'toolDeny' }, 'Disable'), icon: Lxicon.prohibit },
		];
		this.root = h(doc, 'div', { className: 'plugin-tool-permissions' });
		parent.append(this.root);
		this._register(toDisposable(() => this.root.remove()));
		this.root.append(h(doc, 'p', backend.canChangeEnablement
			? localize({ bundle: 'ash.extensions', key: 'toolHelp' }, 'Choose when Ash can use each tool.')
			: localize({ bundle: 'ash.extensions', key: 'toolReadOnly' }, 'This connection can only view tool permissions.')));
		for (const readOnly of [false, true]) {
			const tools = this.tools.filter(tool => tool.readOnly === readOnly);
			if (!tools.length) { continue; }
			const title = readOnly
				? localize({ bundle: 'ash.extensions', key: 'toolReads' }, 'Read-only tools')
				: localize({ bundle: 'ash.extensions', key: 'toolWrites' }, 'Tools that make changes');
			const group = h(doc, 'section', { className: 'plugin-tool-group', attributes: { 'aria-label': title } });
			const header = h(doc, 'div', { className: 'plugin-tool-heading' });
			const list = h(doc, 'div', { className: 'plugin-tool-list' });
			group.append(header, list);
			this.root.append(group);
			const toggle = this._register(new Button(header, { ...defaultButtonStyles, label: title }));
			const arrow = appendIcon(Lxicon.chevronDown, toggle.element);
			toggle.element.setAttribute('aria-expanded', 'true');
			this._register(toggle.onDidClick(() => {
				list.hidden = !list.hidden;
				arrow.classList.toggle('collapsed', list.hidden);
				toggle.element.setAttribute('aria-expanded', String(!list.hidden));
			}));
			const apply = this._register(new Button(header, {
				...defaultButtonStyles, label: title, enabled: backend.canChangeEnablement,
			}));
			apply.element.classList.add('plugin-tool-batch');
			apply.element.setAttribute('aria-haspopup', 'menu');
			appendIcon(Lxicon.chevronDown, apply.element);
			this.groups.set(readOnly, apply);
			this._register(apply.onDidClick(() => {
				const members = this.tools.filter(tool => tool.readOnly === readOnly);
				this.menus.showContextMenu({
					getAnchor: () => apply.element,
					menuTarget: { element: apply.element, getExpandedTrigger: () => apply.element },
					anchorAlignment: AnchorAlignment.Right,
					getCheckedActionsRepresentation: () => 'radio',
					getActions: () => this.choices.map(choice => ({
						...choice, tooltip: choice.label, enabled: !this.saving,
						checked: members.every(tool => tool.permission === choice.id),
						run: () => this.save(members, choice.id),
					})),
				});
			}));
			for (const tool of tools) { this.addRow(list, tool); }
		}
		this._register(autorun(reader => this.update(backend.provider.read(reader).tools ?? [])));
	}

	private get tools(): readonly PluginTool[] {
		return this.backend.provider.get().tools ?? [];
	}

	private addRow(list: HTMLElement, tool: PluginTool): void {
		const text = this.plugin?.tools.get(tool.name);
		const doc = list.ownerDocument;
		const label = text?.label ?? tool.title ?? tool.name;
		const row = h(doc, 'div', { className: 'plugin-tool-row' });
		const name = h(doc, 'span', { className: 'plugin-tool-name' }, label);
		const description = h(doc, 'span', { className: 'plugin-tool-description' }, text?.description ?? tool.description);
		row.append(name, description);
		this._register(this.hovers.setupDelayedHover(name, { content: label }));
		const control = this._register(new SegmentedControl<PluginToolPermission>(row, {
			ariaLabel: label, selectedId: tool.permission, presentation: 'icon',
			items: this.backend.canChangeEnablement ? this.choices : this.choices.map(item => ({ ...item, disabled: true })),
			onActivate: permission => void this.save([tool], permission),
		}));
		this.controls.set(tool.name, control);
		const details = this._register(new Button(row, {
			...defaultButtonStyles, iconOnly: true, icon: Lxicon.chevronRightCompact,
			label: localize({ bundle: 'ash.extensions', key: 'toolDetails' }, 'Details for {0}', label),
		}));
		const fields = h(doc, 'dl', { className: 'plugin-tool-fields' });
		fields.id = generateUuid();
		fields.hidden = true;
		row.append(fields);
		details.element.setAttribute('aria-controls', fields.id);
		details.element.setAttribute('aria-expanded', 'false');

		// Keep one in-flight read per row. A late reply may populate a closed row, never reopen it.
		let requested = false;
		const load = async () => {
			if (requested) { return; }
			requested = true;
			const status = h(doc, 'dd', { attributes: { role: 'status' } },
				localize({ bundle: 'ash.extensions', key: 'toolDetailsLoading' }, 'Loading tool details…'));
			fields.replaceChildren(
				h(doc, 'dt', localize({ bundle: 'ash.extensions', key: 'toolName' }, 'Tool name')),
				h(doc, 'dd', h(doc, 'code', tool.name)), status,
			);
			try {
				const result = await this.extensions.getToolDetails(this.backend.provider.get().id, tool.name);
				if (this.isDisposed) { return; }
				status.remove();
				renderToolInputs(fields, result, text ? this.plugin?.inputDescriptions : undefined);
				if (!text?.description) { description.textContent = result.description; }
			} catch {
				requested = false;
				if (!this.isDisposed) {
					status.textContent = localize({ bundle: 'ash.extensions', key: 'toolDetailsFailed' }, 'Could not load inputs. Close and reopen the details to retry.');
				}
			}
		};
		const toggle = () => {
			const expanded = fields.hasAttribute('hidden');
			fields.hidden = !expanded;
			row.classList.toggle('expanded', expanded);
			details.icon = expanded ? Lxicon.chevronDownCompact : Lxicon.chevronRightCompact;
			details.element.setAttribute('aria-expanded', String(expanded));
			if (expanded) { void load(); }
		};
		this._register(details.onDidClick(toggle));
		this._register(addDisposableListener(row, 'click', event => {
			if (event.target !== row && event.target !== name && event.target !== description) { return; }
			if (doc.getSelection()?.isCollapsed === false) { return; }
			details.element.focus({ preventScroll: true });
			toggle();
		}));
		list.append(row);
	}

	private update(tools: readonly PluginTool[]): void {
		for (const tool of tools) { this.controls.get(tool.name)?.setSelection(tool.permission); }
		for (const [readOnly, button] of this.groups) {
			const members = tools.filter(tool => tool.readOnly === readOnly);
			const selected = this.choices.find(choice => members.every(tool => tool.permission === choice.id));
			button.label = selected?.label ?? localize({ bundle: 'ash.extensions', key: 'toolMixed' }, 'Mixed');
			button.icon = selected?.icon;
		}
	}

	private async save(tools: readonly PluginTool[], permission: PluginToolPermission): Promise<void> {
		if (this.isDisposed || !this.context.isCurrent() || this.saving || !this.backend.canChangeEnablement
			|| !this.tools.some(tool => tool.permission !== permission && tools.some(target => target.name === tool.name))) { return; }
		this.saving = true;
		this.root.setAttribute('aria-busy', 'true');
		try {
			let snapshot: ExtensionsBuiltInProviders | undefined;
			try {
				snapshot = await this.extensions.setToolPermission(this.backend.provider.get().id, tools, permission, this.backend.revision);
			} catch {
				if (this.isDisposed || !this.context.isCurrent()) { return; }
				this.notifications.error(localize({ bundle: 'ash.extensions', key: 'toolSaveFailed' }, 'Could not save tool permissions. Check the current settings and try again.'));
				snapshot = await this.extensions.listBuiltInProviders().catch(() => undefined);
			}
			if (!this.isDisposed && this.context.isCurrent() && (!snapshot || !this.backend.update(snapshot))) { await this.context.refresh(); }
		} catch (error) {
			if (!this.isDisposed) { this.notifications.error(error instanceof Error ? error : String(error)); }
		} finally {
			this.saving = false;
			this.root.removeAttribute('aria-busy');
		}
	}
}

function renderToolInputs(fields: HTMLElement, tool: PluginToolDetails, descriptions?: ReadonlyMap<string, string>): void {
	const doc = fields.ownerDocument;
	const inputs = h(doc, 'dd', { className: 'plugin-tool-inputs' });
	for (const input of tool.inputs) {
		const line = h(doc, 'div', h(doc, 'code', input.name));
		if (input.types.length) { line.append(h(doc, 'em', input.types.join(' | '))); }
		if (input.required) { line.append(h(doc, 'span', localize({ bundle: 'ash.extensions', key: 'toolInputRequired' }, 'required'))); }
		const description = descriptions?.get(input.name) ?? input.description;
		if (description) { line.append(h(doc, 'span', description)); }
		inputs.append(line);
	}
	if (!tool.inputs.length) { inputs.textContent = localize({ bundle: 'ash.extensions', key: 'toolNoInputs' }, 'No inputs'); }

	const summary = h(doc, 'summary');
	appendIcon(Lxicon.chevronRight, summary);
	summary.append(h(doc, 'span', localize({ bundle: 'ash.extensions', key: 'toolRawSchema' }, 'Raw schema')));
	const schema = h(doc, 'details', summary, h(doc, 'pre', JSON.stringify(tool.inputSchema, null, 2)));
	fields.append(
		h(doc, 'dt', localize({ bundle: 'ash.extensions', key: 'toolInputs' }, 'Inputs')), inputs,
		h(doc, 'dt', localize({ bundle: 'ash.extensions', key: 'toolSchema' }, 'Schema')), h(doc, 'dd', schema),
	);
}
