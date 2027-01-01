import assert from 'node:assert/strict';
import { test } from 'mocha';
import { JSDOM } from 'jsdom';
import { h } from '../../browser/dom.js';
import { toDisposable } from '../../common/lifecycle.js';

const browserEnvironment = new JSDOM('<!doctype html><body></body>');
for (const [name, value] of Object.entries({
	window: browserEnvironment.window,
	document: browserEnvironment.window.document,
	Node: browserEnvironment.window.Node,
	Element: browserEnvironment.window.Element,
	HTMLElement: browserEnvironment.window.HTMLElement,
	Event: browserEnvironment.window.Event,
	KeyboardEvent: browserEnvironment.window.KeyboardEvent,
	MouseEvent: browserEnvironment.window.MouseEvent,
	PointerEvent: browserEnvironment.window.MouseEvent,
	WheelEvent: browserEnvironment.window.WheelEvent,
})) {
	Object.defineProperty(globalThis, name, {
		configurable: true,
		value,
	});
}

const { ScrollableElement, Scrollbar } = await import(
	'../../browser/ui/scrollbar/scrollbar.js'
);
const { DEFAULT_SCROLLBAR_SIZE, setGlobalDefaultScrollbarSize, SmoothScrollableElement } = await import('../../browser/ui/scrollbar/scrollableElement.js');
const { getVerticalScrollbar } = await import('../../browser/ui/scrollbar/verticalScrollbar.js');
const { ScrollPager } = await import('../../browser/ui/scrollbar/scrollPager.js');
const { Scrollable } = await import('../../common/scrollable.js');

test('edge hover shares both axes with content hover and thumb dragging', () => {
	const { window } = new JSDOM('<!doctype html><body></body>');
	try {
		using view = new ScrollableElement(window.document.body);
		installMetrics(view.scrollableElement, { width: 200, height: 100, scrollWidth: 600, scrollHeight: 400 });
		view.layout();
		const track = requireElement(view.element, '.ash-scrollbar-track-vertical');
		const vertical = getVerticalScrollbar(track)!;
		const horizontal = requireElement(view.element, '.ash-scrollbar-track-horizontal');
		const visibility = () => [track.dataset.visibility, horizontal.dataset.visibility];
		assert.deepEqual(visibility(), ['auto', 'auto']);
		vertical.setEdgeHover(true);
		assert.deepEqual(visibility(), ['visible', 'visible']);
		view.element.dispatchEvent(new window.MouseEvent('mouseenter'));
		vertical.setEdgeHover(false);
		assert.deepEqual(visibility(), ['visible', 'visible']);
		view.element.dispatchEvent(new window.MouseEvent('mouseleave'));
		assert.deepEqual(visibility(), ['auto', 'auto']);

		vertical.setEdgeHover(true);
		vertical.thumb.dispatchEvent(pointerEvent(window, 'pointerdown', 5));
		vertical.setEdgeHover(false);
		assert.deepEqual(visibility(), ['visible', 'visible']);
		window.dispatchEvent(pointerEvent(window, 'pointerup', 5));
		assert.deepEqual(visibility(), ['auto', 'auto']);
		view.updateOptions({ vertical: 'hidden' });
		assert.equal(vertical.canDelegatePointerDown(), false);
		view.dispose();
		assert.equal(getVerticalScrollbar(track), undefined);
	} finally { window.close(); }
});

test('Scrollbar arrows stop repeating when the pointer button is released outside', () => {
	const { window } = new JSDOM('<!doctype html><body></body>');
	try {
		using state = new Scrollable({ forceIntegerValues: true, smoothScrollDuration: 0, scheduleAtNextAnimationFrame: () => toDisposable(() => { }) });
		state.setScrollDimensions({ width: 200, height: 100, scrollWidth: 200, scrollHeight: 800 }, false);
		using view = new SmoothScrollableElement(h(window.document, 'div'), { verticalHasArrows: true }, state);
		view.renderNow();
		const arrow = requireElement(view.getDomNode(), 'button[aria-label="Scroll down"]');
		const vertical = getVerticalScrollbar(requireElement(view.getDomNode(), '.ash-scrollbar-track-vertical'))!;
		vertical.setEdgeHover(true);
		assert.equal(arrow.dataset.visibility, 'visible');
		const pending = new Map<number, () => void>();
		let nextId = 0;
		window.setTimeout = callback => {
			const id = ++nextId;
			pending.set(id, callback as () => void);
			return id;
		};
		window.clearTimeout = id => { if (id !== undefined) { pending.delete(id); } };
		arrow.dispatchEvent(new window.PointerEvent('pointerdown', { pointerId: 7, pointerType: 'mouse', buttons: 1 }));
		assert.equal(state.getCurrentScrollPosition().scrollTop, 40);
		const repeat = pending.get(1);
		assert.ok(repeat);
		pending.delete(1);
		repeat();
		assert.equal(state.getCurrentScrollPosition().scrollTop, 80);
		vertical.setEdgeHover(false);
		assert.equal(arrow.dataset.visibility, 'auto');
		window.dispatchEvent(new window.PointerEvent('pointermove', { pointerId: 7, pointerType: 'mouse', buttons: 0 }));
		assert.equal(pending.size, 0);
	} finally {
		window.close();
	}
});

test('caller-owned scrolling updates only axes with implicit scrollbar sizes', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using state = new Scrollable({ forceIntegerValues: true, smoothScrollDuration: 0, scheduleAtNextAnimationFrame: () => toDisposable(() => { }) });
		state.setScrollDimensions({ width: 200, height: 100, scrollWidth: 600, scrollHeight: 800 }, false);
		state.setScrollPositionNow({ scrollLeft: 40, scrollTop: 80 });
		using view = new SmoothScrollableElement(h(dom.window.document, 'div'), { horizontalScrollbarSize: 14 }, state);
		view.renderNow();
		const horizontal = requireElement(view.getDomNode(), '.ash-scrollbar-track-horizontal');
		const vertical = requireElement(view.getDomNode(), '.ash-scrollbar-track-vertical');
		setGlobalDefaultScrollbarSize(8);
		assert.equal(horizontal.style.height, '14px');
		assert.equal(vertical.style.width, '8px');
		assert.equal(state.getCurrentScrollPosition().scrollLeft, 40);
		assert.equal(state.getCurrentScrollPosition().scrollTop, 80);
		view.updateOptions({ verticalScrollbarSize: 6 });
		setGlobalDefaultScrollbarSize(DEFAULT_SCROLLBAR_SIZE);
		assert.equal(vertical.style.width, '6px');
		assert.equal(horizontal.style.height, '14px');
	} finally {
		setGlobalDefaultScrollbarSize(DEFAULT_SCROLLBAR_SIZE);
		dom.window.close();
	}
});

test('implicit scrollbar sizes follow layout changes without losing position or overriding explicit sizes', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using implicit = new ScrollableElement(dom.window.document.body, { direction: 'vertical' });
		using explicit = new ScrollableElement(dom.window.document.body, { direction: 'vertical', scrollbarSize: 14 });
		const viewport = implicit.scrollableElement;
		installMetrics(viewport, { width: 100, height: 100, scrollWidth: 100, scrollHeight: 500 });
		implicit.layout();
		implicit.scrollTo(0, 160);
		implicit.element.focus();
		for (const size of [8, DEFAULT_SCROLLBAR_SIZE, 8]) {
			setGlobalDefaultScrollbarSize(size);
			assert.equal(implicit.element.style.getPropertyValue('--ash-scrollbar-size'), `${size}px`);
			assert.equal(implicit.element.style.getPropertyValue('--ash-scrollbar-vertical-size'), `${size}px`);
			assert.equal(explicit.element.style.getPropertyValue('--ash-scrollbar-size'), '14px');
			assert.equal(implicit.scrollableElement, viewport);
			assert.equal(implicit.state.top, 160);
			assert.equal(dom.window.document.activeElement, implicit.element);
		}
		using createdAfterSwitch = new ScrollableElement(dom.window.document.body, { direction: 'horizontal' });
		assert.equal(createdAfterSwitch.element.style.getPropertyValue('--ash-scrollbar-size'), '8px');
		assert.equal(createdAfterSwitch.element.style.getPropertyValue('--ash-scrollbar-vertical-size'), '0px');
		implicit.updateOptions({ scrollbarSize: 6, vertical: 'hidden' });
		setGlobalDefaultScrollbarSize(DEFAULT_SCROLLBAR_SIZE);
		assert.equal(implicit.element.style.getPropertyValue('--ash-scrollbar-size'), '6px');
		assert.equal(implicit.element.style.getPropertyValue('--ash-scrollbar-vertical-size'), '0px');
		implicit.updateOptions({ vertical: 'auto' });
		assert.equal(implicit.element.style.getPropertyValue('--ash-scrollbar-vertical-size'), '6px');
	} finally {
		setGlobalDefaultScrollbarSize(DEFAULT_SCROLLBAR_SIZE);
		dom.window.close();
	}
});

test('ScrollableElement exposes a persistent directional content container', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const scrollable = new ScrollableElement(dom.window.document.body, {
		direction: 'horizontal',
	});
	const first = h(dom.window.document, 'span');
	const second = h(dom.window.document, 'span');
	scrollable.replaceChildren(first);
	scrollable.append(second);
	assert.equal(scrollable.contentElement.parentElement, scrollable.scrollableElement);
	assert.deepEqual([...scrollable.contentElement.children], [first, second]);
	installMetrics(scrollable.scrollableElement, {
		width: 100,
		height: 50,
		scrollWidth: 300,
		scrollHeight: 400,
	});
	scrollable.layout();

	assert.equal(scrollable.state.maximumLeft, 200);
	assert.equal(scrollable.state.maximumTop, 0);
	assert.equal(
		requireElement(
			scrollable.element,
			'.ash-scrollbar-track-vertical',
		).hidden,
		true,
	);
	scrollable.scrollableElement.dispatchEvent(wheelEvent(dom.window, {
		deltaY: 25,
	}));
	assert.equal(scrollable.state.left, 25);
	assert.equal(scrollable.state.top, 0);

	scrollable.dispose();
	dom.window.close();
});

test('horizontal edges follow scrolling and resizing even with the track hidden', () => {
	const { window } = new JSDOM('<!doctype html><body></body>');
	try {
		using scrollable = new ScrollableElement(window.document.body, { direction: 'horizontal', horizontal: 'hidden' });
		const metrics = { width: 100, height: 50, scrollWidth: 300, scrollHeight: 50 };
		installMetrics(scrollable.scrollableElement, metrics);
		const edges = () => ['left', 'right'].filter(side => scrollable.element.classList.contains(`can-scroll-${side}`));
		scrollable.layout();
		assert.deepEqual(edges(), ['right']);
		scrollable.scrollTo(80, 0);
		assert.deepEqual(edges(), ['left', 'right']);
		scrollable.scrollTo(199.75, 0);
		assert.deepEqual(edges(), ['left']);
		metrics.width = 300;
		scrollable.layout();
		assert.deepEqual(edges(), []);
		metrics.width = 240;
		scrollable.layout();
		assert.deepEqual(edges(), ['right']);
	} finally { window.close(); }
});

test('ScrollPager reveals the first clipped item in either direction without assuming uniform widths', () => {
	const { window } = new JSDOM('<!doctype html><body class="ash-reduce-motion"></body>');
	try {
		const pager = new ScrollPager(window.document.body);
		const viewport = pager.scrollableElement;
		installMetrics(viewport, { width: 300, height: 60, scrollWidth: 520, scrollHeight: 60 });
		viewport.style.scrollPaddingLeft = '30px';
		viewport.getBoundingClientRect = () => new window.DOMRect(50, 0, 300, 60);
		for (const [x, width] of [[0, 80], [90, 120], [220, 150], [380, 140]] as const) {
			const item = h(window.document, 'button');
			item.getBoundingClientRect = () => new window.DOMRect(50 + x - viewport.scrollLeft, 0, width, 60);
			pager.contentElement.append(item);
		}
		const moves: ScrollToOptions[] = [];
		Object.defineProperty(viewport, 'scrollBy', { value: (options: ScrollToOptions) => moves.push(options) });
		pager.layout();
		const right = requireElement(pager.element, 'button[aria-label="Scroll right"]');
		const left = requireElement(pager.element, 'button[aria-label="Scroll left"]');
		assert.equal(right.getAttribute('aria-controls'), viewport.id);
		assert.equal(left.getAttribute('aria-controls'), viewport.id);
		right.click();
		pager.scrollTo(220, 0);
		left.click();
		assert.deepEqual(moves, [{ left: 190, behavior: 'instant' }, { left: -120, behavior: 'instant' }]);
		pager.dispose();
		assert.equal(window.document.body.childElementCount, 0);
		right.click();
		assert.equal(moves.length, 2);
	} finally { window.close(); }
});

test('ScrollPager maps a vertical wheel only when requested and releases it at the edges', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		for (const enabled of [false, true]) {
			using pager = new ScrollPager(dom.window.document.body, enabled ? { wheel: { scrollYToX: true } } : undefined);
			const viewport = pager.scrollableElement;
			installMetrics(viewport, { width: 100, height: 50, scrollWidth: 300, scrollHeight: 50 });
			pager.layout();
			assert.equal(viewport.dispatchEvent(wheelEvent(dom.window, { deltaY: -30 })), true);
			assert.equal(viewport.dispatchEvent(wheelEvent(dom.window, { deltaY: 30 })), !enabled);
			assert.equal(pager.state.left, enabled ? 30 : 0);
			assert.equal(viewport.dispatchEvent(wheelEvent(dom.window, { deltaX: 300 })), false);
			assert.equal(pager.state.left, 200);
			assert.equal(viewport.dispatchEvent(wheelEvent(dom.window, { deltaY: 30 })), true);
		}
	} finally { dom.window.close(); }
});

test('a horizontal viewport can leave vertical wheel gestures to its parent', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using scrollable = new ScrollableElement(dom.window.document.body, { direction: 'horizontal', wheel: { scrollYToX: false } });
		const viewport = scrollable.scrollableElement;
		installMetrics(viewport, { width: 100, height: 50, scrollWidth: 300, scrollHeight: 50 });
		scrollable.layout();
		assert.equal(viewport.dispatchEvent(wheelEvent(dom.window, { deltaX: 1, deltaY: 30 })), true);
		assert.equal(scrollable.state.left, 0);
		assert.equal(viewport.dispatchEvent(wheelEvent(dom.window, { deltaX: 24, deltaY: 1 })), false);
		assert.equal(scrollable.state.left, 24);
		assert.equal(viewport.dispatchEvent(wheelEvent(dom.window, { deltaY: 12, shiftKey: true })), false);
		assert.equal(scrollable.state.left, 36);
	} finally {
		dom.window.close();
	}
});

test('ScrollableElement animates wheel targets cumulatively and lets direct input interrupt them', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using clock = animationClock(dom);
	using scrollable = new ScrollableElement(dom.window.document.body, { direction: 'vertical' });
	const viewport = scrollable.scrollableElement;
	installMetrics(viewport, { width: 100, height: 100, scrollWidth: 100, scrollHeight: 1_000 });
	scrollable.layout();
	viewport.dispatchEvent(wheelEvent(dom.window, { deltaY: 120 }));
	assert.equal(scrollable.state.top, 120);
	scrollable.scrollTo(0, 0);
	scrollable.updateOptions({ mouseWheelSmoothScroll: true });
	for (let index = 0; index < 2; index += 1) viewport.dispatchEvent(wheelEvent(dom.window, { deltaY: 120 }));
	assert.equal(scrollable.state.top, 0);
	clock.frame(40);
	assert.ok(scrollable.state.top > 0 && scrollable.state.top < 240);
	// The viewport's asynchronous acknowledgement must not cancel its own animation.
	viewport.dispatchEvent(new dom.window.Event('scroll'));
	clock.frame(150);
	assert.equal(scrollable.state.top, 240);
	viewport.dispatchEvent(wheelEvent(dom.window, { deltaY: 120 }));
	clock.frame(20);
	scrollable.element.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, key: 'Home' }));
	clock.frame(150);
	assert.equal(scrollable.state.top, 0);
	viewport.dispatchEvent(wheelEvent(dom.window, { deltaY: 120 }));
	scrollable.updateOptions({ mouseWheelSmoothScroll: false });
	clock.frame(150);
	assert.equal(scrollable.state.top, 0);
	scrollable.updateOptions({ mouseWheelSmoothScroll: true });
	viewport.dispatchEvent(wheelEvent(dom.window, { deltaY: 8 }));
	assert.equal(scrollable.state.top, 8);
	dom.window.close();
});

test('ScrollableElement stops wheel animations on changed dimensions, reduced motion and disposal', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using clock = animationClock(dom);
	using scrollable = new ScrollableElement(dom.window.document.body, { direction: 'vertical', mouseWheelSmoothScroll: true });
	const viewport = scrollable.scrollableElement;
	installMetrics(viewport, { width: 100, height: 100, scrollWidth: 100, scrollHeight: 1_000 });
	scrollable.layout();
	viewport.dispatchEvent(wheelEvent(dom.window, { deltaY: 120 }));
	installMetrics(viewport, { width: 100, height: 100, scrollWidth: 100, scrollHeight: 200 });
	scrollable.layout();
	clock.frame(150);
	assert.equal(scrollable.state.top, 0);
	scrollable.element.classList.add('ash-reduce-motion');
	viewport.dispatchEvent(wheelEvent(dom.window, { deltaY: 120 }));
	assert.equal(scrollable.state.top, 100);
	scrollable.scrollTo(0, 0);
	scrollable.element.classList.remove('ash-reduce-motion');
	viewport.dispatchEvent(wheelEvent(dom.window, { deltaY: 120 }));
	clock.frame(20);
	const interrupted = scrollable.state.top;
	scrollable.element.classList.add('ash-reduce-motion');
	clock.frame(150);
	assert.equal(scrollable.state.top, interrupted);
	scrollable.element.classList.remove('ash-reduce-motion');
	viewport.dispatchEvent(wheelEvent(dom.window, { deltaY: -120 }));
	scrollable.dispose();
	clock.frame(150);
	assert.equal(scrollable.state.top, interrupted);
	dom.window.close();
});

function animationClock(dom: JSDOM) {
	let now = 1_000;
	let callbacks: FrameRequestCallback[] = [];
	const previous = Date.now;
	Date.now = () => now;
	dom.window.requestAnimationFrame = callback => callbacks.push(callback);
	return Object.assign(toDisposable(() => { Date.now = previous; }), {
		frame(elapsed: number): void {
			now += elapsed;
			const pending = callbacks;
			callbacks = [];
			for (const callback of pending) callback(now);
		},
	});
}

test('ScrollableElement reveals a descendant at the nearest horizontal edge', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const scrollable = new ScrollableElement(dom.window.document.body, {
		direction: 'horizontal',
	});
	const item = h(dom.window.document, 'span');
	scrollable.append(item);
	dom.window.document.body.append(scrollable.element);
	scrollable.reveal(item);
	installMetrics(scrollable.scrollableElement, {
		width: 100,
		height: 50,
		scrollWidth: 300,
		scrollHeight: 50,
	});
	scrollable.scrollableElement.getBoundingClientRect = () => rect(0, 0, 100, 50);
	item.getBoundingClientRect = () => rect(150, 0, 200, 20);
	scrollable.layout();

	assert.equal(scrollable.state.left, 100);
	assert.equal(scrollable.state.top, 0);
	assert.throws(
		() => scrollable.reveal(h(dom.window.document, 'span')),
		/only reveal its descendants/,
	);
	scrollable.dispose();
	dom.window.close();
});

test('ScrollableElement updates thin scrollbar presentation without replacing scroll state or focus', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using scrollable = new ScrollableElement(dom.window.document.body, { direction: 'horizontal', scrollbarSize: 3 });
	const viewport = scrollable.scrollableElement;
	installMetrics(viewport, { width: 100, height: 22, scrollWidth: 400, scrollHeight: 22 });
	scrollable.layout();
	scrollable.scrollTo(80, 0);
	const horizontal = requireElement(scrollable.element, '.ash-scrollbar-track-horizontal');
	horizontal.focus();
	assert.ok(scrollable.element.classList.contains('has-horizontal-scrollbar'));
	scrollable.updateOptions({ scrollbarSize: 10, horizontal: 'hidden', vertical: 'visible' });
	assert.equal(horizontal.hidden, true);
	assert.ok(!scrollable.element.classList.contains('has-horizontal-scrollbar'));
	assert.equal(requireElement(scrollable.element, '.ash-scrollbar-track-vertical').hidden, true);
	scrollable.updateOptions({ horizontal: 'auto' });
	assert.ok(scrollable.element.classList.contains('has-horizontal-scrollbar'));
	assert.deepEqual({ viewport: scrollable.scrollableElement === viewport, position: scrollable.state.left, size: scrollable.element.style.getPropertyValue('--ash-scrollbar-size'), focus: dom.window.document.activeElement === horizontal, visibility: horizontal.dataset.visibility },
		{ viewport: true, position: 80, size: '10px', focus: true, visibility: 'visible' });
	dom.window.close();
});

test('Scrollbar owns two-axis state, elements, visibility, and ARIA', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const scrollbar = new Scrollbar(dom.window.document.body, {
		ariaLabel: 'Scrollable test',
	});
	dom.window.document.body.append(scrollbar.element);
	const viewport = requireElement(
		scrollbar.element,
		'.ash-scrollbar-viewport',
	);
	installMetrics(viewport, {
		width: 200,
		height: 100,
		scrollWidth: 600,
		scrollHeight: 400,
	});

	scrollbar.layout();

	assert.deepEqual(scrollbar.state, {
		left: 0,
		top: 0,
		width: 200,
		height: 100,
		scrollWidth: 600,
		scrollHeight: 400,
		maximumLeft: 400,
		maximumTop: 300,
	});
	const horizontal = requireElement(
		scrollbar.element,
		'.ash-scrollbar-track-horizontal',
	);
	const vertical = requireElement(
		scrollbar.element,
		'.ash-scrollbar-track-vertical',
	);
	const horizontalThumb = requireElement(
		horizontal,
		'.ash-scrollbar-thumb',
	);
	const verticalThumb = requireElement(
		vertical,
		'.ash-scrollbar-thumb',
	);
	assert.equal(horizontal.hidden, false);
	assert.equal(vertical.hidden, false);
	assert.equal(horizontal.getAttribute('role'), 'scrollbar');
	assert.equal(horizontal.getAttribute('aria-orientation'), 'horizontal');
	assert.equal(
		horizontal.getAttribute('aria-controls'),
		viewport.id,
	);
	assert.equal(horizontalThumb.style.width, '63.333333333333336px');
	assert.equal(verticalThumb.style.height, '22.5px');

	scrollbar.dispose();
	dom.window.close();
});

test('vertical layout preserves the native bottom when the CSS extents round down', () => {
	const { window } = new JSDOM('<!doctype html><body></body>');
	try {
		using scrollbar = new ScrollableElement(window.document.body, { direction: 'vertical' });
		const viewport = scrollbar.scrollableElement;
		installMetrics(viewport, { width: 200, height: 100, scrollWidth: 200, scrollHeight: 400 });
		viewport.scrollTop = 300.8;
		scrollbar.layout();
		assert.equal(viewport.scrollTop, 300.8);
		assert.equal(scrollbar.state.top, scrollbar.state.maximumTop);
		installMetrics(viewport, { width: 200, height: 100, scrollWidth: 200, scrollHeight: 200 });
		scrollbar.layout();
		assert.equal(viewport.scrollTop, 100);
	} finally { window.close(); }
});

test('native scroll acknowledgements skip remeasurement while independent scrolls update the range', () => {
	const { window } = new JSDOM('<!doctype html><body></body>');
	try {
		using scrollbar = new ScrollableElement(window.document.body, { direction: 'vertical' });
		const viewport = scrollbar.scrollableElement;
		let measurements = 0;
		let scrollHeight = 400;
		installMetrics(viewport, {
			width: 200, height: 100, scrollWidth: 200,
			get scrollHeight() { measurements++; return scrollHeight; },
		});
		scrollbar.layout();
		scrollbar.scrollTo(0, 120);
		viewport.dispatchEvent(new window.Event('scroll'));
		assert.equal(measurements, 1);
		assert.equal(scrollbar.state.top, 120);

		scrollHeight = 600;
		viewport.scrollTop = 180;
		viewport.dispatchEvent(new window.Event('scroll'));
		assert.equal(measurements, 2);
		assert.equal(scrollbar.state.top, 180);
		assert.equal(scrollbar.state.maximumTop, 500);
	} finally { window.close(); }
});

test('scrollbar frames update changing ARIA values without rewriting stable presentation', () => {
	const { window } = new JSDOM('<!doctype html><body></body>');
	try {
		using scrollbar = new ScrollableElement(window.document.body, { direction: 'vertical' });
		let scrollHeight = 400;
		installMetrics(scrollbar.scrollableElement, { width: 200, height: 100, scrollWidth: 200, get scrollHeight() { return scrollHeight; } });
		scrollbar.layout();
		scrollbar.scrollTo(0, 40);
		const track = requireElement(scrollbar.element, '.ash-scrollbar-track-vertical');
		const observer = new window.MutationObserver(() => { });
		observer.observe(track, { attributes: true });
		try {
			scrollbar.layout();
			assert.equal(observer.takeRecords().length, 0);
			scrollbar.scrollTo(0, 80);
			assert.deepEqual(observer.takeRecords().map(record => record.attributeName), ['aria-valuenow']);
			assert.equal(track.getAttribute('aria-valuenow'), '80');
			scrollHeight = 600;
			scrollbar.layout();
			assert.equal(track.getAttribute('aria-valuemax'), '500');
			scrollHeight = 100;
			scrollbar.layout();
			assert.equal(track.hidden, true);
			assert.equal(track.getAttribute('aria-disabled'), 'true');
			assert.equal(track.getAttribute('aria-valuenow'), '0');
		} finally { observer.disconnect(); }
	} finally { window.close(); }
});

test('Scrollbar normalizes wheel input and propagates at boundaries', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const positions: Array<{ readonly left: number; readonly top: number; }> = [];
	const changes: Array<{
		readonly previous: { readonly left: number; readonly top: number; };
		readonly current: { readonly left: number; readonly top: number; };
	}> = [];
	const scrollbar = new Scrollbar(dom.window.document.body, {
		onScroll: (position) => positions.push(position),
	});
	const registration = scrollbar.onDidScroll((event) => {
		changes.push({
			previous: event.previous,
			current: event.current,
		});
	});
	dom.window.document.body.append(scrollbar.element);
	const viewport = requireElement(
		scrollbar.element,
		'.ash-scrollbar-viewport',
	);
	installMetrics(viewport, {
		width: 200,
		height: 100,
		scrollWidth: 600,
		scrollHeight: 400,
	});
	scrollbar.layout();
	const lineWheel = wheelEvent(dom.window, {
		deltaX: 1,
		deltaY: 2,
		deltaMode: 1,
	});

	viewport.dispatchEvent(lineWheel);

	assert.equal(lineWheel.defaultPrevented, true);
	assert.deepEqual(scrollbar.state, {
		left: 0,
		top: 32,
		width: 200,
		height: 100,
		scrollWidth: 600,
		scrollHeight: 400,
		maximumLeft: 400,
		maximumTop: 300,
	});
	assert.deepEqual(positions.at(-1), { left: 0, top: 32 });
	assert.deepEqual(changes.at(-1), {
		previous: { left: 0, top: 0 },
		current: {
			left: 0,
			top: 32,
			width: 200,
			height: 100,
			scrollWidth: 600,
			scrollHeight: 400,
			maximumLeft: 400,
			maximumTop: 300,
		},
	});

	scrollbar.scrollTo(0, scrollbar.state.maximumTop);
	const boundaryWheel = wheelEvent(dom.window, { deltaY: 10 });
	viewport.dispatchEvent(boundaryWheel);
	assert.equal(boundaryWheel.defaultPrevented, false);

	const shiftWheel = wheelEvent(dom.window, {
		deltaY: 25,
		shiftKey: true,
	});
	viewport.dispatchEvent(shiftWheel);
	assert.equal(scrollbar.state.left, 25);
	assert.equal(scrollbar.state.top, 300);

	registration.dispose();
	scrollbar.dispose();
	dom.window.close();
});

test('Scrollbar supports keyboard, track clicks, and thumb dragging', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const scrollbar = new Scrollbar(dom.window.document.body, {
		horizontal: 'hidden',
		vertical: 'visible',
	});
	dom.window.document.body.append(scrollbar.element);
	const viewport = requireElement(
		scrollbar.element,
		'.ash-scrollbar-viewport',
	);
	installMetrics(viewport, {
		width: 200,
		height: 100,
		scrollWidth: 200,
		scrollHeight: 400,
	});
	scrollbar.layout();
	const vertical = requireElement(
		scrollbar.element,
		'.ash-scrollbar-track-vertical',
	);
	const horizontal = requireElement(
		scrollbar.element,
		'.ash-scrollbar-track-horizontal',
	);
	const thumb = requireElement(vertical, '.ash-scrollbar-thumb');
	assert.equal(horizontal.hidden, true);
	assert.equal(vertical.hidden, false);
	vertical.getBoundingClientRect = () => ({
		x: 190,
		y: 0,
		top: 0,
		right: 200,
		bottom: 100,
		left: 190,
		width: 10,
		height: 100,
		toJSON() { },
	});

	vertical.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
		bubbles: true,
		cancelable: true,
		key: 'PageDown',
	}));
	assert.equal(scrollbar.state.top, 100);

	vertical.dispatchEvent(pointerEvent(
		dom.window,
		'pointerdown',
		75,
	));
	assert.equal(scrollbar.state.top, 250);

	// The viewport has moved to 80, but its scroll event is still queued when the drag starts.
	viewport.scrollTop = 80;
	thumb.dispatchEvent(pointerEvent(
		dom.window,
		'pointerdown',
		20,
	));
	dom.window.dispatchEvent(pointerEvent(
		dom.window,
		'pointermove',
		45,
	));
	dom.window.dispatchEvent(pointerEvent(
		dom.window,
		'pointerup',
		45,
	));
	assert.equal(scrollbar.state.top, 180);
	assert.equal(vertical.dataset.active, undefined);

	scrollbar.dispose();
	dom.window.close();
});

test('Horizontal scrollbar supports keyboard, track clicks, and thumb dragging', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const scrollbar = new Scrollbar(dom.window.document.body, {
		direction: 'horizontal',
		horizontal: 'visible',
	});
	dom.window.document.body.append(scrollbar.element);
	const viewport = requireElement(
		scrollbar.element,
		'.ash-scrollbar-viewport',
	);
	installMetrics(viewport, {
		width: 200,
		height: 100,
		scrollWidth: 600,
		scrollHeight: 100,
	});
	scrollbar.layout();
	const horizontal = requireElement(
		scrollbar.element,
		'.ash-scrollbar-track-horizontal',
	);
	const thumb = requireElement(horizontal, '.ash-scrollbar-thumb');
	horizontal.getBoundingClientRect = () => rect(0, 90, 200, 100);

	horizontal.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
		bubbles: true,
		cancelable: true,
		key: 'ArrowRight',
	}));
	assert.equal(scrollbar.state.left, 40);

	horizontal.dispatchEvent(horizontalPointerEvent(dom.window, 'pointerdown', 150));
	assert.equal(Math.round(scrollbar.state.left), 350);

	scrollbar.scrollTo(0, 0);
	thumb.dispatchEvent(horizontalPointerEvent(dom.window, 'pointerdown', 0));
	dom.window.dispatchEvent(horizontalPointerEvent(dom.window, 'pointermove', 25));
	dom.window.dispatchEvent(horizontalPointerEvent(dom.window, 'pointerup', 25));
	assert.equal(Math.round(scrollbar.state.left), 75);
	assert.equal(horizontal.dataset.active, undefined);

	scrollbar.dispose();
	dom.window.close();
});

test('Scrollbar can always consume wheel input', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const scrollbar = new Scrollbar(dom.window.document.body, {
		wheel: { consume: 'always' },
	});
	const viewport = requireElement(
		scrollbar.element,
		'.ash-scrollbar-viewport',
	);
	installMetrics(viewport, {
		width: 100,
		height: 100,
		scrollWidth: 100,
		scrollHeight: 100,
	});
	scrollbar.layout();
	const wheel = wheelEvent(dom.window, { deltaY: 10 });

	viewport.dispatchEvent(wheel);

	assert.equal(wheel.defaultPrevented, true);
	scrollbar.dispose();
	dom.window.close();
});

test('ScrollableElement trackInset offsets both tracks and keeps thumb travel and input aligned', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using scrollable = new ScrollableElement(dom.window.document.body, {
			direction: 'both',
			scrollbarSize: 10,
			minimumThumbSize: 20,
			trackInset: { top: 28, left: 48 },
		});
		const viewport = scrollable.scrollableElement;
		const metrics = { width: 258, height: 238, scrollWidth: 516, scrollHeight: 476 };
		installMetrics(viewport, metrics);
		scrollable.layout();

		const vertical = requireElement(scrollable.element, '.ash-scrollbar-track-vertical');
		const horizontal = requireElement(scrollable.element, '.ash-scrollbar-track-horizontal');
		const vThumb = requireElement(vertical, '.ash-scrollbar-thumb');
		const hThumb = requireElement(horizontal, '.ash-scrollbar-thumb');
		assert.equal(vertical.style.top, '28px');
		assert.equal(vertical.style.bottom, '10px');
		assert.equal(horizontal.style.left, '48px');
		assert.equal(horizontal.style.right, '10px');
		// Effective track lengths: 238 - 28 - 10 = 200 (vertical), 258 - 48 - 10 = 200 (horizontal).
		// With 2x scroll size, each thumb is 100px and max travel is 100px.
		assert.equal(vThumb.style.height, '100px');
		assert.equal(hThumb.style.width, '100px');

		scrollable.scrollTo(258, 238);
		assert.equal(vThumb.style.transform, 'translate3d(0, 100px, 0)');
		assert.equal(hThumb.style.transform, 'translate3d(100px, 0, 0)');

		// Track click maps against the inset track bounds.
		vertical.getBoundingClientRect = () => rect(248, 28, 258, 228);
		horizontal.getBoundingClientRect = () => rect(48, 228, 248, 238);
		vertical.dispatchEvent(pointerEvent(dom.window, 'pointerdown', 28 + 50));
		assert.equal(scrollable.state.top, 0);
		horizontal.dispatchEvent(horizontalPointerEvent(dom.window, 'pointerdown', 48 + 100));
		assert.equal(scrollable.state.left, 129);

		// Dragging across the full inset travel reaches the scroll end.
		scrollable.scrollTo(0, 0);
		vThumb.dispatchEvent(pointerEvent(dom.window, 'pointerdown', 28 + 10));
		dom.window.dispatchEvent(pointerEvent(dom.window, 'pointermove', 28 + 110));
		dom.window.dispatchEvent(pointerEvent(dom.window, 'pointerup', 28 + 110));
		assert.equal(scrollable.state.top, 238);

		// Partial updateOptions preserves the other axis inset and clamps when the viewport shrinks.
		scrollable.updateOptions({ trackInset: { top: 40 } });
		assert.equal(vertical.style.top, '40px');
		assert.equal(horizontal.style.left, '48px');
		metrics.width = 30;
		metrics.height = 30;
		scrollable.layout();
		assert.equal(vertical.style.top, '20px');
		assert.equal(horizontal.style.left, '20px');
		assert.equal(vThumb.style.height, '0px');
		assert.equal(hThumb.style.width, '0px');
	} finally {
		dom.window.close();
	}
});

function requireElement(
	parent: ParentNode,
	selector: string,
): HTMLElement {
	const element = parent.querySelector<HTMLElement>(selector);
	assert.ok(element);
	return element;
}

function installMetrics(
	viewport: HTMLElement,
	metrics: {
		readonly width: number;
		readonly height: number;
		readonly scrollWidth: number;
		readonly scrollHeight: number;
	},
): void {
	Object.defineProperties(viewport, {
		clientWidth: {
			configurable: true,
			get: () => metrics.width,
		},
		clientHeight: {
			configurable: true,
			get: () => metrics.height,
		},
		scrollWidth: {
			configurable: true,
			get: () => metrics.scrollWidth,
		},
		scrollHeight: {
			configurable: true,
			get: () => metrics.scrollHeight,
		},
	});
}

function wheelEvent(
	targetWindow: typeof browserEnvironment.window,
	options: WheelEventInit,
): WheelEvent {
	return new targetWindow.WheelEvent('wheel', {
		bubbles: true,
		cancelable: true,
		...options,
	}) as unknown as WheelEvent;
}

function pointerEvent(
	targetWindow: typeof browserEnvironment.window,
	type: string,
	clientY: number,
): PointerEvent {
	return new targetWindow.MouseEvent(type, {
		bubbles: true,
		button: 0,
		buttons: type === 'pointerup' ? 0 : 1,
		cancelable: true,
		clientY,
	}) as unknown as PointerEvent;
}

function horizontalPointerEvent(
	targetWindow: typeof browserEnvironment.window,
	type: string,
	clientX: number,
): PointerEvent {
	return new targetWindow.MouseEvent(type, {
		bubbles: true,
		button: 0,
		buttons: type === 'pointerup' ? 0 : 1,
		cancelable: true,
		clientX,
	}) as unknown as PointerEvent;
}

function rect(left: number, top: number, right: number, bottom: number): DOMRect {
	return {
		left,
		top,
		right,
		bottom,
		x: left,
		y: top,
		width: right - left,
		height: bottom - top,
		toJSON: () => ({}),
	} as DOMRect;
}
