import assert from 'node:assert/strict';
import { expect, type Locator } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';

suite('Docs heading links', () => {
	const browser = useBrowserTests();
	const body = () => browser.page.getByRole('textbox', { name: 'Document body', exact: true });
	const source = () => browser.page.evaluate(() => window.arkdownFixture.source);
	const mount = async (text: string) => {
		await browser.page.goto('/arkdown.html');
		await expect(browser.page.locator('body')).toHaveAttribute('data-ready', 'true');
		await browser.page.evaluate(value => window.arkdownFixture.mount(value), text);
	};
	const select = (label: Locator) => label.evaluate(element => {
		const doc = element.ownerDocument;
		const range = doc.createRange();
		range.selectNodeContents(element);
		doc.getSelection()!.removeAllRanges();
		doc.getSelection()!.addRange(range);
		doc.dispatchEvent(new Event('selectionchange'));
	});
	const link = (href?: string) => browser.page.evaluate(href => window.arkdownFixture.selectedTextLink!.setLink(href), href);
	const shared = () => browser.page.evaluate(async () => {
		const doc = new DOMParser().parseFromString(await window.arkdownFixture.sharedDocument(), 'text/html');
		return {
			headings: [...doc.querySelectorAll('h1,h2,h3')].map(node => [node.id, node.textContent]),
			links: [...doc.querySelectorAll('a[href]')].map(node => node.getAttribute('href')),
			text: doc.body.textContent,
		};
	});

	test('links to duplicate titles survive renaming, reordering and reload, then become inert on deletion', async () => {
		const initial = 'Go there\n\n## Chapter\n\n## Chapter\n\n[Old](#chapter)\n\n[Broken](#unknown)';
		await mount(initial);
		await select(body().locator('p').first());
		await link('#chapter-1');
		const linked = await source();
		assert.match(linked, /^\[Go there\]\(<#ash-heading-[\da-f-]+>\)/u);
		const href = await body().locator('a').first().getAttribute('data-href');
		assert.ok(href);
		const lines = linked.split('\n\n');
		assert.equal(lines[1], '## Chapter');
		assert.equal(lines[2], '## <a id="' + href.slice(1) + '"></a>Chapter');
		await expect(body().locator('h2')).toHaveText(['Chapter', 'Chapter']);
		assert.deepEqual((await shared()).links, ['#chapter-1', '#chapter']);
		await body().press('ControlOrMeta+z');
		assert.equal(await source(), initial);
		await body().press('ControlOrMeta+Shift+z');
		assert.equal(await source(), linked);
		const moved = [lines[2].replace('Chapter', 'Changed title'), lines[1], lines[0], lines[3]].join('\n\n');
		await mount(moved);
		const snapshot = await shared();
		assert.deepEqual(snapshot.headings, [['changed-title', 'Changed title'], ['chapter', 'Chapter']]);
		assert.deepEqual(snapshot.links, ['#changed-title', '#chapter']);
		assert.doesNotMatch(snapshot.text!, /ash-heading/u);
		await body().locator('a').first().click({ modifiers: ['ControlOrMeta'] });
		assert.equal(await browser.page.evaluate(() => document.getSelection()?.anchorNode?.parentElement?.closest('h2')?.textContent), 'Changed title');
		await browser.page.evaluate(value => window.arkdownFixture.external(value), [lines[0], lines[1], lines[2].slice(3)].join('\n\n'));
		const demoted = await shared();
		assert.deepEqual(demoted.links, []);
		assert.doesNotMatch(demoted.text!, /ash-heading/u);
		await expect(body().locator('p').last()).toHaveText('Chapter');
		await browser.page.evaluate(value => window.arkdownFixture.external(value), [lines[0], lines[1]].join('\n\n'));
		assert.deepEqual((await shared()).links, []);
		await select(body().locator('a'));
		await link('https://example.org/');
		assert.equal(await source(), '[Go there](<https://example.org/>)\n\n## Chapter');
	});

	test('a heading above the selection gets one stable anchor reused by text and images', async () => {
		await mount('## **Résumé**\n\nRead');
		await select(body().locator('p'));
		await link('#résumé');
		const linked = await source();
		const href = await body().locator('a').getAttribute('data-href');
		assert.ok(href?.startsWith('#ash-heading-'));
		await expect(body().locator('h2 strong')).toHaveText('Résumé');
		assert.equal(await browser.page.evaluate(() => document.getSelection()?.toString()), 'Read');
		await browser.page.evaluate(() => window.arkdownFixture.insertImage(document.createElement('canvas').toDataURL()));
		await body().locator('.ash-arkdown-image').click();
		await browser.page.evaluate(value => window.arkdownFixture.selectedImageLink!.setLink(value), href!);
		await expect(body().locator('a img')).toHaveCount(1);
		assert.equal((await source()).match(/<a id=/gu)?.length, 1);
		assert.deepEqual((await shared()).links, ['#résumé', '#résumé']);
		await browser.page.evaluate(value => window.arkdownFixture.external(value), linked);
		await select(body().locator('a'));
		await link();
		assert.equal(await source(), linked.replace(/\[Read\]\(<#[^>]+>\)/u, 'Read'));
	});

	test('editing a linked title in rich mode keeps the anchor and retargets the public slug', async () => {
		await mount('Go there\n\n## Original title');
		await select(body().locator('p'));
		await link('#original-title');
		const href = await body().locator('a').getAttribute('data-href');
		await select(body().locator('h2'));
		await browser.page.keyboard.insertText('New title');
		await expect(body().locator('h2')).toHaveText('New title');
		assert.equal(await body().locator('a').getAttribute('data-href'), href);
		assert.deepEqual((await shared()).links, ['#new-title']);
		await body().press('ControlOrMeta+z');
		await expect(body().locator('h2')).toHaveText('Original title');
		assert.deepEqual((await shared()).links, ['#original-title']);
	});

	test('a copied anchor is disambiguated without rewriting the original bookmark', async () => {
		const marker = '<a id="ash-heading-12f4aca4-c227-4ad3-816c-339fa30b0fe6"></a>';
		await mount('Go\n\n# ' + marker + 'Part\n\n# ' + marker + 'Part');
		await select(body().locator('p'));
		await link('#part-1');
		const anchors = await browser.page.evaluate(() => window.arkdownFixture.headings.map(heading => heading.id));
		assert.ok(anchors[0] && anchors[1] && anchors[0] !== anchors[1]);
		assert.ok(marker.includes(anchors[0]));
		assert.deepEqual((await shared()).links, ['#part-1']);
	});

	test('formatted labels stay intact, mixed selections and stale edits cannot nest links', async () => {
		const initial = 'See [**blue** and red](https://example.org/) here\n\n# Start';
		await mount(initial);
		await select(body().locator('p'));
		assert.equal(await browser.page.evaluate(() => !!window.arkdownFixture.selectedTextLink), false);
		await select(body().locator('strong'));
		await link('#start');
		assert.match(await source(), /^See \[\*\*blue\*\* and red\]\(<#ash-heading-/u);
		await select(body().locator('strong'));
		await browser.page.evaluate(() => {
			const pending = window.arkdownFixture.selectedTextLink!;
			window.arkdownFixture.external('Other document');
			pending.setLink('#start');
		});
		assert.equal(await source(), 'Other document');
	});

	test('self links, non-Latin fragments and duplicate slugs never expose raw targets in shared HTML', async () => {
		await mount('# Start\n\n## 日本語\n\n[Go](#%E6%97%A5%E6%9C%AC%E8%AA%9E)\n\n## Start\n\n## Start-1');
		await select(body().locator('h1'));
		await link('#start');
		await expect(body().locator('h1 a')).toHaveText('Start');
		const snapshot = await shared();
		assert.deepEqual(snapshot.headings.map(item => item[0]), ['start', '日本語', 'start-1', 'start-1-1']);
		assert.deepEqual(snapshot.links, ['#start', '#日本語']);
		assert.deepEqual(await browser.page.evaluate(() => window.arkdownFixture.errors), []);
	});
});
