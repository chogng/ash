import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { renderSessionWorkspaceTitle } from '../../browser/sessionWorkspaceTitle.js';

test('Session workspace title reads the current rename state and read-only tooltip on each hover', () => {
	const browser = new JSDOM('<!doctype html><body></body>');
	using windowLifetime = toDisposable(() => browser.window.close());
	using store = new DisposableStore();
	let tooltip = 'Project in workspace';
	const title = renderSessionWorkspaceTitle(browser.window.document.body, store, () => tooltip);
	const hover = () => {
		title.dispatchEvent(new browser.window.Event('pointerenter'));
		return title.title;
	};
	title.textContent = 'Project';
	assert.equal(hover(), 'Project in workspace');
	title.classList.add('editable');
	assert.equal(hover(), 'Double-click to rename');
	title.textContent = 'Renamed';
	tooltip = 'Renamed in workspace';
	title.classList.remove('editable');
	assert.equal(hover(), 'Renamed in workspace');
	store.clear();
	assert.equal(hover(), '');
});
