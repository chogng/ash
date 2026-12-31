import './media/mobileWorkbench.css';
import { addDisposableListener, h, type IDimension } from '../../base/browser/dom.js';
import { registerOverlayPresentation } from '../../base/browser/ui/contextview/overlay.js';
import { onUnexpectedError } from '../../base/common/errors.js';
import { Emitter } from '../../base/common/event.js';
import { MutableDisposable, toDisposable, type IDisposable } from '../../base/common/lifecycle.js';
import { autorun } from '../../base/common/observable.js';
import { IInstantiationService } from '../../platform/instantiation/common/instantiation.js';
import { BrowserLayoutService } from '../../platform/layout/browser/layoutService.js';
import type { Part } from '../../workbench/browser/part.js';
import { SessionChangesEditor } from '../../workbench/contrib/sessionChanges/browser/sessionChangesEditor.js';
import { MainEditorPart } from './parts/editorPart.js';
import { ICustomViewService } from '../../workbench/contrib/sessions/browser/customView.js';
import { ISessionsService } from '../../workbench/contrib/sessions/browser/sessionsService.js';
import { referenceForSelection, referenceKey } from '../../workbench/services/sessions/browser/visibleSessions.js';
import { IAgentWindowService } from '../../workbench/services/sessions/common/agentWindowService.js';
import { Position } from '../../workbench/services/layout/browser/layoutService.js';
import type { SessionsPartId } from './layoutPolicy.js';
import { MobileNavigationStack } from './mobileNavigationStack.js';
import { MobileTitlebarPart, type MobileSurface } from './parts/mobile/mobileTitlebarPart.js';
import { MobileOverlayPresentation } from './parts/mobile/mobileOverlayPresentation.js';
import { MobileVisualViewport } from './parts/mobile/mobileVisualViewport.js';
import { registerTitleService } from './titleService.js';
import { Workbench, IAgentWorkbenchLayoutService, type IWorkbenchOptions, type SessionsPartVisibilityChangeEvent } from './workbench.js';
import type { WorkbenchCreator } from './workbenchFactory.js';

/** A web presentation fixed for the lifetime of this window, including rotation. */
export class MobileWorkbench extends Workbench {
	static create(...[options, themes, storage, logger, files]: Parameters<WorkbenchCreator>): MobileWorkbench {
		const workbench = new MobileWorkbench(options.workspaceSelection, logger);
		workbench.startup(MobileWorkbenchLayout, options, themes, storage, files);
		return workbench;
	}

	static readonly registerTitleService: IWorkbenchOptions['registerTitleService'] = (container, productName, services) => {
		registerTitleService(container, productName, services, (root, _options, scope) => {
			const layout = scope.get(IAgentWorkbenchLayoutService);
			if (!(layout instanceof MobileWorkbenchLayout)) throw new Error('Expected mobile window layout');
			return scope.createInstance(MobileTitlebarPart, root, () => layout.navigate());
		});
	};
}

/** Lays out one retained Part below the header. Temporary coverage never closes a pane. */
export class MobileWorkbenchLayout extends BrowserLayoutService implements IAgentWorkbenchLayoutService {
	readonly isPhoneLayout = true;
	private returnFocus?: HTMLElement;
	private readonly shell: HTMLElement;
	private readonly navigation: MobileNavigationStack;
	private readonly drawer = this._register(new MutableDisposable());
	private readonly detail = this._register(new MutableDisposable());
	private readonly changes = this._register(new Emitter<SessionsPartVisibilityChangeEvent>());
	readonly onDidChangePartVisibility = this.changes.event;
	private readonly unavailable = new Set<SessionsPartId>(['auxiliarybar']);
	private parts?: ReadonlyMap<SessionsPartId, Part>;
	private header?: MobileTitlebarPart;
	private current?: MobileSurface;
	private primary: 'sessions' | 'editor' = 'sessions';
	private custom?: 'customView' | 'editor';
	private editorRequested = false;
	private sidebarRequested = false;
	private depth = 0;
	private suppressed = 0;
	private leaving = false;

	constructor(
		container: HTMLElement,
		options: { focus: () => void; },
		@IInstantiationService private readonly services: IInstantiationService,
	) {
		super({ root: container, focus: options.focus });
		container.classList.add('mobile-workbench');
		const win = container.ownerDocument.defaultView!;
		this._register(new MobileVisualViewport(container));
		this.shell = h(container.ownerDocument, 'div', { className: 'ash-sessions-workbench-layout ash-mobile-layout' });
		container.append(this.shell);
		this._register(toDisposable(() => this.shell.remove()));
		this.navigation = this._register(new MobileNavigationStack(win));
		this._register(registerOverlayPresentation(container, new MobileOverlayPresentation(this.navigation)));
		this._register(addDisposableListener(win, 'keydown', event => {
			if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
			if (container.ownerDocument.querySelector('dialog[open], [aria-modal="true"]:not([hidden])')) return;
			if (this.navigation.back()) event.preventDefault();
		}));
	}

	override get mainContainerOffset() {
		const top = this.header?.minimumHeight ?? 0;
		return { top, quickInputTop: top };
	}

	createWorkbenchLayout(parts: ReadonlyMap<SessionsPartId, Part>): void {
		const header = parts.get('titlebar');
		if (!(header instanceof MobileTitlebarPart)) throw new Error('Expected phone title bar');
		this.parts = parts;
		this.header = header;
		const editor = parts.get('editor');
		if (editor instanceof MainEditorPart) {
			this._register(editor.onDidChangeEditors(() => this.updateReview()));
		}
		const selection = this.services.get(ISessionsService).gridHost.selection;
		const conversation = selection.map(value => value && referenceKey(referenceForSelection(value)));
		this._register(autorun(reader => {
			conversation.read(reader);
			this.navigation.dismissTransient();
		}));
		for (const part of parts.values()) this.shell.append(part.domNode);
		this.render();
	}

	override layout(dimension?: IDimension): void {
		super.layout(dimension);
		this.layoutSurface();
	}

	private layoutSurface(): void {
		if (!this.header || !this.current) return;
		const { width, height } = this.mainContainerDimension;
		const inset = this.shell.ownerDocument.defaultView!.getComputedStyle(this.shell);
		const innerWidth = Math.max(0, width - parseFloat(inset.paddingLeft) - parseFloat(inset.paddingRight));
		const innerHeight = Math.max(0, height - parseFloat(inset.paddingTop) - parseFloat(inset.paddingBottom));
		const bar = this.header.minimumHeight;
		this.header.layout({ width: innerWidth, height: bar });
		this.parts!.get(this.current)!.layout({ width: innerWidth, height: Math.max(0, innerHeight - bar) });
	}

	private updateReview(): void {
		const editor = this.parts?.get('editor');
		if (!(editor instanceof MainEditorPart) || !this.header) return;
		const pane = this.current === 'editor' ? editor.activePane : undefined;
		const review = pane instanceof SessionChangesEditor ? pane : undefined;
		if (review === this.header.review.get()) return;
		editor.activeGroup.setTitleVisible(!review);
		this.header.review.set(review);
	}

	private render(): void {
		if (!this.parts || this.depth || !this.header) return;
		const content = this.custom === 'customView' ? 'customview'
			: this.custom || this.primary === 'editor' || !this.isPartAvailable('sessions') || this.isPartRequested('editor') ? 'editor' : 'sessions';
		const next = this.isPartRequested('sidebar') ? 'sidebar' : content;
		if (content === 'sessions') this.detail.clear();
		else if (!this.detail.value) {
			// A restored editor may arrive underneath an already open drawer.
			this.drawer.clear();
			this.detail.value = this.navigation.push(() => { void this.closeDetail().catch(onUnexpectedError); });
		}
		if (next !== 'sidebar') this.drawer.clear();
		else if (!this.drawer.value) this.drawer.value = this.navigation.push(() => this.hidePart('sidebar'));
		const previous = this.current;
		if (previous === next) return;
		const restoreFocus = previous && this.parts.get(previous)?.domNode.contains(this.shell.ownerDocument.activeElement);
		if (previous === 'sessions' && next === 'editor') {
			const active = this.shell.ownerDocument.activeElement;
			this.returnFocus = active instanceof HTMLElement && this.shell.contains(active) ? active : undefined;
		}
		const leavingReview = !!this.header.review.get();
		this.current = next;
		this.updateReview();
		this.header.setSurface(next);
		for (const [id, part] of this.parts) {
			if (id === 'titlebar') continue;
			const visible = id === next;
			if (!previous || previous === id || visible) part.setVisible(visible);
		}
		this.layoutSurface();
		if (next === 'sessions' && leavingReview && this.returnFocus?.isConnected) this.returnFocus.focus({ preventScroll: true });
		else if (restoreFocus || leavingReview) this.header.focusNavigation();
		if (next === 'sessions') this.returnFocus = undefined;
		if (previous) this.changes.fire({ partId: previous, visible: false });
		this.changes.fire({ partId: next, visible: true });
	}

	navigate(): void {
		if (!this.navigation.back()) this.toggleSidebar();
	}

	private async closeDetail(): Promise<void> {
		if (this.leaving) return;
		this.leaving = true;
		try {
			if (this.custom) {
				const views = this.services.get(ICustomViewService);
				const opening = views.activeCustomViewOpen.get();
				if (opening?.descriptor.confirmLeave && !await opening.descriptor.confirmLeave()) return;
				if (!this.isDisposed && opening === views.activeCustomViewOpen.get()) views.hideCustomView();
			} else if (this.primary === 'editor' || !this.isPartAvailable('sessions')) {
				const sessions = this.services.get(ISessionsService);
				if (sessions.canNavigateBack) await sessions.openPreviousSession();
				else await this.services.get(IAgentWindowService).open('chat');
			} else {
				this.hidePart('editor');
			}
		} finally {
			this.leaving = false;
		}
	}

	updateParts(update: () => void): void {
		this.depth++;
		try { update(); }
		finally { this.depth--; this.render(); }
	}

	getSideBarPosition(): Position { return Position.LEFT; }
	isPartVisible(id: SessionsPartId): boolean { return id === 'titlebar' || this.current === id; }
	isPartAvailable(id: SessionsPartId): boolean { return !this.unavailable.has(id); }
	isPartRequested(id: 'sidebar' | 'editor' | 'auxiliarybar'): boolean {
		return this.isPartAvailable(id) && (id === 'sidebar' ? this.sidebarRequested : id === 'editor' && this.editorRequested);
	}

	setPartAvailable(id: 'sidebar' | 'editor' | 'sessions' | 'auxiliarybar', available: boolean): void {
		if (id === 'auxiliarybar') return;
		if (available) this.unavailable.delete(id);
		else this.unavailable.add(id);
		this.render();
	}

	setCustomViewVisible(visible: boolean, host: 'customView' | 'editor' = 'customView'): void {
		this.custom = visible ? host : undefined;
		if (visible) this.sidebarRequested = false;
		this.render();
	}

	setPrimaryPart(id: 'sessions' | 'editor'): void { this.primary = id; this.render(); }
	toggleSidebar(): void { this.setRequested('sidebar', !this.sidebarRequested); }
	showPart(id: SessionsPartId): void { this.setRequested(id, true); }
	hidePart(id: SessionsPartId): void { this.setRequested(id, false); }

	private setRequested(id: SessionsPartId, visible: boolean): void {
		if (id === 'sidebar') this.sidebarRequested = visible;
		else if (id === 'editor') this.editorRequested = visible;
		else if (id === 'customview') this.setCustomViewVisible(visible);
		this.render();
	}

	isSidePaneVisible(): boolean { return this.current === 'editor'; }
	readonly sidePanePosition = 'right';
	setSidePanePosition(): void { /* Phone editors always cover the conversation. */ }
	setAuxiliaryBarDocked(): void { /* No dock on phones. */ }
	toggleSidePane(): boolean {
		this.setRequested('editor', !this.editorRequested);
		return this.isSidePaneVisible();
	}

	suppressEditorPartAutoVisibility(): IDisposable {
		this.suppressed++;
		return toDisposable(() => this.suppressed--);
	}
	isEditorPartAutoVisibilitySuppressed(): boolean { return this.suppressed > 0; }
}
