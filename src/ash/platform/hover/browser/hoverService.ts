import '../../../base/browser/ui/hover/hover.css';
import type { HoverDelegateSetupOptions, IHoverDelegate, IManagedHover as IBaseManagedHover } from '../../../base/browser/ui/hover/hoverDelegate.js';
import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';
import { Hover, type HoverContent, type HoverOptions, type IDelayedHoverOptions, type IHoverLifecycleOptions } from '../../../base/browser/ui/hover/hover.js';
import { addDisposableListener, closestAcrossShadowRoots, getActiveElement, getComposedEventTarget, getShadowRoot, isElement, isHTMLElement } from '../../../base/browser/dom.js';
import { isModifierKey } from '../../../base/browser/keyboardEvent.js';
import type { Event } from '../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../base/common/lifecycle.js';
import { ContextView, ContextViewHideReason, type IContextViewProvider } from '../../../base/browser/ui/contextview/contextview.js';
import { observeMutations, observeResize } from '../../../base/browser/observer.js';
import { isConfigured, type IConfigurationService } from '../../configuration/common/configuration.js';
import type { IContextMenuService } from '../../contextview/browser/contextView.js';
import type { IContextViewService } from '../../contextview/browser/contextView.js';
import { HoverConfiguration } from '../common/hoverService.js';
import type { ResolvedKeybinding } from '../../../base/common/keybindings.js';
import { KeyChord, KeyCode, KeyMod } from '../../../base/common/keyCodes.js';
import { localize, localize2 } from '../../../nls.js';
import {
	AccessibleContentProvider,
	AccessibleViewProviderId,
	AccessibleViewType,
	AccessibilityVerbositySettingId,
} from '../../accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../accessibility/browser/accessibleViewRegistry.js';
import { Action2, registerAction2 } from '../../actions/common/actions.js';
import type { ServicesAccessor } from '../../instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../keybinding/common/keybindingsRegistry.js';
import { ILayoutService } from '../../layout/browser/layoutService.js';

/** Caller-owned description of one target and its managed Hover content. */
export interface HoverSetupOptions extends HoverDelegateSetupOptions {
	readonly anchor?: HTMLElement;
	readonly setupKeyboardEvents?: boolean;
	readonly dialogLabel?: string;
	readonly menu?: HoverOptions['menu'];
}

/** Handle returned to callers for updating or explicitly controlling a Hover. */
export type IManagedHover = IBaseManagedHover;

/**
 * Coordinates managed Hovers inside one Workbench window.
 *
 * Implementations own product delay policy and global overlay coordination;
 * callers retain ownership of the returned managed Hover handles.
 */
export interface IHoverService extends IHoverDelegate {
	readonly _serviceBrand: undefined;
	setupHover(options: HoverSetupOptions): IManagedHover;
	showHover(options: HoverSetupOptions): IManagedHover;
	/** Shows and focuses the registration on the target or its nearest registered ancestor. */
	showManagedHover(target: HTMLElement): void;
	/** Restores the last live chain, skipping disposed registrations and disconnected targets. */
	showAndFocusLastHover(): void;
	hideHover(): void;
}

export const IHoverService = createServiceIdentifier<IHoverService>('hoverService');

const InstantHoverWindowMs = 200;
const PointerHoverResumeDistance = 2;
let nextHoverServiceId = 0;

interface HoverServiceOptions {
	readonly submenuHoverDelay?: number;
	readonly defaultMenuHoverDelay?: number;
	readonly submenuPointerIntent?: boolean;
	/** Additional containers belonging to this service's window group. */
	readonly onDidOpenWindow?: Event<{ readonly container: HTMLElement; readonly onDidClose: Event<void>; }>;
	readonly lookupKeybinding?: (commandId: string, target: HTMLElement) => ResolvedKeybinding | undefined;
	/** Adopt native text hints from controls inside the window's container. */
	readonly manageTitles?: boolean;
}

/** Browser implementation of the window-scoped Workbench Hover policy. */
export class HoverService extends Disposable implements IHoverService {
	declare readonly _serviceBrand: undefined;
	private readonly managedHovers = new Set<ManagedHover>();
	private readonly configurationService: IConfigurationService;
	private readonly contextViewService: IContextViewService;
	private activeHover: ManagedHover | undefined;
	private lastHoverPath: readonly ManagedHover[] = [];
	private contextMenuVisible = false;
	private readonly keyboardInput = new WeakSet<Document>();
	private pointerHoverSuppressed = false;
	private pointerActivationPosition: { readonly x: number; readonly y: number; } | undefined;
	private lastGroupId: string | undefined;
	private lastHideTime = 0;

	constructor(
		configurationService: IConfigurationService,
		contextViewService: IContextViewService,
		contextMenuService: IContextMenuService,
		private readonly options: HoverServiceOptions = {},
	) {
		super();
		this.configurationService = configurationService;
		this.contextViewService = contextViewService;
		this._register(this.registerWindow(contextViewService.container));
		if (options.onDidOpenWindow) {
			const windows = this._register(new DisposableMap<HTMLElement, DisposableStore>());
			this._register(options.onDidOpenWindow(({ container, onDidClose }) => {
				const listeners = windows.set(container, new DisposableStore());
				listeners.add(this.registerWindow(container));
				listeners.add(onDidClose(() => windows.deleteAndDispose(container)));
			}));
		}
		this._register(contextMenuService.onDidShowContextMenu(() => {
			this.contextMenuVisible = true;
			this.hideAllHovers();
		}));
		this._register(contextMenuService.onDidHideContextMenu(() => {
			this.contextMenuVisible = false;
		}));
		this._register(toDisposable(() => {
			for (const hover of [...this.managedHovers]) hover.dispose();
		}));
		const serviceId = nextHoverServiceId++;
		for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
			this._register(AccessibleViewRegistry.register({
				type,
				priority: 95,
				name: `hover-${serviceId}-${type}`,
				getProvider: accessor => {
					if (accessor.get(IHoverService) !== this || !this.activeHover?.domNode) {
						return undefined;
					}
					if (type === AccessibleViewType.Help &&
						!this.activeHover.domNode.contains(getActiveElement(this.activeHover.target.ownerDocument))) {
						return undefined;
					}
					const node = this.activeHover.domNode;
					const text = (node.role === 'tooltip' ? node.getAttribute('aria-label') : null) ?? node.textContent ?? '';
					if (!text.trim()) { return undefined; }
					return new AccessibleContentProvider(AccessibleViewProviderId.Hover, { type }, () => type === AccessibleViewType.View
						? text
						: localize('hover.accessibilityHelp', 'Hover\nUse <keybinding:workbench.action.showHover> to show or focus the hint for the focused control. Tab and Shift+Tab move between actions. Escape closes the current hint and returns focus. Hold Alt or Option while moving the pointer to keep a hint open. Use <keybinding:editor.action.accessibleView> to read its content.'),
						() => this.showAndFocusLastHover(), AccessibilityVerbositySettingId.Hover);
				},
			}));
		}
	}

	/** Share pointer suppression and tooltip policy with an auxiliary workbench window. */
	private registerWindow(container: HTMLElement): IDisposable {
		const listeners = new DisposableStore();
		const ownerDocument = container.ownerDocument;
		if (this.options.manageTitles) this.manageTitles(container, listeners);
		listeners.add(addDisposableListener(ownerDocument, 'keydown', event => {
			if (event.isComposing || isModifierKey(event)) return;
			if (event.key === 'Escape') this.keyboardInput.delete(ownerDocument);
			else this.keyboardInput.add(ownerDocument);
		}, true));
		listeners.add(addDisposableListener(ownerDocument, 'pointerdown', (event) => {
			this.keyboardInput.delete(ownerDocument);
			const target = getComposedEventTarget(event);
			if (isElement(target) && closestAcrossShadowRoots(target, '.ash-hover, .ash-hover-menu')) return;
			this.pointerHoverSuppressed = true;
			this.pointerActivationPosition = { x: event.clientX, y: event.clientY };
			// A menu opened from a hover must keep its shield until the dismissal click.
			if (!ContextView.isPointerShield(target)) this.hideAllHovers();
			this.lastGroupId = undefined;
			this.lastHideTime = 0;
		}, true));
		listeners.add(addDisposableListener(ownerDocument, 'pointermove', (event) => {
			const activationPosition = this.pointerActivationPosition;
			if (event.buttons !== 0 || !activationPosition) return;
			const deltaX = event.clientX - activationPosition.x;
			const deltaY = event.clientY - activationPosition.y;
			if (deltaX * deltaX + deltaY * deltaY <= PointerHoverResumeDistance * PointerHoverResumeDistance) return;
			this.pointerHoverSuppressed = false;
			this.pointerActivationPosition = undefined;
		}, true));
		return listeners;
	}

	/** Bind before pointerenter or focusin reaches the control, including dynamically rendered rows. */
	private manageTitles(container: HTMLElement, listeners: DisposableStore): void {
		const interaction = listeners.add(new DisposableStore());
		let current: HTMLElement | undefined;
		const activate = (event: globalThis.Event) => {
			if (current && !current.isConnected) interaction.clear();
			const source = event.target;
			if (!isElement(source)) return;
			const target = source.closest('[title]');
			if (!isHTMLElement(target) || !target.title || target === current || !container.contains(target) || target.matches('iframe, webview')) return;
			interaction.clear();
			current = target;
			let title = target.title;
			target.removeAttribute('title');
			let over = event.type === 'pointerover';
			let focused = event.type === 'focusin';
			const release = () => {
				if (!over && !focused && !hover?.visible) interaction.clear();
			};
			// Explicit registrations (including rich previews) own their content and timing.
			const content = () => target.isConnected ? title : undefined;
			const hover = this.findManagedHover(source, target) ? undefined : interaction.add(this.setupHover({
				target, content, appearance: { compact: true }, onDidHide: release,
			}));
			interaction.add(addDisposableListener(target, 'pointerenter', () => { over = true; }));
			interaction.add(addDisposableListener(target, 'pointerleave', () => { over = false; release(); }));
			interaction.add(addDisposableListener(target, 'focusin', () => { focused = true; }));
			interaction.add(addDisposableListener(target, 'focusout', () => { focused = false; release(); }));

			// An empty title suppresses inherited browser hints. Watch only this control so
			// recycled rows and status changes can update or clear the hint mid-interaction.
			const observer = interaction.add(new MutableDisposable<IDisposable>());
			const suppress = () => {
				observer.clear();
				target.title = '';
				observer.value = observeMutations(target, () => {
					title = target.title;
					if (!title) { interaction.clear(); return; }
					suppress();
					hover?.update(content);
				}, { attributeFilter: ['title'] });
			};
			suppress();
			interaction.add(toDisposable(() => {
				current = undefined;
				if (title && target.getAttribute('title') === '') target.title = title;
			}));
		};
		listeners.add(addDisposableListener(container, 'pointerover', activate, true));
		listeners.add(addDisposableListener(container, 'focusin', activate, true));
	}

	setupHover(options: HoverSetupOptions): IManagedHover {
		return this.createManagedHover(options);
	}

	public setupDelayedHover(target: HTMLElement, hoverOptions: (() => IDelayedHoverOptions) | IDelayedHoverOptions, lifecycleOptions?: IHoverLifecycleOptions): IDisposable {
		return this.createManagedHover({
			target,
			content: typeof hoverOptions === 'function' ? undefined : hoverOptions.content,
			appearance: typeof hoverOptions === 'function' ? lifecycleOptions?.appearance : hoverOptions.appearance,
			commandId: lifecycleOptions?.commandId,
			groupId: lifecycleOptions?.groupId,
			delay: lifecycleOptions?.reducedDelay ? 'reduced' : undefined,
			setupKeyboardEvents: lifecycleOptions?.setupKeyboardEvents,
		}, typeof hoverOptions === 'function' ? hoverOptions : () => hoverOptions);
	}

	private createManagedHover(options: HoverSetupOptions, getHoverOptions?: () => IDelayedHoverOptions): IManagedHover {
		let managed!: ManagedHover;
		const menuScope = () => options.allowInMenu ? ContextView.getContainingMenu(options.target) : undefined;
		const viewLifetime = new DisposableStore();
		const nestedView = viewLifetime.add(new MutableDisposable<ContextView>());
		const nestedListeners = viewLifetime.add(new MutableDisposable<DisposableStore>());
		const provider: IContextViewProvider = {
			show: viewOptions => {
				const parent = this.findContainingHover(options.target, managed);
				managed.parent = parent;
				const scope = parent ? undefined : menuScope() ?? ContextView.getHoverScope(options.target);
				if (!parent && !scope) { return this.contextViewService.show(viewOptions); }
				if (scope && !scope.contains(options.target)) { return false; }
				for (const hover of this.managedHovers) {
					if (hover !== managed && hover.parent === parent && (parent || hover.visible)) { hover.hide(); }
				}
				const listeners = nestedListeners.value = new DisposableStore();
				if (scope) {
					// A scoped hover shares its parent's lifetime without replacing it.
					nestedView.value = new ContextView(scope.element);
					listeners.add(scope.onDidHide(() => managed.hide()));
				} else {
					const parentContent = parent!.domNode!;
					nestedView.value = new ContextView(parentContent.parentElement!.parentElement!);
					// Changing card height can move the child anchor without changing the anchor's size.
					listeners.add(observeResize(parentContent, () => nestedView.value?.layout()));
				}
				let layer = 1;
				for (let ancestor = parent?.parent; ancestor; ancestor = ancestor.parent) { layer++; }
				return nestedView.value.show({ ...viewOptions, layer });
			},
			hide: () => nestedView.value ? nestedView.value.hide() : this.contextViewService.hide(),
			layout: () => nestedView.value ? nestedView.value.layout() : this.contextViewService.layout(),
		};
		const { commandId, target, keybinding } = options;
		const lookup = this.options.lookupKeybinding;
		const waitForPointerRest = !options.menu && options.persistence !== 'sticky' && options.delay !== 'instant';
		managed = new ManagedHover({
			viewLifetime,
			hover: new Hover({
				target: options.target,
				anchor: options.anchor,
				content: options.content,
				appearance: options.appearance,
				getHoverOptions,
				getKeybinding: keybinding ? () => keybinding : commandId && lookup ? () => lookup(commandId, options.keybindingTarget ?? target) : undefined,
				delayMs: () => this.resolveDelay(options.delay, options.groupId, options.menu ? this.options.defaultMenuHoverDelay : undefined),
				waitForPointerRest,
				focusHoverEnabled: waitForPointerRest ? () => this.keyboardInput.has(target.ownerDocument) : undefined,
				isNestedTrigger: waitForPointerRest ? source =>
					source !== target && isElement(source) && this.findManagedHover(source, target)?.target !== target : undefined,
				persistence: options.persistence,
				enabled: () => !this.contextMenuVisible || !!menuScope(),
				pointerHoverEnabled: () => !this.pointerHoverSuppressed,
				anchorAlignment: options.anchorAlignment,
				anchorAxisAlignment: options.anchorAxisAlignment,
				anchorPosition: options.anchorPosition,
				gap: options.gap,
				contextViewProvider: provider,
				isTargetWithin: target => this.containsDescendant(managed, target),
				setupKeyboardEvents: options.setupKeyboardEvents,
				trapFocus: options.trapFocus,
				dialogLabel: options.dialogLabel,
				menu: options.menu,
			}),
			groupId: options.groupId,
			onDidShow: () => this.didShow(managed),
			onDidHide: reason => {
				nestedListeners.clear();
				nestedView.clear();
				this.didHide(managed, reason);
				options.onDidHide?.();
			},
			onDispose: () => this.release(managed),
		});
		this.managedHovers.add(managed);
		return managed;
	}

	private findContainingHover(target: HTMLElement, current: ManagedHover): ManagedHover | undefined {
		let parent: ManagedHover | undefined;
		for (const hover of this.managedHovers) {
			if (hover !== current && hover.visible && hover.domNode?.contains(target) &&
				(!parent || parent.domNode?.contains(hover.domNode))) {
				parent = hover;
			}
		}
		return parent;
	}

	private containsDescendant(parent: ManagedHover, target: Node): boolean {
		for (const hover of this.managedHovers) {
			if (!hover.visible || !hover.domNode?.contains(target)) { continue; }
			for (let ancestor = hover.parent; ancestor; ancestor = ancestor.parent) {
				if (ancestor === parent) { return true; }
			}
		}
		return false;
	}

	showHover(options: HoverSetupOptions): IManagedHover {
		const hover = this.setupHover({ ...options, delay: 'instant' });
		hover.show();
		return hover;
	}

	private findManagedHover(target: Element, boundary?: HTMLElement): ManagedHover | undefined {
		for (let element: Element | null = target; element; element = element.parentElement ?? getShadowRoot(element)?.host ?? null) {
			for (const hover of this.managedHovers) {
				if (hover.target === element) return hover;
			}
			if (element === boundary) break;
		}
		return undefined;
	}

	showManagedHover(target: HTMLElement): void {
		this.findManagedHover(target)?.show(true);
	}

	showAndFocusLastHover(): void {
		// Restore ancestors first: their content owns the targets of nested hints.
		const path = this.lastHoverPath;
		let lastShown: ManagedHover | undefined;
		for (const hover of path) {
			if (!this.managedHovers.has(hover) || !hover.target.isConnected) { continue; }
			hover.show();
			if (hover.visible) { lastShown = hover; }
		}
		lastShown?.show(true);
	}

	hideHover(): void {
		// Registrations can be waiting without an active view. Dismissal cancels those timers too.
		for (const hover of this.managedHovers) {
			if (!hover.visible) { hover.hide(); }
		}
		this.activeHover?.hide();
	}

	private hideAllHovers(): void {
		for (const hover of this.managedHovers) { hover.hide(); }
	}

	get submenuHoverDelay(): number | undefined {
		const delay = this.options.submenuHoverDelay;
		return delay === undefined ? undefined : this.resolveDelay(undefined, undefined, delay);
	}

	get submenuPointerIntent(): boolean | undefined {
		return this.options.submenuPointerIntent;
	}

	private resolveDelay(delay?: HoverSetupOptions['delay'], groupId?: string, fallback?: number): number {
		if (delay === 'instant' || this.shouldSkipDelay(groupId)) return 0;
		if (typeof delay === 'number') return delay;
		const key = delay === 'reduced' ? HoverConfiguration.reducedDelay : HoverConfiguration.delay;
		if (fallback !== undefined) {
			const setting = this.configurationService.inspect<number>(key);
			if (!isConfigured(setting) && setting.memoryValue === undefined && setting.policyValue === undefined) {
				return fallback;
			}
			return setting.value ?? fallback;
		}
		return this.configurationService.getValue<number>(key);
	}

	private shouldSkipDelay(groupId: string | undefined): boolean {
		if (groupId === undefined) return false;
		if (this.activeHover?.groupId === groupId) return true;
		return this.lastGroupId === groupId &&
			Date.now() - this.lastHideTime <= InstantHoverWindowMs;
	}

	private didShow(hover: ManagedHover): void {
		this.activeHover = hover;
		const path = [hover];
		for (let ancestor = hover.parent; ancestor; ancestor = ancestor.parent) { path.unshift(ancestor); }
		this.lastHoverPath = path;
	}

	private didHide(hover: ManagedHover, reason: ContextViewHideReason | undefined): void {
		for (const child of this.managedHovers) {
			if (child.parent === hover) { child.hide(); }
		}
		if (this.activeHover === hover) { this.activeHover = hover.parent?.visible ? hover.parent : undefined; }
		if (!this.activeHover) {
			this.lastGroupId = reason === ContextViewHideReason.Escape ? undefined : hover.groupId;
			this.lastHideTime = Date.now();
		}
		hover.parent = undefined;
	}

	private release(hover: ManagedHover): void {
		// A visible hover already reported its dismissal. Replacing an unseen
		// toolbar button must not start the group's instant-hover interval.
		this.managedHovers.delete(hover);
		this.lastHoverPath = this.lastHoverPath.filter(entry => entry !== hover);
	}
}

registerAction2(class ShowHoverAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.showHover',
			title: localize2('hover.show', 'Show or focus hover'),
			f1: true,
			keybinding: {
				primary: KeyChord(KeyMod.CtrlCmd | KeyCode.KeyK, KeyMod.CtrlCmd | KeyCode.KeyI),
				weight: KeybindingWeight.EditorCore,
			},
		});
	}

	public override run(accessor: ServicesAccessor): void {
		const target = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument);
		if (isHTMLElement(target)) { accessor.get(IHoverService).showManagedHover(target); }
	}
});

interface ManagedHoverOptions {
	readonly hover: Hover;
	readonly viewLifetime: DisposableStore;
	readonly groupId?: string;
	readonly onDidShow: () => void;
	readonly onDidHide: (reason: ContextViewHideReason | undefined) => void;
	readonly onDispose: () => void;
}

class ManagedHover extends Disposable implements IManagedHover {
	readonly groupId: string | undefined;
	public parent: ManagedHover | undefined;
	private readonly hover: Hover;

	constructor(options: ManagedHoverOptions) {
		super();
		this.groupId = options.groupId;
		this._register(options.viewLifetime);
		this.hover = this._register(options.hover);
		this._register(this.hover.onDidShow(options.onDidShow));
		this._register(this.hover.onDidHide(options.onDidHide));
		this._register(toDisposable(options.onDispose));
	}

	get visible(): boolean {
		return this.hover.visible;
	}

	get domNode(): HTMLElement | undefined {
		return this.hover.domNode;
	}

	get target(): HTMLElement {
		return this.hover.element;
	}

	protected override disposeCore(): void {
		this.hover.hide();
		super.disposeCore();
	}

	show(focus?: boolean): void {
		this.hover.show(focus);
	}

	hide(): void {
		this.hover.hide();
	}

	update(content: HoverContent): void {
		this.hover.update(content);
	}
}
