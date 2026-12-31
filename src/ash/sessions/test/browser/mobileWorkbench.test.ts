import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { isPhoneViewport } from '../../browser/layoutPolicy.js';
import { MobileNavigationStack } from '../../browser/mobileNavigationStack.js';
import { visibleBounds } from '../../browser/parts/mobile/mobileVisualViewport.js';

suite('MobileWorkbench', () => {
	test('requires a positive phone width and a mobile browser', () => {
		const ios = { userAgent: 'iPhone', maxTouchPoints: 5 };
		assert.equal(isPhoneViewport(0, ios), false);
		assert.equal(isPhoneViewport(639, ios), true);
		assert.equal(isPhoneViewport(390, { userAgent: 'iPhone', maxTouchPoints: 0 }), true);
		assert.equal(isPhoneViewport(640, ios), false);
		assert.equal(isPhoneViewport(375, { userAgent: 'Macintosh', maxTouchPoints: 0 }), false);
		assert.equal(isPhoneViewport(375, { userAgent: 'Android', maxTouchPoints: 1 }), true);
	});

	test('applies only the covered portion of an embedded viewport', () => {
		const host = { left: 20, top: 70, width: 360, height: 600 };
		const viewport = { offsetLeft: 0, offsetTop: 100, width: 390, height: 380, scale: 1 };
		assert.deepEqual(visibleBounds(host, viewport), { left: 0, top: 30, width: 360, height: 380 });
		assert.deepEqual(visibleBounds(host, { ...viewport, offsetTop: 0 }), { left: 0, top: 0, width: 360, height: 310 });
		const full = { left: 0, top: 0, width: 360, height: 600 };
		assert.deepEqual(visibleBounds(host, { ...viewport, scale: 1.5 }), full);
		assert.deepEqual(visibleBounds(host, null), full);
	});

	test('an asynchronous pop cannot dismiss a replacement layer or bypass a veto', () => {
		let pops = 0;
		let dismissals = 0;
		const host = Object.assign(new EventTarget(), {
			history: {
				state: null as unknown,
				pushState(state: unknown) { this.state = state; },
				back() { pops++; },
			},
		});
		const pop = () => {
			host.history.state = null;
			host.dispatchEvent(new Event('popstate'));
		};
		using navigation = new MobileNavigationStack(host);
		assert.equal(navigation.back(), false);
		navigation.push(() => assert.fail('Closed layer')).dispose();
		assert.equal(pops, 1);
		using next = navigation.push(() => { dismissals++; });
		pop();
		assert.equal(dismissals, 0);
		assert.ok(host.history.state);
		pop();
		assert.equal(dismissals, 1);
		assert.ok(host.history.state);
		next.dispose();
		pop();
		assert.equal(navigation.back(), false);
		assert.equal(pops, 2);
	});
});
