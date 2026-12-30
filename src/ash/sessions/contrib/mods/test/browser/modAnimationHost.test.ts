import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { suite, test } from 'mocha';
import type { ModAnimationLayout, ModAnimationPointer } from '@ash/sdk';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ModAnimationHost } from '../../browser/animation/modAnimationHost.js';

suite('ModAnimationHost', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a standalone slot supplies local coordinates and stops forwarding input when suspended or removed', () => {
		const { window } = new JSDOM('<main><button></button></main>', { pretendToBeVisual: true });
		const slot = window.document.querySelector('main')!;
		const layouts: ModAnimationLayout[] = [], pointers: ModAnimationPointer[] = [];
		let disposed = 0, activity = 0;
		try {
			using host = new ModAnimationHost(slot, {
				attach: () => assert.fail('Unexpected canvas transfer'),
				getLayout: layout => layout,
				mount(root, connection) {
					root.getBoundingClientRect = () => new window.DOMRect(20, 10, 96, 64);
					connection.setHandles([{ x: 0, y: 0, width: 16, height: 16 }]);
					return {
						layout(value) { layouts.push(value); },
						pointer(event) { pointers.push(event); },
						inputActivity() { activity++; },
						dispose() { disposed++; },
					};
				},
			});
			const move = (target: Element) => target.dispatchEvent(new window.PointerEvent('pointermove', {
				isPrimary: true, clientX: 25, clientY: 17, bubbles: true,
			}));
			host.update(true, false);
			assert.deepEqual(layouts[0], { width: 96, height: 64, dark: true, visible: true, reducedMotion: false, pixelRatio: 1 });
			move(slot.querySelector('button')!);
			assert.deepEqual(pointers, []);
			move(slot);
			host.inputActivity();
			assert.ok(slot.classList.contains('ash-mod-grab'));
			host.update(true, true);
			host.inputActivity();
			assert.ok(!slot.classList.contains('ash-mod-grab'));
			move(slot);
			host.update(true, false);
			host.dispose();
			host.inputActivity();
			move(slot);
			window.dispatchEvent(new window.Event('resize'));
			assert.equal(layouts.length, 3);
			assert.equal(activity, 1);
			assert.deepEqual(pointers, [{ kind: 'move', x: 5, y: 7 }, { kind: 'leave', x: 0, y: 0 }]);
			assert.equal(disposed, 1);
			assert.equal(slot.querySelector('.ash-mod-animation'), null);
		} finally {
			window.close();
		}
	});

	test('a failed mount leaves the slot empty', () => {
		const { window } = new JSDOM();
		try {
			const slot = window.document.body;
			assert.throws(() => new ModAnimationHost(slot, {
				getLayout: layout => layout,
				attach() { },
				mount() { throw new Error('Canvas unavailable'); },
			}), /Canvas unavailable/);
			assert.equal(slot.childElementCount, 0);
		} finally {
			window.close();
		}
	});
});
