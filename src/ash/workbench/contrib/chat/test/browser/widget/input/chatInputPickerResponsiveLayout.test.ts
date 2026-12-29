import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { ChatInputPickerResponsiveLayout } from '../../../../browser/widget/input/chatInputPickerResponsiveLayout.js';

test('resizing within a footer fit range reuses its measurements until the labels change', async () => {
	const { window } = new JSDOM('<body><header></header><footer></footer></body>');
	const footer = window.document.querySelector('footer')!;
	let resize: () => void;
	Object.defineProperty(window, 'ResizeObserver', {
		value: class {
			constructor(listener: () => void) { resize = listener; }
			observe() { }
			disconnect() { }
		}
	});
	let width = 400;
	let required = 340;
	let compact = false;
	let secondCompact = false;
	let reads = 0;
	Object.defineProperties(footer, {
		clientWidth: { get: () => width },
		scrollWidth: { get: () => { reads++; return compact ? (secondCompact ? 100 : 200) : required; } },
	});
	mock.timers.enable({ apis: ['setTimeout'] });
	try {
		using layout = new ChatInputPickerResponsiveLayout(window.document.querySelector('header')!);
		layout.setFooter(footer, () => [
			[{ setCompact(value) { compact = value; } }],
			[{ setCompact(value) { secondCompact = value; } }],
		]);
		mock.timers.tick(1);
		assert.ok(reads > 0);
		const changeWidth = (value: number) => {
			width = value;
			resize();
			mock.timers.tick(1);
		};
		reads = 0;
		changeWidth(350);
		assert.equal(reads, 0);
		changeWidth(330);
		assert.equal(compact, true);
		assert.equal(secondCompact, false);
		reads = 0;
		changeWidth(250);
		changeWidth(180);
		assert.equal(secondCompact, true);
		changeWidth(340);
		assert.equal(compact, false);
		assert.equal(secondCompact, false);
		assert.equal(reads, 0);
		required = 480;
		footer.textContent = 'A longer workspace name';
		await Promise.resolve();
		mock.timers.tick(1);
		assert.equal(compact, true);
		changeWidth(480);
		assert.equal(compact, false);
	} finally {
		mock.timers.reset();
		window.close();
	}
});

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
