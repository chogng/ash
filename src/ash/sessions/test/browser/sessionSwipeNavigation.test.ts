import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import type { ICommandService } from '../../../platform/commands/common/commands.js';
import type { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { registerSessionSwipeNavigation, SESSION_SWIPE_SETTING } from '../../../workbench/contrib/sessions/browser/parts/sessionSwipeNavigation.js';

function createGrid() {
	const { window } = new JSDOM('<section class="ash-chat-transcript-viewport"><p></p><div class="ash-chat-code-block-editor"></div><div class="table"></div></section><textarea></textarea>');
	const grid = window.document.body;
	const commands: string[] = [];
	let enabled = true;
	const listener = registerSessionSwipeNavigation(grid,
		{ getValue: (key: string) => key === SESSION_SWIPE_SETTING && enabled } as IConfigurationService,
		{ executeCommand: async (id: string) => { commands.push(id); } } as ICommandService);
	return {
		grid, commands,
		disable() { enabled = false; },
		wheel(timeStamp: number, deltaX: number, options: WheelEventInit = {}, selector = 'p') {
			const event = new window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX, ...options });
			Object.defineProperty(event, 'timeStamp', { value: timeStamp });
			grid.querySelector(selector)!.dispatchEvent(event);
			return event.defaultPrevented;
		},
		[Symbol.dispose]() { listener.dispose(); window.close(); },
	};
}

test('horizontal swipes accumulate 100 pixels and ignore momentum across transcript changes', () => {
	using view = createGrid();
	assert.equal(view.wheel(0, 60, { deltaY: 5 }), true);
	view.wheel(16, 39);
	assert.deepEqual(view.commands, []);
	view.wheel(32, 1);
	view.grid.querySelector('p')!.replaceWith(view.grid.ownerDocument.createElement('p'));
	view.wheel(48, 120);
	view.wheel(110, -130);
	assert.deepEqual(view.commands, ['sessionsViewPane.navigateNextSession']);
	view.wheel(400, -110);
	assert.deepEqual(view.commands, ['sessionsViewPane.navigateNextSession', 'sessionsViewPane.navigatePreviousSession']);
});

test('session swipes yield to vertical scrolling, zoom, modified wheels, editors and nested scrollers', () => {
	using view = createGrid();
	const table = view.grid.querySelector<HTMLElement>('.table')!;
	table.style.overflowX = 'auto';
	Object.defineProperties(table, { scrollWidth: { value: 500 }, clientWidth: { value: 200 } });
	let time = 0;
	for (const options of [{ deltaY: 180 }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { deltaMode: 1 }]) {
		assert.equal(view.wheel(time += 300, 120, options), false);
		assert.equal(view.wheel(time + 10, 120), false);
	}
	for (const selector of ['.table', '.ash-chat-code-block-editor', 'textarea']) {
		assert.equal(view.wheel(time += 300, 120, {}, selector), false);
		assert.equal(view.wheel(time + 10, 120), false);
	}
	view.disable();
	assert.equal(view.wheel(time + 300, 120), false);
	assert.deepEqual(view.commands, []);
});
