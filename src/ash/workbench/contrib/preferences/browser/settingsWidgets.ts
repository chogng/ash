import {
	defaultButtonStyles,
	defaultInputBoxStyles,
	defaultSelectBoxStyles,
	defaultToggleStyles,
} from '../../../../platform/theme/browser/defaultStyles.js';
import './media/settingsWidgets.css';
import { localize } from '../../../../nls.js';
import type { ContextMenuAnchor } from '../../../../base/browser/contextmenu.js';
import { addDisposableListener, getActiveElement, getWindow, h, isElement, isHTMLElement, stopEvent } from '../../../../base/browser/dom.js';
import { isAncestorOfActiveElement } from '../../../../base/browser/focus.js';
import { ActionBar } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { LabelActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { ColorPicker } from '../../../../base/browser/ui/colorPicker/colorPicker.js';
import { Color } from '../../../../base/common/color.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { AnchorAlignment, ContextViewFocusRestore, ContextViewHideReason, type IContextViewProvider } from '../../../../base/browser/ui/contextview/contextview.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { SelectBox, type SelectOption } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { SegmentedControl } from '../../../../base/browser/ui/segmentedControl/segmentedControl.js';
import { Switch } from '../../../../base/browser/ui/toggle/toggle.js';
import { WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { Action, type IAction } from '../../../../base/common/actions.js';
import { Disposable, DisposableStore, MutableDisposable, type IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, IAccessibleViewService } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IConfigurationService, type IConfigurationOverrides, ConfigurationTarget, getConfigValueInTarget } from '../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IContextMenuService, IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IHoverService } from '../../../../platform/hover/browser/hoverService.js';
import { parseJsonc } from '../../../../base/common/jsonc.js';
import type { JsonSchema } from '../../../../base/common/jsonSchema.js';
import type { IBooleanSetting, IBoundStringArraySetting, IComplexSetting, IConfiguredSetting, IConfiguredStringArraySetting, INumberSetting, INumberWithOptionsSetting, ISelectSetting, ISetting, IStringMapSetting, ITextSetting, SettingReference, SettingValueBinding, SettingsPresentation, StringArraySettingEdit } from '../../../services/preferences/common/preferences.js';
import { configurationSettingBinding, SettingModel, type SettingState } from '../../../services/preferences/common/preferencesModels.js';
import { SettingsTreeIndicatorsLabel } from './settingsEditorSettingIndicators.js';
import { MINIMUM_LINE_HEIGHT } from '../../../../editor/common/config/fontInfo.js';
import { createBareFontInfoFromRawSettings } from '../../../../editor/common/config/fontInfoFromSettings.js';
import { CodeEditorConfiguration } from '../../codeEditor/common/editorConfiguration.js';
import { WorkbenchConfiguration } from '../../../common/configuration.js';
import { Extensions as ConfigurationExtensions, type IConfigurationRegistry, type IRegisteredConfiguration } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { isWindows } from '../../../../base/common/platform.js';
import { Link } from '../../../../platform/opener/browser/link.js';
import { createSettingRow } from '../../../browser/settingRow.js';

export interface SettingWidgetOptions {
	readonly configurationOverrides?: IConfigurationOverrides;
	readonly configurationTarget?: ConfigurationTarget;
	readonly actionsOnContextMenuOnly?: boolean;
	readonly compactSelectIndicator?: boolean;
	readonly onStatus: (message: string, isError: boolean) => void;
	readonly onOpenSettings?: (key: string) => Promise<void>;
	readonly onRevealSetting?: (key: string) => void;
}

export interface SettingWidget extends IDisposable {
	readonly domNode: HTMLElement;

	update(setting: ISetting): void;
	focus(): void;
}

interface SettingActionsOptions {
	readonly reference: SettingReference;
	readonly canReset: () => boolean;
	readonly actionsOnContextMenuOnly?: boolean;
	readonly onError: (error: unknown) => void;
	readonly copySettingAsJSON?: () => string;
	readonly editInJSON?: () => Promise<void>;
}

class SettingActions extends Disposable {
	private readonly actionsDomNode?: HTMLSpanElement;
	private readonly trigger?: Button;
	private menuOpen = false;

	constructor(private readonly container: HTMLElement, label: string, private readonly options: SettingActionsOptions,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
	) {
		super();
		container.dataset.settingsItemId = options.reference.id;
		container.dataset.settingsItemKind = 'setting';
		container.classList.add('ash-setting-item');
		if (options.actionsOnContextMenuOnly) {
			container.setAttribute('aria-keyshortcuts', 'Shift+F10');
			this._register(addDisposableListener(container, 'contextmenu', (event: MouseEvent) => {
				if (event.defaultPrevented || (isElement(event.target) && event.target.closest('input, textarea, a, [contenteditable]'))) return;
				stopEvent(event);
				const anchor = event.clientX || event.clientY
					? { x: event.clientX, y: event.clientY, targetWindow: getWindow(container) }
					: container;
				this.show(anchor);
			}));
			this._register(addDisposableListener(container, 'keydown', (event: KeyboardEvent) => {
				if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
				if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
				stopEvent(event);
				if (!event.repeat) this.show(isElement(event.target) ? event.target : container);
			}));
		} else {
			this.actionsDomNode = h(container.ownerDocument, 'span');
			this.actionsDomNode.className = 'ash-setting-item-actions';
			this.trigger = this._register(new Button(this.actionsDomNode, {
				...defaultButtonStyles,
				label: '',
				icon: Lxicon.gear,
				onClick: event => this.show(isElement(event.currentTarget) ? event.currentTarget : container),
			}));
			this.trigger.toggleClassName('ash-setting-item-actions-trigger', true);
			this.trigger.element.setAttribute('aria-haspopup', 'menu');
			this.trigger.element.setAttribute('aria-expanded', 'false');
			this.updateLabel(label);
			container.prepend(this.actionsDomNode);
		}
		this._register(toDisposable(() => {
			container.classList.remove('ash-setting-item');
			this.actionsDomNode?.remove();
		}));
	}

	public updateLabel(label: string): void {
		if (!this.trigger) return;
		const actionLabel = localize({ bundle: 'ash.settings', key: 'actions.more' }, 'More actions for {0}', label);
		this.trigger.label = actionLabel;
		this.trigger.setTitle(actionLabel);
		this.trigger.element.setAttribute('aria-label', actionLabel);
	}

	private show(anchor: ContextMenuAnchor): void {
		if (this.menuOpen) return;
		const actions: IAction[] = [
			{
				id: 'settings.resetSetting',
				label: localize({ bundle: 'ash.settings', key: 'actions.reset' }, 'Reset Setting'),
				tooltip: '',
				enabled: this.options.canReset() && !this.options.reference.isDefault(),
				run: () => this.run(() => this.options.reference.reset()),
			},
			{
				id: 'settings.copySettingId',
				label: localize({ bundle: 'ash.settings', key: 'actions.copyId' }, 'Copy Setting ID'),
				tooltip: '',
				enabled: true,
				run: () => this.run(() => this.clipboardService.writeText(this.options.reference.id)),
			},
		];
		if (this.options.copySettingAsJSON) {
			actions.push({
				id: 'settings.copySettingAsJSON',
				label: localize({ bundle: 'ash.settings', key: 'actions.copyJson' }, 'Copy Setting as JSON'),
				tooltip: '',
				enabled: true,
				run: () => this.run(() => this.clipboardService.writeText(this.options.copySettingAsJSON!())),
			});
		}
		if (this.options.editInJSON) {
			actions.push({
				id: 'settings.editInJSON',
				label: localize({ bundle: 'ash.settings', key: 'json.edit' }, 'Edit in settings.json'),
				tooltip: '',
				enabled: true,
				run: () => this.run(this.options.editInJSON!),
			});
		}
		this.setOpen(true);
		try {
			this.contextMenuService.showContextMenu({
				getAnchor: () => anchor,
				getActions: () => actions,
				onHide: () => this.setOpen(false),
			});
		} catch (error) {
			this.setOpen(false);
			this.options.onError(error);
		}
	}

	private run(operation: () => Promise<void>): void {
		void operation().catch(error => this.options.onError(error));
	}

	focus(): void {
		if (this.trigger) this.trigger.focus();
		else this.container.focus();
	}

	private setOpen(open: boolean): void {
		this.menuOpen = open;
		this.actionsDomNode?.classList.toggle('is-open', open);
		this.trigger?.element.setAttribute('aria-expanded', String(open));
	}
}

abstract class AbstractSettingWidget<TSetting extends IConfiguredSetting, TValue> extends Disposable implements SettingWidget {
	public readonly domNode: HTMLElement;
	protected readonly model: SettingModel<TValue>;
	protected readonly presentation: SettingsPresentation;
	protected descriptor: TSetting;

	private readonly actions: SettingActions;
	private readonly descriptionDomNode: HTMLSpanElement;
	private readonly descriptionLinks = this._register(new DisposableStore());
	private renderedDescription: string | undefined;
	private readonly indicators: SettingsTreeIndicatorsLabel;
	private readonly titleDomNode: HTMLSpanElement;
	private pendingFocus: HTMLElement | undefined;

	protected constructor(container: HTMLElement, descriptor: TSetting, binding: SettingValueBinding<TValue>, private readonly options: SettingWidgetOptions, private readonly configuration: IConfigurationService, private readonly instantiationService: IInstantiationService, kind?: 'select' | 'segmented' | 'toggle') {
		super();
		const document = container.ownerDocument;
		this.descriptor = descriptor;
		this.presentation = settingPresentation(descriptor);
		const { element, copy } = createSettingRow(document, { toggle: kind === 'toggle', segmented: kind === 'segmented' });
		this.domNode = element;
		this.domNode.classList.add(`ash-${this.presentation}-setting`);
		if (kind === 'select' && this.presentation === 'editor') this.domNode.classList.add('ash-editor-setting-select-row');
		this._register(toDisposable(() => this.domNode.remove()));

		copy.classList.add(`ash-${this.presentation}-setting-copy`);
		this.titleDomNode = h(document, 'span');
		this.titleDomNode.className = `ash-configuration-setting-title ash-${this.presentation}-setting-title`;
		this.descriptionDomNode = h(document, 'span');
		this.descriptionDomNode.className = `ash-configuration-setting-description ash-${this.presentation}-setting-description`;
		const configuredText = options.configurationOverrides?.overrideIdentifier
			? localize({ bundle: 'ash.settings', key: 'status.configuredLanguage' }, 'Configured for {0} in the selected target.', options.configurationOverrides.overrideIdentifier)
			: options.configurationTarget === ConfigurationTarget.WORKSPACE || options.configurationTarget === ConfigurationTarget.WORKSPACE_FOLDER
				? localize({ bundle: 'ash.settings', key: 'status.configuredTarget' }, 'Configured in the selected target.') : undefined;
		copy.append(this.titleDomNode, this.descriptionDomNode);
		this.indicators = this._register(instantiationService.createInstance(SettingsTreeIndicatorsLabel, copy, configuredText));
		this.updateCopy(descriptor);

		this.model = this._register(new SettingModel(binding));
		try {
			this.actions = this._register(instantiationService.createInstance(SettingActions, this.domNode, descriptor.title, {
				reference: {
					id: this.model.id,
					isDefault: () => this.model.isDefault(),
					reset: () => this.resetSetting(),
				},
				canReset: () => !this.hasPolicyValue,
				actionsOnContextMenuOnly: options.actionsOnContextMenuOnly,
				editInJSON: descriptor.binding || !options.onOpenSettings ? undefined : () => options.onOpenSettings!(this.descriptor.id),
				onError: (error: unknown) => this.reportStatus(settingErrorMessage(error, localize({ bundle: 'ash.settings', key: 'actions.failed' }, 'Unable to run the setting action.')), true),
				copySettingAsJSON: descriptor.binding ? undefined : () => {
					const setting = this.descriptor.configuration;
					const inspected = configuration.inspect(setting.key, options.configurationOverrides);
					const value = binding.isDefault?.() ? binding.defaultValue : getConfigValueInTarget(inspected, options.configurationTarget ?? ConfigurationTarget.USER_LOCAL);
					return `${JSON.stringify(setting.key)}: ${JSON.stringify(value, null, 2)}`;
				},
			}));
		} catch (error) {
			this.dispose();
			throw error;
		}

	}

	public update(setting: ISetting): void {
		if (setting.id !== this.descriptor.id || setting.valueType !== this.descriptor.valueType) {
			throw new TypeError(`Setting Widget '${this.descriptor.id}' cannot update from '${setting.id}'`);
		}
		if (settingPresentation(setting) !== this.presentation) {
			throw new TypeError(`Setting Widget '${setting.id}' cannot change presentation`);
		}
		this.descriptor = setting as TSetting;
		this.updateCopy(this.descriptor);
		this.actions.updateLabel(this.descriptor.title);
		this.updateControl(this.descriptor);
	}

	public focus(): void {
		if (!this.domNode.hasAttribute('tabindex')) this.domNode.tabIndex = -1;
		this.domNode.focus();
	}

	protected bindState(renderState: (state: SettingState<TValue>) => void): void {
		const render = (state: SettingState<TValue>): void => {
			// Domain bindings own their own defaults; they do not represent local user configuration.
			const isConfigured = !this.descriptor.binding && !state.isDefault;
			this.indicators.update({ isPending: state.isPending, isConfigured, hasPolicyValue: this.hasPolicyValue });
			this.domNode.classList.toggle('is-configured', isConfigured);
			this.updateIndicatorDescriptions();
			// A policy-disabled control still needs a keyboard target for its setting menu.
			if (this.options.actionsOnContextMenuOnly) this.domNode.tabIndex = this.hasPolicyValue ? 0 : -1;
			const document = this.domNode.ownerDocument;
			const activeBeforeRender = getActiveElement(document);
			if (state.isPending && !this.pendingFocus) {
				const active = getActiveElement(document);
				if (active instanceof document.defaultView!.HTMLElement && this.domNode.contains(active)) this.pendingFocus = active;
			}
			renderState(state);
			if (
				this.hasPolicyValue &&
				activeBeforeRender instanceof document.defaultView!.HTMLElement &&
				this.domNode.contains(activeBeforeRender) &&
				getActiveElement(document) === document.body
			) {
				// A policy arriving during editing disables the control. Keep keyboard
				// focus in this row, where its description and remaining actions are available.
				this.actions.focus();
			}
			if (!state.isPending && this.pendingFocus) {
				// Disabling a saving control blurs it. Restore focus only if the user has not moved elsewhere.
				if (getActiveElement(document) === document.body && this.pendingFocus.isConnected) this.pendingFocus.focus();
				this.pendingFocus = undefined;
			}
		};
		this._register(this.model.onDidChange(render));
		// SettingModel tracks value and local override presence. Policy can change
		// editability independently, including for host-specific configuration bindings.
		this._register(this.configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(this.descriptor.id, this.options.configurationOverrides)) render(this.model.state);
		}));
		render(this.model.state);
	}

	protected get hasPolicyValue(): boolean {
		return this.descriptor.configuration.policy !== undefined &&
			this.configuration.inspect(this.descriptor.id, this.options.configurationOverrides).policyValue !== undefined;
	}

	protected reportStatus(message: string, isError: boolean): void {
		if (this.isDisposed) return;
		this.options.onStatus(message, isError);
	}

	protected async updateSetting(value: TValue): Promise<void> {
		this.reportStatus('', false);
		try {
			await this.model.update(value);
		} catch (error) {
			this.reportStatus(settingErrorMessage(error, localize({ bundle: 'ash.settings', key: 'status.saveFailed' }, 'Unable to save the setting.')), true);
		}
	}

	protected abstract updateControl(descriptor: TSetting): void;

	protected async resetSetting(): Promise<void> {
		this.reportStatus('', false);
		try {
			await this.model.reset();
		} catch (error) {
			this.reportStatus(settingErrorMessage(error, localize({ bundle: 'ash.settings', key: 'status.resetFailed' }, 'Unable to reset the setting.')), true);
			throw error;
		}
	}

	private updateCopy(descriptor: TSetting): void {
		this.titleDomNode.textContent = descriptor.title;
		this.domNode.setAttribute('aria-label', descriptor.title);
		this.descriptionDomNode.hidden = descriptor.hideDescription === true;
		if (this.renderedDescription !== descriptor.description) {
			this.descriptionLinks.clear();
			this.descriptionDomNode.replaceChildren();
			const registry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
			let offset = 0;
			// Setting references use the registry's localized title and stay inside Settings.
			for (const reference of descriptor.description.matchAll(/`#([^#\s`]+)#`/g)) {
				this.descriptionDomNode.append(descriptor.description.slice(offset, reference.index));
				const key = reference[1];
				const target = registry.getConfiguration(key);
				const label = target?.setting?.title ?? key;
				if (target && this.options.onRevealSetting) {
					this.descriptionLinks.add(this.instantiationService.createInstance(Link, this.descriptionDomNode, { label, href: `#${key}` }, {
						opener: () => this.options.onRevealSetting!(key),
					}));
				} else {
					this.descriptionDomNode.append(label);
				}
				offset = reference.index + reference[0].length;
			}
			this.descriptionDomNode.append(descriptor.description.slice(offset));
			this.renderedDescription = descriptor.description;
		}
		this.indicators.updateMetadata(descriptor.tags);
		this.updateIndicatorDescriptions();
	}

	private updateIndicatorDescriptions(): void {
		const ids = [this.domNode.classList.contains('is-configured') ? this.indicators.configuredDescriptionId : undefined, this.indicators.maturityDescriptionId, this.indicators.policyDescriptionId].filter(Boolean);
		if (ids.length) this.domNode.setAttribute('aria-describedby', ids.join(' '));
		else this.domNode.removeAttribute('aria-describedby');
	}
}

class BooleanSettingWidget extends AbstractSettingWidget<IBooleanSetting, boolean> {
	private readonly toggle: Switch;

	constructor(container: HTMLElement, descriptor: IBooleanSetting, options: SettingWidgetOptions,
		@IConfigurationService configurationService: IConfigurationService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super(container, descriptor, descriptor.binding ?? configurationSettingBinding(configurationService, descriptor.configuration, options.configurationOverrides, options.configurationTarget), options, configurationService, instantiationService, 'toggle');
		this.toggle = this._register(new Switch(this.domNode, {
			...defaultToggleStyles,
			ariaLabel: descriptor.title,
		}));
		this.toggle.input.dataset.configurationKey = descriptor.configuration.key;
		this.bindState(state => {
			this.toggle.checked = state.value;
			this.toggle.busy = state.isPending;
			this.toggle.enabled = !this.hasPolicyValue;
		});
		this._register(this.toggle.onDidChange(checked => void this.updateSetting(checked)));
	}

	public override focus(): void {
		this.toggle.focus();
	}

	protected updateControl(descriptor: IBooleanSetting): void {
		this.toggle.setAriaLabel(descriptor.title);
	}
}

class NumberSettingWidget extends AbstractSettingWidget<INumberSetting, number> {
	private readonly input: HTMLInputElement;
	private readonly percentage: HTMLOutputElement | undefined;
	private readonly percentageContainer: HTMLElement | undefined;
	private readonly previewColumn: HTMLElement | undefined;
	private readonly inputBox: InputBox | undefined;
	private readonly fontSize: SettingValueBinding<number> | undefined;
	private readonly enabledBy: SettingValueBinding<boolean> | undefined;
	private readonly isCompactPercentage: boolean;
	private renderedValue = '';

	constructor(container: HTMLElement, descriptor: INumberSetting, options: SettingWidgetOptions,
		@IConfigurationService configurationService: IConfigurationService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super(container, descriptor, descriptor.binding ?? configurationSettingBinding(configurationService, descriptor.configuration, options.configurationOverrides, options.configurationTarget), options, configurationService, instantiationService);
		this.fontSize = descriptor.id === CodeEditorConfiguration.lineHeight
			? configurationSettingBinding(configurationService, Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).getConfiguration(CodeEditorConfiguration.fontSize) as IRegisteredConfiguration<number>, options.configurationOverrides, options.configurationTarget)
			: undefined;
		this.enabledBy = descriptor.id === WorkbenchConfiguration.modernUIFrostedGlassOpacity
			? configurationSettingBinding(configurationService, Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).getConfiguration(WorkbenchConfiguration.modernUIFrostedGlass) as IRegisteredConfiguration<boolean>, options.configurationOverrides, options.configurationTarget)
			: undefined;
		this.isCompactPercentage = descriptor.control === 'percentage';
		if (descriptor.control === 'percentage' || descriptor.control === 'percentageSlider') {
			this.inputBox = undefined;
			const document = this.domNode.ownerDocument;
			this.input = h(document, 'input', { attributes: { type: 'range', step: this.isCompactPercentage ? '1' : 'any' } });
			this.percentage = h(document, 'output', { attributes: { 'aria-hidden': 'true' } });
			const controls = h(document, 'div', { className: 'ash-setting-percentage-controls' }, this.input, this.percentage);
			this.previewColumn = descriptor.control === 'percentageSlider'
				? h(document, 'div', { className: 'ash-setting-percentage-column' }, h(document, 'span'), h(document, 'span'))
				: undefined;
			this.percentageContainer = this.previewColumn
				? h(document, 'div', { className: 'ash-setting-percentage' }, controls, h(document, 'div', { className: 'ash-setting-percentage-preview', attributes: { 'aria-hidden': 'true' } }, this.previewColumn))
				: h(document, 'div', { className: 'ash-setting-percentage ash-setting-percentage-compact' }, controls);
			this.domNode.append(this.percentageContainer);
			this._register(addDisposableListener(this.input, 'input', () => this.renderPercentage()));
		} else if (this.presentation === 'editor') {
			this.inputBox = this._register(new InputBox(this.domNode, {
				inputBoxStyles: defaultInputBoxStyles,
				type: 'number',
				ariaLabel: descriptor.title,
				presentation: 'compact',
			}));
			this.inputBox.element.classList.add('ash-editor-setting-number');
			this.input = this.inputBox.inputElement;
			this.inputBox.step = '1';
		} else {
			this.inputBox = undefined;
			this.input = h(this.domNode.ownerDocument, 'input');
			this.input.className = 'ash-general-setting-control';
			this.input.type = 'number';
			this.input.step = 'any';
			this.domNode.append(this.input);
		}
		this.input.dataset.configurationKey = descriptor.configuration.key;
		this.updateControl(descriptor);
		this.bindState(state => {
			this.renderValue(state.value);
			this.syncDisabled(state);
		});
		if (this.fontSize?.onDidChange) this._register(this.fontSize.onDidChange(() => {
			// A font-size save may finish while the user is already editing line height.
			if (this.input.value === this.renderedValue) this.renderValue(this.model.state.value);
		}));
		if (this.enabledBy?.onDidChange) this._register(this.enabledBy.onDidChange(() => this.syncDisabled(this.model.state)));
		this._register(addDisposableListener(this.input, 'change', () => this.acceptValue()));
	}

	private syncDisabled(state: SettingState<number>): void {
		const dependencyDisabled = this.enabledBy?.getValue() === false;
		const disabled = state.isPending || this.hasPolicyValue || dependencyDisabled;
		if (this.inputBox) this.inputBox.enabled = !disabled;
		else this.input.disabled = disabled;
		this.percentageContainer?.classList.toggle('is-disabled', disabled);
	}

	protected updateControl(descriptor: INumberSetting): void {
		this.input.min = String(this.fontSize ? MINIMUM_LINE_HEIGHT : descriptor.minimum);
		this.input.max = String(descriptor.maximum);
		this.input.setAttribute('aria-label', descriptor.title);
	}

	private renderValue(value: number): void {
		// Resolve automatic and legacy multiplier values without persisting the projection.
		this.renderedValue = String(this.fontSize
			? createBareFontInfoFromRawSettings({ fontSize: this.fontSize.getValue(), lineHeight: value }, 1, true).lineHeight
			: value);
		this.input.value = this.renderedValue;
		this.renderPercentage();
	}

	private renderPercentage(): void {
		if (!this.percentage) return;
		const raw = this.input.valueAsNumber;
		const min = Number(this.input.min);
		const max = Number(this.input.max);
		const percentage = `${this.isCompactPercentage ? Math.round(raw) : Math.round(raw * 100) / 100}%`;
		this.percentage.value = percentage;
		this.input.setAttribute('aria-valuetext', percentage);
		const progress = Number.isFinite(raw) && Number.isFinite(min) && Number.isFinite(max) && max > min
			? Math.min(100, Math.max(0, ((raw - min) / (max - min)) * 100))
			: 0;
		this.input.style.setProperty('--ash-slider-percent', `${progress}%`);
		if (this.previewColumn) this.previewColumn.style.inlineSize = percentage;
	}

	private acceptValue(): void {
		const value = this.input.valueAsNumber;
		const minimum = Number(this.input.min);
		if (!Number.isFinite(value) || value < minimum || value > this.descriptor.maximum) {
			this.model.refresh();
			this.renderValue(this.model.state.value);
			this.reportStatus(localize({ bundle: 'ash.settings', key: 'status.numberRange' }, '{0} must be between {1} and {2}.', this.descriptor.title, minimum, this.descriptor.maximum), true);
			return;
		}
		void this.updateSetting(value);
	}
}

class NumberWithOptionsSettingWidget extends AbstractSettingWidget<INumberWithOptionsSetting, number | string | null> {
	private readonly inputBox: InputBox;
	private readonly select: SelectBox | undefined;

	constructor(container: HTMLElement, descriptor: INumberWithOptionsSetting, options: SettingWidgetOptions,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextViewService contextViewProvider: IContextViewService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super(container, descriptor, descriptor.binding ?? configurationSettingBinding(configurationService, descriptor.configuration, options.configurationOverrides, options.configurationTarget), options, configurationService, instantiationService);
		const controls = h(this.domNode.ownerDocument, 'div');
		controls.className = 'ash-setting-number-controls';
		this.domNode.append(controls);
		this.inputBox = this._register(new InputBox(controls, {
			inputBoxStyles: defaultInputBoxStyles, type: 'number', ariaLabel: descriptor.title, presentation: 'compact',
		}));
		this.inputBox.element.classList.add('ash-editor-setting-number');
		this.inputBox.inputElement.dataset.configurationKey = descriptor.id;
		if (descriptor.options.some(option => typeof option.value === 'string')) {
			this.select = this._register(new SelectBox(controls, {
				options: [], presentation: 'field', compactIndicator: options.compactSelectIndicator, contextViewProvider,
			}, defaultSelectBoxStyles));
			this._register(this.select.onDidSelect(({ value }) => {
				if (value === 'custom') {
					this.inputBox.focus();
				} else {
					const option = this.descriptor.options[Number(value)];
					if (option) void this.updateSetting(option.value);
				}
			}));
		}
		this.updateControl(descriptor);
		this.bindState(state => this.renderState(state));
		this._register(addDisposableListener(this.inputBox.inputElement, 'change', () => this.acceptValue()));
	}

	protected updateControl(descriptor: INumberWithOptionsSetting): void {
		const input = this.inputBox.inputElement;
		input.min = String(descriptor.minimum);
		input.max = String(descriptor.maximum);
		input.step = descriptor.integer ? '1' : 'any';
		input.setAttribute('aria-label', descriptor.title);
		input.setAttribute('aria-description', [
			...(descriptor.options.some(option => option.value === null) ? [localize({ bundle: 'ash.settings', key: 'number.automaticHelp' }, 'Enter a number, or clear the field to use Automatic.')] : []),
			...(this.select ? [localize({ bundle: 'ash.settings', key: 'number.modeHelp' }, 'Enter a number directly, or use the value mode list for other choices.')] : []),
		].join(' '));
		this.select?.setAriaLabel(localize({ bundle: 'ash.settings', key: 'number.mode' }, '{0}: Value mode', descriptor.title));
		this.select?.setOptions([
			{ value: 'custom', label: localize({ bundle: 'ash.settings', key: 'number.custom' }, 'Custom number') },
			...descriptor.options.map((option, index) => ({ value: String(index), label: option.label })),
		]);
		this.renderState(this.model.state);
	}

	private renderState(state: SettingState<number | string | null>): void {
		const index = this.descriptor.options.findIndex(option => option.value === state.value);
		this.inputBox.value = typeof state.value === 'number' ? String(state.value) : '';
		this.inputBox.inputElement.placeholder = index >= 0 ? this.descriptor.options[index].label : '';
		this.inputBox.enabled = !state.isPending && !this.hasPolicyValue;
		if (this.select) {
			this.select.value = index < 0 ? 'custom' : String(index);
			this.select.enabled = !state.isPending && !this.hasPolicyValue;
		}
	}

	private acceptValue(): void {
		const input = this.inputBox.inputElement;
		// Empty input means automatic only when the server explicitly accepts null.
		if (!input.value && !input.validity.badInput && this.descriptor.options.some(option => option.value === null)) {
			void this.updateSetting(null);
			return;
		}
		const value = input.valueAsNumber;
		if (!Number.isFinite(value) || value < this.descriptor.minimum || value > this.descriptor.maximum || this.descriptor.integer && !Number.isInteger(value)) {
			this.renderState(this.model.state);
			this.reportStatus(this.descriptor.integer
				? localize({ bundle: 'ash.settings', key: 'status.integerRange' }, '{0} must be a whole number between {1} and {2}.', this.descriptor.title, this.descriptor.minimum, this.descriptor.maximum)
				: localize({ bundle: 'ash.settings', key: 'status.numberRange' }, '{0} must be between {1} and {2}.', this.descriptor.title, this.descriptor.minimum, this.descriptor.maximum), true);
			return;
		}
		void this.updateSetting(value);
	}
}

class SelectSettingWidget extends AbstractSettingWidget<ISelectSetting, string | boolean> {
	private readonly select: SelectBox;

	constructor(container: HTMLElement, descriptor: ISelectSetting, options: SettingWidgetOptions,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextViewService contextViewProvider: IContextViewService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super(container, descriptor, descriptor.binding ?? configurationSettingBinding(configurationService, descriptor.configuration, options.configurationOverrides, options.configurationTarget), options, configurationService, instantiationService, 'select');
		this.select = this._register(new SelectBox(this.domNode, {
			options: descriptor.options.map(option => ({ value: String(option.value), label: option.label })),
			ariaLabel: descriptor.title,
			presentation: 'field',
			compactIndicator: options.compactSelectIndicator,
			contextViewProvider: contextViewProvider,
		}, defaultSelectBoxStyles));
		this.select.element.classList.add(this.presentation === 'general' ? 'ash-general-setting-control' : 'ash-editor-setting-select');
		this.select.element.dataset.configurationKey = descriptor.id;
		this.bindState(state => this.renderState(state));
		this._register(this.select.onDidSelect(({ value }) => void this.handleSelection(value)));
	}

	public override focus(): void {
		this.select.focus();
	}

	protected updateControl(descriptor: ISelectSetting): void {
		this.select.setAriaLabel(descriptor.title);
		const options = descriptor.options.map(option => ({ value: String(option.value), label: option.label }));
		if (sameSelectOptions(this.select.options, options)) return;
		this.select.setOptions(options);
		this.model.refresh();
		this.renderState(this.model.state);
	}

	private async handleSelection(value: string): Promise<void> {
		const option = this.descriptor.options.find(candidate => String(candidate.value) === value);
		if (!option) return;
		const hadFocus = isAncestorOfActiveElement(this.select.element);
		await this.updateSetting(option.value);
		// Saving disables the trigger. Restore its focus only if the user has not moved to another control.
		const document = this.domNode.ownerDocument;
		if (hadFocus && this.domNode.isConnected && getActiveElement(document) === document.body) this.select.focus();
	}

	private renderState(state: SettingState<string | boolean>): void {
		// A stored theme or extension-provided choice can outlive its catalog entry.
		// Keep the value visible without changing configuration or inventing a replacement.
		const options = this.descriptor.options.map(option => ({ value: String(option.value), label: option.label }));
		const value = String(state.value);
		if (!options.some(option => option.value === value)) {
			options.push({ value, label: localize({ bundle: 'ash.settings', key: 'option.unavailable' }, 'Unavailable ({0})', value) });
		}
		if (!sameSelectOptions(this.select.options, options)) this.select.setOptions(options);
		this.select.value = String(state.value);
		this.select.enabled = !state.isPending && !this.hasPolicyValue;
	}
}

class SegmentedSettingWidget extends AbstractSettingWidget<ISelectSetting, string | boolean> {
	private readonly control: SegmentedControl<string>;

	constructor(container: HTMLElement, descriptor: ISelectSetting, options: SettingWidgetOptions,
		@IConfigurationService configurationService: IConfigurationService,
		@IHoverService hoverService: IHoverService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super(container, descriptor, descriptor.binding ?? configurationSettingBinding(configurationService, descriptor.configuration, options.configurationOverrides, options.configurationTarget), options, configurationService, instantiationService, 'segmented');
		const initial = String(this.model.state.value);
		const icons = descriptor.control === 'segmentedIcons';
		const items = descriptor.options.map(option => ({ id: String(option.value), label: option.label, icon: option.icon }));
		this.control = this._register(new SegmentedControl<string>(this.domNode, {
			ariaLabel: descriptor.title,
			items,
			selectedId: items.some(item => item.id === initial) ? initial : undefined,
			presentation: icons ? 'icon' : 'label',
			sizing: icons ? 'equal' : 'content',
			hoverDelegate: hoverService,
			onActivate: value => void this.handleSelection(value),
		}));
		this.control.domNode.dataset.configurationKey = descriptor.id;
		this.bindState(state => this.renderState(state));
	}

	public override focus(): void {
		this.control.focus();
	}

	protected updateControl(descriptor: ISelectSetting): void {
		this.control.setLabels(descriptor.title, descriptor.options.map(option => ({ id: String(option.value), label: option.label })));
	}

	private async handleSelection(value: string): Promise<void> {
		const option = this.descriptor.options.find(candidate => String(candidate.value) === value);
		if (!option || this.model.state.isPending || Object.is(option.value, this.model.state.value)) return;
		await this.updateSetting(option.value);
	}

	private renderState(state: SettingState<string | boolean>): void {
		const value = String(state.value);
		const known = this.descriptor.options.some(option => String(option.value) === value);
		this.control.setSelection(known ? value : undefined);
		this.control.setBusy(state.isPending);
		this.control.setEnabled(!this.hasPolicyValue);
	}
}

class TextSettingWidget extends AbstractSettingWidget<ITextSetting, string> {
	private readonly input: HTMLInputElement;
	private readonly fontMode: SelectBox | undefined;

	constructor(container: HTMLElement, descriptor: ITextSetting, options: SettingWidgetOptions,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextViewService contextViewProvider: IContextViewService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super(container, descriptor, descriptor.binding ?? configurationSettingBinding(configurationService, descriptor.configuration, options.configurationOverrides, options.configurationTarget), options, configurationService, instantiationService);
		this.input = h(this.domNode.ownerDocument, 'input');
		this.input.className = `ash-${this.presentation}-setting-text`;
		this.input.type = 'text';
		this.input.dataset.configurationKey = descriptor.configuration.key;
		if (descriptor.configuration.schema?.format === 'font-family') {
			const controls = h(this.domNode.ownerDocument, 'div');
			controls.className = 'ash-setting-font-controls';
			this.domNode.append(controls);
			this.fontMode = this._register(new SelectBox(controls, {
				options: [], presentation: 'field', compactIndicator: options.compactSelectIndicator, contextViewProvider,
			}, defaultSelectBoxStyles));
			controls.append(this.input);
			this._register(this.fontMode.onDidSelect(({ value }) => {
				if (value === 'custom') {
					this.input.hidden = false;
					this.input.focus();
					this.input.select();
				} else {
					void this.updateSetting(value === 'default' ? this.model.state.defaultValue : value);
				}
			}));
		} else {
			this.domNode.append(this.input);
		}
		this.updateControl(descriptor);
		this.bindState(state => this.renderState(state));
		this._register(addDisposableListener(this.input, 'change', () => void this.updateSetting(this.input.value)));
	}

	protected updateControl(descriptor: ITextSetting): void {
		this.input.placeholder = descriptor.placeholder;
		this.input.setAttribute('aria-label', descriptor.title);
		if (this.fontMode) {
			this.fontMode.setAriaLabel(localize({ bundle: 'ash.settings', key: 'font.source' }, '{0}: Font source', descriptor.title));
			this.renderState(this.model.state);
		}
	}

	private renderState(state: SettingState<string>): void {
		this.input.value = state.value;
		this.input.disabled = state.isPending || this.hasPolicyValue;
		if (!this.fontMode) return;
		const isDefaultFont = state.value === state.defaultValue || !state.value.trim();
		// This is a projection of the CSS family list; the configuration keeps its original value.
		const firstFamily = state.defaultValue === 'default' ? undefined : state.defaultValue.match(/^(?:"([^"]+)"|'([^']+)'|([^,]+))/u);
		let family = (firstFamily?.[1] ?? firstFamily?.[2] ?? firstFamily?.[3] ?? '').trim();
		if (family === 'system-ui') family = isWindows ? 'Segoe UI' : localize({ bundle: 'ash.settings', key: 'font.systemUI' }, 'System UI');
		if (family === 'ui-monospace') family = localize({ bundle: 'ash.settings', key: 'font.monospace' }, 'Monospace');
		const bundledFonts = (this.descriptor.configuration.schema?.examples ?? [])
			.filter((example): example is string => typeof example === 'string');
		const mode = isDefaultFont ? 'default' : bundledFonts.includes(state.value) ? state.value : 'custom';
		const choices = [
			{ value: 'default', label: family ? localize({ bundle: 'ash.settings', key: 'font.system' }, 'System ({0})', family) : this.descriptor.placeholder },
			...bundledFonts.map(font => ({ value: font, label: font })),
			{ value: 'custom', label: localize({ bundle: 'ash.settings', key: 'font.custom' }, 'Custom') },
		];
		if (!sameSelectOptions(this.fontMode.options, choices)) this.fontMode.setOptions(choices);
		this.fontMode.value = mode;
		this.fontMode.enabled = !state.isPending && !this.hasPolicyValue;
		this.input.hidden = mode !== 'custom';
	}
}

let objectKeySuggestionsId = 0;

/** Suggestions stay in the input's focus path; ContextView owns popup placement and dismissal. */
class StringMapSuggestions extends Disposable {
	private readonly list: HTMLDivElement;
	private candidates: readonly [string, JsonSchema][] = [];
	private activeIndex = -1;
	private visible = false;

	constructor(
		private readonly input: HTMLInputElement,
		private readonly contextView: IContextViewProvider,
		private readonly getProperties: () => Readonly<Record<string, JsonSchema>>,
		private readonly accept: (key: string) => void,
	) {
		super();
		this.list = h(input.ownerDocument, 'div');
		this.list.id = `ash-settings-key-suggestions-${objectKeySuggestionsId++}`;
		this.list.className = 'ash-settings-key-suggestions';
		this.list.setAttribute('role', 'listbox');
		input.setAttribute('role', 'combobox');
		input.setAttribute('aria-autocomplete', 'list');
		input.setAttribute('aria-haspopup', 'listbox');
		input.setAttribute('aria-controls', this.list.id);
		input.setAttribute('aria-expanded', 'false');
		input.autocomplete = 'off';
		input.spellcheck = false;
		this._register(addDisposableListener(input, 'focus', () => this.show()));
		this._register(addDisposableListener(input, 'input', () => this.show()));
		this._register(addDisposableListener(input, 'blur', () => this.hide()));
		this._register(addDisposableListener(input, 'keydown', event => {
			if (event.isComposing) { return; }
			if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
				if (!this.visible) { this.show(); }
				if (!this.visible) { return; }
				stopEvent(event);
				let next = this.activeIndex + (event.key === 'ArrowDown' ? 1 : -1);
				if (this.activeIndex < 0) {
					next = event.key === 'ArrowDown' ? 0 : this.candidates.length - 1;
				}
				this.setActiveIndex((next + this.candidates.length) % this.candidates.length);
			} else if (event.key === 'Enter' && this.visible && this.activeIndex >= 0) {
				stopEvent(event);
				this.commit(this.activeIndex);
			} else if (event.key === 'Escape' && this.visible) {
				stopEvent(event);
				this.hide();
			}
		}));
		this._register(addDisposableListener(this.list, 'pointerdown', event => event.preventDefault()));
		this._register(addDisposableListener(this.list, 'click', event => {
			const option = (event.target as HTMLElement).closest<HTMLElement>('[role="option"]');
			if (option) { this.commit(Number(option.dataset.index)); }
		}));
		this._register(addDisposableListener(this.list, 'pointermove', event => {
			const option = (event.target as HTMLElement).closest<HTMLElement>('[role="option"]');
			if (option) { this.setActiveIndex(Number(option.dataset.index)); }
		}));
		this._register(toDisposable(() => {
			this.hide();
			this.list.remove();
		}));
	}

	private show(): void {
		const inputWidth = this.input.getBoundingClientRect().width;
		const query = this.input.value.trim().toLocaleLowerCase();
		this.candidates = Object.entries(this.getProperties())
			.filter(([key, schema]) => !schema.doNotSuggest && [key, schema.description ?? ''].some(text => text.toLocaleLowerCase().includes(query)))
			.sort(([left], [right]) => left.localeCompare(right));
		if (!this.candidates.length) {
			this.hide();
			return;
		}
		this.list.replaceChildren(...this.candidates.map(([key, schema], index) => {
			const option = h(this.input.ownerDocument, 'div');
			option.id = `${this.list.id}-${index}`;
			option.className = 'ash-settings-key-option';
			option.dataset.index = String(index);
			option.setAttribute('role', 'option');
			option.setAttribute('aria-selected', 'false');
			const name = h(this.input.ownerDocument, 'span');
			name.className = 'ash-settings-key-name';
			name.textContent = key;
			const description = h(this.input.ownerDocument, 'span');
			description.className = 'ash-settings-key-description';
			description.textContent = schema.description ?? '';
			option.append(name, description);
			return option;
		}));
		this.activeIndex = -1;
		this.input.removeAttribute('aria-activedescendant');
		this.list.setAttribute('aria-label', this.input.getAttribute('aria-label')!);
		this.list.style.minWidth = `${inputWidth}px`;
		if (this.visible) {
			this.contextView.layout();
			return;
		}
		this.visible = this.contextView.show({
			anchor: this.input,
			anchorAlignment: AnchorAlignment.Left,
			content: this.list,
			onHide: () => {
				this.visible = false;
				this.input.setAttribute('aria-expanded', 'false');
				this.input.removeAttribute('aria-activedescendant');
			},
		});
		this.input.setAttribute('aria-expanded', String(this.visible));
	}

	private setActiveIndex(index: number): void {
		this.activeIndex = index;
		for (const [candidate, option] of [...this.list.children].entries()) {
			option.classList.toggle('focused', candidate === index);
			option.setAttribute('aria-selected', String(candidate === index));
		}
		const active = this.list.children[index];
		this.input.setAttribute('aria-activedescendant', active.id);
		active.scrollIntoView({ block: 'nearest' });
	}

	private commit(index: number): void {
		const [key] = this.candidates[index];
		this.hide();
		this.accept(key);
	}

	private hide(): void {
		if (this.visible) { this.contextView.hide(); }
	}
}

/** Edits path rules as a list; configuration remains the owner of defaults and overrides. */
class ExcludeSettingWidget extends AbstractSettingWidget<IStringMapSetting, Record<string, unknown>> {
	private readonly rows: HTMLDivElement;
	private readonly addButton: Button;
	private readonly rowDisposables = this._register(new DisposableStore());
	private renderedValue: Record<string, unknown> | undefined;
	private readonly conditional: boolean;

	constructor(container: HTMLElement, descriptor: IStringMapSetting, options: SettingWidgetOptions,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IHoverService private readonly hoverService: IHoverService,
	) {
		const binding = configurationSettingBinding(configurationService, descriptor.configuration, options.configurationOverrides, options.configurationTarget);
		super(container, descriptor, {
			...binding,
			updateValue: value => Object.keys(value).length ? binding.updateValue(value) : binding.resetValue(),
		}, options, configurationService, instantiationService);
		this.conditional = ['files.exclude', 'search.exclude', 'explorer.autoRevealExclude'].includes(descriptor.id);
		this.domNode.classList.add('ash-pattern-setting');
		this.domNode.dataset.configurationKey = descriptor.id;
		this.rows = h(container.ownerDocument, 'div');
		this.rows.className = 'ash-pattern-list';
		this.rows.setAttribute('role', 'list');
		this.rows.setAttribute('aria-label', descriptor.title);
		const actions = h(container.ownerDocument, 'div');
		actions.className = 'ash-pattern-actions';
		this.addButton = this._register(new Button(actions, {
			...defaultButtonStyles,
			label: descriptor.addLabel,
			size: 'small',
			onClick: () => this.editRule(),
		}));
		this.domNode.append(this.rows, actions);
		this.bindState(state => {
			if (!state.isPending && !sameStringMap(this.renderedValue, state.value)) this.renderRows();
			this.addButton.enabled = !state.isPending;
			for (const control of this.rows.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button')) control.disabled = state.isPending;
		});
	}

	protected updateControl(descriptor: IStringMapSetting): void {
		this.addButton.label = descriptor.addLabel;
		this.rows.setAttribute('aria-label', descriptor.title);
		this.renderRows();
	}

	private renderRows(): void {
		this.rowDisposables.clear();
		this.rows.replaceChildren();
		this.renderedValue = this.model.state.value;
		for (const [pattern, rule] of Object.entries(this.model.state.value)) {
			if (!rule) continue;
			const row = h(this.domNode.ownerDocument, 'div');
			row.className = 'ash-pattern-row';
			row.dataset.pattern = pattern;
			row.tabIndex = 0;
			row.setAttribute('role', 'listitem');
			const text = h(row.ownerDocument, 'span');
			text.className = 'ash-pattern-text';
			text.textContent = pattern;
			row.append(text);
			const sibling = typeof rule === 'object' && rule !== null && 'when' in rule ? String(rule.when) : undefined;
			if (sibling !== undefined) {
				const condition = h(row.ownerDocument, 'span');
				condition.className = 'ash-pattern-condition';
				condition.textContent = localize({ bundle: 'ash.settings', key: 'patterns.when' }, 'When: {0}', sibling);
				row.append(condition);
			}
			const label = sibling === undefined ? pattern : localize({ bundle: 'ash.settings', key: 'patterns.conditionLabel' }, '{0}, when a sibling matches {1}', pattern, sibling);
			row.setAttribute('aria-label', label);
			row.setAttribute('aria-description', localize({ bundle: 'ash.settings', key: 'patterns.rowHelp' }, 'Press Enter to edit. Press Delete to remove this rule. Use arrow keys to move between rules.'));
			this.rowDisposables.add(this.hoverService.setupDelayedHover(row, { content: label }));
			const actions = h(row.ownerDocument, 'span');
			actions.className = 'ash-pattern-row-actions';
			row.append(actions);
			this.rowDisposables.add(new ActionBar(actions, {
				actionViewItemOptions: { buttonStyles: defaultButtonStyles },
				ariaLabel: label,
				actionViewItemProvider: action => new LabelActionViewItem(action, { label: '', ariaLabel: action.label }),
				actions: [
					{
						id: 'workbench.action.editListItem',
						label: localize({ bundle: 'ash.settings', key: 'patterns.editLabel' }, 'Edit rule {0}', pattern),
						tooltip: localize({ bundle: 'ash.settings', key: 'patterns.edit' }, 'Edit'),
						icon: Lxicon.edit,
						enabled: true,
						run: () => this.editRule(pattern),
					},
					{
						id: 'workbench.action.removeListItem',
						label: localize({ bundle: 'ash.settings', key: 'patterns.removeLabel' }, 'Remove rule {0}', pattern),
						tooltip: this.descriptor.removeLabel,
						icon: Lxicon.close,
						enabled: true,
						run: () => this.saveRule(pattern),
					},
				],
			}));
			this.rowDisposables.add(addDisposableListener(row, 'keydown', event => {
				if (event.target !== row || this.model.state.isPending) return;
				if (event.key === 'Enter') { stopEvent(event); this.editRule(pattern); }
				else if (event.key === 'Delete') { stopEvent(event); void this.saveRule(pattern); }
				else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
					stopEvent(event);
					const next = (event.key === 'ArrowUp' ? row.previousElementSibling : row.nextElementSibling) as HTMLElement | null;
					next?.focus();
				}
			}));
			this.rows.append(row);
		}
	}

	private editRule(original?: string): void {
		if (this.model.state.isPending) return;
		this.renderRows();
		const document = this.domNode.ownerDocument;
		const editor = h(document, 'div');
		editor.className = 'ash-pattern-editor';
		editor.setAttribute('role', 'listitem');
		const pattern = h(document, 'input');
		pattern.type = 'text';
		pattern.value = original ?? '';
		pattern.placeholder = this.descriptor.keyLabel;
		pattern.setAttribute('aria-label', this.descriptor.keyLabel);
		editor.append(pattern);
		const sibling = h(document, 'input');
		if (this.conditional) {
			const rule = original === undefined ? undefined : this.model.state.value[original];
			sibling.type = 'text';
			sibling.value = typeof rule === 'object' && rule !== null && 'when' in rule ? String(rule.when) : '';
			sibling.placeholder = localize({ bundle: 'ash.settings', key: 'patterns.sibling' }, 'When a sibling matches (optional)');
			sibling.setAttribute('aria-label', sibling.placeholder);
			editor.append(sibling);
		}
		const help = h(document, 'span');
		help.className = 'ash-pattern-help';
		help.textContent = localize({ bundle: 'ash.settings', key: 'patterns.editHelp' }, 'Use * or ** to match paths. Enter saves; Escape cancels.');
		pattern.setAttribute('aria-description', help.textContent);
		if (this.conditional) sibling.setAttribute('aria-description', localize({ bundle: 'ash.settings', key: 'patterns.siblingHelp' }, 'Apply this rule only when a matching file exists in the same folder. Use $(basename) for the matched file name without its extension.'));
		editor.append(help);
		const save = (): void => {
			const key = pattern.value.trim();
			const duplicate = key !== original && Object.hasOwn(this.model.state.value, key) && !!this.model.state.value[key];
			pattern.setAttribute('aria-invalid', String(!key || duplicate));
			if (!key || duplicate) {
				this.reportStatus(duplicate ? this.descriptor.duplicateMessage : localize({ bundle: 'ash.settings', key: 'patterns.required' }, 'Enter a path pattern.'), true);
				pattern.focus();
				return;
			}
			void this.saveRule(original, key, this.conditional ? sibling.value.trim() : '');
		};
		const cancel = (): void => {
			this.reportStatus('', false);
			this.renderRows();
			this.focusRule(original);
		};
		const actions = h(document, 'div');
		actions.className = 'ash-pattern-actions';
		this.rowDisposables.add(new Button(actions, {
			...defaultButtonStyles,
			label: localize({ bundle: 'ash.settings', key: 'patterns.save' }, 'Save'),
			size: 'small',
			onClick: save,
		}));
		this.rowDisposables.add(new Button(actions, {
			...defaultButtonStyles,
			label: localize({ bundle: 'ash.settings', key: 'patterns.cancel' }, 'Cancel'),
			size: 'small',
			onClick: cancel,
		}));
		editor.append(actions);
		this.rowDisposables.add(addDisposableListener(editor, 'keydown', event => {
			if (event.key === 'Escape') { stopEvent(event); cancel(); }
			else if (event.key === 'Enter' && event.target instanceof document.defaultView!.HTMLInputElement && !event.isComposing) { stopEvent(event); save(); }
		}));
		const existing = [...this.rows.children].find(row => (row as HTMLElement).dataset.pattern === original);
		if (existing) existing.replaceWith(editor);
		else this.rows.append(editor);
		pattern.focus();
	}

	private async saveRule(original: string | undefined, pattern?: string, sibling = ''): Promise<void> {
		if (this.model.state.isPending) return;
		const inspected = this.configurationService.inspect<Record<string, unknown>>(this.descriptor.id);
		const overrides: Record<string, unknown> = Object.assign(Object.create(null), inspected.userLocalValue);
		// Removing an inherited default requires a false override; deleting its key would reveal it again.
		if (original !== undefined) {
			if (inspected.defaultValue && Object.hasOwn(inspected.defaultValue, original) && inspected.defaultValue[original]) overrides[original] = false;
			else delete overrides[original];
		}
		if (pattern !== undefined) {
			const rule = sibling ? { when: sibling } : true;
			if (inspected.defaultValue && Object.hasOwn(inspected.defaultValue, pattern) && JSON.stringify(inspected.defaultValue[pattern]) === JSON.stringify(rule)) delete overrides[pattern];
			else overrides[pattern] = rule;
		}
		try {
			this.descriptor.configuration.parse(overrides);
			this.reportStatus('', false);
			await this.model.update(overrides);
			if (this.isDisposed) return;
			const restoreFocus = this.domNode.contains(this.domNode.ownerDocument.activeElement) || this.domNode.ownerDocument.activeElement === this.domNode.ownerDocument.body;
			this.renderRows();
			if (restoreFocus) this.focusRule(pattern);
		} catch (error) {
			if (!this.isDisposed) this.reportStatus(settingErrorMessage(error, localize({ bundle: 'ash.settings', key: 'status.saveFailed' }, 'Unable to save the setting.')), true);
		}
	}

	private focusRule(pattern?: string): void {
		const row = [...this.rows.children].find(row => (row as HTMLElement).dataset.pattern === pattern) as HTMLElement | undefined;
		(row ?? this.addButton.element).focus();
	}
}

class ThemeColorSettingWidget extends AbstractSettingWidget<IStringMapSetting, Record<string, unknown>> {
	private readonly picker: ColorPicker;

	constructor(container: HTMLElement, descriptor: IStringMapSetting, colorId: string, options: SettingWidgetOptions,
		@IConfigurationService configuration: IConfigurationService,
		@IContextViewService context: IContextViewService,
		@IInstantiationService instantiation: IInstantiationService,
		@IThemeService themes: IThemeService,
		@IContextMenuService menus: IContextMenuService,
	) {
		const map = configurationSettingBinding(configuration, descriptor.configuration, options.configurationOverrides, options.configurationTarget);
		super(container, descriptor, {
			...map,
			isDefault: () => map.getValue()[colorId] === undefined,
			resetValue: () => {
				const colors = { ...map.getValue() };
				delete colors[colorId];
				return Object.keys(colors).length ? map.updateValue(colors) : map.resetValue();
			},
		}, options, configuration, instantiation);
		const reset = this._register(new Action('settings.resetSetting', localize({ bundle: 'ash.settings', key: 'actions.reset' }, 'Reset Setting'), '', false, () => this.resetSetting()));
		reset.icon = Lxicon.discard;
		reset.tooltip = reset.label;
		this.picker = this._register(new ColorPicker(container.ownerDocument, 'input', {
			color: descriptor.title,
			value: localize('themeEditor.hexColor', 'Hex color for {0}', descriptor.title),
			popup: {
				show: (anchor, content, onHide) => context.show({
					anchor, content, presentation: 'dialog', focusRestore: ContextViewFocusRestore.Previous,
					onHide: reason => onHide(reason === ContextViewHideReason.OutsidePointer),
				}),
				hide: () => context.hide(),
				renderActions: (heading, close) => {
					const toolbar = new WorkbenchToolBar(heading, menus, { ariaLabel: descriptor.title });
					const label = localize('colorPicker.close', 'Close');
					toolbar.setActions([reset, {
						id: 'colorPicker.close', label, tooltip: label, icon: Lxicon.close, enabled: true, run: close,
					}]);
					return toolbar;
				},
				configure: panel => {
					panel.setAttribute('aria-label', descriptor.title);
					return Disposable.None;
				},
			},
		}));
		this.domNode.append(this.picker.domNode);
		this.updateControl(descriptor);
		const selectedColor = (colors: Record<string, unknown>) => {
			const value = colors[colorId];
			const color = typeof value === 'string' ? Color.Format.CSS.parseHex(value) : undefined;
			return color ?? themes.getColorTheme().getColor(colorId)!;
		};
		this._register(this.picker.onDidCommitColor(color => {
			// Closing an unchanged picker must not pin the current theme's default.
			const colors = map.getValue();
			if (color.equals(selectedColor(colors))) return;
			void this.updateSetting({ ...colors, [colorId]: Color.Format.CSS.formatHexA(color, true) });
		}));
		const render = (state: SettingState<Record<string, unknown>>) => {
			this.picker.setColor(selectedColor(state.value), colorId);
			reset.enabled = !state.isDefault && !state.isPending && !this.hasPolicyValue;
			this.picker.enabled = !this.hasPolicyValue;
		};
		this.bindState(render);
		this._register(themes.onDidColorThemeChange(() => render(this.model.state)));
	}

	protected updateControl(descriptor: IStringMapSetting): void {
		this.picker.domNode.dataset.configurationKey = descriptor.id;
	}

	override focus(): void { this.picker.focus(); }
}

class StringMapSettingWidget extends AbstractSettingWidget<IStringMapSetting, Record<string, unknown>> {
	private readonly rows: HTMLDivElement;
	private readonly addButton: Button;
	private readonly rowDisposables = this._register(new DisposableStore());
	private renderedValue: Record<string, unknown> | undefined;
	private readonly contextViewProvider: IContextViewProvider;

	constructor(container: HTMLElement, descriptor: IStringMapSetting, options: SettingWidgetOptions,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextViewService contextViewProvider: IContextViewService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super(container, descriptor, descriptor.binding ?? configurationSettingBinding(configurationService, descriptor.configuration, options.configurationOverrides, options.configurationTarget), options, configurationService, instantiationService);
		this.contextViewProvider = contextViewProvider;
		this.domNode.classList.add('ash-string-map-setting');
		this.domNode.dataset.configurationKey = descriptor.configuration.key;
		this.rows = h(this.domNode.ownerDocument, 'div');
		this.rows.className = 'ash-string-map-rows';
		const actions = h(this.domNode.ownerDocument, 'div');
		actions.className = 'ash-string-map-actions';
		this.addButton = this._register(new Button(actions, {
			...defaultButtonStyles,
			label: descriptor.addLabel,
			ariaLabel: descriptor.addLabel,
			onClick: () => {
				const keyInput = this.addRow('', '');
				keyInput.focus();
			},
		}));
		// Nested values retain a JSON fallback; flat maps and path rules have complete UI controls.
		if (descriptor.structuredValues && !descriptor.binding && options.onOpenSettings) {
			this._register(new Button(actions, {
				...defaultButtonStyles,
				label: localize({ bundle: 'ash.settings', key: 'json.edit' }, 'Edit in settings.json'),
				onClick: () => {
					void options.onOpenSettings!(this.descriptor.configuration.key).catch(error => options.onStatus(settingErrorMessage(error, localize({ bundle: 'ash.settings', key: 'json.openFailed' }, 'Unable to open settings.json.')), true));
				},
			}));
		}
		this.domNode.append(this.rows, actions);
		this.bindState(state => {
			if (!sameStringMap(this.renderedValue, state.value)) {
				this.renderRows(state.value);
			}
			this.addButton.enabled = !state.isPending;
			for (const input of this.rows.querySelectorAll('input')) {
				input.disabled = state.isPending;
			}
			for (const button of this.rows.querySelectorAll('button')) {
				button.disabled = state.isPending;
			}
		});
	}

	protected updateControl(descriptor: IStringMapSetting): void {
		this.addButton.label = descriptor.addLabel;
		this.addButton.element.setAttribute('aria-label', descriptor.addLabel);
		this.updateRowLabels();
	}

	private renderRows(value: Record<string, unknown>): void {
		this.rowDisposables.clear();
		this.rows.replaceChildren();
		for (const [key, childPatterns] of Object.entries(value)) {
			this.addRow(key, typeof childPatterns === 'string' ? childPatterns : JSON.stringify(childPatterns));
		}
		this.renderedValue = value;
	}

	private addRow(key: string, childPatterns: string): HTMLInputElement {
		const row = h(this.domNode.ownerDocument, 'div');
		row.className = 'ash-string-map-row';
		const keyInput = h(this.domNode.ownerDocument, 'input');
		keyInput.type = 'text';
		keyInput.value = key;
		keyInput.dataset.patternPart = 'key';
		const valueInput = h(this.domNode.ownerDocument, 'input');
		valueInput.type = 'text';
		valueInput.value = childPatterns;
		valueInput.dataset.patternPart = 'value';
		row.append(keyInput, valueInput);
		const rowDisposables = this.rowDisposables.add(new DisposableStore());
		if (this.descriptor.configuration.schema?.properties) {
			rowDisposables.add(new StringMapSuggestions(keyInput, this.contextViewProvider, () => {
				const used = [...this.rows.querySelectorAll<HTMLInputElement>('[data-pattern-part="key"]')]
					.filter(input => input !== keyInput).map(input => input.value.trim());
				return Object.fromEntries(Object.entries(this.descriptor.configuration.schema!.properties!).filter(([key]) => !used.includes(key)));
			}, key => {
				keyInput.value = key;
				valueInput.focus();
				if (valueInput.value.trim()) { this.acceptRows(); }
			}));
		}
		const valueSuggestions = (): Readonly<Record<string, JsonSchema>> => {
			const schema = this.descriptor.configuration.schema?.additionalProperties;
			if (typeof schema !== 'object') { return {}; }
			return Object.fromEntries([schema, ...schema.anyOf ?? [], ...schema.oneOf ?? []].flatMap(alternative =>
				(alternative.enum ?? []).flatMap((value, index) => typeof value === 'string' ? [[value, { description: alternative.enumDescriptions?.[index] ?? '' }]] : [])));
		};
		if (Object.keys(valueSuggestions()).length) {
			rowDisposables.add(new StringMapSuggestions(valueInput, this.contextViewProvider, valueSuggestions, value => {
				valueInput.value = value;
				this.acceptRows();
			}));
		}
		rowDisposables.add(addDisposableListener(keyInput, 'change', () => this.acceptRows()));
		rowDisposables.add(addDisposableListener(valueInput, 'change', () => this.acceptRows()));
		rowDisposables.add(new Button(row, {
			...defaultButtonStyles,
			label: this.descriptor.removeLabel,
			ariaLabel: this.descriptor.removeLabel,
			size: 'small',
			onClick: () => {
				row.remove();
				rowDisposables.dispose();
				this.updateRowLabels();
				this.acceptRows();
			},
		}));
		this.rows.append(row);
		this.updateRowLabels();
		return keyInput;
	}

	private updateRowLabels(): void {
		for (const [index, row] of [...this.rows.children].entries()) {
			row.querySelector<HTMLInputElement>('[data-pattern-part="key"]')?.setAttribute('aria-label', `${this.descriptor.keyLabel} ${index + 1}`);
			row.querySelector<HTMLInputElement>('[data-pattern-part="value"]')?.setAttribute('aria-label', `${this.descriptor.valueLabel} ${index + 1}`);
			row.querySelector<HTMLButtonElement>('button')?.setAttribute('aria-label', `${this.descriptor.removeLabel} ${index + 1}`);
		}
	}

	private acceptRows(): void {
		if (this.model.state.isPending) return;
		const value: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
		for (const row of this.rows.children) {
			const keyInput = row.querySelector<HTMLInputElement>('[data-pattern-part="key"]');
			const valueInput = row.querySelector<HTMLInputElement>('[data-pattern-part="value"]');
			if (!keyInput || !valueInput) continue;
			const key = keyInput.value.trim();
			const childPatterns = valueInput.value.trim();
			keyInput.setAttribute('aria-invalid', String(!key));
			valueInput.setAttribute('aria-invalid', String(!childPatterns));
			if (!key || !childPatterns) {
				this.reportStatus(this.descriptor.incompleteMessage, true);
				return;
			}
			if (Object.hasOwn(value, key)) {
				keyInput.setAttribute('aria-invalid', 'true');
				this.reportStatus(this.descriptor.duplicateMessage, true);
				return;
			}
			try {
				value[key] = this.descriptor.structuredValues && /^(?:\{|\[|true$|false$)/u.test(childPatterns) ? parseJsonc(childPatterns, key) : childPatterns;
			} catch (error) {
				valueInput.setAttribute('aria-invalid', 'true');
				this.reportStatus(settingErrorMessage(error, localize({ bundle: 'ash.settings', key: 'status.invalidValue' }, 'Invalid setting value.')), true);
				return;
			}
		}
		try {
			this.descriptor.configuration.parse(value);
		} catch (error) {
			this.reportStatus(settingErrorMessage(error, localize({ bundle: 'ash.settings', key: 'status.invalidValue' }, 'Invalid setting value.')), true);
			return;
		}
		if (sameStringMap(value, this.model.state.value)) {
			this.reportStatus('', false);
			return;
		}
		this.renderedValue = value;
		void this.updateSetting(value);
	}
}

class StringArraySettingWidget extends AbstractSettingWidget<IConfiguredStringArraySetting, readonly string[]> {
	private readonly list: StringArrayTable;

	constructor(container: HTMLElement, descriptor: IConfiguredStringArraySetting, options: SettingWidgetOptions,
		@IConfigurationService configuration: IConfigurationService,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super(container, descriptor, descriptor.binding ?? configurationSettingBinding(configuration, descriptor.configuration, options.configurationOverrides, options.configurationTarget), options, configuration, instantiation);
		this.domNode.classList.add('ash-string-array-setting');
		this.domNode.dataset.configurationKey = descriptor.configuration.key;
		this.list = this._register(new StringArrayTable(this.domNode, descriptor, !options.actionsOnContextMenuOnly, async edit => {
			const values = [...this.model.state.value];
			if (edit.kind === 'add') values.push(edit.value);
			else if (edit.kind === 'edit') values[edit.index] = edit.value;
			else values.splice(edit.index, 1);
			await this.model.update(this.descriptor.configuration.parse(values));
		}));
		this.bindState(state => {
			this.list.setReadOnly(this.hasPolicyValue);
			if (!state.isPending) this.list.updateRows(state.value);
		});
	}

	protected updateControl(descriptor: IConfiguredStringArraySetting): void {
		this.list.updateLabels(descriptor);
	}
}

class BoundStringArraySettingWidget extends Disposable implements SettingWidget {
	readonly domNode: HTMLElement;
	private readonly list: StringArrayTable;
	private readonly description: HTMLElement;
	private descriptor: IBoundStringArraySetting;

	constructor(container: HTMLElement, descriptor: IBoundStringArraySetting, options: SettingWidgetOptions,
		@IConfigurationService configuration: IConfigurationService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IAccessibleViewService accessibleView: IAccessibleViewService,
	) {
		super();
		this.descriptor = descriptor;
		const document = container.ownerDocument;
		this.domNode = h(document, 'div', { className: 'ash-bound-string-array-setting' });
		this.domNode.tabIndex = -1;
		this.domNode.setAttribute('role', 'group');
		this.description = h(document, 'p');
		this.description.id = `settingsArrayDescription-${generateUuid()}`;
		this.domNode.setAttribute('aria-describedby', this.description.id);
		this.domNode.append(this.description);
		const binding = descriptor.binding;
		this.list = this._register(new StringArrayTable(this.domNode, descriptor, !options.actionsOnContextMenuOnly, edit => binding.apply(edit)));
		this.update(descriptor);
		this.list.updateRows(binding.getValue());
		this._register(binding.onDidChange(() => this.list.updateRows(binding.getValue())));
		this._register(toDisposable(() => this.domNode.remove()));

		const verbosity = descriptor.accessibility.verbositySetting;
		const key = `settingsArray-${generateUuid()}`;
		this._register(contextKeys.createScoped(this.domNode)).createKey(key, true);
		const updateHint = (): void => {
			const hint = accessibleView.getOpenAriaHint(verbosity);
			if (hint) this.domNode.setAttribute('aria-description', hint);
			else this.domNode.removeAttribute('aria-description');
		};
		updateHint();
		this._register(configuration.onDidChangeConfiguration(event => { if (event.affectsConfiguration(verbosity)) updateHint(); }));
		for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
			this._register(AccessibleViewRegistry.register({
				type, priority: 110, name: `${key}-${type}`, when: ContextKeyExpr.has(key),
				getProvider: (_accessor, target) => {
					const focused = target ?? getActiveElement(document);
					if (!this.domNode.isConnected || !isHTMLElement(focused) || !this.domNode.contains(focused)) return undefined;
					return new AccessibleContentProvider(AccessibleViewProviderId.SettingsArray, { type },
						() => type === AccessibleViewType.Help ? this.descriptor.accessibility.help : [this.descriptor.title, this.descriptor.description, ...binding.getValue()].join('\n'),
						() => { if (focused.isConnected) focused.focus(); else if (this.domNode.isConnected) this.focus(); }, verbosity);
				},
			}));
		}
	}

	update(setting: ISetting): void {
		if (setting.id !== this.descriptor.id || setting.valueType !== 'array' || setting.configuration) throw new TypeError('Cannot change the setting rendered by this widget');
		this.descriptor = setting;
		this.domNode.setAttribute('aria-label', setting.title);
		this.description.textContent = setting.description;
		this.list.updateLabels(setting);
	}

	focus(): void {
		this.domNode.focus();
	}
}

interface StringArrayRow {
	readonly element: HTMLTableRowElement;
	readonly item: string;
	readonly value: HTMLElement;
	readonly actions: HTMLElement;
	readonly edit: Button;
	readonly remove: Button;
	readonly resources: DisposableStore;
}

class StringArrayTable extends Disposable {
	private readonly table: HTMLTableElement;
	private readonly body: HTMLTableSectionElement;
	private readonly input: InputBox;
	private readonly message: HTMLElement;
	private readonly announcement: HTMLElement;
	private readonly columnHeader: HTMLTableCellElement;
	private readonly add: Button;
	private readonly allowEmpty: boolean;
	private rows: StringArrayRow[] = [];
	private readonly editor = this._register(new MutableDisposable<DisposableStore>());
	private editingRow: StringArrayRow | undefined;
	private pending = false;
	private readOnly = false;

	constructor(container: HTMLElement, descriptor: IConfiguredStringArraySetting | IBoundStringArraySetting, private readonly iconActions: boolean, private readonly apply: (edit: StringArraySettingEdit) => Promise<unknown>) {
		super();
		this.allowEmpty = !!descriptor.configuration;
		const document = container.ownerDocument;
		const root = h(document, 'div', { className: 'ash-settings-array-table' });
		root.classList.toggle('ash-settings-array-table-icon-actions', iconActions);
		container.append(root);
		this._register(toDisposable(() => root.remove()));
		const table = h(document, 'table');
		this.table = table;
		table.hidden = true;
		const head = table.createTHead().insertRow();
		this.columnHeader = h(document, 'th', { attributes: { scope: 'col' } });
		head.append(this.columnHeader, h(document, 'th', { attributes: { scope: 'col' } }, localize({ bundle: 'ash.settings', key: 'section.tableActions' }, 'Actions')));
		this.body = table.createTBody();
		const form = h(document, 'form', { className: 'ash-settings-array-table-form' });
		this.input = this._register(new InputBox(form, {
			inputBoxStyles: defaultInputBoxStyles,
			presentation: 'field',
		}));
		this.add = this._register(new Button(form, {
			...defaultButtonStyles,
			label: '',
			presentation: 'secondary',
			type: 'submit',
			enabled: this.allowEmpty,
		}));
		this.message = h(document, 'p', { className: 'ash-settings-array-table-error' });
		this.message.id = `settingsArrayTableError-${generateUuid()}`;
		this.message.setAttribute('role', 'alert');
		this.announcement = h(document, 'span', { className: 'ash-aria-live' });
		this.announcement.setAttribute('role', 'status');
		this.input.inputElement.setAttribute('aria-describedby', this.message.id);
		root.append(table, form, this.message, this.announcement);
		this.updateLabels(descriptor);
		this._register(this.input.onDidChange(value => {
			this.add.enabled = !this.readOnly && this.canSave(value);
			this.clearMessage();
		}));
		this._register(addDisposableListener(form, 'submit', event => {
			event.preventDefault();
			const value = this.input.value;
			if (this.canSave(value)) void this.change({ kind: 'add', value });
		}));
		this._register(toDisposable(() => {
			for (const row of this.rows) row.resources.dispose();
		}));
	}

	updateLabels(descriptor: IConfiguredStringArraySetting | IBoundStringArraySetting): void {
		this.table.setAttribute('aria-label', descriptor.title);
		this.columnHeader.textContent = descriptor.columnLabel ?? localize({ bundle: 'ash.settings', key: 'array.item' }, 'Item');
		this.input.inputElement.setAttribute('aria-label', descriptor.inputLabel ?? localize({ bundle: 'ash.settings', key: 'array.newItem' }, 'New item for {0}', descriptor.title));
		this.input.placeholder = descriptor.placeholder ?? '';
		this.add.label = descriptor.addLabel ?? localize({ bundle: 'ash.settings', key: 'array.addItem' }, 'Add Item');
	}

	setReadOnly(readOnly: boolean): void {
		if (this.readOnly === readOnly) return;
		this.readOnly = readOnly;
		if (readOnly) this.cancelEdit();
		this.input.enabled = !readOnly;
		this.add.enabled = !readOnly && this.canSave(this.input.value);
		for (const row of this.rows) {
			row.edit.enabled = row.remove.enabled = !readOnly;
		}
	}

	updateRows(values: readonly string[]): void {
		const document = this.body.ownerDocument;
		const focused = document.activeElement;
		const focusedIndex = this.rows.findIndex(row => row.element.contains(focused));
		const focusedRow = this.rows[focusedIndex];
		const focusEdit = focusedRow !== undefined && (focusedRow === this.editingRow || focusedRow.edit.element === focused);
		const available = new Map<string, StringArrayRow[]>();
		// Reuse each occurrence independently. Configuration arrays can contain duplicates.
		for (const row of this.rows) {
			const matches = available.get(row.item) ?? [];
			matches.push(row);
			available.set(row.item, matches);
		}
		this.rows = values.map(value => available.get(value)?.shift() ?? this.createRow(value));
		for (const matches of available.values()) {
			for (const row of matches) {
				if (row === this.editingRow) this.cancelEdit();
				row.resources.dispose();
				row.element.remove();
			}
		}
		let nextRow = this.body.firstElementChild;
		for (const row of this.rows) {
			if (nextRow !== row.element) this.body.insertBefore(row.element, nextRow);
			nextRow = row.element.nextElementSibling;
		}
		this.table.hidden = this.rows.length === 0;
		if (focusedIndex >= 0 && document.activeElement === document.body) {
			const row = this.rows[Math.min(focusedIndex, this.rows.length - 1)];
			const nextControl = isHTMLElement(focused) && this.body.contains(focused)
				? focused
				: (focusEdit ? row?.edit : row?.remove)?.element ?? this.input.inputElement;
			nextControl.focus();
		}
	}

	private createRow(item: string): StringArrayRow {
		const document = this.body.ownerDocument;
		const resources = new DisposableStore();
		const element = h(document, 'tr');
		const cell = element.insertCell();
		const value = h(document, 'span', item);
		cell.append(value);
		const actions = h(document, 'div', { className: 'ash-settings-array-table-actions' });
		element.insertCell().append(actions);
		const editLabel = localize({ bundle: 'ash.settings', key: 'patterns.edit' }, 'Edit');
		const removeLabel = localize({ bundle: 'ash.settings', key: 'array.remove' }, 'Remove');
		const itemLabel = item || localize({ bundle: 'ash.settings', key: 'array.emptyItem' }, 'empty string');
		const edit = resources.add(new Button(actions, {
			...defaultButtonStyles,
			label: editLabel,
			title: this.iconActions ? editLabel : undefined,
			ariaLabel: localize({ bundle: 'ash.settings', key: 'array.editItem' }, 'Edit {0}', itemLabel),
			icon: this.iconActions ? Lxicon.edit : undefined,
			iconOnly: this.iconActions,
			presentation: this.iconActions ? 'quiet' : 'secondary',
			size: 'small',
		}));
		const remove = resources.add(new Button(actions, {
			...defaultButtonStyles,
			label: removeLabel,
			title: this.iconActions ? removeLabel : undefined,
			ariaLabel: localize({ bundle: 'ash.settings', key: 'array.removeItem' }, 'Remove {0}', itemLabel),
			icon: this.iconActions ? Lxicon.close : undefined,
			iconOnly: this.iconActions,
			presentation: this.iconActions ? 'quiet' : 'secondary',
			size: 'small',
		}));
		edit.enabled = remove.enabled = !this.readOnly;
		const row = { element, item, value, actions, edit, remove, resources };
		resources.add(edit.onDidClick(() => this.editRow(row)));
		resources.add(addDisposableListener(cell, 'dblclick', event => {
			if (event.target === value || event.target === cell) this.editRow(row);
		}));
		resources.add(remove.onDidClick(() => {
			void this.change({ kind: 'remove', index: this.rows.indexOf(row), original: item });
		}));
		return row;
	}

	private cancelEdit(): void {
		this.editingRow = undefined;
		this.editor.clear();
	}

	private editRow(row: StringArrayRow): void {
		if (this.readOnly || this.pending || this.editingRow === row) return;
		this.cancelEdit();
		this.clearMessage();
		const resources = new DisposableStore();
		this.editor.value = resources;
		this.editingRow = row;
		const document = row.element.ownerDocument;
		const editor = h(document, 'div', { className: 'ash-settings-array-table-editor' });
		const input = resources.add(new InputBox(editor, {
			inputBoxStyles: defaultInputBoxStyles,
			presentation: 'field',
			ariaLabel: row.edit.element.getAttribute('aria-label') ?? undefined,
		}));
		input.value = row.item;
		const error = h(document, 'p', { className: 'ash-settings-array-table-error' });
		error.id = `settingsArrayEditError-${generateUuid()}`;
		error.setAttribute('role', 'alert');
		input.inputElement.setAttribute('aria-describedby', error.id);
		editor.append(error);
		const actions = h(document, 'div', { className: 'ash-settings-array-table-actions' });
		const save = resources.add(new Button(actions, {
			...defaultButtonStyles,
			label: localize({ bundle: 'ash.settings', key: 'patterns.save' }, 'Save'),
			presentation: this.iconActions ? 'primary' : 'secondary',
			size: 'small',
		}));
		const cancel = resources.add(new Button(actions, {
			...defaultButtonStyles,
			label: localize({ bundle: 'ash.settings', key: 'patterns.cancel' }, 'Cancel'),
			presentation: 'secondary',
			size: 'small',
		}));
		row.value.hidden = row.actions.hidden = true;
		row.value.after(editor);
		row.actions.after(actions);
		resources.add(toDisposable(() => {
			editor.remove();
			actions.remove();
			row.value.hidden = row.actions.hidden = false;
		}));
		const finish = (): void => {
			const restoreFocus = row.element.contains(document.activeElement);
			this.cancelEdit();
			if (restoreFocus) row.edit.focus();
		};
		const commit = async (): Promise<void> => {
			if (this.pending || this.readOnly || !this.canSave(input.value)) return;
			this.pending = true;
			input.readOnly = true;
			this.announcement.textContent = '';
			try {
				await this.apply({ kind: 'edit', index: this.rows.indexOf(row), original: row.item, value: input.value });
				if (this.isDisposed) return;
				if (!resources.isDisposed) finish();
				this.announceSaved();
			} catch (failure) {
				if (this.isDisposed) return;
				if (resources.isDisposed) {
					this.message.textContent = toErrorMessage(failure);
					return;
				}
				input.inputElement.setAttribute('aria-invalid', 'true');
				error.textContent = toErrorMessage(failure);
				if (row.element.contains(document.activeElement)) input.focus();
			} finally {
				this.pending = false;
				if (!resources.isDisposed) input.readOnly = false;
			}
		};
		resources.add(input.onDidChange(value => {
			save.enabled = this.canSave(value);
			error.textContent = '';
			input.inputElement.removeAttribute('aria-invalid');
		}));
		resources.add(save.onDidClick(() => void commit()));
		resources.add(cancel.onDidClick(() => { if (!this.pending) finish(); }));
		resources.add(addDisposableListener(row.element, 'keydown', event => {
			if (event.isComposing || event.keyCode === 229) return;
			if (event.key === 'Escape') {
				stopEvent(event);
				if (!this.pending) finish();
			} else if (event.key === 'Enter' && event.target === input.inputElement) {
				stopEvent(event);
				void commit();
			}
		}));
		input.focus();
		input.select();
	}

	private announceSaved(): void {
		this.announcement.textContent = localize({ bundle: 'ash.settings', key: 'array.saved' }, 'List saved.');
	}

	private canSave(value: string): boolean {
		return this.allowEmpty || value.trim().length > 0;
	}

	private clearMessage(): void {
		this.message.textContent = '';
		this.input.inputElement.removeAttribute('aria-invalid');
	}

	private async change(edit: Exclude<StringArraySettingEdit, { kind: 'edit'; }>): Promise<void> {
		if (this.pending || this.readOnly) return;
		this.pending = true;
		this.clearMessage();
		this.announcement.textContent = '';
		const document = this.body.ownerDocument;
		const focused = document.activeElement;
		try {
			await this.apply(edit);
			if (this.isDisposed) return;
			if (edit.kind === 'add' && this.input.value === edit.value) {
				if (document.activeElement === focused && focused?.tagName === 'BUTTON') this.input.focus();
				this.input.value = '';
			}
			this.announceSaved();
		} catch (error) {
			if (this.isDisposed) return;
			if (edit.kind === 'add' && this.input.value === edit.value) this.input.inputElement.setAttribute('aria-invalid', 'true');
			this.message.textContent = toErrorMessage(error);
		} finally {
			this.pending = false;
		}
	}
}

/** Use the host editor when provided, falling back to the shared JSON editor. */
class ComplexSettingWidget extends AbstractSettingWidget<IComplexSetting, unknown> {
	private readonly button: Button;

	constructor(container: HTMLElement, descriptor: IComplexSetting, options: SettingWidgetOptions,
		@IConfigurationService configurationService: IConfigurationService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super(container, descriptor, configurationSettingBinding(configurationService, descriptor.configuration, options.configurationOverrides, options.configurationTarget), options, configurationService, instantiationService);
		this.domNode.dataset.configurationKey = descriptor.id;
		this.button = this._register(new Button(this.domNode, {
			...defaultButtonStyles,
			label: descriptor.editor?.label ?? localize({ bundle: 'ash.settings', key: 'json.edit' }, 'Edit in settings.json'),
			ariaLabel: descriptor.editor?.ariaLabel,
			presentation: descriptor.editor ? 'secondary' : 'quiet',
			onClick: () => {
				if (this.descriptor.editor) return this.descriptor.editor.open();
				void options.onOpenSettings?.(descriptor.id).catch(error => options.onStatus(settingErrorMessage(error, localize({ bundle: 'ash.settings', key: 'json.openFailed' }, 'Unable to open settings.json.')), true));
			},
		}));
		this.bindState(state => {
			this.button.enabled = !state.isPending && (this.descriptor.editor ? !this.hasPolicyValue : !!options.onOpenSettings);
		});
	}

	public override focus(): void {
		if (this.descriptor.editor) this.button.focus();
		else super.focus();
	}

	protected updateControl(descriptor: IComplexSetting): void {
		if (!descriptor.editor) return;
		this.button.label = descriptor.editor.label;
		this.button.element.setAttribute('aria-label', descriptor.editor.ariaLabel);
	}
}

export function createSettingWidget(container: HTMLElement, setting: ISetting, options: SettingWidgetOptions, instantiationService: IInstantiationService): SettingWidget {
	switch (setting.valueType) {
		case 'boolean':
			return instantiationService.createInstance(BooleanSettingWidget, container, setting, options);
		case 'number':
			return instantiationService.createInstance(NumberSettingWidget, container, setting, options);
		case 'numberWithOptions':
			return instantiationService.createInstance(NumberWithOptionsSettingWidget, container, setting, options);
		case 'select':
			return setting.control === 'segmented' || setting.control === 'segmentedIcons'
				? instantiationService.createInstance(SegmentedSettingWidget, container, setting, options)
				: instantiationService.createInstance(SelectSettingWidget, container, setting, options);
		case 'text':
			return instantiationService.createInstance(TextSettingWidget, container, setting, options);
		case 'array':
			return setting.configuration
				? instantiationService.createInstance(StringArraySettingWidget, container, setting, options)
				: instantiationService.createInstance(BoundStringArraySettingWidget, container, setting, options);
		case 'stringMap':
			if (setting.themeColorId) return instantiationService.createInstance(ThemeColorSettingWidget, container, setting, setting.themeColorId, options);
			if (['files.exclude', 'search.exclude', 'explorer.autoRevealExclude', 'files.readonlyInclude', 'files.readonlyExclude', 'workbench.localHistory.exclude'].includes(setting.id)) {
				return instantiationService.createInstance(ExcludeSettingWidget, container, setting, options);
			}
			return instantiationService.createInstance(StringMapSettingWidget, container, setting, options);
		case 'complex':
			return instantiationService.createInstance(ComplexSettingWidget, container, setting, options);
	}
}

function sameStringMap(left: Record<string, unknown> | undefined, right: Record<string, unknown>): boolean {
	if (!left) return false;
	const leftEntries = Object.entries(left);
	const rightEntries = Object.entries(right);
	return leftEntries.length === rightEntries.length && leftEntries.every(([key, value], index) => key === rightEntries[index]?.[0] && JSON.stringify(value) === JSON.stringify(rightEntries[index]?.[1]));
}

function sameSelectOptions(left: readonly SelectOption[], right: readonly SelectOption[]): boolean {
	return left.length === right.length && left.every((option, index) => {
		const candidate = right[index];
		return candidate !== undefined && option.value === candidate.value && option.label === candidate.label;
	});
}

function settingPresentation(setting: ISetting): SettingsPresentation {
	return setting.presentation ?? 'editor';
}

function settingErrorMessage(error: unknown, fallback: string): string {
	return error instanceof Error ? error.message : fallback;
}
