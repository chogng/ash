import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { PointerDragAndDrop, type PointerDragEvent } from '../../browser/ui/dnd/pointerDnd.js';
import { registerWindow, registerWindowScreenInfo } from '../../browser/window.js';
import { DisposableStore, toDisposable } from '../../common/lifecycle.js';

function setup() {
	const dom = new JSDOM('<!doctype html><button>Source</button><section><div>Target</div></section>');
	const { window } = dom;
	const { document } = window;
	const handle = document.querySelector('button')!;
	const target = document.querySelector('div')!;
	const layout = document.querySelector('section')!;
	const events: string[] = [];
	const resources = new DisposableStore();
	resources.add(toDisposable(() => window.close()));
	const controller = resources.add(new PointerDragAndDrop());
	const source = resources.add(controller.registerSource(handle, () => ({
		handle,
		onDragStart: () => { events.push('start'); return {}; },
		onDragEnd: () => events.push('end'),
	})));
	document.elementFromPoint = () => target;
	const effect = (event: PointerDragEvent) => event.ctrlKey ? 'copy' : 'move';
	resources.add(controller.registerTarget(target, {
		onDragOver: event => { events.push(effect(event)); return true; },
		onDragLeave: () => events.push('leave'),
		onDrop: event => events.push('drop-' + effect(event)),
	}));
	const pointer = (type: string, clientX: number, init: PointerEventInit = {}) => handle.dispatchEvent(new window.PointerEvent(type, {
		pointerId: 42, button: 0, buttons: type === 'pointerup' ? 0 : 1, isPrimary: true,
		pointerType: 'mouse', clientX, clientY: 15, bubbles: true, cancelable: true, ...init,
	}));
	return { resources, window, document, events, source, handle, layout, controller, pointer };
}

test('Pointer dragging waits for the primary gesture and chooses a layout edge before an inner target', () => {
	const { resources, document, events, layout, controller, pointer } = setup();
	using lifetime = resources;
	resources.add(controller.registerTarget(layout, {
		capture: true,
		onDragOver: event => event.clientX < 10,
		onDragLeave: () => events.push('leave-edge'),
		onDrop: () => events.push('edge'),
	}));
	assert.equal(pointer('pointerdown', 20, { button: 2 }), true);
	assert.equal(pointer('pointerdown', 20, { isPrimary: false }), true);
	pointer('pointermove', 40);
	pointer('pointerdown', 20);
	pointer('pointermove', 23);
	pointer('pointermove', 40, { pointerId: 43 });
	assert.deepEqual(events, []);
	pointer('pointermove', 24);
	assert.deepEqual(events, ['start', 'move']);
	const preview = document.querySelector('.ash-drag-image')!;
	assert.equal(preview.textContent, 'Source');
	assert.ok(preview.classList.contains('ash-drag-thumbnail'));
	assert.ok(preview.querySelector('button'));
	pointer('pointerup', 5);
	assert.deepEqual(events, ['start', 'move', 'leave', 'edge', 'leave-edge', 'end']);
	assert.equal(document.querySelector('.ash-drag-image'), null);
});

test('Pointer receivers share the action label, insertion edge and cursor and restore them on Escape', () => {
	const { resources, window, document, handle, layout, controller, pointer } = setup();
	using lifetime = resources;
	resources.add(controller.registerTarget(layout, {
		capture: true,
		onDragOver: event => ({ elements: [layout], position: 'before', axis: 'inline', effect: event.ctrlKey ? 'copy' : 'move', label: 'Insert here' }),
		onDrop: () => assert.fail('cancelled drag committed'),
	}));
	pointer('pointerdown', 20);
	pointer('pointermove', 40);
	assert.equal(handle.dataset.dndCursor, 'move');
	assert.equal(document.querySelector('.ash-drag-thumbnail .ash-drag-target-label')?.textContent, 'Insert here');
	assert.ok(layout.matches('.ash-dnd-drop-before.ash-dnd-insert-inline'));
	document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Control', ctrlKey: true, bubbles: true }));
	assert.equal(handle.dataset.dndCursor, 'copy');
	document.elementFromPoint = () => document.body;
	pointer('pointermove', 80);
	assert.equal(handle.dataset.dndCursor, 'none');
	assert.equal(document.querySelector('.ash-drag-image')?.textContent, 'Source');
	assert.ok(!layout.matches('.ash-dnd-drop-before, .ash-dnd-insert-inline'));
	document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	assert.equal(handle.dataset.dndCursor, undefined);
	assert.equal(document.querySelector('.ash-drag-image'), null);
	pointer('pointerup', 80);
});

test('A modifier change updates feedback without moving the pointer and release uses the final modifier', () => {
	const { resources, window, document, events, pointer } = setup();
	using lifetime = resources;
	pointer('pointerdown', 20);
	pointer('pointermove', 40);
	assert.deepEqual(events, ['start', 'move']);
	document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Control', ctrlKey: true, bubbles: true }));
	assert.equal(events.at(-1), 'copy');
	document.dispatchEvent(new window.KeyboardEvent('keyup', { key: 'Control', ctrlKey: false, bubbles: true }));
	assert.equal(events.at(-1), 'move');
	pointer('pointerup', 40, { ctrlKey: true });
	assert.equal(events.includes('drop-copy'), true);
	assert.equal(events.includes('drop-move'), false);
});

for (const underlying of ['source', 'sibling'] as const) test(`Closing a pinned destination cancels the drag without dropping through to the ${underlying} window`, () => {
	const { resources, document, controller, events, pointer } = setup();
	using lifetime = resources;
	using sourceRegistration = registerWindow(document.defaultView!);
	const popup = new JSDOM('<!doctype html><main></main>');
	resources.add(toDisposable(() => popup.window.close()));
	const window = popup.window.document.defaultView!;
	using registration = registerWindow(window);
	using info = registerWindowScreenInfo(window, { zoomFactor: 1.25, alwaysOnTop: true });
	Object.defineProperties(window, {
		screenX: { value: 92 }, screenY: { value: 100 },
		innerWidth: { value: 800 }, outerWidth: { value: 1016 },
		innerHeight: { value: 600 }, outerHeight: { value: 808 },
	});
	// Registration order alone would put this later window above the pinned one.
	const sibling = new JSDOM('<!doctype html><main></main>');
	resources.add(toDisposable(() => sibling.window.close()));
	using siblingRegistration = registerWindow(sibling.window.document.defaultView!);
	Object.defineProperty(sibling.window, 'screenX', { value: 1000 });
	sibling.window.document.elementFromPoint = () => sibling.window.document.body;
	using behind = controller.registerTarget(sibling.window.document.body, {
		onDragOver: () => { events.push('sibling'); return true; },
		onDrop: () => events.push('drop-sibling'),
	});
	const target = window.document.querySelector('main')!;
	const screenX = underlying === 'source' ? 600 : 1050;
	window.document.elementFromPoint = (x, y) => x === (underlying === 'source' ? 400 : 760) && y === 300 ? target : null;
	using receiver = controller.registerTarget(target, {
		onDragOver: () => { events.push('popup'); return true; },
		onDragLeave: () => events.push('leave-popup'),
		onDrop: () => events.push('drop-popup'),
	});
	const position = { screenX, screenY: 525, clientY: 525 };
	pointer('pointerdown', 10);
	pointer('pointermove', screenX, position);
	assert.deepEqual(events, ['start', 'popup']);
	assert.ok(window.document.querySelector('.ash-drag-image'));
	assert.equal(document.querySelector('.ash-drag-image'), null);
	registration.dispose();
	assert.equal(window.document.querySelector('.ash-drag-image'), null);
	pointer('pointerup', screenX, position);
	assert.deepEqual(events, ['start', 'popup', 'leave-popup', 'end']);
});

test('Releasing outside all registered windows clears the last target and keeps the source', () => {
	const { resources, document, events, pointer, controller } = setup();
	using lifetime = resources;
	resources.add(controller.onDidDropOutside(({ source, browserEvent }) => {
		assert.equal(source.document, document);
		events.push('outside:' + browserEvent.screenX);
	}));
	pointer('pointerdown', 20);
	pointer('pointermove', 60);
	assert.ok(document.querySelector('.ash-drag-image'));
	pointer('pointermove', -5, { screenX: -5 });
	assert.equal(document.querySelector('.ash-drag-image'), null);
	pointer('pointerup', -5, { screenX: -5 });
	assert.deepEqual(events, ['start', 'move', 'leave', 'outside:-5', 'end']);
});

for (const reason of ['pointercancel', 'lostpointercapture', 'blur', 'buttons', 'dispose', 'controller', 'detach', 'Escape'] as const) {
	test(`Pointer drag cleans up on ${reason} without committing a drop`, () => {
		const { resources, window, document, events, handle, source, controller, pointer } = setup();
		using lifetime = resources;
		pointer('pointerdown', 20);
		pointer('pointermove', 50);
		assert.deepEqual(events, ['start', 'move']);
		assert.ok(document.querySelector('.ash-drag-image'));
		switch (reason) {
			case 'blur': window.dispatchEvent(new window.Event('blur')); break;
			case 'buttons': pointer('pointermove', 60, { buttons: 0 }); break;
			case 'dispose': source.dispose(); break;
			case 'controller': controller.dispose(); break;
			case 'detach':
				handle.remove();
				window.dispatchEvent(new window.PointerEvent('pointermove', { pointerId: 42, buttons: 1 }));
				break;
			case 'Escape': document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); break;
			default: pointer(reason, 60); break;
		}
		assert.equal(document.querySelector('.ash-drag-image'), null);
		pointer('pointerup', 60);
		assert.deepEqual(events, ['start', 'move', 'leave', 'end']);
	});
}
