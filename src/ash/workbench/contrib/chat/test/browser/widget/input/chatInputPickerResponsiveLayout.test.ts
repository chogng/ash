import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { ChatInputPickerResponsiveLayout } from '../../../../browser/widget/input/chatInputPickerResponsiveLayout.js';

test('switching the responsive footer retires both observers in the previous window', async () => {
	const { window } = new JSDOM('<body><header></header><footer></footer><footer></footer></body>');
	const targets = new Set<Element>();
	Object.defineProperty(window, 'ResizeObserver', {
		value: class {
			private target!: Element;
			observe(target: Element) { targets.add(this.target = target); }
			disconnect() { targets.delete(this.target); }
		}
	});
	mock.timers.enable({ apis: ['setTimeout'] });
	try {
		const [first, second] = window.document.querySelectorAll('footer');
		Object.defineProperty(second, 'clientWidth', { value: 400 });
		let layouts = 0;
		const toolbar = window.document.querySelector('header')!;
		using layout = new ChatInputPickerResponsiveLayout(toolbar);
		assert.deepEqual([...targets], [toolbar]);
		layout.setFooter(first!, () => []);
		layout.setFooter(second!, () => { layouts++; return []; });
		assert.deepEqual([...targets], [second]);
		layout.scheduleLayout();
		layout.scheduleLayout();
		assert.equal(layouts, 0);
		mock.timers.tick(1);
		assert.equal(layouts, 1);
		first!.textContent = 'stale';
		await Promise.resolve();
		mock.timers.tick(1);
		assert.equal(layouts, 1);
		second!.textContent = 'active';
		await Promise.resolve();
		mock.timers.tick(1);
		assert.equal(layouts, 2);
	} finally {
		mock.timers.reset();
		window.close();
	}
	assert.equal(targets.size, 0);
});
