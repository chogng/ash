import { Disposable, DisposableStore, toDisposable, type IDisposable } from '../../../../../../../base/common/lifecycle.js';
import { Separator, type Action, type IAction } from '../../../../../../../base/common/actions.js';
import { groupByMap } from '../../../../../../../base/common/collections.js';
import { AnchorAlignment, AnchorPosition } from '../../../../../../../base/common/layout.js';
import { generateUuid } from '../../../../../../../base/common/uuid.js';
import { clamp } from '../../../../../../../base/common/numbers.js';
import { toErrorMessage } from '../../../../../../../base/common/errorMessage.js';
import { addDisposableListener, getWindow, h, stopEvent } from '../../../../../../../base/browser/dom.js';
import { GlobalPointerMoveMonitor } from '../../../../../../../base/browser/globalPointerMoveMonitor.js';
import { ActionBar } from '../../../../../../../base/browser/ui/actionbar/actionbar.js';
import { Button } from '../../../../../../../base/browser/ui/button/button.js';
import { InputBox, searchBoxOptions } from '../../../../../../../base/browser/ui/inputbox/inputbox.js';
import { appendIcon } from '../../../../../../../base/browser/ui/lxicons/lxicon.js';
import { Menu } from '../../../../../../../base/browser/ui/menu/menu.js';
import { ScrollableElement } from '../../../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { Switch } from '../../../../../../../base/browser/ui/toggle/toggle.js';
import type { Icon } from '../../../../../../../base/common/icon.js';
import { localize } from '../../../../../../../nls.js';
import { TabbedActionListWidget } from '../../../../../../../platform/actionWidget/browser/tabbedActionListWidget.js';
import { IInstantiationService } from '../../../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../../../platform/notification/common/notification.js';
import { defaultButtonStyles, defaultInputBoxStyles, defaultMenuStyles, defaultToggleStyles } from '../../../../../../../platform/theme/browser/defaultStyles.js';
import { Lxicon } from '../../../../../../../base/common/lxicons.js';
import { ILanguageModelsService } from '../../../../common/languageModels.js';
import type { IModelMenuDelegate, IModelPickerDelegate } from './modelPickerActionItem.js';
import { modelRefIdentity, type ModelCatalogEntry, type ModelReasoningEffort } from '../../../../../../services/chat/common/modelCatalog.js';
import { canAdjustTaskEffort, modelPickerEffortOptions } from './modelPickerModelConfig.js';
import { getFastModelVariant, modelPickerAccelerationOptions, renderModelSpeedMenu } from './modelPickerVariants.js';
import { applyModelReasoningEffort, resolveModelReasoningEffort } from '../chatModelConfigurationLogic.js';
import { getModelProviderIcon } from './modelProviderIcons.js';
import { getModelPickerLabel } from './modelPickerPresentation.js';
import { createModelItem } from './modelPickerItemPrimitives.js';
import type { ModelPreferencesUpdate } from '../../../../../../../platform/models/common/agentModels.js';
import { autorun } from '../../../../../../../base/common/observable.js';
import type { ChatInputModelSelectionController } from '../chatInputModelSelectionController.js';
import { findModelForChatInput, sameModel } from '../chatInputModelUtils.js';

export type ChatModelSliderFocus = 'model' | 'effort' | 'panel';

/** Presents the Agent Window's model list and the selected model's effort or presets. */
export class ChatModelSliderWidget extends Disposable {
	private readonly panel: TabbedActionListWidget;

	constructor(
		private readonly delegate: IModelPickerDelegate | IModelMenuDelegate,
		private readonly selection: ChatInputModelSelectionController,
		@IInstantiationService instantiationService: IInstantiationService,
		@ILanguageModelsService private readonly languageModels: ILanguageModelsService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
		this.panel = this._register(instantiationService.createInstance(TabbedActionListWidget));
	}

	public get isVisible(): boolean {
		return this.panel.isVisible;
	}

	public hide(): void {
		this.panel.hide();
	}

	private effortChoices(model: ModelCatalogEntry | undefined, override?: ModelReasoningEffort) {
		const delegate = this.delegate;
		if (!model || (delegate.menuOnly && !canAdjustTaskEffort(model))) return [];
		if (!delegate.menuOnly && model.presets?.length) {
			const selected = this.delegate.getSelectedPreset?.();
			return model.presets.map(preset => ({
				id: preset.id,
				label: preset.label, description: undefined, selected: preset.id === selected,
				select: () => this.delegate.selectPreset?.(preset.id),
			}));
		}
		const choices = modelPickerEffortOptions(model, override ?? delegate.getSelectedReasoningEffort()).map(option => ({
			id: option.effort,
			label: option.label, description: option.description, selected: option.checked,
			select: () => delegate.selectReasoningEffort(option.effort),
		}));
		if (delegate.menuOnly && !resolveModelReasoningEffort(model, undefined)) {
			return [{
				id: 'default', label: localize('chat.modelPicker.modelDefault', 'Model default'), description: undefined,
				selected: !choices.some(choice => choice.selected), select: () => delegate.selectReasoningEffort(undefined),
			}, ...choices];
		}
		return choices;
	}

	public show(anchor: HTMLElement, onClose?: () => void, initialFocus: ChatModelSliderFocus = 'model'): void {
		this.panel.showContent({
			anchor,
			anchorAlignment: this.delegate.menuOnly ? AnchorAlignment.Right : AnchorAlignment.Center,
			anchorPosition: AnchorPosition.Above,
			width: 250,
			ariaLabel: this.delegate.menuOnly ? localize('chat.modelPicker.selectModel', 'Select model') : localize('chat.modelPicker.aria', 'Choose a chat model'),
			render: (container, layout) => this.renderContent(container, layout),
			focus: container => {
				const slider = initialFocus === 'effort' && container.querySelector<HTMLElement>('[role="slider"]');
				if (slider) {
					slider.focus({ preventScroll: true });
				} else if (initialFocus === 'panel' && !this.delegate.menuOnly) {
					// Keep Tab and Escape in the dialog without focusing a model on pointer open.
					container.tabIndex = -1;
					container.focus({ preventScroll: true });
				} else {
					this.focusModelPicker(container);
				}
			},
			onClose,
		});
	}

	private focusModelPicker(container: HTMLElement): void {
		const drawer = container.querySelector('.ash-chat-slider-model-drawer:not([hidden])');
		const selected = drawer?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]:not([aria-disabled="true"])');
		selected?.scrollIntoView?.({ block: 'nearest' });
		const target = drawer?.querySelector<HTMLInputElement>('input[type="search"]')
			?? selected
			?? drawer?.querySelector<HTMLElement>('[role="menuitemradio"]')
			?? container.querySelector<HTMLButtonElement>('.ash-chat-slider-model-button');
		target?.focus();
	}

	private getSelectedBuiltInModel(): ModelCatalogEntry | undefined {
		if (this.delegate.useWorkbenchModelManagement === false || this.delegate.isAutomaticModel()) { return undefined; }
		const entry = this.delegate.getSelectedModelEntry();
		const provider = entry?.source?.providerId;
		// The native catalog also includes custom endpoints and discovered external models.
		if (!provider || provider.startsWith('custom-') || provider === 'openai-compatible' || entry?.discovered) { return undefined; }
		return entry;
	}

	private get showCatalogControls(): boolean {
		return this.delegate.configureInMenu === true && this.delegate.useWorkbenchModelManagement !== false;
	}

	private getPreferenceModel(): ModelCatalogEntry | undefined {
		return this.delegate.menuOnly || this.delegate.isAutomaticModel() ? undefined
			: this.showCatalogControls ? this.delegate.getSelectedModelEntry() : this.getSelectedBuiltInModel();
	}

	private async updateModelPreference(inputLifetime: AbortSignal | undefined, change: (model: ModelCatalogEntry) => ModelPreferencesUpdate | undefined): Promise<boolean> {
		if (this.delegate.canSelectModel?.() === false) return false;
		const model = this.getPreferenceModel();
		const update = model && change(model);
		if (!model || !update) { return false; }
		try {
			return await this.selection.run(inputLifetime, () => this.languageModels.setModelPreferences(model.model, update));
		} catch {
			if (!this.isDisposed) { this.notifications.error(localize('chat.modelPicker.configurationFailed', 'Could not update model settings')); }
			return false;
		}
	}

	private renderModelActions(row: HTMLElement, summary: HTMLElement, modelButton: HTMLButtonElement, rendered: DisposableStore, inputLifetime: AbortSignal | undefined): void {
		const addToggle = (
			id: string, label: string, icon: Icon, activeIcon: Icon,
			readChecked: (model: ModelCatalogEntry) => boolean | undefined, run: () => Promise<boolean>,
		): void => {
			const bar = rendered.add(new ActionBar(row, {
				ariaLabel: label,
				highlightToggledItems: true,
				actionViewItemOptions: { buttonStyles: defaultButtonStyles, buttonPresentation: 'quiet', iconOnly: true },
			}));
			bar.domNode.hidden = true;
			let checked: boolean | undefined;
			const refresh = () => {
				const model = this.getPreferenceModel();
				const value = model && readChecked(model);
				if (value === checked) { return; }
				checked = value;
				if (value === undefined && bar.domNode.contains(row.ownerDocument.activeElement)) {
					modelButton.focus({ preventScroll: true });
				}
				bar.domNode.hidden = value === undefined;
				bar.setActions(value === undefined ? [] : [{
					id, label, tooltip: label, enabled: true, checked: value, icon: value ? activeIcon : icon, run,
				}]);
			};
			refresh();
			rendered.add(this.delegate.onDidChangePresentation(refresh));
		};
		addToggle('chat.modelPicker.fastMode', localize('chat.modelPicker.fastMode', 'Fast Mode'), Lxicon.lightning, Lxicon.lightningFilled,
			model => {
				const fast = getFastModelVariant(model);
				return fast && model.selectedAcceleration === fast.id;
			}, () => this.updateModelPreference(inputLifetime, model => {
				const fast = getFastModelVariant(model);
				return fast && { acceleration: model.selectedAcceleration === fast.id ? null : fast.id };
			}));
		const speed = h(row.ownerDocument, 'div', { className: 'ash-chat-slider-speed-menu' });
		row.append(speed);
		const speedResources = rendered.add(new DisposableStore());
		let speedKey: string | undefined;
		let actions: readonly Action[] = [];
		const refreshSpeeds = (selecting: boolean): void => {
			const model = this.getPreferenceModel();
			const options = model && !getFastModelVariant(model) ? modelPickerAccelerationOptions(model) : [];
			const key = JSON.stringify([model?.model, options.map(option => [option.value, option.label])]);
			if (key !== speedKey) {
				speedKey = key;
				if (speed.contains(row.ownerDocument.activeElement)) modelButton.focus({ preventScroll: true });
				speedResources.clear();
				speed.replaceChildren();
				speed.hidden = !options.length;
				actions = options.length ? renderModelSpeedMenu(speed, options, speedResources,
					value => this.updateModelPreference(inputLifetime, current => sameModel(model?.model, current.model)
						? { acceleration: value } : undefined)) : [];
			}
			for (const [index, action] of actions.entries()) {
				action.checked = options[index]!.checked;
				action.enabled = !selecting;
			}
		};
		rendered.add(autorun(reader => refreshSpeeds(this.selection.isSelecting.read(reader))));
		rendered.add(this.delegate.onDidChangePresentation(() => refreshSpeeds(this.selection.isSelecting.get())));
		row.append(summary);
		addToggle('chat.modelPicker.ultraMode', localize('chat.modelPicker.ultraMode', 'Ultra Mode'), Lxicon.brain, Lxicon.brain,
			() => this.getSelectedBuiltInModel()?.ultra,
			() => this.updateModelPreference(inputLifetime, () => {
				const ultra = this.getSelectedBuiltInModel()?.ultra;
				return ultra === undefined ? undefined : { ultra: !ultra };
			}));
	}

	private renderContent(container: HTMLElement, layout: () => void): IDisposable {
		const lifetime = new DisposableStore();
		const inputLifetime = this.delegate.getInputLifecycle?.();
		const rendered = lifetime.add(new DisposableStore());
		const document = container.ownerDocument;
		const root = h(document, 'div', { className: 'ash-chat-model-slider-widget' });
		root.classList.toggle('menu-only', !!this.delegate.menuOnly);
		const drawerId = `ash-chat-slider-models-${generateUuid()}`;
		const effortLabelId = `${drawerId}-effort`;
		container.classList.add('ash-chat-model-slider-dialog');
		container.append(root);
		lifetime.add(autorun(reader => {
			container.setAttribute('aria-busy', String(this.selection.isSelecting.read(reader)));
		}));

		const models = this.delegate.getModels();
		let displayedModels = models;
		const currentModel = findModelForChatInput(models, this.delegate.getSelectedModel());
		const hasMultiplePresets = !this.delegate.isAutomaticModel() && this.effortChoices(currentModel).length > 1;
		const delegate = this.delegate;
		const catalogControls = delegate.menuOnly || this.showCatalogControls;
		let filterText = '';

		let isDrawerExpanded = delegate.menuOnly || !hasMultiplePresets;
		let renderedView: 'drawer' | 'card' | undefined;
		const transition = lifetime.add(new DisposableStore());
		const canAnimateViewSwitch = (): boolean => {
			if (delegate.menuOnly || !container.isConnected || typeof container.animate !== 'function') return false;
			if (!container.closest('.ash-enable-motion')) return false;
			const win = getWindow(container);
			return !win.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
		};
		const animateViewSwitch = (
			before: { readonly top: number; readonly bottom: number; readonly height: number; readonly above: boolean; } | undefined,
			incoming: HTMLElement | undefined,
		): boolean => {
			if (!before || before.height <= 0 || !incoming) return false;
			const afterHeight = container.getBoundingClientRect().height;
			if (afterHeight <= 0) return false;
			const duration = 150;
			const easing = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
			const animations: Animation[] = [];
			const host = container.parentElement?.classList.contains('ash-context-view') ? container.parentElement : undefined;
			let lockedHost: HTMLElement | undefined;
			if (host && Math.abs(afterHeight - before.height) >= 1) {
				const maxHeight = Math.max(before.height, afterHeight);
				host.style.height = `${maxHeight}px`;
				container.classList.add('ash-chat-slider-transitioning');
				layout();
				const hostRect = host.getBoundingClientRect();
				const sameSide = host.classList.contains('ash-context-view-above') === before.above;
				const edgeDelta = before.above
					? Math.abs(hostRect.bottom - before.bottom)
					: Math.abs(hostRect.top - before.top);
				if (sameSide && edgeDelta < 1) {
					lockedHost = host;
					animations.push(container.animate(
						[{ height: `${before.height}px` }, { height: `${afterHeight}px` }],
						{ duration, easing },
					));
				} else {
					host.style.height = '';
					container.classList.remove('ash-chat-slider-transitioning');
					layout();
				}
			} else {
				layout();
			}
			animations.push(incoming.animate(
				[{ opacity: 0 }, { opacity: 1 }],
				{ duration: 120, easing: 'ease-out' },
			));
			const cleanupHost = () => {
				if (lockedHost) {
					lockedHost.style.height = '';
					lockedHost = undefined;
				}
				container.classList.remove('ash-chat-slider-transitioning');
			};
			transition.add(toDisposable(() => {
				for (const animation of animations) { animation.cancel(); }
				cleanupHost();
			}));
			void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
				if (lifetime.isDisposed) return;
				const relayout = lockedHost !== undefined;
				cleanupHost();
				if (relayout && container.isConnected) layout();
			});
			return true;
		};
		const render = (focus?: 'models' | 'menu' | 'model' | 'effort' | 'auto') => {
			if (lifetime.isDisposed) {
				return;
			}
			const nextView: 'drawer' | 'card' = isDrawerExpanded ? 'drawer' : 'card';
			const shouldAnimate = renderedView !== undefined && renderedView !== nextView && canAnimateViewSwitch();
			transition.clear();
			const beforeRect = shouldAnimate ? container.getBoundingClientRect() : undefined;
			const before = beforeRect ? {
				top: beforeRect.top,
				bottom: beforeRect.bottom,
				height: beforeRect.height,
				above: container.parentElement?.classList.contains('ash-context-view-above') === true,
			} : undefined;
			renderedView = nextView;
			rendered.clear();
			root.replaceChildren();

			const currentModels = this.delegate.getModels();
			displayedModels = currentModels;
			const activeSelectedRef = this.delegate.getSelectedModel();
			const automatic = this.delegate.isAutomaticModel();
			const activeModel = automatic ? undefined : this.delegate.getSelectedModelEntry();
			const effortOverride = this.getPreferenceModel()?.reasoningEffortOverride;
			const presets = this.effortChoices(activeModel, effortOverride);
			let activeIndex = Math.max(0, presets.findIndex(p => p.selected));

			const showDrawer = !!delegate.menuOnly || isDrawerExpanded;
			const showEffortCard = !!delegate.menuOnly || !isDrawerExpanded;
			const focusRendered = (
				target: 'models' | 'menu' | 'model' | 'effort' | 'auto' | undefined,
				controls: { search?: InputBox; menu?: Menu; modelButton?: HTMLButtonElement; track?: HTMLElement; auto?: Switch; },
			) => {
				if (target === 'models') {
					this.focusModelPicker(root);
				} else if (target === 'menu') {
					if (controls.search) controls.search.focus();
					else controls.menu?.focus(false);
				} else if (target) {
					const targets = { model: controls.modelButton, effort: controls.track, auto: controls.auto?.input };
					if (delegate.menuOnly) this.focusModelPicker(root);
					(targets[target] ?? controls.modelButton)?.focus({ preventScroll: true });
				}
			};

			let search: InputBox | undefined;
			let auto: Switch | undefined;
			let menu: Menu | undefined;
			let drawerElement: HTMLElement | undefined;
			if (showDrawer) {
				const drawer = drawerElement = h(document, 'div', {
					className: 'ash-chat-slider-model-drawer',
					attributes: { id: drawerId },
				});

				const canSelectAutomatic = this.delegate.useWorkbenchModelManagement !== false && this.delegate.selectAutomaticModel !== undefined;
				const select = async (entry: ModelCatalogEntry | undefined): Promise<void> => {
					if (lifetime.isDisposed) return;
					try {
						const applied = await this.selection.run(inputLifetime, async () => {
							if (delegate.menuOnly) await delegate.selectModel(entry?.model);
							else if (entry) await delegate.selectModel(entry.model);
							else await delegate.selectAutomaticModel?.();
						});
						if (!applied || lifetime.isDisposed) return;
					} catch (error) {
						if (!lifetime.isDisposed) this.notifications.error(toErrorMessage(error));
						return;
					}
					if (this.effortChoices(entry).length <= 1) {
						this.hide();
					} else {
						isDrawerExpanded = !!delegate.menuOnly;
						filterText = '';
						render(delegate.menuOnly ? 'effort' : 'model');
					}
				};
				const modelDetails = new Map<string, string | undefined>();
				const byName = delegate.menuOnly ? groupByMap(currentModels, entry => entry.displayName) : undefined;
				const actions = currentModels.map((entry): IAction => {
					const id = modelRefIdentity(entry.model);
					const item = createModelItem(entry, automatic ? undefined : activeSelectedRef, delegate.getModelNotice?.(entry));
					modelDetails.set(id, item.detail);
					const duplicates = byName?.get(item.label);
					return {
						id, label: item.label, checked: item.checked,
						labelDescription: item.description ?? (duplicates && duplicates.length > 1 ? entry.model.provider : undefined),
						icon: getModelProviderIcon(entry) ?? (delegate.menuOnly ? Lxicon.model : undefined),
						tooltip: '', enabled: true, run: () => select(entry),
					};
				});
				const noModel: IAction | undefined = delegate.menuOnly && delegate.noModelLabel ? {
					id: 'chat.modelPicker.none', label: delegate.noModelLabel, icon: Lxicon.prohibit,
					checked: !activeSelectedRef, tooltip: '', enabled: true, run: () => select(undefined),
				} : undefined;
				if (noModel) {
					actions.unshift(noModel);
				} else if (canSelectAutomatic && !catalogControls) {
					actions.unshift({
						id: 'chat.modelPicker.auto', label: localize('chat.modelPicker.auto', 'Auto'),
						checked: automatic, tooltip: '', enabled: true, run: () => select(undefined),
					});
				}
				const catalog = catalogControls ? h(document, 'div', { className: 'ash-chat-slider-catalog' }) : undefined;
				if (catalog) drawer.append(catalog);
				const searchLabel = localize('chat.modelPicker.search', 'Search models');
				search = catalog && rendered.add(new InputBox(catalog, {
					type: 'search', ...searchBoxOptions(document, 'embedded'), inputBoxStyles: defaultInputBoxStyles,
					ariaLabel: searchLabel, placeholder: searchLabel,
				}));
				if (catalog && !delegate.menuOnly && canSelectAutomatic) {
					const label = localize('chat.modelPicker.auto', 'Auto');
					const toggle = auto = rendered.add(new Switch(catalog, {
						...defaultToggleStyles, label, ariaLabel: label,
						contentPlacement: 'before-control', checked: automatic,
					}));
					rendered.add(autorun(reader => { toggle.busy = this.selection.isSelecting.read(reader); }));
					rendered.add(toggle.onDidChange(async value => {
						try {
							await this.selection.run(inputLifetime, async () => {
								if (value) { await this.delegate.selectAutomaticModel?.(); }
								else {
									const model = this.delegate.getSelectedModel() ?? this.delegate.getModels()[0]?.model;
									if (model) await this.delegate.selectModel(model);
								}
							});
						} catch (error) {
							if (!lifetime.isDisposed) this.notifications.error(toErrorMessage(error));
						}
						if (!lifetime.isDisposed) render('auto');
					}));
				}
				const withSeparator = (rows: readonly IAction[]) => rows.length && catalog && !delegate.menuOnly ? [...rows, new Separator()] : rows;
				const scroll = delegate.menuOnly ? rendered.add(new ScrollableElement(drawer, {
					direction: 'vertical', tabIndex: -1, scrollbarTabStop: false,
				})) : undefined;
				menu = rendered.add(new Menu(scroll?.contentElement ?? drawer, search ? [] : withSeparator(actions), {
					ariaLabel: localize('chat.modelPicker.models', 'Models'),
					buttonStyles: defaultButtonStyles,
					className: 'ash-chat-slider-model-menu',
					iconPlacement: 'leading-with-trailing-check',
					getCheckedActionsRepresentation: () => 'radio',
					tabLeavesSubmenu: catalogControls,
					getAriaDescription: catalogControls ? action => modelDetails.get(action.id) : undefined,
				}, defaultMenuStyles));
				if (search) {
					const status = h(document, 'div', { className: 'ash-chat-slider-catalog-status', attributes: { role: 'status' } });
					drawer.append(status);
					let visible = actions;
					const filter = (query: string, relayout = true): void => {
						filterText = query;
						const normalized = query.toLocaleLowerCase().trim();
						const terms = normalized.split(/\s+/u).filter(Boolean);
						visible = actions.filter(action => {
							// A partial model search must never make clearing the selection the first match.
							if (action === noModel) return !normalized || normalized === action.label.toLocaleLowerCase();
							const text = `${action.label} ${action.labelDescription ?? ''} ${modelDetails.get(action.id) ?? ''}`.toLocaleLowerCase();
							return terms.every(term => text.includes(term));
						});
						menu!.setActions(withSeparator(visible));
						(scroll?.element ?? menu!.getContainer()).hidden = !visible.length;
						scroll?.scrollTo(0, 0);
						status.hidden = visible.length > 0;
						status.textContent = visible.length ? '' : terms.length
							? localize('chat.modelPicker.noMatches', 'No matching models')
							: localize('chat.modelPicker.noModels', 'No models available');
						if (relayout && container.isConnected) layout();
					};
					search.value = filterText;
					filter(filterText, false);
					rendered.add(search.onDidChange(query => filter(query)));
					rendered.add(search.onKeyDown(event => {
						if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
						const first = visible.findIndex(action => action.enabled);
						if (first < 0) return;
						if (event.key === 'ArrowDown' || event.key === 'Enter') {
							stopEvent(event);
							if (event.key === 'ArrowDown') menu!.focus(first);
							else if (delegate.menuOnly && !filterText.trim()) this.hide();
							else menu!.trigger(first);
						}
					}));
				}
				root.append(drawer);
				if (catalog && !delegate.menuOnly) {
					const settings = h(document, 'div', { className: 'ash-chat-slider-catalog' });
					drawer.append(settings);
					if (activeModel && activeModel.longContext !== null) {
						const context = rendered.add(new Switch(settings, {
							...defaultToggleStyles, label: localize('chat.modelPicker.longContext', 'Long Context'),
							contentPlacement: 'before-control', checked: activeModel.longContext,
						}));
						const refresh = () => { context.checked = this.getPreferenceModel()?.longContext === true; };
						rendered.add(this.delegate.onDidChangePresentation(refresh));
						rendered.add(autorun(reader => { context.busy = this.selection.isSelecting.read(reader); }));
						rendered.add(context.onDidChange(async longContext => {
							await this.updateModelPreference(inputLifetime, current => sameModel(current.model, activeModel.model) ? { longContext } : undefined);
							refresh();
						}));
					}
					rendered.add(new Button(settings, {
						...defaultButtonStyles, presentation: 'quiet',
						label: localize('chat.modelPicker.moreModels', 'More Models'),
						onClick: () => { this.hide(); void delegate.openSettings(); },
					}));
				}
			}
			if (!showEffortCard || (delegate.menuOnly && presets.length < 2)) {
				if (!animateViewSwitch(before, drawerElement) && container.isConnected) layout();
				focusRendered(focus, { search, menu, auto });
				// A live catalog refresh can remove the focused slider in menu-only mode.
				if (delegate.menuOnly && focus) this.focusModelPicker(root);
				return;
			}

			const effortLabel = h(document, 'span', { className: 'ash-chat-slider-effort-label', attributes: { id: effortLabelId } });
			const showEffortLabel = (index: number) => {
				const label = presets[index]?.label ?? '';
				if (effortLabel.textContent !== label) { effortLabel.textContent = label; }
			};
			effortLabel.hidden = !presets.length;
			showEffortLabel(activeIndex);
			const effortTitle = localize('chat.modelPicker.thinkingEffort', 'Effort');
			const summary = h(document, 'div', { className: 'ash-chat-slider-model-summary' });
			const effortCard = h(document, 'div', { className: 'ash-chat-slider-effort-card' });
			root.append(effortCard);
			let modelButton: HTMLButtonElement | undefined;
			if (delegate.menuOnly) {
				const title = h(document, 'span');
				title.textContent = effortTitle;
				summary.append(title, effortLabel);
				effortCard.append(summary);
			} else {
				const modelTitle = getModelPickerLabel(automatic, activeModel, activeSelectedRef);
				modelButton = h(document, 'button', {
					className: 'ash-chat-slider-model-button',
					attributes: {
						type: 'button',
						title: modelTitle,
						'aria-haspopup': 'menu',
						'aria-expanded': 'false',
					},
				});

				const modelLabel = h(document, 'span', { className: 'ash-chat-slider-model-title' });
				modelLabel.textContent = modelTitle;
				modelButton.append(modelLabel);
				if (presets.length) { modelButton.setAttribute('aria-describedby', effortLabelId); }
				summary.append(modelButton, effortLabel);

				rendered.add(addDisposableListener(modelButton, 'click', event => {
					isDrawerExpanded = !isDrawerExpanded;
					render(isDrawerExpanded ? (event.detail === 0 ? 'models' : 'menu') : 'model');
				}));

				const useWorkbenchModelManagement = this.delegate.useWorkbenchModelManagement !== false;
				if (presets.length > 1 || useWorkbenchModelManagement) {
					const speedRow = h(document, 'div', { className: 'ash-chat-slider-speed-row' });
					if (useWorkbenchModelManagement) { this.renderModelActions(speedRow, summary, modelButton, rendered, inputLifetime); }
					else { speedRow.append(summary); }
					effortCard.append(speedRow);
				} else {
					effortCard.append(summary);
				}
			}

			let track: HTMLElement | undefined;
			if (presets.length > 1) {
				const slider = h(document, 'div', {
					className: 'ash-chat-slider-track',
					attributes: {
						role: 'slider',
						tabindex: '0',
						'aria-label': effortTitle,
						'aria-valuemin': '0',
						'aria-valuemax': String(presets.length - 1),
					},
				});
				track = slider;

				const position = (index: number) => index / (presets.length - 1);
				const offsetAt = (fraction: number) => `calc(var(--ash-chat-slider-inset) + (100% - 2 * var(--ash-chat-slider-inset)) * ${fraction})`;
				const fill = h(document, 'div', { className: 'ash-chat-slider-fill', attributes: { 'aria-hidden': 'true' } });
				const thumb = h(document, 'div', { className: 'ash-chat-slider-thumb', attributes: { 'aria-hidden': 'true' } });
				slider.append(fill);
				const drag = rendered.add(new GlobalPointerMoveMonitor());
				const showPosition = (fraction: number, previewIndex = activeIndex) => {
					const offset = offsetAt(fraction);
					if (thumb.style.left !== offset) {
						fill.style.width = offset;
						thumb.style.left = offset;
					}
					showEffortLabel(previewIndex);
				};
				const showEffort = (index: number) => {
					activeIndex = index;
					if (!drag.isMonitoring()) { showPosition(position(index)); }
					slider.setAttribute('aria-valuenow', String(index));
					slider.setAttribute('aria-valuetext', presets[index].label);
				};
				const describeEffort = (description: string | undefined, override: ModelReasoningEffort | undefined) => {
					let text = description;
					if (override !== undefined) {
						text = localize('chat.modelPicker.ultraSliderDescription', 'Ultra uses {0}. Changing the effort turns off Ultra.', presets[activeIndex].label);
						const providerCopy = this.getPreferenceModel()?.ultraDescription;
						if (providerCopy) {
							text = localize('chat.modelPicker.ultraProviderDescription', '{0} The provider describes Ultra as “{1}”. Ash controls task delegation separately.', text, providerCopy);
						}
					}
					if (text) {
						slider.setAttribute('aria-description', text);
						slider.title = text;
					} else {
						slider.removeAttribute('aria-description');
						slider.removeAttribute('title');
					}
				};
				showEffort(activeIndex);
				describeEffort(presets[activeIndex].description, effortOverride);

				const refreshEffort = () => {
					const model = this.delegate.getSelectedModelEntry();
					if (!model || !activeModel || model.model.provider !== activeModel.model.provider || model.model.model !== activeModel.model.model) { return; }
					const override = this.getPreferenceModel()?.reasoningEffortOverride;
					const selected = this.effortChoices(model, override).find(preset => preset.selected);
					const index = Math.max(0, presets.findIndex(preset => preset.id === selected?.id));
					if (index !== activeIndex) {
						showEffort(index);
					}
					describeEffort(selected?.description ?? presets[index].description, override);
				};
				rendered.add(this.delegate.onDidChangePresentation(refreshEffort));

				const selectEffort = async (index: number) => {
					if (lifetime.isDisposed || drag.isMonitoring() || this.delegate.canSelectModel?.() === false) return;
					const model = this.getPreferenceModel();
					try {
						const applied = await this.selection.run(inputLifetime, () => applyModelReasoningEffort(
							model?.reasoningEffortOverride, presets[index].id,
							() => !lifetime.isDisposed && !this.isDisposed && !inputLifetime?.aborted && !this.delegate.isAutomaticModel()
								&& sameModel(this.delegate.getSelectedModel(), activeSelectedRef),
							async () => { if (model) await this.languageModels.setModelPreferences(model.model, { ultra: false }); },
							async () => { await presets[index].select(); },
						));
						if (applied && slider.isConnected) {
							refreshEffort();
							slider.focus({ preventScroll: true });
						}
					} catch {
						if (!lifetime.isDisposed) this.notifications.error(localize('chat.modelPicker.configurationFailed', 'Could not update model settings'));
					}
				};

				// Render ticks
				const ticks = presets.map((p, idx) => {
					const tick = h(document, 'button', {
						className: 'ash-chat-slider-tick',
						attributes: {
							type: 'button',
							'aria-label': p.label,
							title: p.description ? `${p.label} — ${p.description}` : p.label,
							...(p.description ? { 'aria-description': p.description } : {}),
						},
					});
					if (p.id === 'persistent') {
						tick.classList.add('ash-chat-slider-persistent');
						appendIcon(Lxicon.unlimited, tick);
					}
					tick.style.left = offsetAt(position(idx));

					rendered.add(addDisposableListener(tick, 'click', e => {
						stopEvent(e);
						// Pointer activation commits at the end of the drag. Keep keyboard and AT clicks.
						if (e.detail === 0) {
							slider.classList.remove('track-press');
							void selectEffort(idx);
						}
					}));

					slider.append(tick);
					return tick;
				});

				slider.append(thumb);

				const closestEffort = (fraction: number) => {
					let closestIdx = 0;
					let minDiff = Infinity;
					presets.forEach((_, idx) => {
						const diff = Math.abs(position(idx) - fraction);
						if (diff < minDiff) {
							minDiff = diff;
							closestIdx = idx;
						}
					});

					return closestIdx;
				};
				rendered.add(addDisposableListener(slider, 'pointerdown', event => {
					if (event.button !== 0 || drag.isMonitoring() || this.selection.isSelecting.get() || this.delegate.canSelectModel?.() === false) { return; }
					layout();
					// Read the rendered end stops so the pointer uses the same travel as the ticks and thumb.
					const firstTick = ticks[0].getBoundingClientRect();
					const lastTick = ticks[ticks.length - 1].getBoundingClientRect();
					const start = firstTick.left + firstTick.width / 2;
					const travel = lastTick.left + lastTick.width / 2 - start;
					if (travel <= 0) { return; }
					event.preventDefault();
					const bounds = thumb.getBoundingClientRect();
					const onThumb = event.clientX >= bounds.left && event.clientX <= bounds.right
						&& event.clientY >= bounds.top && event.clientY <= bounds.bottom;
					const center = bounds.left + bounds.width / 2;
					const grabOffset = onThumb ? event.clientX - center : 0;
					const fractionAt = (x: number) => clamp((x - grabOffset - start) / travel, 0, 1);
					const movedAlongTrack = (x: number) => Math.abs(x - event.clientX) >= 4;
					let preview = onThumb ? position(activeIndex) : fractionAt(event.clientX);
					let followsPointer = onThumb;
					slider.classList.toggle('dragging', followsPointer);
					slider.classList.toggle('track-press', !followsPointer);
					const previewIndex = closestEffort(preview);
					showPosition(onThumb ? fractionAt(event.clientX) : position(previewIndex), previewIndex);
					// Programmatic focus can inherit keyboard focus visibility after a pointer press.
					slider.classList.add('pointer-focused');
					slider.focus({ preventScroll: true });
					const finish = async (index: number) => {
						slider.classList.remove('dragging');
						showPosition(position(index), index);
						try {
							if (index !== activeIndex) { await selectEffort(index); }
						} catch (error) {
							if (slider.isConnected) { this.notifications.error(toErrorMessage(error)); }
						} finally {
							if (!drag.isMonitoring() && slider.isConnected) { showPosition(position(activeIndex)); }
						}
					};
					const release = (clientX: number) => finish(closestEffort(
						clientX === event.clientX || (!followsPointer && !movedAlongTrack(clientX)) ? preview : fractionAt(clientX),
					));
					drag.startMonitoring(thumb, event.pointerId, event.buttons, next => {
						if (!followsPointer) {
							if (!movedAlongTrack(next.clientX)) { return; }
							followsPointer = true;
							slider.classList.replace('track-press', 'dragging');
						}
						preview = fractionAt(next.clientX);
						showPosition(preview, closestEffort(preview));
					}, next => {
						switch (next?.type) {
							case 'pointerup':
							case 'mouseup': void release((next as MouseEvent).clientX); break;
							case 'pointermove': void finish(closestEffort(preview)); break;
							default: void finish(activeIndex); break;
						}
					}, event.pointerType);
				}));
				rendered.add(addDisposableListener(getWindow(slider), 'resize', () => drag.stopMonitoring(true)));
				rendered.add(addDisposableListener(slider, 'blur', () => slider.classList.remove('pointer-focused')));

				// Keyboard navigation on track
				rendered.add(addDisposableListener(slider, 'keydown', async event => {
					slider.classList.remove('pointer-focused');
					if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
						stopEvent(event);
						slider.classList.remove('track-press');
						if (activeIndex > 0) {
							await selectEffort(activeIndex - 1);
						}
					} else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
						stopEvent(event);
						slider.classList.remove('track-press');
						if (activeIndex < presets.length - 1) {
							await selectEffort(activeIndex + 1);
						}
					}
				}));

				effortCard.append(slider);
			}
			if (!animateViewSwitch(before, effortCard) && container.isConnected) {
				layout();
			}
			focusRendered(focus, { search, menu, modelButton, track, auto });
		};

		render();
		lifetime.add(this.delegate.onDidChangePresentation(() => {
			const current = this.delegate.getModels();
			if (current.length === displayedModels.length && current.every((entry, index) => {
				const displayed = displayedModels[index]!;
				if (delegate.menuOnly) return entry === displayed;
				return modelRefIdentity(entry.model) === modelRefIdentity(displayed.model) && entry.displayName === displayed.displayName;
			})) return;
			const focused = document.activeElement;
			if (!root.contains(focused)) {
				render();
				return;
			}
			render(focused?.closest('[role="slider"]') ? 'effort' : 'models');
		}));
		return lifetime;
	}
}
