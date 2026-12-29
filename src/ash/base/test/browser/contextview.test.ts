import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { suiteTeardown, test } from 'mocha';
import { JSDOM } from 'jsdom';
import type { ContextViewHideReason as ContextViewHideReasonValue } from '../../browser/ui/contextview/contextview.js';
import { h } from '../../browser/dom.js';
import { ActionRunner, SubmenuAction } from '../../common/actions.js';
import { DisposableStore, toDisposable } from '../../common/lifecycle.js';

const environment = new JSDOM("<!doctype html><html><body><main></main><button id='anchor'>Anchor</button><button id='outside'>Outside</button></body></html>");
const previousGlobals = new Map(['window', 'document', 'Node'].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
Object.defineProperties(globalThis, {
	window: { configurable: true, value: environment.window },
	document: { configurable: true, value: environment.window.document },
	Node: { configurable: true, value: environment.window.Node },
});
Object.defineProperties(environment.window, {
	innerWidth: { configurable: true, value: 800 },
	innerHeight: { configurable: true, value: 600 },
});
Object.defineProperty(environment.window.Element.prototype, 'scrollTo', {
	configurable: true,
	value: () => { },
});
// jsdom has no layout. Model painted boxes, including targets hidden by ancestors.
Object.defineProperty(environment.window.Element.prototype, 'getClientRects', {
	configurable: true,
	value(this: Element): readonly DOMRect[] {
		if (!this.isConnected || this.closest('[hidden]')) return [];
		for (let element: Element | null = this; element; element = element.parentElement) {
			if (environment.window.getComputedStyle(element).display === 'none') return [];
		}
		return [rectangle(0, 0, 100, 20)];
	},
});

suiteTeardown(() => {
	environment.window.close();
	for (const [name, descriptor] of previousGlobals) {
		if (descriptor) Object.defineProperty(globalThis, name, descriptor);
		else Reflect.deleteProperty(globalThis, name);
	}
});

const { AnchorAlignment, AnchorAxisAlignment, ContextView, ContextViewFocusRestore, ContextViewHideReason, registerMenuRegions } = await import('../../browser/ui/contextview/contextview.js');
const { Hover } = await import('../../browser/ui/hover/hover.js');
const { registerWindowDragRegions } = await import('../../browser/window.js');

test('nested popups suspend dragging until the last popup closes, independently of hovers', () => {
	const document = environment.window.document;
	const host = requiredElement<HTMLElement>('main');
	const anchor = requiredElement<HTMLElement>('#anchor');
	const changes: boolean[] = [];
	using registration = registerWindowDragRegions(document, enabled => changes.push(enabled));
	using parent = new ContextView(host);
	using child = new ContextView(host);
	using hover = new ContextView(host);
	hover.show({ anchor, content: h(document, 'div'), presentation: 'hover' });
	assert.deepEqual(changes, []);
	const trigger = h(document, 'button');
	parent.show({ anchor, content: trigger, presentation: 'dialog' });
	child.show({ anchor: trigger, content: h(document, 'div'), presentation: 'menu' });
	child.hide();
	assert.deepEqual(changes, [false]);
	parent.dispose();
	assert.deepEqual(changes, [false, true]);
});

test('ContextView positions next to its anchor and flips within the viewport', () => {
	const container = requiredElement<HTMLElement>('main');
	const anchor = requiredElement<HTMLElement>('#anchor');
	anchor.getBoundingClientRect = () => rectangle(750, 550, 40, 30);
	const contextView = new ContextView(container);
	contextView.element.getBoundingClientRect = () => rectangle(0, 0, 200, 120);

	assert.equal(contextView.show({
		anchor,
		content: h(environment.window.document, 'div'),
		gap: 4,
	}), true);

	assert.equal(contextView.element.style.left, '590px');
	assert.equal(contextView.element.style.top, '426px');
	assert.equal(contextView.element.classList.contains('ash-context-view-above'), true);
	assert.equal(contextView.element.classList.contains('ash-context-view-align-right'), true);
	contextView.dispose();
});

test('ContextView snaps the edge against the anchor in the owner window and respects the viewport', () => {
	const other = new JSDOM('<!doctype html><body></body>');
	try {
		Object.defineProperties(other.window, {
			innerWidth: { value: 500 },
			innerHeight: { value: 400 },
			devicePixelRatio: { value: 1.25 },
		});
		using view = new ContextView(other.window.document.body);
		view.element.getBoundingClientRect = () => rectangle(0, 0, 100.3, 80.3);
		const content = other.window.document.createElement('div');
		view.show({ anchor: rectangle(440.55, 350.95, 30, 20), content });
		// Round the painted right and bottom edges before subtracting the painted size.
		assert.equal(view.element.style.left, '370.4px');
		assert.equal(view.element.style.top, '271.2px');
		view.show({ anchor: rectangle(480, 20.7, 20, 20), content });
		assert.equal(view.element.style.left, '399.2px');
		assert.equal(view.element.style.top, '40.8px');
	} finally {
		other.window.close();
	}
});

test('ContextView aligns relative to the visual viewport after a pinch and pan', () => {
	const other = new JSDOM('<!doctype html><body></body>');
	try {
		const viewport = Object.assign(new other.window.EventTarget(), {
			offsetLeft: 10.25, offsetTop: 6.125, width: 200, height: 180, scale: 2,
		});
		Object.defineProperty(other.window, 'visualViewport', { value: viewport });
		using view = new ContextView(other.window.document.body);
		view.element.getBoundingClientRect = () => rectangle(0, 0, 100, 60);
		view.show({ anchor: rectangle(30.43, 30.95, 0, 0), content: other.window.document.createElement('div') });
		assert.equal(view.element.style.left, '30.25px');
		assert.equal(view.element.style.top, '31.125px');
		viewport.offsetLeft = 20;
		viewport.dispatchEvent(new other.window.Event('scroll'));
		assert.equal(view.element.style.left, '30.5px');
	} finally {
		other.window.close();
	}
});

test('automatic menu alignment tracks the nearest region without changing other views', () => {
	const document = environment.window.document;
	const container = requiredElement<HTMLElement>('main');
	const region = h(document, 'section');
	const anchor = h(document, 'button');
	container.append(region);
	region.append(anchor);
	using cleanup = toDisposable(() => region.remove());
	using view = new ContextView(container);
	let width = 300;
	region.getBoundingClientRect = () => rectangle(0, 0, width, 600);
	anchor.getBoundingClientRect = () => rectangle(250, 50, 30, 28);
	view.element.getBoundingClientRect = () => rectangle(0, 0, 200, 120);
	const show = (presentation: 'menu' | 'hover') => view.show({ anchor, content: h(document, 'div'), presentation });
	show('menu');
	assert.equal(view.element.style.left, '250px');
	using registration = registerMenuRegions(document, { selector: 'section, main', preferRight: { selector: 'main', gap: 4 } });
	show('menu');
	assert.equal(view.element.style.left, '80px');
	width = 700;
	view.layout();
	assert.equal(view.element.style.left, '250px');
	view.show({ anchor, content: h(document, 'div'), isMenu: true, presentation: 'plain', anchorAlignment: AnchorAlignment.Right });
	assert.equal(view.element.style.left, '250px');
	width = 300;
	view.layout();
	assert.equal(view.element.style.left, '80px');
	view.show({ anchor, content: h(document, 'div'), presentation: 'menu', anchorAlignment: AnchorAlignment.Center });
	assert.equal(view.element.style.left, '165px');
	show('hover');
	assert.equal(view.element.style.left, '250px');
});

test('a submenu inherits the inline region and stacks above or below its row when neither side fits', () => {
	const document = environment.window.document;
	const container = requiredElement<HTMLElement>('main');
	const region = h(document, 'section');
	const anchor = h(document, 'button');
	const row = h(document, 'button');
	container.append(region);
	region.append(anchor);
	using cleanup = toDisposable(() => region.remove());
	using registration = registerMenuRegions(document, { selector: 'section', containInline: 'section' });
	using parent = new ContextView(container);
	using child = new ContextView(container);
	let left = 100;
	let top = 400;
	region.getBoundingClientRect = () => rectangle(left, 0, 800 - left, 600);
	anchor.getBoundingClientRect = () => rectangle(500, 540, 30, 28);
	parent.element.getBoundingClientRect = () => rectangle(500, 200, 200, 340);
	row.getBoundingClientRect = () => rectangle(506, top, 188, 28);
	child.element.getBoundingClientRect = () => rectangle(0, 0, 240, 120);
	parent.show({ anchor, content: h(document, 'div', {}, row), presentation: 'menu' });
	child.show({
		anchor: row, horizontalAnchor: parent.element, anchorAxisAlignment: AnchorAxisAlignment.Horizontal,
		content: h(document, 'div'), presentation: 'menu', gap: 2,
	});
	assert.equal(child.element.style.left, '258px');
	left = 450;
	child.layout();
	assert.equal(child.element.style.left, '500px');
	assert.equal(child.element.style.top, '278px');
	top = 60;
	child.layout();
	assert.equal(child.element.style.top, '90px');
	assert.equal(child.element.style.getPropertyValue('--ash-context-view-viewport-width'), '350px');
	left = 100;
	child.layout();
	assert.equal(child.element.style.left, '258px');
});

function createRightMenuRegion(store: DisposableStore) {
	const document = environment.window.document;
	const region = h(document, 'section');
	const anchor = h(document, 'button');
	region.append(anchor);
	document.body.append(region);
	const view = store.add(new ContextView(requiredElement('main')));
	store.add(registerMenuRegions(document, { selector: 'section', preferRight: { selector: 'section', gap: 4 } }));
	store.add(toDisposable(() => region.remove()));
	region.getBoundingClientRect = () => rectangle(20, 0, 300, 600);
	return { view, anchor, content: h(document, 'div') };
}

test('a vertical menu stays at its trigger in a region that prefers right-side menus', () => {
	using store = new DisposableStore();
	const { view, anchor, content } = createRightMenuRegion(store);
	let top = 50;
	anchor.getBoundingClientRect = () => rectangle(270, top, 30, 28);
	view.element.getBoundingClientRect = () => rectangle(0, 0, 180, 120);
	view.show({ anchor, content, presentation: 'menu', anchorAxisAlignment: AnchorAxisAlignment.Vertical });
	assert.deepEqual([view.element.style.left, view.element.style.top], ['120px', '82px']);
	top = 550;
	view.layout();
	assert.deepEqual([view.element.style.left, view.element.style.top], ['120px', '426px']);
});

test('a menu beside its region falls back below the trigger when it no longer fits', () => {
	using store = new DisposableStore();
	const { view, anchor, content } = createRightMenuRegion(store);
	anchor.getBoundingClientRect = () => rectangle(270, 50, 30, 28);
	let width = 476;
	view.element.getBoundingClientRect = () => rectangle(0, 0, width, 120);
	view.show({ anchor, content, presentation: 'menu' });
	assert.deepEqual([view.element.style.left, view.element.style.top], ['324px', '50px']);
	assert.equal(view.element.classList.contains('ash-context-view-axis-horizontal'), true);
	width++;
	view.layout();
	assert.deepEqual([view.element.style.left, view.element.style.top], ['270px', '82px']);
	assert.equal(view.element.classList.contains('ash-context-view-axis-horizontal'), false);
});

test('ContextView reevaluates a rectangle anchor on scroll and closes when it disappears', () => {
	const document = environment.window.document;
	using view = new ContextView(requiredElement('main'));
	view.element.getBoundingClientRect = () => rectangle(0, 0, 100, 80);
	let bounds: DOMRect | undefined = new environment.window.DOMRect(100, 50, 30, 20);
	const reasons: ContextViewHideReasonValue[] = [];
	assert.equal(view.show({
		anchor: requiredElement('#anchor'),
		getAnchor: () => bounds,
		content: h(document, 'div'),
		onHide: reason => reasons.push(reason),
	}), true);
	assert.deepEqual([view.element.style.left, view.element.style.top], ['100px', '70px']);

	bounds = new environment.window.DOMRect(150, 75, 40, 24);
	document.dispatchEvent(new environment.window.Event('scroll'));
	assert.deepEqual([view.element.style.left, view.element.style.top], ['150px', '99px']);

	bounds = undefined;
	view.layout();
	assert.deepEqual(reasons, [ContextViewHideReason.AnchorRemoved]);
	assert.equal(view.visible, false);
});

test('ContextView reports replacement and outside-pointer hide reasons exactly once', () => {
	const container = requiredElement<HTMLElement>('main');
	const anchor = requiredElement<HTMLElement>('#anchor');
	const outside = requiredElement<HTMLElement>('#outside');
	anchor.getBoundingClientRect = () => rectangle(20, 20, 30, 20);
	const contextView = new ContextView(container);
	contextView.element.getBoundingClientRect = () => rectangle(0, 0, 100, 80);
	const reasons: ContextViewHideReasonValue[] = [];

	contextView.show({
		anchor,
		content: h(environment.window.document, 'div'),
		onHide: (reason) => reasons.push(reason),
	});
	contextView.show({
		anchor,
		content: h(environment.window.document, 'div'),
		onHide: (reason) => reasons.push(reason),
	});
	outside.dispatchEvent(new environment.window.MouseEvent('pointerdown', { bubbles: true }));
	outside.dispatchEvent(new environment.window.MouseEvent('pointerdown', { bubbles: true }));

	assert.deepEqual(reasons, [
		ContextViewHideReason.Replaced,
		ContextViewHideReason.OutsidePointer,
	]);
	assert.equal(contextView.visible, false);
	contextView.dispose();
});

test('ContextView reads its owner window overlay and releases geometry listeners when hidden', () => {
	const other = new JSDOM('<!doctype html><body></body>');
	const overlay = Object.assign(new EventTarget(), {
		visible: true,
		getTitlebarAreaRect: () => new other.window.DOMRect(80, 0, 300, 40),
	});
	Object.defineProperties(other.window, {
		innerWidth: { value: 500 },
		innerHeight: { value: 400 },
	});
	Object.defineProperty(other.window.navigator, 'windowControlsOverlay', { value: overlay });
	using contextView = new ContextView(other.window.document.body);
	contextView.element.getBoundingClientRect = () => rectangle(0, 0, 100, 80);
	try {
		contextView.show({ anchor: { left: 400, top: 0, width: 0, height: 0 }, content: other.window.document.createElement('div') });
		assert.equal(contextView.element.style.top, '40px');
		assert.equal(getEventListeners(overlay, 'geometrychange').length, 1);
		overlay.visible = false;
		overlay.dispatchEvent(new Event('geometrychange'));
		assert.equal(contextView.element.style.top, '0px');
		overlay.visible = true;
		overlay.dispatchEvent(new Event('geometrychange'));
		assert.equal(contextView.element.style.top, '40px');
		contextView.hide();
		assert.equal(getEventListeners(overlay, 'geometrychange').length, 0);
		const top = contextView.element.style.top;
		overlay.visible = false;
		overlay.dispatchEvent(new Event('geometrychange'));
		assert.equal(contextView.element.style.top, top);
	} finally {
		contextView.dispose();
		other.window.close();
	}
});

test('ContextView restores focus after Escape closes the topmost view', () => {
	const container = requiredElement<HTMLElement>('main');
	const anchor = requiredElement<HTMLButtonElement>('#anchor');
	anchor.getBoundingClientRect = () => rectangle(20, 20, 30, 20);
	anchor.focus();
	const content = h(environment.window.document, 'button');
	const contextView = new ContextView(container);
	contextView.element.getBoundingClientRect = () => rectangle(0, 0, 100, 80);
	const reasons: ContextViewHideReasonValue[] = [];
	contextView.show({
		anchor,
		content,
		focusRestore: ContextViewFocusRestore.Previous,
		onHide: (reason) => reasons.push(reason),
	});
	content.focus();

	environment.window.document.dispatchEvent(new environment.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));

	assert.deepEqual(reasons, [ContextViewHideReason.Escape]);
	assert.equal(environment.window.document.activeElement, anchor);
	contextView.dispose();
});

test('dismissal on a command menu shield leaves the underlying view open', () => {
	const container = requiredElement<HTMLElement>('main');
	const document = environment.window.document;
	const trigger = h(document, 'button');
	const menuContent = h(document, 'button');
	using form = new ContextView(container);
	using menu = new ContextView(container);
	form.show({ anchor: requiredElement('#anchor'), content: trigger });
	trigger.focus();
	menu.show({ anchor: trigger, content: menuContent, presentation: 'menu', blockOutsidePointer: true, focusRestore: ContextViewFocusRestore.Previous });
	menuContent.focus();
	const shield = menu.element.querySelector<HTMLElement>('.ash-context-view-pointer-shield')!;
	shield.dispatchEvent(new environment.window.MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
	assert.equal(form.visible, true);
	assert.equal(menu.visible, true);
	assert.equal(document.activeElement, menuContent);
	shield.click();
	assert.equal(menu.visible, false);
	assert.equal(form.visible, true);
	assert.equal(document.activeElement, trigger);
});

test('ContextView follows anchor and content size changes', () => {
	const observers: TestResizeObserver[] = [];
	class TestResizeObserver {
		readonly targets = new Set<Element>();

		constructor(private readonly listener: ResizeObserverCallback) {
			observers.push(this);
		}

		observe(target: Element): void {
			this.targets.add(target);
		}

		unobserve(target: Element): void {
			this.targets.delete(target);
		}

		disconnect(): void {
			this.targets.clear();
		}

		fire(): void {
			this.listener([], this as unknown as ResizeObserver);
		}
	}
	Object.defineProperty(environment.window, 'ResizeObserver', {
		configurable: true,
		value: TestResizeObserver,
	});
	const container = requiredElement<HTMLElement>('main');
	const anchor = requiredElement<HTMLElement>('#anchor');
	let anchorTop = 40;
	let viewWidth = 100;
	anchor.getBoundingClientRect = () => rectangle(750, anchorTop, 30, 20);
	const contextView = new ContextView(container);
	contextView.element.getBoundingClientRect = () => rectangle(0, 0, viewWidth, 80);
	contextView.show({
		anchor,
		content: h(environment.window.document, 'div'),
	});

	assert.equal(observers.length, 1);
	assert.deepEqual([...observers[0]!.targets], [contextView.element, anchor]);
	assert.equal(contextView.element.style.top, '60px');
	assert.equal(contextView.element.style.left, '680px');
	anchorTop = 120;
	viewWidth = 200;
	observers[0]!.fire();
	assert.equal(contextView.element.style.top, '140px');
	assert.equal(contextView.element.style.left, '580px');

	contextView.dispose();
	assert.equal(observers[0]!.targets.size, 0);
	Reflect.deleteProperty(environment.window, 'ResizeObserver');
});

test('ContextView hides when a resized element anchor is no longer connected', () => {
	let listener: ResizeObserverCallback | undefined;
	class TestResizeObserver {
		constructor(callback: ResizeObserverCallback) {
			listener = callback;
		}

		observe(): void { }
		unobserve(): void { }
		disconnect(): void { }
	}
	Object.defineProperty(environment.window, 'ResizeObserver', {
		configurable: true,
		value: TestResizeObserver,
	});
	const container = requiredElement<HTMLElement>('main');
	const anchor = h(environment.window.document, 'button');
	container.append(anchor);
	anchor.getBoundingClientRect = () => rectangle(40, 40, 30, 20);
	const contextView = new ContextView(container);
	contextView.element.getBoundingClientRect = () => rectangle(0, 0, 100, 80);
	const reasons: ContextViewHideReasonValue[] = [];
	contextView.show({
		anchor,
		content: h(environment.window.document, 'div'),
		onHide: (reason) => reasons.push(reason),
	});

	anchor.remove();
	listener?.([], {} as ResizeObserver);

	assert.deepEqual(reasons, [ContextViewHideReason.AnchorRemoved]);
	contextView.dispose();
	Reflect.deleteProperty(environment.window, 'ResizeObserver');
});

test('ContextView leaves focus transferred outside unchanged for every hide reason', () => {
	for (const reason of [ContextViewHideReason.Programmatic, ContextViewHideReason.OutsidePointer, ContextViewHideReason.Escape, ContextViewHideReason.WindowBlur, ContextViewHideReason.AnchorRemoved]) {
		using fixture = createFocusFixture();
		fixture.show();
		fixture.outside.focus();
		fixture.contextView.hide(reason);
		assert.deepEqual({ focused: environment.window.document.activeElement, attempts: fixture.focusAttempts(), reasons: fixture.reasons }, {
			focused: fixture.outside, attempts: 0, reasons: [reason],
		});
	}
});

test('ContextView outside-pointer dismissal preserves an already transferred focus', () => {
	using fixture = createFocusFixture();
	fixture.show();
	fixture.outside.focus();
	fixture.outside.dispatchEvent(new environment.window.MouseEvent('pointerdown', { bubbles: true }));
	assert.deepEqual({ focused: environment.window.document.activeElement, attempts: fixture.focusAttempts(), reasons: fixture.reasons }, {
		focused: fixture.outside, attempts: 0, reasons: [ContextViewHideReason.OutsidePointer],
	});
});

test('ContextView does not attempt to restore unavailable focus targets', () => {
	const unavailable = [
		(anchor: HTMLButtonElement) => anchor.remove(),
		(anchor: HTMLButtonElement) => { anchor.hidden = true; },
		(anchor: HTMLButtonElement) => { anchor.parentElement!.hidden = true; },
		(anchor: HTMLButtonElement) => { anchor.style.display = 'none'; },
		(anchor: HTMLButtonElement) => { anchor.parentElement!.style.display = 'none'; },
		(anchor: HTMLButtonElement) => { anchor.style.visibility = 'hidden'; },
		(anchor: HTMLButtonElement) => { anchor.disabled = true; },
		(anchor: HTMLButtonElement) => { anchor.parentElement!.setAttribute('inert', ''); },
		(anchor: HTMLButtonElement) => { anchor.parentElement!.setAttribute('aria-hidden', 'true'); },
	];
	for (const invalidate of unavailable) {
		using fixture = createFocusFixture();
		fixture.show();
		invalidate(fixture.anchor);
		fixture.contextView.hide();
		assert.deepEqual({ attempts: fixture.focusAttempts(), reasons: fixture.reasons }, { attempts: 0, reasons: [ContextViewHideReason.Programmatic] });
		assert.notEqual(environment.window.document.activeElement, fixture.anchor);
	}
});

test('ContextView lets another menu keep focus when an older view closes', () => {
	using fixture = createFocusFixture();
	fixture.show();
	using next = new ContextView(fixture.host);
	const content = h(environment.window.document, 'button');
	next.show({ anchor: fixture.outside, content, focusRestore: ContextViewFocusRestore.Previous });
	content.focus();
	fixture.contextView.hide();
	assert.deepEqual({ focused: environment.window.document.activeElement, attempts: fixture.focusAttempts(), nextVisible: next.visible }, {
		focused: content, attempts: 0, nextVisible: true,
	});
});

test("ContextView replacement captures the new owner's focus without restoring the old owner", () => {
	using fixture = createFocusFixture();
	fixture.show();
	fixture.outside.focus();
	const next = h(environment.window.document, 'button');
	const nextReasons: ContextViewHideReasonValue[] = [];
	fixture.contextView.show({ anchor: fixture.outside, content: next, focusRestore: ContextViewFocusRestore.Previous, onHide: reason => nextReasons.push(reason) });
	next.focus();
	fixture.contextView.hide();
	assert.deepEqual({ focused: environment.window.document.activeElement, attempts: fixture.focusAttempts(), reasons: fixture.reasons, nextReasons }, {
		focused: fixture.outside, attempts: 0, reasons: [ContextViewHideReason.Replaced], nextReasons: [ContextViewHideReason.Programmatic],
	});
});

test('ContextView menu replacement keeps the new focus origin across a separate close and show', () => {
	using fixture = createFocusFixture();
	fixture.show();
	fixture.outside.focus();
	// ContextMenuHandler closes the previous menu before it shows the next one.
	fixture.contextView.hide();
	const next = h(environment.window.document, 'button');
	fixture.contextView.show({ anchor: fixture.host, content: next, focusRestore: ContextViewFocusRestore.Previous });
	next.focus();
	next.dispatchEvent(new environment.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
	assert.deepEqual({ focused: environment.window.document.activeElement, attempts: fixture.focusAttempts(), reasons: fixture.reasons }, {
		focused: fixture.outside, attempts: 0, reasons: [ContextViewHideReason.Programmatic],
	});
});

test('ContextView Escape unwinds nested views through their own focus targets', () => {
	using fixture = createFocusFixture();
	fixture.show();
	using child = new ContextView(fixture.host);
	const content = h(environment.window.document, 'button');
	const childReasons: ContextViewHideReasonValue[] = [];
	child.show({ anchor: fixture.content, content, focusRestore: ContextViewFocusRestore.Previous, onHide: reason => childReasons.push(reason) });
	content.focus();
	content.dispatchEvent(new environment.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
	assert.deepEqual({ focused: environment.window.document.activeElement, parentVisible: fixture.contextView.visible, childVisible: child.visible, attempts: fixture.focusAttempts(), childReasons }, {
		focused: fixture.content, parentVisible: true, childVisible: false, attempts: 0, childReasons: [ContextViewHideReason.Escape],
	});
	fixture.content.dispatchEvent(new environment.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
	assert.deepEqual({ focused: environment.window.document.activeElement, parentVisible: fixture.contextView.visible, attempts: fixture.focusAttempts(), reasons: fixture.reasons }, {
		focused: fixture.anchor, parentVisible: false, attempts: 1, reasons: [ContextViewHideReason.Escape],
	});
});

test('ContextView Escape closes an interactive hover before its preview dialog and restores both triggers', () => {
	using fixture = createFocusFixture();
	const document = environment.window.document;
	const hoverTrigger = h(document, 'button', undefined, 'Preview details');
	fixture.content.append(hoverTrigger);
	fixture.anchor.focus();
	assert.equal(fixture.contextView.show({
		anchor: fixture.anchor,
		content: fixture.content,
		presentation: 'dialog',
		focusRestore: ContextViewFocusRestore.Previous,
	}), true);
	hoverTrigger.focus();

	using hoverView = new ContextView(fixture.host);
	const hoverAction = h(document, 'button', undefined, 'Copy details');
	using hover = new Hover({ target: hoverTrigger, content: hoverAction, contextViewProvider: hoverView });
	hover.show();
	hoverAction.focus();
	assert.equal(document.activeElement, hoverAction);

	hoverAction.dispatchEvent(new environment.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
	assert.equal(hover.visible, false);
	assert.equal(fixture.contextView.visible, true);
	assert.equal(document.activeElement, hoverTrigger);

	hoverTrigger.dispatchEvent(new environment.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
	assert.equal(fixture.contextView.visible, false);
	assert.equal(document.activeElement, fixture.anchor);
});

for (const [presentation, target] of [['dialog', 'row'], ['menu', 'row'], ['menu', 'trigger']] as const) {
	test(`ContextView Escape closes a ${presentation} and its ${target} tooltip while search has focus`, () => {
		using fixture = createFocusFixture();
		const document = environment.window.document;
		const row = h(document, 'div', undefined, 'Download filename');
		const search = h(document, 'input');
		fixture.content.append(search, row);
		fixture.anchor.focus();
		fixture.contextView.show({ anchor: fixture.anchor, content: fixture.content, presentation, focusRestore: ContextViewFocusRestore.Previous });
		search.focus();
		using hoverView = new ContextView(fixture.host);
		using hover = new Hover({ target: target === 'row' ? row : fixture.anchor, content: 'Full filename', contextViewProvider: hoverView });
		hover.show();
		assert.equal(document.activeElement, search);
		search.dispatchEvent(new environment.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
		assert.equal(hover.visible, false);
		assert.equal(fixture.contextView.visible, false);
		assert.equal(document.activeElement, fixture.anchor);
	});
}

test('ContextView does not reclaim focus owned by a child hosted inside its content', () => {
	using fixture = createFocusFixture();
	fixture.show();
	using child = new ContextView(fixture.content);
	const content = h(environment.window.document, 'button');
	const childReasons: ContextViewHideReasonValue[] = [];
	child.show({ anchor: fixture.content, content, focusRestore: ContextViewFocusRestore.Previous, onHide: reason => childReasons.push(reason) });
	content.focus();
	fixture.contextView.hide();
	child.layout();
	assert.deepEqual({ attempts: fixture.focusAttempts(), reasons: fixture.reasons, childReasons, childVisible: child.visible }, {
		attempts: 0, reasons: [ContextViewHideReason.Programmatic], childReasons: [ContextViewHideReason.AnchorRemoved], childVisible: false,
	});
});

test("ContextView closing beneath a modal keeps the dialog's focus", () => {
	using fixture = createFocusFixture();
	fixture.anchor.focus();
	fixture.contextView.show({
		anchor: fixture.anchor, content: fixture.content, dismissOnFocusOut: true,
		focusRestore: ContextViewFocusRestore.Previous, onHide: reason => fixture.reasons.push(reason),
	});
	fixture.content.focus();
	const attempts = fixture.focusAttempts();
	const dialog = h(environment.window.document, 'dialog');
	const content = h(environment.window.document, 'button');
	dialog.append(content);
	fixture.host.append(dialog);
	// jsdom lacks the dialog top layer; model only the modal lookup used by the host.
	const closest = content.closest.bind(content);
	content.closest = (selector: string) => selector === 'dialog:modal' ? dialog : closest(selector);
	content.focus();
	content.dispatchEvent(new environment.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
	assert.equal(fixture.contextView.visible, true);
	fixture.contextView.hide();
	assert.deepEqual({ focused: environment.window.document.activeElement, attempts: fixture.focusAttempts(), reasons: fixture.reasons }, {
		focused: content, attempts, reasons: [ContextViewHideReason.Programmatic],
	});
});

test('ContextView does not restore behind a modal hosted inside its content', () => {
	using fixture = createFocusFixture();
	fixture.show();
	const dialog = h(environment.window.document, 'dialog');
	const content = h(environment.window.document, 'button');
	dialog.append(content);
	fixture.content.append(dialog);
	const closest = content.closest.bind(content);
	content.closest = (selector: string) => selector === 'dialog:modal' ? dialog : closest(selector);
	content.focus();
	fixture.contextView.hide();
	assert.deepEqual({ attempts: fixture.focusAttempts(), reasons: fixture.reasons }, { attempts: 0, reasons: [ContextViewHideReason.Programmatic] });
	assert.notEqual(environment.window.document.activeElement, fixture.anchor);
});

test('ContextView restores focus held by a shadow descendant', () => {
	using fixture = createFocusFixture();
	fixture.show();
	const content = h(environment.window.document, 'button');
	fixture.content.attachShadow({ mode: 'open' }).append(content);
	content.focus();
	fixture.contextView.hide();
	assert.deepEqual({ focused: environment.window.document.activeElement, attempts: fixture.focusAttempts(), reasons: fixture.reasons }, {
		focused: fixture.anchor, attempts: 1, reasons: [ContextViewHideReason.Programmatic],
	});
});

test('a plain menu owns trigger state and restores the trigger on Escape without stealing transferred focus', () => {
	using fixture = createFocusFixture();
	const { anchor, outside, content, contextView } = fixture;
	anchor.setAttribute('aria-expanded', 'false');
	const open = () => {
		outside.focus();
		contextView.show({ anchor, dropdownTrigger: anchor, content, presentation: 'plain', isMenu: true });
		content.focus();
	};
	open();
	assert.equal(anchor.getAttribute('aria-expanded'), 'true');
	assert.equal(anchor.dispatchEvent(new environment.window.MouseEvent('mousedown', { bubbles: true, cancelable: true })), false);
	content.dispatchEvent(new environment.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	assert.equal(document.activeElement, anchor);
	assert.equal(anchor.getAttribute('aria-expanded'), 'false');
	assert.equal(anchor.dispatchEvent(new environment.window.MouseEvent('mousedown', { bubbles: true, cancelable: true })), true);
	open();
	outside.focus();
	assert.equal(contextView.visible, false);
	assert.equal(document.activeElement, outside);
	assert.equal(anchor.getAttribute('aria-expanded'), 'false');
});

test('a menu can close on Tab without cancelling native focus navigation', () => {
	using fixture = createFocusFixture();
	const { anchor, outside, content, contextView } = fixture;
	outside.focus();
	contextView.show({ anchor, content, dropdownTrigger: anchor, presentation: 'menu', closeOnTab: true });
	content.focus();
	assert.equal(document.activeElement, content);
	assert.equal(content.dispatchEvent(new environment.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })), true);
	assert.equal(contextView.visible, false);
	assert.equal(document.activeElement, anchor);
	assert.equal(anchor.hasAttribute('aria-expanded'), false);
});

test('a child menu in an independent host belongs to the plain picker until its parent closes', () => {
	using fixture = createFocusFixture();
	const { anchor, content, contextView } = fixture;
	contextView.show({ anchor, content, presentation: 'plain', isMenu: true });
	content.focus();
	using child = new ContextView(fixture.host);
	const item = h(document, 'button');
	child.show({ anchor: content, content: item, presentation: 'menu' });
	item.focus();
	assert.equal(contextView.contains(item), true);
	assert.equal(fixture.host.querySelectorAll('.ash-context-view-pointer-shield').length, 1);
	contextView.hide();
	assert.equal(child.visible, false);
	assert.equal(fixture.host.querySelectorAll('.ash-context-view-pointer-shield').length, 0);
});

test('a menu keeps pointer and focus events from a control inside nested shadow roots', () => {
	using fixture = createFocusFixture();
	const host = h(document, 'div');
	const input = h(document, 'input');
	fixture.content.attachShadow({ mode: 'open' }).append(host);
	host.attachShadow({ mode: 'open' }).append(input);
	fixture.anchor.focus();
	fixture.contextView.show({ anchor: fixture.anchor, content: fixture.content, presentation: 'menu' });
	fixture.content.focus();
	input.dispatchEvent(new environment.window.PointerEvent('pointerdown', { bubbles: true, composed: true }));
	assert.ok(fixture.contextView.visible);
	input.focus();
	assert.equal(host.shadowRoot?.activeElement, input);
	assert.ok(fixture.contextView.visible);
	fixture.outside.focus();
	assert.equal(fixture.contextView.visible, false);
	assert.equal(document.activeElement, fixture.outside);
});

test('a menu recognizes a submenu trigger inside a shadow root and shares its shield', () => {
	using fixture = createFocusFixture();
	using submenu = new ContextView(fixture.host);
	const trigger = h(document, 'button');
	const action = h(document, 'button');
	fixture.content.attachShadow({ mode: 'open' }).append(trigger);
	fixture.contextView.show({ anchor: fixture.anchor, content: fixture.content, presentation: 'menu' });
	assert.equal(ContextView.getContainingMenu(trigger), fixture.contextView);
	submenu.show({ anchor: trigger, content: action, presentation: 'menu' });
	action.focus();
	assert.ok(fixture.contextView.visible);
	assert.equal(fixture.host.querySelectorAll('.ash-context-view-pointer-shield').length, 1);
	fixture.contextView.hide();
	assert.equal(submenu.visible, false);
});

test('ContextView restores the menu owner before a related submenu action runs', async () => {
	const { Menu, unthemedMenuStyles } = await import('../../browser/ui/menu/menu.js');
	using fixture = createFocusFixture();
	using runner = new ActionRunner();
	let actionFocus: Element | null = null;
	using menu = new Menu(fixture.host, [new SubmenuAction('test.more', 'More', [{
		id: 'test.child', label: 'Child', tooltip: 'Child', enabled: true,
		run: () => { actionFocus = environment.window.document.activeElement; fixture.outside.focus(); },
	}])], {
		actionRunner: runner,
		contextViewContainer: fixture.host
	}, unthemedMenuStyles);
	fixture.anchor.focus();
	fixture.contextView.show({ anchor: fixture.anchor, content: menu.getContainer(), focusRestore: ContextViewFocusRestore.Previous, isTargetWithin: target => menu.contains(target) });
	menu.focus(true);
	const attempts = fixture.focusAttempts();
	using close = runner.onWillRun(() => { fixture.contextView.hide(); menu.dispose(); });
	const completion = new Promise<void>(resolve => fixture.add(runner.onDidRun(() => resolve())));
	const trigger = menu.getContainer().querySelector<HTMLButtonElement>('[role="menuitem"]')!;
	trigger.dispatchEvent(new environment.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
	const child = fixture.host.querySelector<HTMLButtonElement>('.ash-context-view-menu [role="menuitem"]')!;
	assert.ok(child);
	assert.equal(environment.window.document.activeElement, child);
	child.click();
	await completion;
	assert.deepEqual({ actionFocus, focused: environment.window.document.activeElement, attempts: fixture.focusAttempts() - attempts }, {
		actionFocus: fixture.anchor, focused: fixture.outside, attempts: 1,
	});
});

test('ContextView disposal restores only focus it still owns and reports closure once', () => {
	for (const movedOutside of [false, true]) {
		using fixture = createFocusFixture();
		fixture.show();
		if (movedOutside) fixture.outside.focus();
		fixture.contextView.dispose();
		fixture.contextView.dispose();
		assert.deepEqual({ focused: environment.window.document.activeElement, attempts: fixture.focusAttempts(), reasons: fixture.reasons, connected: fixture.contextView.element.isConnected }, {
			focused: movedOutside ? fixture.outside : fixture.anchor, attempts: movedOutside ? 0 : 1, reasons: [ContextViewHideReason.Programmatic], connected: false,
		});
	}
});

test("ContextView restores before action execution and leaves the action's new focus in place", async () => {
	using fixture = createFocusFixture();
	using runner = new ActionRunner();
	using subscription = runner.onWillRun(() => fixture.contextView.hide());
	fixture.show();
	let actionRan = false;
	await runner.run({
		id: 'test.action', label: 'Run', tooltip: 'Run', enabled: true,
		run: () => {
			assert.equal(environment.window.document.activeElement, fixture.anchor);
			actionRan = true;
			fixture.outside.focus();
		},
	});
	assert.deepEqual({ actionRan, focused: environment.window.document.activeElement, attempts: fixture.focusAttempts(), reasons: fixture.reasons }, {
		actionRan: true, focused: fixture.outside, attempts: 1, reasons: [ContextViewHideReason.Programmatic],
	});
});

test('ContextView onHide can open a new view without a late focus restore or duplicate callback', () => {
	using fixture = createFocusFixture();
	const next = h(environment.window.document, 'button');
	const nextReasons: ContextViewHideReasonValue[] = [];
	fixture.show(() => {
		fixture.contextView.show({ anchor: fixture.anchor, content: next, focusRestore: ContextViewFocusRestore.Previous, onHide: reason => nextReasons.push(reason) });
		next.focus();
	});
	fixture.contextView.hide();
	assert.deepEqual({ focused: environment.window.document.activeElement, visible: fixture.contextView.visible, attempts: fixture.focusAttempts(), reasons: fixture.reasons }, {
		focused: next, visible: true, attempts: 1, reasons: [ContextViewHideReason.Programmatic],
	});
	fixture.contextView.hide();
	fixture.contextView.hide();
	assert.deepEqual({ focused: environment.window.document.activeElement, attempts: fixture.focusAttempts(), nextReasons }, {
		focused: fixture.anchor, attempts: 2, nextReasons: [ContextViewHideReason.Programmatic],
	});
});

test('ContextView does not refocus an owner when its content never took focus', () => {
	using fixture = createFocusFixture();
	fixture.show();
	fixture.anchor.focus();
	const attempts = fixture.focusAttempts();
	fixture.contextView.hide();
	assert.deepEqual({ focused: environment.window.document.activeElement, attempts: fixture.focusAttempts(), reasons: fixture.reasons }, {
		focused: fixture.anchor, attempts, reasons: [ContextViewHideReason.Programmatic],
	});
});

function createFocusFixture(): DisposableStore & {
	readonly host: HTMLElement;
	readonly anchor: HTMLButtonElement;
	readonly outside: HTMLInputElement;
	readonly content: HTMLElement;
	readonly contextView: InstanceType<typeof ContextView>;
	readonly reasons: ContextViewHideReasonValue[];
	readonly focusAttempts: () => number;
	readonly show: (onHide?: () => void) => void;
} {
	const resources = new DisposableStore();
	const host = h(environment.window.document, 'section');
	resources.add(toDisposable(() => host.remove()));
	const anchorHost = h(environment.window.document, 'div');
	const anchor = h(environment.window.document, 'button');
	const outside = h(environment.window.document, 'input');
	anchorHost.append(anchor);
	host.append(anchorHost, outside);
	environment.window.document.body.append(host);
	const content = h(environment.window.document, 'div');
	content.tabIndex = -1;
	const contextView = resources.add(new ContextView(host));
	const reasons: ContextViewHideReasonValue[] = [];
	const focus = anchor.focus.bind(anchor);
	let attempts = 0;
	anchor.focus = (options?: FocusOptions): void => { attempts++; focus(options); };
	return Object.assign(resources, {
		host, anchor, outside, content, contextView, reasons,
		focusAttempts: () => attempts,
		show: (onHide?: () => void): void => {
			anchor.focus();
			assert.equal(contextView.show({ anchor, content, focusRestore: ContextViewFocusRestore.Previous, onHide: reason => { reasons.push(reason); onHide?.(); } }), true);
			content.focus();
			attempts = 0;
		},
	});
}

function requiredElement<T extends Element>(selector: string): T {
	const element = environment.window.document.querySelector<T>(selector);
	assert.ok(element);
	return element;
}

function rectangle(left: number, top: number, width: number, height: number): DOMRect {
	return {
		x: left,
		y: top,
		left,
		top,
		width,
		height,
		right: left + width,
		bottom: top + height,
		toJSON: () => ({}),
	} as DOMRect;
}
