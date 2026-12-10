import { SettingsPageRenderer } from './settingsRenderers.js';
import {
	defaultButtonStyles,
	defaultInputBoxStyles,
	defaultSelectBoxStyles,
	defaultToggleStyles,
} from '../../../../platform/theme/browser/defaultStyles.js';
import './media/settingsSection.css';
import './media/settingsCard.css';
import { addDisposableListener, h, isHTMLElement } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { AnchorAlignment } from '../../../../base/browser/ui/contextview/contextview.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { SelectBox } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { Switch } from '../../../../base/browser/ui/toggle/toggle.js';
import { Action, Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { structuralEquals } from '../../../../base/common/equals.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewType, type AccessibleViewProviderId, type AccessibilityVerbositySettingId, IAccessibleViewService } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService, IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { getManagementSections, type ManagementHost, type ManagementSectionContribution } from '../../../services/management/browser/managementSections.js';
import type { ManagementMenuOption, ManagementFormField, ManagementFormListRow, ManagementFormModel } from '../../../services/management/common/managementForms.js';
import type { SettingsSectionReference, SettingsTreeNode } from './settingsTreeModels.js';

interface SettingsSectionPlacement {
	readonly categoryId?: string;
	readonly rowPresentation?: 'general';
}

/** Each management view owns its contributed models and the sections that render them. */
export function createContributedManagementSections(
	instantiation: IInstantiationService,
	owner: DisposableStore,
	container: HTMLElement,
	host: ManagementHost,
	place?: (section: ManagementSectionContribution) => SettingsSectionPlacement,
	categoryId?: string,
): readonly ManagementFormRenderer[] {
	const resources = new DisposableStore();
	try {
		const renderers = getManagementSections(host).filter(section => !categoryId || section.categoryId === categoryId).map(section => {
			const model = resources.add(instantiation.createInstance(section.model));
			return resources.add(instantiation.createInstance(ManagementFormRenderer, { container, loadOnMount: section.loadOnMount, ...place?.(section) }, model,
				section.accessibleViewProviderId, section.accessibilityVerbositySettingId));
		});
		owner.add(resources);
		return renderers;
	} catch (error) {
		resources.dispose();
		throw error;
	}
}

/** Renders service-backed sections from data while preserving controls and focus across updates. */
export class ManagementFormRenderer extends SettingsPageRenderer<SettingsSectionReference> {
	public readonly categoryId: string;
	public override get settingIds(): readonly string[] | undefined { return this.model.settingIds; }
	private readonly changed = this._register(new Emitter<void>());
	public readonly onDidChange = this.changed.event;
	private readonly domNode: HTMLElement;
	private readonly titleDomNode: HTMLElement | undefined;
	private readonly descriptionDomNode: HTMLElement | undefined;
	private readonly fieldsDomNode: HTMLElement;
	private readonly controls = new Map<string, Button | DropdownMenuActionViewItem | InputBox<boolean> | SelectBox | Switch | SettingsSectionList | HTMLElement>();
	private readonly actionsDomNode: HTMLElement;
	private readonly fields = new Map<string, ManagementFormField>();
	private readonly descriptions = new Map<string, HTMLElement>();
	private isVisible = false;
	private pendingFocus: HTMLElement | undefined;
	private readonly generalRows: boolean;
	private readonly loadOnMount: boolean;

	constructor(host: HTMLElement | (SettingsSectionPlacement & { readonly container: HTMLElement; readonly hideInnerTitle?: boolean; readonly loadOnMount?: boolean; }), private readonly model: ManagementFormModel, providerId: AccessibleViewProviderId, verbosity: AccessibilityVerbositySettingId,
		@IContextViewService private readonly contextView: IContextViewService,
		@IContextMenuService private readonly contextMenu: IContextMenuService,
		@IConfigurationService configuration: IConfigurationService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IAccessibleViewService accessibleView: IAccessibleViewService,
	) {
		super();
		const { container, categoryId, rowPresentation, hideInnerTitle, loadOnMount } = isHTMLElement(host) ? { container: host } : host;
		this.categoryId = categoryId ?? model.categoryId;
		this.generalRows = rowPresentation === 'general';
		this.loadOnMount = loadOnMount ?? false;
		const document = container.ownerDocument;
		this.domNode = h(document, 'div'); this.domNode.className = 'ash-settings-section';
		if (model.itemId) { this.domNode.dataset.settingsItemId = model.itemId; }
		if (model.groupId === null) {
			this.domNode.classList.add('ash-settings-card-section');
			this.titleDomNode = h(document, 'h4');
			this.titleDomNode.className = 'ash-settings-card-title';
			this.titleDomNode.id = `settingsSectionTitle-${generateUuid()}`;
			this.domNode.setAttribute('role', 'group');
			this.domNode.setAttribute('aria-labelledby', this.titleDomNode.id);
			this.fieldsDomNode = h(document, 'div');
			this.fieldsDomNode.className = 'ash-settings-card ash-settings-item-list';
			this.domNode.append(this.titleDomNode, this.fieldsDomNode);
		} else {
			if (!hideInnerTitle && !model.hideInnerTitle) {
				this.titleDomNode = h(document, 'h5');
				this.domNode.append(this.titleDomNode);
			}
			this.descriptionDomNode = h(document, 'p');
			this.domNode.append(this.descriptionDomNode);
			if (model.fields.some(field => field.kind === 'action' && field.presentation === 'setting')) {
				this.fieldsDomNode = h(document, 'div');
				this.fieldsDomNode.className = 'ash-settings-item-list';
				this.domNode.append(this.fieldsDomNode);
			} else {
				this.fieldsDomNode = this.domNode;
			}
		}
		this.actionsDomNode = h(document, 'div'); this.actionsDomNode.className = 'ash-settings-section-actions';
		const changes = model.onDidChange?.(() => {
			const focused = document.activeElement;
			if (isHTMLElement(focused) && this.domNode.contains(focused)) { this.pendingFocus = focused; }
			this.render();
			this.changed.fire();
			// Saving disables controls; rebuilding the settings tree can detach them.
			// Return focus once usable, without taking it from another control.
			if (document.activeElement === document.body && this.pendingFocus?.isConnected && !this.pendingFocus.matches(':disabled')) {
				this.pendingFocus.focus();
			}
			if (document.activeElement !== document.body && (document.activeElement !== this.pendingFocus || !this.pendingFocus?.matches(':disabled'))) {
				this.pendingFocus = undefined;
			}
		});
		if (changes) this._register(changes);
		const key = `settingsSection-${generateUuid()}`;
		const scope = this._register(contextKeys.createScoped(this.domNode)); scope.createKey(key, true);
		const updateHint = (): void => {
			const hint = accessibleView.getOpenAriaHint(verbosity);
			if (hint) { this.domNode.setAttribute('aria-description', hint); } else { this.domNode.removeAttribute('aria-description'); }
		};
		this._register(configuration.onDidChangeConfiguration(event => { if (event.affectsConfiguration(verbosity)) { updateHint(); } }));
		for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
			this._register(AccessibleViewRegistry.register({
				type, priority: 110, name: `${key}-${type}`, when: ContextKeyExpr.has(key),
				getProvider: () => {
					const focused = document.activeElement;
					if (!this.isVisible || !isHTMLElement(focused) || !this.domNode.contains(focused)) { return undefined; }
					return new AccessibleContentProvider(providerId, { type },
						() => type === AccessibleViewType.Help ? model.help : this.accessibleContent(),
						() => { if (focused.isConnected) { focused.focus(); } }, verbosity);
				},
			}));
		}
		updateHint();
		this._register(toDisposable(() => { this.model.setVisible?.(false); this.domNode.remove(); }));
	}

	public renderSection(): HTMLElement {
		this.render();
		return this.domNode;
	}

	protected override buildNodes(): readonly SettingsTreeNode<SettingsSectionReference>[] {
		const id = this.model.itemId ?? `${this.model.categoryId}.section`;
		const metadata = {
			id,
			title: this.model.title,
			description: this.model.description,
			keywords: [this.model.categoryId, ...this.model.keywords ?? [], ...this.model.fields.flatMap(field => field.kind === 'status' ? [] : [field.label])],
		};
		const element = this.renderSection();
		if (this.model.groupId === null) return [this.retainSection(metadata, element)];
		return [{
			element: { kind: 'group', id: this.model.groupId ?? `${this.model.categoryId}.services`, title: this.model.groupTitle ?? this.model.title, description: '' },
			children: [{ element: { ...metadata, kind: 'item', value: this.retainElement(id, element) } }],
		}];
	}

	public setVisible(visible: boolean): void {
		this.isVisible = visible && this.domNode.isConnected;
		// Some sections load to populate search results before they are mounted.
		this.model.setVisible?.(this.loadOnMount ? this.isVisible : visible);
		if (!this.isVisible) {
			this.pendingFocus = undefined;
			for (const control of this.controls.values()) {
				if (control instanceof SelectBox || control instanceof DropdownMenuActionViewItem) control.hide();
			}
		}
	}

	private accessibleContent(): string {
		const content = this.model.fields.map(field => {
			switch (field.kind) {
				case 'status': return field.text;
				case 'list': return [field.label, ...field.rows.map(row => row.label)].join('\n');
				case 'details': return [field.label, ...field.lines].join('\n');
				case 'breakdown': return [field.label, field.total, ...field.entries.map(entry => this.breakdownValue(entry))].filter(Boolean).join('\n');
				case 'action': return field.hidden ? '' : [field.label, field.description, field.actionLabel].filter(Boolean).join(': ');
				case 'text': return [`${field.label}: ${field.value}`, field.validationMessage].filter(Boolean).join('\n');
				case 'select': return `${field.label}: ${field.options.find(option => option.value === field.value)?.label ?? ''}`;
				case 'menu': return this.menuValueLabel(field);
				case 'boolean': return `${field.label}: ${field.value
					? localize({ bundle: 'ash.settings', key: 'section.on' }, 'On')
					: localize({ bundle: 'ash.settings', key: 'section.off' }, 'Off')}`;
			}
		});
		return [this.model.title, this.model.description, ...content].join('\n');
	}

	private render(): void {
		if (this.titleDomNode) { this.titleDomNode.textContent = this.model.title; }
		if (this.descriptionDomNode) { this.descriptionDomNode.textContent = this.model.description; }
		for (const field of this.model.fields) {
			const previous = this.fields.get(field.id);
			this.fields.set(field.id, field);
			let control = this.controls.get(field.id);
			if (!control) {
				const standalone = this.model.groupId === null;
				const settingAction = field.kind === 'action' && field.presentation === 'setting';
				const generalRow = settingAction || this.generalRows && standalone;
				let container = this.fieldsDomNode;
				let copy = container;
				if (settingAction || standalone && (field.kind === 'boolean' || field.kind === 'text' || field.kind === 'select' || field.kind === 'menu')) {
					container = h(this.domNode.ownerDocument, 'div');
					container.className = generalRow ? 'ash-configuration-setting' : 'ash-settings-field-row';
					if (settingAction) container.classList.add('ash-settings-action-row');
					if (generalRow && field.kind === 'boolean') container.classList.add('ash-configuration-toggle-setting');
					copy = h(this.domNode.ownerDocument, 'div');
					copy.className = generalRow ? 'ash-configuration-setting-copy' : 'ash-settings-field-copy';
					container.append(copy);
					this.fieldsDomNode.append(container);
					if (generalRow || field.description) container.setAttribute('role', 'group');
					if (field.description) {
						const description = h(this.domNode.ownerDocument, generalRow ? 'span' : 'p');
						description.className = generalRow ? 'ash-configuration-setting-description' : 'ash-settings-field-description';
						description.textContent = field.description;
						description.id = `settingsFieldDescription-${generateUuid()}`;
						copy.append(description);
						this.descriptions.set(field.id, description);
						container.setAttribute('aria-describedby', description.id);
					}
				}
				if (field.kind === 'status') {
					control = h(this.domNode.ownerDocument, 'p');
					control.className = 'ash-settings-section-status';
					control.setAttribute('role', 'status');
					control.setAttribute('aria-live', 'polite');
					this.fieldsDomNode.append(control);
				} else if (field.kind === 'list') {
					control = this._register(new SettingsSectionList(this.fieldsDomNode, () => {
						this.fieldsDomNode.querySelector<HTMLElement>('input:not(:disabled), button[role="combobox"]:not(:disabled)')?.focus();
					}));
				} else if (field.kind === 'details') {
					control = h(this.domNode.ownerDocument, 'details', { className: 'ash-settings-section-details' },
						h(this.domNode.ownerDocument, 'summary', {}, field.label), h(this.domNode.ownerDocument, 'div'));
					this.fieldsDomNode.append(control);
				} else if (field.kind === 'breakdown') {
					control = h(this.domNode.ownerDocument, 'div', { className: 'ash-settings-section-breakdown', attributes: { role: 'group', 'aria-label': field.label } });
					this.fieldsDomNode.append(control);
				} else if (field.kind === 'text') {
					const label = h(this.domNode.ownerDocument, 'label');
					label.textContent = field.label;
					if (copy === container) {
						copy.append(label);
					} else {
						copy.prepend(label);
					}
					if (field.multiline) container.classList.add('ash-settings-multiline-field');
					const input = this._register(new InputBox<boolean>(container, {
						flexibleHeight: field.multiline,
						flexibleMaxHeight: 176,
						inputBoxStyles: defaultInputBoxStyles,
						ariaLabel: field.label,
						placeholder: field.placeholder,
						presentation: 'field',
					}));
					input.inputElement.id = `settingsField-${generateUuid()}`;
					label.htmlFor = input.inputElement.id;
					const descriptionId = container.getAttribute('aria-describedby');
					if (descriptionId) input.inputElement.setAttribute('aria-describedby', descriptionId);
					const acceptValue = (value: string): void => {
						const current = this.fields.get(field.id);
						if (current?.kind === 'text' && current.enabled && (current.value !== value || current.validationMessage)) {
							current.setValue(value);
						}
					};
					if (field.commitOnChange) {
						this._register(addDisposableListener(input.inputElement, 'change', () => acceptValue(input.value)));
						let retryValue: string | undefined;
						this._register(input.onDidFocus(() => {
							const current = this.fields.get(field.id);
							retryValue = current?.kind === 'text' && current.validationMessage ? input.value : undefined;
						}));
						// A rejected write can be retried without editing the draft again.
						this._register(input.onDidBlur(() => {
							if (retryValue === input.value) acceptValue(input.value);
						}));
						if (!field.multiline) {
							this._register(input.onKeyDown(event => {
								if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) {
									event.preventDefault();
									acceptValue(input.value);
								}
							}));
						}
					} else {
						this._register(input.onDidChange(acceptValue));
					}
					control = input;
				} else if (field.kind === 'boolean') {
					const toggle = this._register(new Switch(container, {
						...defaultToggleStyles,
						label: standalone ? undefined : field.label,
						ariaLabel: field.label,
					}));
					if (standalone) {
						const label = h(this.domNode.ownerDocument, 'label');
						label.textContent = field.label;
						toggle.input.id = `settingsField-${generateUuid()}`;
						label.htmlFor = toggle.input.id;
						copy.prepend(label);
					}
					const descriptionId = container.getAttribute('aria-describedby');
					if (descriptionId) {
						toggle.input.setAttribute('aria-describedby', descriptionId);
					}
					this._register(toggle.onDidChange(value => { const current = this.fields.get(field.id); if (current?.kind === 'boolean') { current.setValue(value); } }));
					control = toggle;
				} else if (field.kind === 'select' || field.kind === 'menu') {
					const label = h(this.domNode.ownerDocument, generalRow ? 'span' : 'p');
					label.textContent = field.label;
					if (copy === container) {
						copy.append(label);
					} else {
						copy.prepend(label);
					}
					if (field.kind === 'menu') {
						control = this.createMenu(container, field.id);
					} else {
						const select = this._register(new SelectBox(container, {
							options: field.options, ariaLabel: field.label, contextViewProvider: this.contextView,
							presentation: 'field',
						}, defaultSelectBoxStyles));
						if (generalRow) select.element.classList.add('ash-general-setting-control');
						this._register(select.onDidSelect(({ value }) => { const current = this.fields.get(field.id); if (current?.kind === 'select') { current.setValue(value); } })); control = select;
					}
				} else {
					if (settingAction) {
						const label = h(this.domNode.ownerDocument, 'span'); label.textContent = field.label; copy.prepend(label);
					} else if (!this.actionsDomNode.isConnected) { this.fieldsDomNode.append(this.actionsDomNode); }
					const button = this._register(new Button(settingAction ? container : this.actionsDomNode, {
						...defaultButtonStyles,
						label: field.actionLabel ?? field.label,
						ariaLabel: field.ariaLabel,
						presentation: 'secondary',
					}));
					if (settingAction) {
						const descriptionId = container.getAttribute('aria-describedby');
						if (descriptionId) button.element.setAttribute('aria-describedby', descriptionId);
					}
					this._register(button.onDidClick(() => { const current = this.fields.get(field.id); if (current?.kind === 'action' && current.enabled) { void current.run(); } })); control = button;
				}
				if (copy !== container && copy.firstElementChild) {
					if (generalRow) copy.firstElementChild.classList.add('ash-configuration-setting-title');
					copy.firstElementChild.id = `settingsFieldLabel-${generateUuid()}`;
					container.setAttribute('aria-labelledby', copy.firstElementChild.id);
				}
				this.controls.set(field.id, control);
			}
			if (field.kind === 'status' && isHTMLElement(control)) { if (control.textContent !== field.text) { control.textContent = field.text; } }
			else if (field.kind === 'list' && control instanceof SettingsSectionList) { control.update(field.label, field.rows, field.actionsEnabled ?? true); }
			else if (field.kind === 'details' && isHTMLElement(control)) {
				control.hidden = !field.lines.length;
				if (previous?.kind !== 'details' || !structuralEquals(previous.lines, field.lines)) {
					const document = control.ownerDocument;
					control.lastElementChild!.replaceChildren(...field.lines.map(line => h(document, 'p', {}, line)));
				}
			}
			else if (field.kind === 'breakdown' && isHTMLElement(control) && !structuralEquals(previous, field)) {
				this.renderBreakdown(control, field);
			}
			else if (field.kind === 'text' && control instanceof InputBox) {
				control.placeholder = field.placeholder;
				// Status and unrelated setting updates should leave uncommitted text alone.
				if (!field.commitOnChange || !field.enabled || previous?.kind !== 'text' || previous.value !== field.value) {
					control.value = field.value;
				}
				control.enabled = field.enabled;
				const previousMessage = previous?.kind === 'text' ? previous.validationMessage : undefined;
				if (field.validationMessage !== previousMessage) control.showValidation(field.validationMessage ?? '');
			}
			else if (field.kind === 'boolean' && control instanceof Switch) { control.checked = field.value; control.enabled = field.enabled; }
			else if (field.kind === 'select' && control instanceof SelectBox) { if (JSON.stringify(control.options) !== JSON.stringify(field.options)) { control.setOptions(field.options); } control.value = field.value; control.enabled = field.enabled; }
			else if (field.kind === 'menu' && control instanceof DropdownMenuActionViewItem && control.action instanceof Action) {
				control.setLabel(field.valueLabel, this.menuValueLabel(field), field.valueDescription);
				control.action.enabled = field.enabled;
			}
			else if (field.kind === 'action' && control instanceof Button) {
				control.label = field.actionLabel ?? field.label;
				control.enabled = field.enabled;
				(control.element.closest<HTMLElement>('.ash-settings-action-row') ?? control.element).hidden = field.hidden ?? false;
			}
			const description = this.descriptions.get(field.id);
			if (description) description.textContent = field.description ?? '';
		}
	}

	private renderBreakdown(container: HTMLElement, field: Extract<ManagementFormField, { kind: 'breakdown'; }>): void {
		const document = container.ownerDocument;
		const total = h(document, 'p', { className: 'ash-settings-breakdown-total' }, field.total ?? '');
		const chart = h(document, 'div', { className: 'ash-settings-breakdown-chart', attributes: { 'aria-hidden': 'true' } });
		const legend = h(document, 'ul', { className: 'ash-settings-breakdown-legend', attributes: { role: 'list' } });
		for (const [index, entry] of field.entries.entries()) {
			const color = String(index % 4);
			if (entry.weight > 0) {
				const bar = h(document, 'span', { attributes: { 'data-series': color } });
				bar.style.flexGrow = String(entry.weight);
				chart.append(bar);
			}
			const marker = h(document, 'span', { attributes: { 'data-series': color, 'aria-hidden': 'true' } });
			legend.append(h(document, 'li', {}, marker, this.breakdownValue(entry)));
		}
		chart.hidden = !chart.childElementCount;
		container.hidden = field.total === undefined && !field.entries.length;
		container.replaceChildren(total, chart, legend);
	}

	private breakdownValue(entry: { readonly label: string; readonly value: string; }): string {
		return localize({ bundle: 'ash.settings', key: 'section.breakdownValue' }, '{0} · {1}', entry.label, entry.value);
	}

	private createMenu(container: HTMLElement, fieldId: string): DropdownMenuActionViewItem {
		const host = h(container.ownerDocument, 'div', { className: 'ash-settings-menu-field' });
		container.append(host);
		const action = this._register(new Action(fieldId));
		const menu = this._register(new DropdownMenuActionViewItem(action, () => {
			const field = this.fields.get(fieldId);
			if (field?.kind !== 'menu') return [];
			return settingsMenuActions(field.options, field.value, value => {
				const current = this.fields.get(fieldId);
				if (current?.kind === 'menu' && current.enabled) current.setValue(value);
			});
		}, {
			showContextMenu: delegate => this.contextMenu.showContextMenu({
				...delegate, anchorAlignment: AnchorAlignment.Right, gap: 2, iconPlacement: 'trailing',
				getCheckedActionsRepresentation: () => 'radio',
			}),
		}));
		menu.render(host);
		return menu;
	}

	private menuValueLabel(field: Extract<ManagementFormField, { kind: 'menu'; }>): string {
		const value = field.valueDescription ? `${field.valueLabel} ${field.valueDescription}` : field.valueLabel;
		return localize({ bundle: 'ash.settings', key: 'section.menuValue' }, '{0}: {1}', field.label, value);
	}
}

class SettingsSectionList extends Disposable {
	private readonly element: HTMLElement;
	private readonly rowControls = this._register(new DisposableStore());
	private rows: readonly ManagementFormListRow[] | undefined;
	private buttons: Button[] = [];
	private disabledFocus: Element | null = null;

	constructor(container: HTMLElement, private readonly restoreFocus: () => void) {
		super();
		this.element = h(container.ownerDocument, 'ul', { className: 'ash-settings-section-list', attributes: { role: 'list' } });
		container.append(this.element);
	}

	update(label: string, rows: readonly ManagementFormListRow[], actionsEnabled: boolean): void {
		this.element.setAttribute('aria-label', label);
		const document = this.element.ownerDocument;
		const active = document.activeElement;
		if (this.rows === rows) {
			if (!actionsEnabled && this.element.contains(active)) this.disabledFocus = active;
			for (const button of this.buttons) button.enabled = actionsEnabled;
			return;
		}
		this.rows = rows;
		const hadFocus = this.element.contains(active) || active === document.body && !!this.disabledFocus;
		this.disabledFocus = null;
		this.rowControls.clear();
		this.buttons = [];
		this.element.replaceChildren();
		for (const row of rows) {
			const item = h(document, 'li', { className: 'ash-settings-field-row' });
			item.append(h(document, 'span', { className: 'ash-settings-field-copy' }, row.label));
			const actions = h(document, 'div', { className: 'ash-settings-section-actions' });
			item.append(actions);
			this.element.append(item);
			for (const action of row.actions) {
				const button = this.rowControls.add(new Button(actions, { ...defaultButtonStyles, label: action.label, ariaLabel: action.ariaLabel, presentation: 'secondary', enabled: actionsEnabled }));
				this.buttons.push(button);
				this.rowControls.add(button.onDidClick(() => { void action.run(); }));
			}
		}
		if (hadFocus) this.restoreFocus();
	}
}

function settingsMenuActions(options: readonly ManagementMenuOption[], value: string, select: (value: string) => void): IAction[] {
	return options.map(option => {
		if ('separator' in option) return new Separator();
		if ('options' in option) {
			const children = settingsMenuActions(option.options, option.selectedValue ?? value, select);
			return Object.assign(new SubmenuAction(`settings.menu.submenu.${option.id}`, option.label, children), { labelDescription: option.labelDescription });
		}
		return { id: `settings.menu.option.${option.value}`, label: option.label, labelDescription: option.labelDescription, tooltip: '', enabled: true, checked: option.value === value, run: () => select(option.value) };
	});
}
