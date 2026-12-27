import { addDisposableListener, getActiveElement, h, isHTMLElement } from '../../../../../base/browser/dom.js';
import { GlobalPointerMoveMonitor } from '../../../../../base/browser/globalPointerMoveMonitor.js';
import { observeResize } from '../../../../../base/browser/observer.js';
import { getHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegate.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { clamp } from '../../../../../base/common/numbers.js';
import { autorun, observableFromEvent, type IObservable } from '../../../../../base/common/observable.js';
import { localize, localize2 } from '../../../../../nls.js';
import {
	AccessibleContentProvider,
	AccessibleViewProviderId,
	AccessibleViewType,
	AccessibilityVerbositySettingId,
	IAccessibleViewService,
} from '../../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { Action2, MenusRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { MenuActivityBar } from '../../../../browser/parts/activitybar/menuActivityBar.js';
import { SessionsCodeEditorContext } from '../../../../common/contextkeys.js';
import { SessionsConfiguration } from '../../../../services/sessions/common/configuration.js';
import { Menus, SessionActivityBarVisibleContext } from '../menus.js';

const initialOffset = 4;
// Keep the floating strip above the composer footer.
const bottomClearance = 30;

/** Places the Code tool commands next to the conversation while that host is visible. */
export class SessionActivityBar extends Disposable {
	private readonly drag = this._register(new GlobalPointerMoveMonitor());

	constructor(
		container: HTMLElement,
		column: HTMLElement | undefined,
		conversationVisible: IObservable<boolean>,
		focusConversation: () => void,
		@IInstantiationService instantiationService: IInstantiationService,
		@IConfigurationService configuration: IConfigurationService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IAccessibleViewService accessibleViewService: IAccessibleViewService,
	) {
		super();
		const setting = SessionsConfiguration.showSessionActivityBar;
		const label = localize('sessions.sessionActivityBar.title', 'Session Activity Bar');
		const visible = SessionActivityBarVisibleContext.bindTo(contextKeys);
		this._register(toDisposable(() => visible.reset()));
		const strip = h(container.ownerDocument, 'div');
		strip.className = 'ash-session-activity-strip';
		container.append(strip);
		this._register(toDisposable(() => strip.remove()));
		this.registerDragHandle(container, strip);
		const bar = this._register(instantiationService.createInstance(MenuActivityBar, strip, {
			menuId: Menus.SessionActivityBar,
			contextMenuId: Menus.SessionActivityBarContext,
			contextMenuTarget: strip,
			ariaLabel: label,
		}));
		if (column) {
			const fixed = SessionsConfiguration.sessionActivityBarFixedColumn;
			const docked = contextKeys.createKey<boolean>('sessions.sessionActivityBarDocked', false);
			this._register(toDisposable(() => docked.reset()));
			const updatePosition = () => {
				const value = configuration.getValue<boolean>(fixed);
				docked.set(value);
				const host = value ? column : container;
				if (host === strip.parentElement) return;
				const active = getActiveElement(container.ownerDocument);
				this.drag.stopMonitoring(true);
				host.append(strip);
				if (value) strip.style.removeProperty('top');
				if (isHTMLElement(active) && strip.contains(active)) active.focus({ preventScroll: true });
			};
			updatePosition();
			this._register(configuration.onDidChangeConfiguration(event => {
				if (event.affectsConfiguration(fixed)) updatePosition();
			}));
			this._register(MenusRegistry.appendMenuItem(Menus.SessionActivityBarContext, {
				title: localize2('sessions.sessionActivityBar.position', 'Position'),
				submenu: Menus.SessionActivityBarPosition,
				group: 'position',
			}));
			for (const [isDocked, title] of [
				[true, localize2('sessions.sessionActivityBar.docked', 'Docked')],
				[false, localize2('sessions.sessionActivityBar.floating', 'Floating')],
			] as const) {
				this._register(registerAction2(class extends Action2 {
					constructor() {
						super({
							id: isDocked ? 'ash.sessions.dockSessionActivityBar' : 'ash.sessions.floatSessionActivityBar',
							title,
							toggled: ContextKeyExpr.equals('sessions.sessionActivityBarDocked', isDocked),
							menu: { id: Menus.SessionActivityBarPosition, order: isDocked ? 0 : 1 },
						});
					}

					override run(): Promise<void> {
						return configuration.updateValue(fixed, isDocked);
					}
				}));
			}
		}
		const verbosity = AccessibilityVerbositySettingId.SessionsActivityBar;
		const scopedContext = this._register(contextKeys.createScoped(bar.element));
		scopedContext.createKey('sessionActivityBarFocused', true);
		this._register(AccessibleViewRegistry.register({
			type: AccessibleViewType.Help,
			priority: 100,
			name: 'sessionActivityBarHelp',
			when: ContextKeyExpr.has('sessionActivityBarFocused'),
			getProvider: () => {
				const focused = getActiveElement(bar.element.ownerDocument);
				return new AccessibleContentProvider(
					AccessibleViewProviderId.SessionsActivityBar,
					{ type: AccessibleViewType.Help },
					() => localize('sessions.sessionActivityBar.help', 'Use Tab to reach the Session Activity Bar. Use Up and Down Arrow to move between tools, and Enter or Space to open or close the focused tool. Press Shift+F10 to dock, float, or hide the activity bar.'),
					() => {
						if (isHTMLElement(focused) && !bar.element.hidden) focused.focus();
					},
					verbosity,
				);
			},
		}));
		const updateHelpHint = (): void => {
			const hint = accessibleViewService.getOpenAriaHint(verbosity);
			if (hint) bar.element.setAttribute('aria-description', hint);
			else bar.element.removeAttribute('aria-description');
		};
		updateHelpHint();
		const enabled = observableFromEvent(this, configuration.onDidChangeConfiguration, () => configuration.getValue<boolean>(setting));
		this._register(autorun(reader => {
			visible.set(conversationVisible.read(reader) && enabled.read(reader));
		}));
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(verbosity)) updateHelpHint();
		}));
		this._register(registerAction2(class ToggleSessionActivityBar extends Action2 {
			constructor() {
				super({
					id: 'ash.sessions.toggleSessionActivityBar',
					title: localize2('sessions.sessionActivityBar.toggle', 'Toggle Session Activity Bar'),
					f1: true,
					precondition: SessionsCodeEditorContext.isEqualTo(true),
					menu: { id: Menus.SessionActivityBarContext },
				});
			}

			override async run(accessor: ServicesAccessor): Promise<void> {
				if (contextKeys.getValue(SessionsCodeEditorContext.key) !== true) return;
				const configuration = accessor.get(IConfigurationService);
				const show = !configuration.getValue<boolean>(setting);
				const document = bar.element.ownerDocument;
				const focusedBar = !show && bar.element.contains(getActiveElement(document));
				await configuration.updateValue(setting, show);
				if (focusedBar && getActiveElement(document) === document.body) focusConversation();
			}
		}));
	}

	private registerDragHandle(container: HTMLElement, strip: HTMLElement): void {
		const grip = h(container.ownerDocument, 'div', { className: 'ash-session-activity-grip' });
		grip.setAttribute('aria-hidden', 'true');
		strip.append(grip);
		this._register(getHoverDelegate().setupDelayedHover(grip, {
			content: localize('sessions.sessionActivityBar.dragHandle', 'Drag to move. Double-click to reset the position.'),
		}));

		let fromBottom = false;
		let distance = initialOffset;
		const maximum = () => Math.max(0, container.clientHeight - strip.offsetHeight - bottomClearance);
		const offset = (limit: number) => clamp(fromBottom ? limit - distance : distance, 0, limit);
		const position = () => {
			if (strip.parentElement === container) strip.style.top = `${offset(maximum())}px`;
		};
		this._register(observeResize([container, strip], position));
		this._register(addDisposableListener(grip, 'dblclick', () => {
			fromBottom = false;
			distance = initialOffset;
			position();
		}));
		this._register(addDisposableListener(grip, 'pointerdown', event => {
			if (event.button !== 0 || strip.parentElement !== container) return;
			event.preventDefault();
			event.stopPropagation();
			const start = offset(maximum());
			grip.classList.add('dragging');
			this.drag.startMonitoring(grip, event.pointerId, event.buttons, move => {
				fromBottom = false;
				distance = start + move.clientY - event.clientY;
				position();
			}, () => {
				grip.classList.remove('dragging');
				// Resizing the window should preserve the gap to the nearer edge.
				const limit = maximum();
				const top = offset(limit);
				fromBottom = top > limit / 2;
				distance = fromBottom ? limit - top : top;
			}, event.pointerType);
		}));
	}
}
