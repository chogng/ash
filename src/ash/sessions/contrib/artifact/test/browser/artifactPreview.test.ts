import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { ArtifactPreview } from '../../browser/artifactPreview.js';

test('Artifact preview refreshes changed output without reloading identical content or taking focus', () => {
	const { window } = new JSDOM('<body><textarea></textarea><section></section></body>');
	using cleanup = toDisposable(() => window.close());
	const source = window.document.querySelector('textarea')!;
	const output = window.document.querySelector('section')!;
	const renders: string[] = [];
	const changes: boolean[] = [];
	let clears = 0;
	const preview = new ArtifactPreview<string>(output, {
		render: value => { assert.ok(!output.hidden); renders.push(value); },
		clear: () => clears++,
	});
	using listener = preview.onDidChangeOpen(open => changes.push(open));
	source.focus();
	assert.ok(output.hidden);
	preview.open('first');
	preview.open('first');
	preview.open('second');
	assert.deepEqual(renders, ['first', 'second']);
	assert.deepEqual(changes, [true]);
	assert.equal(window.document.activeElement, source);
	assert.ok(!source.inert);
	preview.close();
	preview.close();
	assert.ok(output.hidden);
	assert.equal(clears, 1);
	preview.open('second');
	preview.dispose();
	assert.deepEqual(changes, [true, false, true]);
	assert.deepEqual(renders, ['first', 'second', 'second']);
	assert.equal(clears, 2);
	assert.ok(!output.isConnected);
});

test('Artifact preview restores the replaced editor on Escape and on layout errors', () => {
	const { window } = new JSDOM('<body><textarea></textarea><section tabindex="0"></section></body>');
	using cleanup = toDisposable(() => window.close());
	const editor = window.document.querySelector('textarea')!;
	const output = window.document.querySelector('section')!;
	using preview = new ArtifactPreview<string>(output, {
		render: value => {
			assert.ok(editor.hidden);
			output.textContent = value;
			if (value === 'broken') throw new Error('Layout failed');
		},
		clear: () => output.replaceChildren(),
		focusEditor: () => editor.focus(),
	});
	using listener = preview.onDidChangeOpen(open => { editor.hidden = open; });
	preview.open('page');
	assert.equal(window.document.activeElement, output);
	const handled = new window.KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
	handled.preventDefault();
	output.dispatchEvent(handled);
	assert.ok(preview.isOpen);
	output.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
	assert.equal(window.document.activeElement, editor);
	assert.equal(output.textContent, '');
	assert.throws(() => preview.open('broken'), /Layout failed/);
	assert.ok(!preview.isOpen && output.hidden && !editor.hidden);
	assert.equal(output.textContent, '');
	assert.equal(window.document.activeElement, editor);
});
