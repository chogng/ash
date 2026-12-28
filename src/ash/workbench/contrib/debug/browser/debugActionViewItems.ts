import { addDisposableListener, h, stopEvent } from '../../../../base/browser/dom.js';
import { setupLabelHover } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { observeElementSize } from '../../../../base/browser/observer.js';
import { ActionViewItem, type ActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { appendDropdownIndicator } from '../../../../base/browser/ui/dropdown/dropdown.js';
import type { IAction } from '../../../../base/common/actions.js';
import { Emitter } from '../../../../base/common/event.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { ActionWidgetDropdown } from '../../../../platform/actionWidget/browser/actionWidgetDropdown.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { localize } from '../../../../nls.js';
import { colorCssVariable } from '../../../../platform/theme/common/colorUtils.js';
import { IDebugService, type IDebugConfiguration, type IDebugCompound } from '../common/debug.js';
import { debugStart } from './debugIcons.js';
import { debugIconStartForeground } from './debugColors.js';

/** Title action presentation; the configuration manager owns catalog and selection. */
export class StartDebugActionViewItem extends ActionViewItem {
	private startButton: HTMLButtonElement | undefined;
	private dropdown: ActionWidgetDropdown | undefined;
	private label: HTMLElement | undefined;
	private tabbable = false;
	private readonly enabledChanged = this._register(new Emitter<void>());
	override readonly onDidChangeEnabled = this.enabledChanged.event;

	constructor(
		action: IAction,
		options: ActionViewItemOptions,
		@IDebugService private readonly debug: IDebugService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super(action, options);
		const manager = debug.getConfigurationManager();
		this._register(manager.onDidSelectConfiguration(() => this.update()));
		this._register(debug.onDidChangeConfigurations(() => { this.dropdown?.hide(); this.update(); }));
		this._register(debug.onDidChangeSession(() => this.update()));
	}

	override render(container: HTMLElement): void {
		// This action contains two controls, so the toolbar's fixed icon slot does not apply.
		container.classList.remove('icon');
		container.classList.add('ash-debug-launch-start');
		const start = this.createButton(container, {
			label: this.action.label,
			title: this.action.tooltip,
			icon: debugStart,
			iconOnly: true,
			onClick: () => {
				void Promise.resolve().then(() => this.action.run()).catch(error => {
					if (!isCancellationError(error)) this.notifications.error(error instanceof Error ? error.message : String(error));
				});
			},
		});
		this.startButton = start.element;
		start.element.style.color = `var(${colorCssVariable(debugIconStartForeground)})`;
		const label = this.label = h(container.ownerDocument, 'span');
		label.className = 'ash-debug-configuration-label';
		const dropdown = this.dropdown = this._register(this.instantiationService.createInstance(ActionWidgetDropdown, container, {
			label: localize('debug.configuration', 'Debug configuration'),
			ariaLabel: localize('debug.configuration', 'Debug configuration'),
			labelRenderer: (element: HTMLElement) => {
				element.replaceChildren(label);
				appendDropdownIndicator(element, { compactIndicator: true });
				return null;
			},
			actionProvider: { getActions: () => this.configurationActions() },
			listOptions: {
				showFilter: true,
				filterPlaceholder: localize('debug.searchConfigurations', 'Search configurations'),
				focusFilterOnOpen: true,
				ariaLabel: localize('debug.configuration', 'Debug configuration'),
			},
		}));
		this._register(setupLabelHover(label, dropdown.element));
		dropdown.element.classList.add('ash-debug-configuration');
		this._register(observeElementSize(label, ({ width }) => {
			// Below one text em, even an ellipsis can leave a clipped glyph beside the arrow.
			const fontSize = parseFloat(container.ownerDocument.defaultView!.getComputedStyle(label).fontSize);
			label.classList.toggle('collapsed', width < fontSize);
		}));
		this._register(addDisposableListener(container, 'focusin', () => this.setTabbable(this.tabbable)));
		this._register(addDisposableListener(container, 'keydown', event => {
			if (event.isComposing) return;
			if (event.key === 'ArrowRight' && event.target === this.startButton && !dropdown.element.disabled) {
				stopEvent(event);
				dropdown.element.focus();
			} else if (event.key === 'ArrowLeft' && event.target === dropdown.element && !this.startButton?.disabled) {
				stopEvent(event);
				this.startButton?.focus();
			}
		}));
		this.update();
	}

	override isEnabled(): boolean {
		return this.startButton?.disabled === false || this.dropdown?.element.disabled === false;
	}

	override focus(fromRight = false): void {
		if ((fromRight || this.startButton?.disabled) && !this.dropdown?.element.disabled) this.dropdown?.element.focus();
		else this.startButton?.focus();
	}

	override blur(): void { this.dropdown?.hide(); }

	override setTabbable(tabbable: boolean): void {
		this.tabbable = tabbable;
		if (!this.startButton || !this.dropdown) return;
		const useDropdown = this.startButton.disabled || this.dropdown.element.matches(':focus');
		this.startButton.tabIndex = tabbable && !useDropdown ? 0 : -1;
		this.dropdown.element.tabIndex = tabbable && useDropdown && !this.dropdown.element.disabled ? 0 : -1;
	}

	private configurationActions(): IAction[] {
		const manager = this.debug.getConfigurationManager();
		return manager.getAllConfigurations().map(configuration => {
			const label = this.configurationLabel(configuration);
			return {
				id: configuration.id, label, tooltip: label, enabled: true,
				checked: configuration.id === manager.selectedConfiguration?.id,
				run: () => manager.selectConfiguration(configuration)
			};
		});
	}

	private configurationLabel(configuration: IDebugConfiguration | IDebugCompound): string {
		// Folder names only help when otherwise identical choices belong to different folders.
		const needsFolder = configuration.workspaceFolderName && this.debug.getConfigurationManager().getAllConfigurations().some(
			candidate => candidate.name === configuration.name && candidate.dirId !== configuration.dirId
		);
		const label = needsFolder ? `${configuration.name} — ${configuration.workspaceFolderName}` : configuration.name;
		return 'configurations' in configuration ? localize('debug.compound', '{0} (compound)', label) : label;
	}

	private update(): void {
		if (!this.startButton || !this.dropdown || !this.label) return;
		const selected = this.debug.getConfigurationManager().selectedConfiguration;
		const label = selected ? this.configurationLabel(selected) : localize('debug.noConfigurations', 'No debug configurations');
		this.label.textContent = label;
		this.dropdown.element.setAttribute('aria-label', localize('debug.configurationSelected', 'Debug configuration: {0}', label));
		const wasEnabled = this.isEnabled();
		this.dropdown.setEnabled(selected !== undefined);
		this.startButton.disabled = !selected || this.debug.session?.state === 'starting';
		this.setTabbable(this.tabbable);
		if (wasEnabled !== this.isEnabled()) this.enabledChanged.fire();
	}
}
