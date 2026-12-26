import { URI } from '../../common/uri.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../common/utils.js';
import { setIconResolver } from '../../browser/ui/lxicons/lxicon.js';
import { JSDOM } from 'jsdom';
import { IconLabel } from '../../browser/ui/iconlabel/iconlabel.js';
import { HighlightedLabel } from '../../browser/ui/highlightedlabel/highlightedLabel.js';
import { SimpleIconLabel } from '../../browser/ui/iconlabel/simpleIconLabel.js';
import { h } from '../../browser/dom.js';
import { registerLxicon } from '../../common/lxiconsUtil.js';
import { setHoverDelegate, type IManagedHover } from '../../browser/ui/hover/hoverDelegate.js';

test('HighlightedLabel preserves source ranges across CRLF, escaped icons and hover updates', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using cleanup = { [Symbol.dispose]: () => dom.window.close() };
	using label = new HighlightedLabel(dom.window.document.body);
	const text = 'a\r\n\\$(unknown)😀z';
	const matches = [{ start: text.length - 3, end: text.length - 1, extraClasses: ['hit'] }];
	label.set(text, matches, 'First', true, true);
	assert.equal(label.element.textContent, 'a↵$(unknown)😀z');
	assert.equal(label.element.querySelector('.hit')?.textContent, '😀');
	assert.equal(label.element.title, 'First');
	assert.equal(matches[0]?.start, text.length - 3);
	const hit = label.element.querySelector('.hit');
	label.set(text, matches, 'Updated', true, true);
	assert.equal(label.element.querySelector('.hit'), hit);
	assert.equal(label.element.title, 'Updated');
	label.set('plain', [], 'Second');
	assert.equal(label.element.title, 'Second');
	assert.equal(label.element.childElementCount, 0);
	label.set(undefined);
	assert.equal(label.element.textContent, '');
	assert.equal(label.element.title, '');
});

test('IconLabel retains plain text across description changes and clears highlights', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using label = new IconLabel(dom.window.document.body, { label: 'File' });
	const segment = label.labelElement.firstChild;
	label.setLabel('File', 'src');
	assert.equal(label.labelElement.firstChild, segment);
	assert.equal(label.element.textContent, 'Filesrc');
	label.setLabel('File', undefined, { matches: [{ start: 0, end: 2 }] });
	assert.ok(label.labelElement.querySelector('.ash-icon-label-highlight'));
	label.setLabel('File');
	assert.equal(label.labelElement.querySelector('.ash-icon-label-highlight'), null);
	assert.equal(label.labelElement.textContent, 'File');
});

test('IconLabel updates name, description, suffix, and semantic icons in place', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const icon = registerLxicon('test-icon-label-inline', { fontCharacter: 'A' });
	const hoverContents: unknown[] = [];
	using delegate = setHoverDelegate({
		setupDelayedHover() { throw new Error('Unexpected delayed hover registration'); },
		setupHover(options) {
			hoverContents.push(options.content);
			return managedHover();
		},
	});
	using label = new IconLabel(dom.window.document.body, {
		label: '$(test-icon-label-inline) file.ts',
		icon,
		description: 'src',
		suffix: ':3',
		supportIcons: true,
		title: 'Full path',
	});

	assert.equal(label.element.querySelectorAll('.ash-icon').length, 2);
	assert.equal(label.element.querySelector('.ash-icon-label-description')?.textContent, 'src');
	assert.equal(label.element.querySelector('.ash-icon-label-suffix')?.textContent, ':3');
	assert.deepEqual(hoverContents, ['Full path']);

	label.element.classList.add('consumer-class');
	label.setLabel('renamed.ts');
	assert.equal(label.element.textContent, 'renamed.ts');
	assert.equal(label.element.querySelectorAll('.ash-icon').length, 0);
	assert.equal(label.element.classList.contains('consumer-class'), true);
	assert.equal(label.element.querySelector<HTMLElement>('.ash-icon-label-description')?.hidden, true);

	dom.window.close();
});

test('IconLabel targets its containing control for title hovers and releases it on disposal', () => {
	const dom = new JSDOM('<!doctype html><body><button></button></body>');
	try {
		const target = dom.window.document.querySelector('button')!;
		using label = new IconLabel(target, {
			label: 'file.ts', title: 'src/file.ts', hoverTargetOverride: target,
		});
		assert.equal(target.title, 'src/file.ts');
		assert.equal(label.element.hasAttribute('title'), false);
		label.setLabel('renamed.ts', undefined, { title: 'src/renamed.ts' });
		assert.equal(target.title, 'src/renamed.ts');
		assert.equal(label.element.hasAttribute('title'), false);
		label.dispose();
		assert.equal(target.isConnected, true);
		assert.equal(target.hasAttribute('title'), false);
		assert.equal(target.childElementCount, 0);
	} finally {
		dom.window.close();
	}
});

test('IconLabel escapes newlines, maps highlights, and exposes compatibility metadata', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using label = new IconLabel(dom.window.document.body, {
		label: 'first\nsecond',
		domId: 'label-id',
		labelEscapeNewLines: true,
		matches: [{ start: 6, end: 12 }],
		disabledCommand: true,
	});

	assert.equal(label.labelElement.id, 'label-id');
	assert.equal(label.labelElement.textContent, 'first↵second');
	assert.equal(label.labelElement.querySelector('.ash-icon-label-highlight')?.textContent, 'second');
	assert.equal(label.labelElement.parentElement?.classList.contains('disabled'), true);

	dom.window.close();
});

test('IconLabel renders unknown inline icons as literal text', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using label = new IconLabel(dom.window.document.body, {
		label: '$(not-registered) file.ts',
		supportIcons: true,
	});
	assert.equal(label.labelElement.textContent, '$(not-registered) file.ts');
	dom.window.close();
});

test('SimpleIconLabel renders semantic icons and owns its hover', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const icon = registerLxicon('test-simple-icon-label', { fontCharacter: 'A' });
	const container = h(dom.window.document, 'span');
	dom.window.document.body.append(container);
	using label = new SimpleIconLabel(container);
	label.text = `$(test-simple-icon-label) ready`;
	assert.equal(container.querySelectorAll('.ash-icon').length, 1);
	label.text = 'done';
	assert.equal(container.textContent, 'done');
	label.title = 'Done';
	label.title = '';
	dom.window.close();
});

function managedHover(): IManagedHover {
	return {
		visible: false,
		show() { },
		hide() { },
		update() { },
		dispose() { },
		[Symbol.dispose]() { },
	};
}


test('IconLabel switches between file renderers, image icons and hidden icons without stale styles', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		using label = new IconLabel(dom.window.document.body, { label: 'Custom', renderIcon: container => { container.style.fontFamily = 'file-font'; container.style.color = 'red'; container.textContent = 'F'; } });
		const node = label.iconElement;
		const image = URI.parse('data:image/png;base64,aWNvbg==');
		label.setLabel('Custom', undefined, { iconPath: image });
		assert.equal(label.iconElement, node);
		assert.equal(node.style.cssText, '');
		assert.equal(node.querySelector('img')?.src, image.toString());
		assert.equal(node.querySelector('img')?.alt, '');
		label.setLabel('Custom', undefined, { iconPath: image, hideIcon: true });
		assert.equal(node.childElementCount, 0);
		assert.equal(node.getAttribute('aria-hidden'), 'true');
	} finally { dom.window.close(); }
});


suite('IconLabel suffix icons', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	test('keeps text suffixes and literal filenames while mounted icon themes update in place', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			const icon = registerLxicon('test-suffix-icon', { fontCharacter: 'A' });
			using label = new IconLabel(dom.window.document.body, { label: '$(add).ts', suffix: ':3', suffixIcon: icon });
			const mounted = label.element.querySelector('.ash-icon-label-suffix-icon .ash-icon');
			assert.equal(label.labelElement.textContent, '$(add).ts');
			assert.equal(label.element.querySelector('.ash-icon-label-suffix')?.textContent, ':3');
			assert.equal(mounted?.getAttribute('aria-hidden'), 'true');
			assert.equal(mounted?.getAttribute('tabindex'), null);
			label.setLabel('renamed.ts', undefined, { suffix: ':5', suffixIcon: icon });
			setIconResolver(dom.window.document, () => ({ fontCharacter: 'B' }));
			assert.equal(label.element.querySelector('.ash-icon-label-suffix-icon .ash-icon'), mounted);
			assert.equal(mounted?.getAttribute('data-ash-icon-character'), 'B');
			label.clear();
			assert.equal(label.element.querySelector('.ash-icon-label-suffix-icon .ash-icon'), null);
			assert.equal(label.element.querySelector<HTMLElement>('.ash-icon-label-suffix-icon')?.hidden, true);
		} finally { dom.window.close(); }
	});
});
