import '../../../../../../editor/test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { suite, test, suiteSetup, suiteTeardown } from 'mocha';
import { startMarkdownMathExtension } from '../../../../../../../../test/fixtures/markdownExtension.js';
import { ensureNoStylesAreLeakedInTestSuite } from '../../../../../../../../test/unit/documentStyles.js';
import { getWindow, getWindowId, scheduleAtNextAnimationFrame } from '../../../../../../base/browser/dom.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import type { IMarkdownString } from '../../../../../../base/common/htmlContent.js';
import { DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { Lexer } from '../../../../../../base/common/marked/marked.js';
import { constObservable } from '../../../../../../base/common/observable.js';
import { IExtensionHostApi, type ExtensionHostFleetSnapshot, type JsonValue } from '../../../../../../platform/extensions/common/extensionHostApi.js';
import { createDisconnectedExtensionHostApi } from '../../../../../../platform/extensions/browser/extensionHostApi.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { ConfigurationRegistry } from '../../../../../../platform/configuration/common/configurationRegistry.js';
import { IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';
import { IAccessibilityService } from '../../../../../../platform/accessibility/common/accessibility.js';
import { IClipboardService } from '../../../../../../platform/clipboard/common/clipboardService.js';
import { BrowserLayoutService, ILayoutService } from '../../../../../../platform/layout/browser/layoutService.js';
import { InMemoryConfigurationService } from '../../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { InstantiationService } from '../../../../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../../../../platform/instantiation/common/serviceCollection.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { IMarkdownRendererService, MarkdownRendererService } from '../../../../../../platform/markdown/browser/markdownRenderer.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hoverService.js';
import { ILinkPresentationService, type ILinkPresentationRule } from '../../../../../../platform/dataChannel/common/dataChannel.js';
import { ISessionSummaryHoverService, SessionSummaryHoverService } from '../../../browser/agentSessions/sessionSummaryHoverService.js';
import { ChatMarkdownContentPart, IChatThemePreview } from '../../../browser/widget/chatContentParts/chatMarkdownContentPart.js';
import { IncrementalDOMMorpher } from '../../../browser/widget/chatContentParts/chatIncrementalRendering/chatIncrementalRendering.js';
import { ChatContentMarkdownRenderer } from '../../../browser/widget/chatContentMarkdownRenderer.js';
import { chatMarkdownRichContentExtension, expandChatRichContentForCopy, renderChatRichContentText } from '../../../browser/widget/chatMarkdownRichContent.js';
import { ChatMarkdownRichContentBuilder } from '../../../common/model/chatMarkdownRichContent.js';
import { getChatFindTextParts } from '../../../browser/widget/chatFind/chatFindContent.js';

let math: Awaited<ReturnType<typeof startMarkdownMathExtension>>;
const snapshot = (): ExtensionHostFleetSnapshot => ({
	generation: 1, extensions: [{
		id: 'ash.markdown-math', version: '1', packageDigest: `sha256:${'a'.repeat(64)}`, runtimeApiVersion: 1,
		activationGeneration: 1, incarnation: 1, lifecycle: 'ready', stderr: '', failure: undefined, outputEvents: [],
		registrations: [{ kind: 'dataChannel', registrationId: 'math.render.v2', channelId: 'math.render.v2' }],
	}]
});

function services(
	overrides: Partial<IExtensionHostApi> = {},
	opener: IOpenerService = { open: async () => true } as unknown as IOpenerService,
	linkPresentation?: { service: ILinkPresentationService; hover: Pick<IHoverService, 'setupHover'>; },
): InstantiationService {
	const instance = new InstantiationService(new ServiceCollection([IOpenerService, opener]));
	instance.registerInstance(IContextMenuService, { _serviceBrand: undefined, contextMenuStyle: 'custom', showContextMenu() { }, hideContextMenu() { }, onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None });
	instance.registerInstance(IAccessibilityService, { status: (message: string) => assert.fail(message) } as unknown as IAccessibilityService);
	instance.registerInstance(IClipboardService, { writeText: () => assert.fail('Unexpected clipboard write') } as unknown as IClipboardService);
	instance.registerInstance(INotificationService, { error: (error: unknown) => assert.fail(String(error)) } as unknown as INotificationService);
	instance.registerSingleton(ILayoutService, () => new BrowserLayoutService({ root: document.body }));
	const registry = new ConfigurationRegistry();
	registry.registerConfiguration({ key: 'markdown.math.enabled', defaultValue: true, parse: value => Boolean(value) });
	registry.registerConfiguration({ key: 'markdown.math.macros', defaultValue: {}, parse: value => value });
	instance.registerSingleton(IConfigurationService, () => new InMemoryConfigurationService(registry));
	instance.registerInstance(IExtensionHostApi, {
		...createDisconnectedExtensionHostApi(async () => { throw new Error('No host'); }),
		list: async () => snapshot(),
		invoke: (request, signal) => math.invoke(request.registrationId, request.operation, request.payload, signal),
		...overrides,
	});
	instance.registerInstance(IMarkdownRendererService, instance.createInstance(MarkdownRendererService));
	instance.registerInstance(ILinkPresentationService, linkPresentation?.service ?? { onDidChangeLinkPresentationRules: Event.None, linkPresentationRules: [] } as unknown as ILinkPresentationService);
	instance.registerSingleton(ISessionSummaryHoverService, () => instance.createInstance(SessionSummaryHoverService));
	instance.registerInstance(IHoverService, (linkPresentation?.hover ?? {}) as IHoverService);
	return instance;
}

function fragmentContents(element: HTMLElement): string {
	const copy = element.cloneNode(true) as HTMLElement;
	for (const fragment of copy.querySelectorAll('.ash-chat-markdown-fragment')) fragment.replaceWith(...fragment.childNodes);
	for (const table of copy.querySelectorAll('table')) table.closest('.ash-chat-markdown-table-scroll')?.replaceWith(table);
	return copy.innerHTML;
}

suite('Shared chat Markdown rendering', () => {
	ensureNoStylesAreLeakedInTestSuite();
	ensureNoDisposablesAreLeakedInTestSuite();
	suiteSetup(async function () { this.timeout(600000); math = await startMarkdownMathExtension(); });
	suiteTeardown(async () => { await math?.dispose(); });

	test('a streaming theme waits for the complete recipe before mounting the card', () => {
		using scope = services();
		const render = mock.fn(() => document.createElement('article'));
		scope.registerInstance(IChatThemePreview, { _serviceBrand: undefined, renderThemeCard: render });
		const source = '```ash-theme\n{"palette":["#abcdef"]}';
		using part = scope.createInstance(ChatMarkdownContentPart, {
			ownerDocument: document, markdown: source, fillInIncompleteTokens: true, synchronousInitialRender: true,
			getChatItem: () => ({ id: 'reply', type: 'agentMessage', text: source, transient: true }),
		});
		assert.equal(part.codeblocks.length, 0);
		assert.doesNotMatch(part.domNode.textContent!, /palette/u);
		assert.equal(render.mock.callCount(), 0);
		part.tryIncrementalUpdate({ value: source + '\n```' }, false);
		assert.equal(render.mock.callCount(), 1);
		assert.ok(part.domNode.querySelector('article'));
	});

	test('rich streaming reuses closed blocks and keeps canonical output on correction', async () => {
		using scope = services();
		using renderer = scope.createInstance(ChatContentMarkdownRenderer);
		const builder = new ChatMarkdownRichContentBuilder('');
		const child = builder.add({ kind: 'box', style: {}, block: true, markdown: 'Nested card text' });
		const card = builder.add({ kind: 'details', label: 'Stable card', markdown: child, block: true, data: '' });
		const initial = `${card}\n\n${'A closed paragraph with ordinary text.\n\n'.repeat(48)}Growing tail`;
		const initialContent = { ...builder.content!, parts: [...builder.content!.parts] };
		let didRender: () => void = () => { };
		using part = scope.createInstance(ChatMarkdownContentPart, { ownerDocument: document, asyncRenderCallback: () => didRender() });
		const update = (value: string, richContent: typeof initialContent, incomplete: boolean) => new Promise<void>(resolve => {
			didRender = resolve;
			part.tryIncrementalUpdate({ value, supportHtml: true, richContent }, incomplete);
		});
		await update(initial, initialContent, true);
		const stable = part.domNode.querySelector('details')!;
		assert.ok(stable);
		stable.open = false;
		const additional = builder.add({ kind: 'textLiteral', label: 'New card', block: true });
		const next = `${initial} continues.\n\n${additional}\n\nLast paragraph.`;
		const lexer = mock.method(Lexer, 'lex');
		try {
			await update(next, { ...builder.content!, parts: [...builder.content!.parts] }, true);
			assert.equal(part.domNode.querySelector('details'), stable);
			assert.equal(stable.open, false);
			assert.match(part.domNode.textContent!, /New card/u);
			assert.ok(lexer.mock.calls.length && lexer.mock.calls.every(call => call.arguments[0].length < initial.length));
		} finally { lexer.mock.restore(); }
		const corrected = { ...builder.content!, parts: builder.content!.parts.map((value, index) => index === 0 ? { ...value, markdown: 'Corrected nested text' } : value) };
		await update(next, corrected, false);
		using canonical = renderer.render({ value: next, supportHtml: true }, { markedExtensions: [chatMarkdownRichContentExtension(corrected)] });
		assert.equal(fragmentContents(part.domNode), canonical.element.innerHTML);
		assert.match(part.domNode.textContent!, /Corrected nested text/u);
	});

	test('renders CJK emphasis and bare links without changing literal or explicit Markdown', () => {
		const literal = '这是**「原样」**内容。https://example.com。句子';
		const value = [
			'这是**「重点」**内容。𠮷**重点。**𠮷。これは*「重要」*です。',
			'这是**「外层 *细节*」**内容。~~**重点。**文~~后。',
			'详情见 https://example.com/a_(b)。下一句见 www.example.org，后文。',
			'[显式](https://example.com/路径。保留) 和 <https://example.com/路径。保留>',
			`\`${literal}\``,
			String.raw`这是\*\*「转义」\*\*内容。a**"English"**b`,
		].join('\n\n');
		using scope = services();
		using renderer = scope.createInstance(ChatContentMarkdownRenderer);
		using result = renderer.render({ value });
		assert.deepEqual([...result.element.querySelectorAll('strong, em')].map(node => node.textContent), ['「重点」', '重点。', '「重要」', '「外层 细节」', '细节', '重点。']);
		assert.equal(result.element.querySelector('del')?.textContent, '重点。文');
		assert.deepEqual([...result.element.querySelectorAll('a')].map(node => [node.textContent, decodeURI(node.getAttribute('href')!)]), [
			['https://example.com/a_(b)', 'https://example.com/a_(b)'], ['www.example.org', 'http://www.example.org'],
			['显式', 'https://example.com/路径。保留'], ['https://example.com/路径。保留', 'https://example.com/路径。保留'],
		]);
		assert.equal(result.element.querySelector('code')?.textContent, literal);
		assert.match(result.element.textContent!, /这是\*\*「转义」\*\*内容。a\*\*"English"\*\*b/u);
		assert.match(renderChatRichContentText(value, undefined), /这是「重点」内容。𠮷重点。𠮷。これは「重要」です。/u);
		assert.ok(getChatFindTextParts({ id: 'reply', type: 'agentMessage', text: value, transient: false }).some(part => part.text.includes('这是「重点」内容。')));
	});

	test('renders response parts from the shared model and keeps internal references out of text consumers', () => {
		const builder = new ChatMarkdownRichContentBuilder('');
		const files = [
			['report.xlsx', 'xls-green'], ['report.XLS', 'xls-green'], ['report.csv', 'csv-green'],
			['report.doc', 'docx-blue'], ['report.docx', 'docx-blue'], ['report.pdf', 'pdf-red'], ['report.zip', 'archive'],
		] as const;
		const labels = files.map(([label]) => builder.add({ kind: 'resource', label, block: false, markdown: '' }));
		const details = builder.add({ kind: 'details', label: 'Framework', markdown: '', block: false, data: 'First line\nSecond | line' });
		const value = `**文件：**${labels.join(' · ')}\n\n| Framework | Note |\n| --- | --- |\n| ${details} | Same row |`;
		const richContent = builder.content!;
		using scope = services();
		using renderer = scope.createInstance(ChatContentMarkdownRenderer);
		using result = renderer.render({ value, supportThemeIcons: true }, {
			markedExtensions: [chatMarkdownRichContentExtension(richContent)],
		});
		assert.equal(result.element.querySelector('strong')?.textContent, '文件：');
		assert.equal(result.element.querySelector('a'), null);
		const icons = [...result.element.querySelectorAll('.ash-chat-file-link-icon')];
		assert.deepEqual(icons.map(icon => [
			icon.parentElement?.textContent, icon.querySelector<HTMLElement>('.ash-icon[aria-hidden="true"]')?.dataset.ashIconId,
		]), files);
		assert.equal(result.element.querySelectorAll('tbody tr').length, 1);
		assert.equal(result.element.querySelector('td details pre')?.textContent, 'First line\nSecond | line');
		assert.equal(result.element.querySelector('td:last-child')?.textContent, 'Same row');
		const text = renderChatRichContentText(value, richContent);
		assert.match(text, /report\.xlsx[\s\S]*Second \| line/u);
		assert.doesNotMatch(text, /ash-rich|\$\(/u);
		const copied = expandChatRichContentForCopy(value, richContent);
		assert.match(copied, /\*\*文件：\*\*<span>report\.xlsx<\/span>/u);
		assert.doesNotMatch(copied, /ash-rich:|\$\(/u);
		const found = getChatFindTextParts({ id: 'reply', type: 'agentMessage', text: value, transient: false, markdown: { supportHtml: true, richContent } });
		assert.ok(found.some(part => part.text.includes('Second | line')));
	});

	test('copies nested layout as Markdown in reading order', () => {
		const builder = new ChatMarkdownRichContentBuilder('');
		const first = builder.add({ kind: 'box', style: { flex: '1' }, block: true, markdown: '**First step**\n\nPrepare the sample.' });
		const arrow = builder.add({ kind: 'icon', label: '→', style: { size: 'sm' }, block: false, fallback: { href: 'https://example.com', label: 'Open' } });
		const second = builder.add({ kind: 'box', style: { flex: '1' }, block: true, markdown: '**Second step**\n\nUse `control`.' });
		const row = builder.add({ kind: 'row', style: { align: 'center' }, block: true, markdown: [first, arrow, second].join('\n') });
		const thirdTitle = builder.add({ kind: 'text', style: {}, block: false, markdown: '**Third step**' });
		const thirdCaption = builder.add({ kind: 'text', style: { color: 'secondary' }, block: false, markdown: 'Record the result.' });
		const diagram = builder.add({ kind: 'box', style: { border: 'true' }, block: true, markdown: row + '\n\n' + thirdTitle + '\n' + thirdCaption });
		const value = 'Before\n' + diagram + '\nAfter';
		assert.equal(expandChatRichContentForCopy(value, builder.content), [
			'Before', '**First step**', 'Prepare the sample.', '→', '**Second step**', 'Use `control`.', '**Third step**\nRecord the result.', 'After',
		].join('\n\n'));
	});

	const corpus = JSON.parse(readFileSync(resolve(process.cwd(), 'test/fixtures/markdownMath.json'), 'utf8')) as { name: string; markdown: string; formulas: { source: string; display: string; }[]; }[];
	for (const entry of corpus) {
		test(`shared formula syntax: ${entry.name}`, () => {
			using scope = services();
			using renderer = scope.createInstance(ChatContentMarkdownRenderer);
			using result = renderer.render({ value: entry.markdown });
			assert.deepEqual([...result.element.querySelectorAll<HTMLElement>('.ash-katex-container')].map(element => ({ source: element.dataset.latex, display: element.dataset.mathDisplay })), entry.formulas);
		});
	}

	test('math candidates after long Markdown retain delimiter and escape semantics', () => {
		using scope = services();
		using renderer = scope.createInstance(ChatContentMarkdownRenderer);
		const prose = '**strong** [link](https://example.com) `code` 中文😀 '.repeat(96);
		for (const entry of corpus) {
			using result = renderer.render({ value: `${prose}\n\n${entry.markdown}` });
			assert.deepEqual([...result.element.querySelectorAll<HTMLElement>('.ash-katex-container')].map(element => ({ source: element.dataset.latex, display: element.dataset.mathDisplay })), entry.formulas, entry.name);
		}
		using inline = renderer.render({ value: prose + String.raw`\$escaped\$ \\(escaped\\) \\[escaped\\] $x$ \(y\)` });
		assert.deepEqual([...inline.element.querySelectorAll<HTMLElement>('.ash-katex-container')].map(element => element.dataset.latex), ['x', 'y']);
	});

	test('dense incomplete formulas retain literal text and later complete formulas', () => {
		using scope = services();
		using renderer = scope.createInstance(ChatContentMarkdownRenderer);
		const incomplete = String.raw`Incomplete \( candidate **bold** and price $5. `.repeat(256);
		using result = renderer.render({ value: incomplete + String.raw` Complete $x+1$ and \[y^2\].` });
		assert.deepEqual([...result.element.querySelectorAll<HTMLElement>('.ash-katex-container')].map(element => ({ source: element.dataset.latex, display: element.dataset.mathDisplay })), [
			{ source: 'x+1', display: 'inline' },
			{ source: 'y^2', display: 'block' },
		]);
		assert.equal(result.element.querySelectorAll('strong').length, 256);
		assert.equal((result.element.textContent!.match(/Incomplete/g) ?? []).length, 256);
	});

	test('streaming Markdown recognizes late math closers and retires formulas on correction', async () => {
		using scope = services();
		using part = scope.createInstance(ChatMarkdownContentPart, { ownerDocument: document });
		const prefix = '**Price** $5 and $10. '.repeat(64) + '\n\n';
		const render = async (value: string, incomplete = true): Promise<void> => {
			part.tryIncrementalUpdate({ value }, incomplete);
			const frame = new DeferredPromise<void>();
			using scheduled = scheduleAtNextAnimationFrame(getWindow(part.domNode), () => frame.complete());
			await frame.p;
		};
		for (const [opener, closer] of [['$', '$'], ['$$', '$$'], ['\\(', '\\)'], ['\\[', '\\]']]) {
			const open = `${prefix}${opener}x+1`;
			await render(open);
			assert.equal(part.domNode.querySelector('[data-latex]'), null, opener);
			await render(open + closer);
			assert.deepEqual([...part.domNode.querySelectorAll('[data-latex]')].map(node => node.getAttribute('data-latex')), ['x+1'], opener);
			await render(`${prefix}Corrected $5.`, false);
			assert.equal(part.domNode.querySelector('[data-latex]'), null, opener);
			assert.ok(part.domNode.textContent?.includes('Corrected $5.'));
		}
	});

	test('formula closing delimiters retain the existing scan limit', () => {
		using scope = services();
		using renderer = scope.createInstance(ChatContentMarkdownRenderer);
		for (const [opening, closing] of [['$', '$'], ['$$', '$$'], ['\\(', '\\)'], ['\\[', '\\]']]) {
			for (const end of [19_999, 20_000]) {
				const text = 'x'.repeat(end - opening.length);
				using result = renderer.render({ value: opening + text + closing });
				// An over-limit $$ candidate can still contain a valid single-dollar
				// formula starting one character later. Preserve that existing fallback.
				const expected = end < 20_000 || opening === '$$'
					? [{ source: text, display: opening === '$$' && end < 20_000 || opening === '\\[' ? 'block' : 'inline' }]
					: [];
				assert.deepEqual([...result.element.querySelectorAll<HTMLElement>('.ash-katex-container')].map(element => ({ source: element.dataset.latex, display: element.dataset.mathDisplay })), expected, `${opening} closing at ${end}`);
			}
		}
	});

	for (const [name, source] of [
		['paragraphs and incomplete inline syntax', 'First **bold** and `code`.\n\nSecond *unfinished\n\nThird [label](https://example.com).'],
		['setext heading and rule', 'A title\n======\n\nA paragraph\n\n---\n\nTail.'],
		['table header and body', 'Intro.\n\n| Name | Value |\n| --- | --- |\n| a | **b** |\n| c | d |\n\nTail.'],
		['loose nested lists', 'Intro.\n\n- one\n\n  continued\n  - nested\n\n- two\n\nOutside.'],
		['blockquote and alert', 'Intro.\n\n> [!NOTE]\n> First\n>\n> Second\n\nOutside.'],
		['later reference definition', 'Read [later] and [label][later].\n\nMiddle.\n\n[later]: https://example.com "Title"\n\nTail.'],
		['definition in a blockquote', 'Read [later].\n\n> [later]: https://example.com\n\nTail.'],
		['display math across paragraphs', 'Intro.\n\n$$\na +\n\nb\n$$\n\nTail.'],
		['escaped display math across paragraphs', 'Intro.\n\n\\[\na +\n\nb\n\\]\n\nTail.'],
		['HTML source and Unicode', '中文 😀 **bold**.\n\n<div>raw\n\nHTML</div>\n\nTail.'],
		['CRLF normalization', 'First.\r\n\r\nSecond **bold**.\r\n\r\nTail.'],
	] as const) {
		test(`incremental blocks match complete rendering: ${name}`, () => {
			using scope = services();
			using renderer = scope.createInstance(ChatContentMarkdownRenderer);
			using part = scope.createInstance(ChatMarkdownContentPart, { ownerDocument: document });
			for (let end = 1; end <= source.length; end += 3) {
				const markdown = { value: source.slice(0, end), supportThemeIcons: true, supportAlertSyntax: true };
				part.tryIncrementalUpdate(markdown, true);
				using expected = renderer.render(markdown, { fillInIncompleteTokens: true });
				assert.equal(fragmentContents(part.domNode), expected.element.innerHTML, `${name}, prefix ${end}`);
			}
			for (const value of [source, `Inserted.\n\n${source}`, source.replace(/Intro|First|Read/u, 'Corrected'), 'Replaced.', '']) {
				const markdown = { value, supportThemeIcons: true, supportAlertSyntax: true };
				part.tryIncrementalUpdate(markdown, false);
				using expected = renderer.render(markdown);
				assert.equal(fragmentContents(part.domNode), expected.element.innerHTML, `${name}, correction ${value}`);
			}
		});
	}

	test('completed blocks keep nodes, handlers and current response context through corrections', () => {
		using scope = services();
		const actions: string[] = [];
		using part = scope.createInstance(ChatMarkdownContentPart, {
			ownerDocument: document, markdown: 'Same.\n\nSame.\n\n[Open](https://example.com)\n\nTail',
			actionHandler: (_href: string, markdown: IMarkdownString) => actions.push(markdown.value),
		});
		const paragraphs = [...part.domNode.querySelectorAll('p')];
		const link = part.domNode.querySelector('a')!;
		const next = 'Inserted.\n\nSame.\n\nSame.\n\n[Open](https://example.com)\n\nTail changed.';
		part.tryIncrementalUpdate({ value: next }, true);
		assert.equal(part.domNode.querySelectorAll('p')[1], paragraphs[0]);
		assert.equal(part.domNode.querySelectorAll('p')[2], paragraphs[1]);
		assert.equal(part.domNode.querySelector('a'), link);
		link.click();
		assert.deepEqual(actions, [next]);
	});

	for (const [inline, selector] of [['**bold**', 'strong'], ['[Open](https://example.com)', 'a']] as const) {
		test(`streaming Markdown resumes after closed ${selector} without inline code`, async () => {
			using scope = services();
			using renderer = scope.createInstance(ChatContentMarkdownRenderer);
			const prefix = `Read ${inline} for context. `.repeat(224);
			let didRender: () => void = () => { };
			using part = scope.createInstance(ChatMarkdownContentPart, {
				ownerDocument: document,
				asyncRenderCallback: () => didRender(),
			});
			const render = (value: string, incomplete: boolean) => new Promise<void>(resolve => {
				didRender = resolve;
				part.tryIncrementalUpdate({ value }, incomplete);
			});
			await render(prefix, true);
			const stable = part.domNode.querySelector(selector);
			assert.ok(stable);
			const lexer = mock.method(Lexer, 'lex');
			const appended = `${prefix}More **text** and [a link](https://example.org).`;
			try {
				await render(appended, true);
				const lengths = lexer.mock.calls.map(call => call.arguments[0].length);
				assert.ok(lengths.length && lengths.every(length => length < prefix.length), `Lexed source lengths: ${lengths.join(', ')}`);
			} finally {
				lexer.mock.restore();
			}
			assert.equal(part.domNode.querySelector(selector), stable);
			using expected = renderer.render({ value: appended }, { fillInIncompleteTokens: true });
			assert.equal(fragmentContents(part.domNode), expected.element.innerHTML);

			const heading = `${appended}\n---`;
			await render(heading, true);
			using expectedHeading = renderer.render({ value: heading }, { fillInIncompleteTokens: true });
			assert.equal(fragmentContents(part.domNode), expectedHeading.element.innerHTML);
			assert.ok(part.domNode.querySelector('h2'));

			const corrected = appended.replace('Read', 'Corrected');
			await render(corrected, false);
			using expectedCorrection = renderer.render({ value: corrected });
			assert.equal(fragmentContents(part.domNode), expectedCorrection.element.innerHTML);
		});
	}

	test('streaming Markdown keeps price rows until a later dollar closes an inline formula', async () => {
		using scope = services();
		using renderer = scope.createInstance(ChatContentMarkdownRenderer);
		using part = scope.createInstance(ChatMarkdownContentPart, { ownerDocument: document });
		const render = async (value: string, incomplete = true) => {
			part.tryIncrementalUpdate({ value }, incomplete);
			const frame = new DeferredPromise<void>();
			using scheduled = scheduleAtNextAnimationFrame(getWindow(part.domNode), () => frame.complete());
			await frame.p;
		};
		const prices = Array.from({ length: 128 }, (_, i) => `- Item ${i}: **$${i + 1}.00** [source](https://example.org)`).join('\n');
		await render(prices);
		const first = part.domNode.querySelector('a');
		assert.ok(first);
		const open = prices + '\n- Formula $x+1';
		const lexer = mock.method(Lexer, 'lex');
		try {
			await render(open);
			const lengths = lexer.mock.calls.map(call => call.arguments[0].length);
			assert.ok(lengths.length && lengths.every(length => length < 512), `Lexed source lengths: ${lengths.join(', ')}`);
		} finally {
			lexer.mock.restore();
		}
		assert.equal(part.domNode.querySelector('a'), first);
		assert.equal(part.domNode.querySelector('[data-latex]'), null);
		await render(open + '$');
		assert.deepEqual([...part.domNode.querySelectorAll('[data-latex]')].map(node => node.getAttribute('data-latex')), ['x+1']);
		const corrected = prices + '\n- Total **$500**.\n\nDone.';
		await render(corrected, false);
		using expected = renderer.render({ value: corrected });
		assert.equal(fragmentContents(part.domNode), expected.element.innerHTML);
	});

	test('streaming Markdown list markers retain the checkpoint until the last item is filled', async () => {
		using scope = services();
		using renderer = scope.createInstance(ChatContentMarkdownRenderer);
		// Code delimiters in a completed paragraph must not force a full list scan.
		for (const [ordered, intro] of [[false, ''], [true, ''], [false, 'See ```items``` below.\n\n']] as const) {
			const marker = (index: number) => ordered ? `${index})` : '-';
			const prefix = intro + Array.from({ length: 128 }, (_, index) => `${marker(index + 1)} Item ${index + 1} with **bold** and \`code\`.`).join('\n');
			let didRender: () => void = () => { };
			using part = scope.createInstance(ChatMarkdownContentPart, {
				ownerDocument: document,
				asyncRenderCallback: () => didRender(),
			});
			const render = (value: string) => new Promise<void>(resolve => {
				didRender = resolve;
				part.tryIncrementalUpdate({ value }, true);
			});
			await render(prefix);
			const stable = part.domNode.querySelector('li');
			assert.ok(stable);
			const lexer = mock.method(Lexer, 'lex');
			try {
				const tail = `${prefix}\n${marker(129)}`;
				for (const value of [tail, `${tail} `, `${tail} Added item`]) {
					const start = lexer.mock.callCount();
					await render(value);
					const lengths = lexer.mock.calls.slice(start).map(call => call.arguments[0].length);
					assert.ok(lengths.length && lengths.every(length => length < 512), `Lexed source lengths: ${lengths.join(', ')}`);
					using expected = renderer.render({ value }, { fillInIncompleteTokens: true });
					assert.equal(fragmentContents(part.domNode), expected.element.innerHTML);
					assert.equal(part.domNode.querySelector('li'), stable);
				}
				const loose = `${tail} Added item\n\n${marker(130)} Loose item`;
				await render(loose);
				using expected = renderer.render({ value: loose }, { fillInIncompleteTokens: true });
				assert.equal(fragmentContents(part.domNode), expected.element.innerHTML);
				assert.ok(part.domNode.querySelector('li > p'));
			} finally {
				lexer.mock.restore();
			}
		}
	});

	test('streaming Markdown commits a frame-batched model update within the same frame', async () => {
		const committed: string[] = [];
		using morpher = new IncrementalDOMMorpher(document.body, true, 4096, markdown => committed.push(markdown.value));
		const frame = new DeferredPromise<readonly string[]>();
		using update = scheduleAtNextAnimationFrame(getWindow(document.body), () => {
			morpher.tryMorph({ value: 'Intermediate response' }, true);
			morpher.tryMorph({ value: 'Latest response' }, true);
		});
		using observed = scheduleAtNextAnimationFrame(getWindow(document.body), () => frame.complete([...committed]), -1);
		assert.deepEqual(await frame.p, ['Latest response']);
	});

	test('streaming Markdown discards a queued append when a replacement exceeds the size limit', async () => {
		const committed: string[] = [];
		using morpher = new IncrementalDOMMorpher(document.body, true, 16, markdown => committed.push(markdown.value));
		assert.equal(morpher.tryMorph({ value: 'Queued append' }, true), true);
		const replacement = 'An oversized replacement';
		morpher.update({ value: replacement }, false);
		assert.deepEqual(committed, [replacement]);
		const frame = new DeferredPromise<void>();
		using scheduled = scheduleAtNextAnimationFrame(getWindow(document.body), () => frame.complete());
		await frame.p;
		assert.deepEqual(committed, [replacement]);
	});

	test('large tails coalesce terminal snapshots and cancel queued work on clear, hide and disposal', async () => {
		using scope = services();
		const actions: string[] = [];
		let updates = 0;
		using part = scope.createInstance(ChatMarkdownContentPart, {
			ownerDocument: document,
			actionHandler: (_href: string, markdown: IMarkdownString) => actions.push(markdown.value),
			asyncRenderCallback: () => updates++,
		});
		const frame = () => new Promise<void>(resolve => {
			const scheduled = scheduleAtNextAnimationFrame(getWindow(part.domNode), () => { scheduled.dispose(); resolve(); });
		});
		const prefix = 'Large **stable** [Open](https://example.com) response. '.repeat(128);
		part.tryIncrementalUpdate({ value: prefix + 'intermediate' }, true);
		part.tryIncrementalUpdate({ value: prefix + 'corrected' }, true);
		part.tryIncrementalUpdate({ value: prefix + 'terminal' }, false);
		await changedUntil(part.domNode, () => part.domNode.textContent!.trimEnd().endsWith('terminal'));
		assert.equal(updates, 1);
		const stable = part.domNode.querySelector('strong');
		part.tryIncrementalUpdate({ value: prefix + 'next' }, true);
		await changedUntil(part.domNode, () => part.domNode.textContent!.trimEnd().endsWith('next'));
		assert.equal(part.domNode.querySelector('strong'), stable);
		part.domNode.querySelector('a')!.click();
		assert.deepEqual(actions, [prefix + 'next']);
		part.tryIncrementalUpdate({ value: prefix + 'stale' }, true);
		part.tryIncrementalUpdate({ value: '' }, false);
		await frame();
		assert.equal(part.domNode.textContent, '');
		const before = updates;
		assert.equal(part.tryQueueIncrementalUpdate({ value: prefix + 'queued before hiding' }, true), true);
		part.setVisible(false);
		await frame();
		assert.equal(part.domNode.textContent, '');
		assert.equal(updates, before);
		part.tryIncrementalUpdate({ value: prefix + 'hidden' }, true);
		await frame();
		assert.equal(updates, before);
		part.tryIncrementalUpdate({ value: prefix + 'visible terminal' }, false);
		part.setVisible(true);
		await changedUntil(part.domNode, () => part.domNode.textContent!.trimEnd().endsWith('visible terminal'));
		const completed = updates;
		part.tryIncrementalUpdate({ value: prefix + 'disposed' }, true);
		part.dispose();
		await frame();
		assert.equal(updates, completed);
	});

	test('Markdown tail patches retain link watchers and retire removed anchors', async () => {
		using rulesChanged = new Emitter<void>();
		const rule: ILinkPresentationRule = { id: 'example', uriPattern: /^https:\/\/example\.com\//u, kind: 'resource' };
		let enabled = true;
		let opened = 0;
		let closed = 0;
		using scope = services({}, undefined, {
			service: {
				_serviceBrand: undefined,
				onDidChangeLinkPresentationRules: rulesChanged.event,
				get linkPresentationRules() { return enabled ? [rule] : []; },
				registerLinkPresentationProvider: () => { throw new Error('Unexpected registration'); },
				getLinkPresentationRule: resource => enabled && rule.uriPattern.test(resource.toString()) ? rule : undefined,
				createLinkPresentationWatcher: (_providerId, resource) => {
					opened++;
					return Object.assign(toDisposable(() => closed++), { presentation: constObservable({ kind: 'resource' as const, title: resource.path }) });
				},
			},
			hover: {
				setupHover: () => Object.assign(toDisposable(() => { }), { visible: false, show() { }, hide() { }, update() { } }),
			},
		});
		using part = scope.createInstance(ChatMarkdownContentPart, { ownerDocument: document });
		const prefix = 'Read [first](https://example.com/stable) `code`. ' + 'Ordinary `code`. '.repeat(320);
		const render = async (value: string, label: string) => {
			part.tryIncrementalUpdate({ value }, true);
			await changedUntil(part.domNode, () => part.domNode.querySelector('a:last-child')?.textContent === label);
		};
		const first = prefix + '[tail](https://example.com/tail)';
		await render(first, '/tail');
		const stable = part.domNode.querySelector('a');
		assert.deepEqual([opened, closed], [2, 0]);
		await render(first + ' [added](https://example.com/added)', '/added');
		assert.equal(part.domNode.querySelector('a'), stable);
		assert.deepEqual([opened, closed], [3, 0]);
		await render(prefix + '[replaced](https://example.com/replaced)', '/replaced');
		assert.equal(part.domNode.querySelector('a'), stable);
		assert.deepEqual([opened, closed], [4, 2]);

		enabled = false;
		rulesChanged.fire();
		assert.equal(stable?.textContent, 'first');
		assert.equal(closed, opened);
		enabled = true;
		rulesChanged.fire();
		assert.equal(stable?.textContent, '/stable');
		part.dispose();
		assert.equal(closed, opened);
	});

	test('large-tail reuse preserves canonical sanitization, escaped text and current link handlers', async () => {
		using scope = services();
		using renderer = scope.createInstance(ChatContentMarkdownRenderer);
		const prefix = '**kept** [Open](https://example.com) &lt;literal&gt; &amp; '.repeat(128);
		const actions: string[] = [];
		using part = scope.createInstance(ChatMarkdownContentPart, {
			ownerDocument: document,
			markdown: prefix + 'initial',
			actionHandler: (href: string) => actions.push(href),
		});
		await changedUntil(part.domNode, () => part.domNode.textContent!.trimEnd().endsWith('initial'));
		const kept = part.domNode.querySelector('strong');
		const value = prefix + '&lt;script&gt;still text&lt;/script&gt; [blocked](javascript:alert(1)) **changed**';
		part.tryIncrementalUpdate({ value });
		await changedUntil(part.domNode, () => part.domNode.textContent!.trimEnd().endsWith('changed'));
		using expected = renderer.render({ value });
		assert.equal(fragmentContents(part.domNode), expected.element.innerHTML);
		assert.equal(part.domNode.querySelector('strong'), kept);
		assert.equal(part.domNode.querySelector('script'), null);
		assert.ok(part.domNode.textContent!.includes('<script>still text</script>'));
		assert.equal(part.domNode.querySelector('a[href^="javascript:"]'), null);
		part.domNode.querySelector('a')!.click();
		assert.deepEqual(actions, ['https://example.com']);
		const command = prefix + '[Run](command:allowed.command)';
		const commandLink = 'a[href="command:allowed.command"]';
		part.tryIncrementalUpdate({ value: command, isTrusted: { enabledCommands: ['allowed.command'] } });
		await changedUntil(part.domNode, () => !!part.domNode.querySelector(commandLink));
		part.tryIncrementalUpdate({ value: command, isTrusted: false });
		await changedUntil(part.domNode, () => !part.domNode.querySelector(commandLink));
		assert.ok(part.domNode.textContent?.includes('Run'));
	});

	test('large scheduled formulas retain the entire ordered macro scope', async () => {
		const batches: unknown[] = [];
		using scope = services({ invoke: (request, signal) => { batches.push(request.payload); return math.invoke(request.registrationId, request.operation, request.payload, signal); } });
		using part = scope.createInstance(ChatMarkdownContentPart, { ownerDocument: document });
		const prefix = 'Large formula response. '.repeat(256);
		part.tryIncrementalUpdate({ value: prefix + '$x$' }, true);
		const formulas = [String.raw`\newcommand{\scheduledfoo}{x^2}\scheduledfoo`, String.raw`\scheduledfoo+1`];
		part.tryIncrementalUpdate({ value: prefix + formulas.map(value => `$${value}$`).join(' ') }, false);
		await changedUntil(part.domNode, () => part.domNode.querySelectorAll('math').length === 2);
		assert.deepEqual(batches, [{ formulas: formulas.map(source => ({ source, display: 'inline' })), macros: {} }]);
	});

	test('large-tail links retain the shared default opener and command trust policy', async () => {
		const opened: unknown[] = [];
		using scope = services({}, { open: async (href, options) => { opened.push([href, options]); return true; } } as IOpenerService);
		const trusted = { enabledCommands: ['allowed.command'] };
		using part = scope.createInstance(ChatMarkdownContentPart, {
			ownerDocument: document,
			markdown: { value: 'Large **response**. '.repeat(256) + '[Command](command:allowed.command)', isTrusted: trusted },
		});
		await changedUntil(part.domNode, () => !!part.domNode.querySelector('a'));
		const link = part.domNode.querySelector('a')!;
		link.click();
		assert.deepEqual(opened, [['command:allowed.command', { fromUserGesture: true, allowContributedOpeners: true, allowCommands: ['allowed.command'], skipValidation: undefined, sourceWindowId: getWindowId(document.defaultView!) }]]);
		part.dispose();
		const click = new document.defaultView!.MouseEvent('click', { bubbles: true, cancelable: true });
		click.preventDefault();
		link.dispatchEvent(click);
		assert.equal(opened.length, 1);
	});

	test('corrections can merge an unchanged preceding block with a new continuation', () => {
		using scope = services();
		using renderer = scope.createInstance(ChatContentMarkdownRenderer);
		using part = scope.createInstance(ChatMarkdownContentPart, { ownerDocument: document });
		for (const value of ['- first\n\nOutside.', '- first\n\n  continuation.', '> quote\n\nOutside.', '> quote\n\n> continuation.']) {
			part.tryIncrementalUpdate({ value });
			using expected = renderer.render({ value });
			assert.equal(fragmentContents(part.domNode), expected.element.innerHTML, value);
		}
	});

	test('metadata changes invalidate retained blocks and preserve the complete renderer size limit', () => {
		using scope = services();
		using renderer = scope.createInstance(ChatContentMarkdownRenderer);
		using part = scope.createInstance(ChatMarkdownContentPart, { ownerDocument: document });
		const value = '<details><summary>Details</summary>Body</details>\n\n[run](command:test)\n\nTail';
		for (const supportHtml of [false, true, false]) for (const isTrusted of [false, true]) {
			const markdown = { value, supportHtml, isTrusted };
			part.tryIncrementalUpdate(markdown);
			using expected = renderer.render(markdown);
			assert.equal(fragmentContents(part.domNode), expected.element.innerHTML);
		}
		const before = fragmentContents(part.domNode);
		assert.throws(() => part.tryIncrementalUpdate({ value: 'x'.repeat(4 * 1024 * 1024 + 1) }), /supported size/u);
		assert.equal(fragmentContents(part.domNode), before);
	});

	test('incremental responses retain one ordered formula batch across paragraph boundaries', async () => {
		const requests: JsonValue[] = [];
		using scope = services({
			invoke: async request => {
				requests.push(request.payload);
				const { formulas } = request.payload as { formulas: JsonValue[]; };
				return { results: formulas.map(() => ({ status: 'rendered', html: '<math><mi>x</mi></math>' })) };
			}
		});
		using part = scope.createInstance(ChatMarkdownContentPart, { ownerDocument: document, markdown: 'Intro.\n\n$\\gdef\\foo{x}\\foo$' });
		part.tryIncrementalUpdate({ value: 'Intro.\n\n$\\gdef\\foo{x}\\foo$\n\nBetween.\n\n$\\foo$' }, true);
		await changedUntil(part.domNode, () => part.domNode.querySelectorAll('math').length === 2);
		assert.deepEqual(requests, [{ formulas: [{ source: '\\gdef\\foo{x}\\foo', display: 'inline' }, { source: '\\foo', display: 'inline' }], macros: {} }]);
	});

	test('coalesces streaming batches and reuses completed results for prose-only updates', async () => {
		mock.timers.enable({ apis: ['setTimeout'] });
		try {
			let lists = 0;
			const requests: JsonValue[] = [];
			using scope = services({
				list: async () => { lists++; return snapshot(); },
				invoke: async request => { requests.push(request.payload); return { results: [{ status: 'rendered', html: '<math><mi>x</mi></math>' }] }; },
			});
			using renderer = scope.createInstance(ChatContentMarkdownRenderer);
			let current = renderer.render({ value: '$a$' });
			try {
				for (const value of ['$b$', '$x$', '$x$ prose', '$x$ more prose']) {
					current.dispose(); current = renderer.render({ value });
					await new Promise<void>(resolve => setImmediate(resolve));
					mock.timers.tick(1);
				}
				assert.equal(requests.length, 0);
				mock.timers.tick(32);
				await changedUntil(current.element, () => !!current.element.querySelector('math'));
				assert.deepEqual(requests, [{ formulas: [{ source: 'x', display: 'inline' }], macros: {} }]);
				assert.equal(lists, 1);
				current.dispose(); current = renderer.render({ value: '$x$ final prose' });
				await changedUntil(current.element, () => !!current.element.querySelector('math'));
				assert.equal(requests.length, 1);
				assert.equal(lists, 1);
			} finally { current.dispose(); }
		} finally { mock.timers.reset(); }
	});

	test('bounds completed batch reuse and does not cache formulas independently of macro scope', async () => {
		mock.timers.enable({ apis: ['setTimeout'] });
		try {
			const requests: JsonValue[] = [];
			using scope = services({
				invoke: async request => {
					requests.push(request.payload);
					const { formulas } = request.payload as { formulas: JsonValue[]; };
					return { results: formulas.map(() => ({ status: 'rendered', html: '<math><mi>x</mi></math>' })) };
				}
			});
			using renderer = scope.createInstance(ChatContentMarkdownRenderer);
			for (const value of [...Array.from({ length: 10 }, (_, i) => `$x+${i}$`), '$x+9$', '$x+0$', '$\\gdef\\foo{x}\\foo$ $\\foo$', '$\\gdef\\foo{y}\\foo$ $\\foo$']) {
				using result = renderer.render({ value });
				await new Promise<void>(resolve => setImmediate(resolve));
				mock.timers.tick(32);
				await changedUntil(result.element, () => !!result.element.querySelector('math'));
			}
			assert.equal(requests.length, 13);
			assert.deepEqual(requests.slice(-2), [
				{ formulas: [{ source: '\\gdef\\foo{x}\\foo', display: 'inline' }, { source: '\\foo', display: 'inline' }], macros: {} },
				{ formulas: [{ source: '\\gdef\\foo{y}\\foo', display: 'inline' }, { source: '\\foo', display: 'inline' }], macros: {} },
			]);
		} finally { mock.timers.reset(); }
	});

	test('uses the service code renderer and retains safe HTML and formulas in one result', async () => {
		using scope = services();
		let completed!: () => void;
		const pending = new Promise<void>(resolve => { completed = resolve; });
		scope.get(IMarkdownRendererService).setDefaultCodeBlockRenderer({
			renderCodeBlock: async (_language, text) => {
				const code = document.createElement('code'); code.textContent = `highlighted ${text}`; return code;
			}
		});
		using resultRenderer = scope.createInstance(ChatContentMarkdownRenderer);
		using result = resultRenderer.render({ value: '<details><summary>Details</summary>Retained</details>\n\n$$\\frac{a}{b}+\\sqrt{x}$$\n\n```ts\nconst value = 1;\n```', supportHtml: true }, { asyncRenderCallback: completed });
		await Promise.all([pending, changedUntil(result.element, () => !!result.element.querySelector('math mfrac'))]);
		assert.equal(result.element.querySelector('summary')?.textContent, 'Details');
		assert.ok(result.element.querySelector('math mfrac'));
		assert.equal(result.element.querySelector('.ash-katex-container')?.getAttribute('data-latex'), '\\frac{a}{b}+\\sqrt{x}');
		assert.match(result.element.querySelector('pre')?.textContent ?? '', /highlighted const value = 1;/u);
	});

	test('retains blocked media descriptions without provider URLs or duplicate network policy', () => {
		using scope = services();
		using resultRenderer = scope.createInstance(ChatContentMarkdownRenderer);
		using result = resultRenderer.render({ value: '![Diagram](https://example.com/image)\n\n<video src="https://example.com/movie" title="Demo"/>', supportHtml: true }, { sanitizerConfig: { replaceWithPlaintext: false } });
		assert.equal(result.element.querySelector('img[src],video[src]'), null);
		assert.deepEqual(Array.from(result.element.querySelectorAll('.ash-chat-markdown-media'), item => item.textContent), ['Diagram', 'Demo']);
		assert.doesNotMatch(result.element.innerHTML, /chatgpt|https:\/\/example/u);
	});

	for (const disposeBeforeLoad of [false, true]) {
		test(`pending workspace images ${disposeBeforeLoad ? 'ignore completion after disposal' : 'load before unavailable media receives a text fallback'}`, async () => {
			using resources = new DisposableStore();
			const objectUrl = 'blob:https://ash.invalid/workspace-image';
			const created: Blob[] = [];
			const revoked: string[] = [];
			const urls = document.defaultView!.URL;
			for (const key of ['createObjectURL', 'revokeObjectURL'] as const) {
				const descriptor = Object.getOwnPropertyDescriptor(urls, key);
				Object.defineProperty(urls, key, {
					configurable: true,
					value: key === 'createObjectURL' ? (blob: Blob) => { created.push(blob); return objectUrl; } : (value: string) => { revoked.push(value); },
				});
				resources.add(toDisposable(() => {
					if (descriptor) Object.defineProperty(urls, key, descriptor);
					else Reflect.deleteProperty(urls, key);
				}));
			}
			using scope = services();
			using renderer = scope.createInstance(ChatContentMarkdownRenderer);
			const read = new DeferredPromise<Blob>();
			const completed = new DeferredPromise<void>();
			const requests: string[] = [];
			using result = renderer.render({ value: '![Workspace](ash-remote://ssh+host/image.png)\n\n![Blocked](https://example.com/image)' }, {
				sanitizerConfig: { replaceWithPlaintext: false },
				imageResourceLoader: resource => { requests.push(resource.toString()); return read.p; },
				asyncRenderCallback: () => { void completed.complete(); },
			});
			const image = result.element.querySelector('img[alt="Workspace"]');
			assert.ok(image, 'A pending file image must remain owned by the base renderer');
			assert.equal(image.hasAttribute('src'), false);
			assert.deepEqual(requests, ['ash-remote://ssh+host/image.png']);
			assert.deepEqual(created, []);
			if (disposeBeforeLoad) result.dispose();
			const blob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
			await read.complete(blob);
			if (disposeBeforeLoad) {
				// Drain the settled resource promise; a disposed render must neither update nor notify.
				await new Promise<void>(resolve => setImmediate(resolve));
				assert.deepEqual(created, []);
				assert.deepEqual(revoked, []);
				assert.equal(image.hasAttribute('src'), false);
				assert.equal(completed.isSettled, false);
			} else {
				await completed.p;
				assert.equal(result.element.querySelector('img'), image);
				assert.equal(image.getAttribute('src'), objectUrl);
				assert.deepEqual(created, [blob]);
				assert.deepEqual(Array.from(result.element.querySelectorAll('.ash-chat-markdown-media'), item => item.textContent), ['Blocked']);
				result.dispose();
				assert.deepEqual(revoked, [objectUrl]);
			}
		});
	}

	test('does not render code examples or currency as math, and retains invalid formulas', async () => {
		using scope = services();
		using resultRenderer = scope.createInstance(ChatContentMarkdownRenderer);
		using result = resultRenderer.render({ value: '`$x$`\n\n```latex\n$$x$$\n```\n\ncost$x$word and $("#id")\n\n$\\notAFormula{x}$\n\n\\(x+1\\)' });
		await changedUntil(result.element, () => !!result.element.querySelector('math'));
		assert.equal(result.element.querySelectorAll('.ash-katex-container').length, 2);
		assert.equal(result.element.querySelector('code')?.textContent, '$x$');
		assert.match(result.element.textContent ?? '', /cost\$x\$word[\s\S]*\\notAFormula\{x\}/u);
	});

	test('sanitizes formula markup, links and inline styles without expanding trust', () => {
		using scope = services();
		using resultRenderer = scope.createInstance(ChatContentMarkdownRenderer);
		using result = resultRenderer.render({ value: '$\\href{javascript:alert(1)}{unsafe}$\n\n<span onclick="alert(1)" style="position:fixed;background:url(https://example.com/tracker);color:red">Visible</span>', supportHtml: true }, { sanitizerConfig: { replaceWithPlaintext: false } });
		assert.equal(result.element.querySelector('[onclick],script,a[href^="javascript:"]'), null);
		assert.match(result.element.textContent ?? '', /Visible/u);
		assert.doesNotMatch(result.element.querySelector('span[style]')?.getAttribute('style') ?? '', /fixed|url\(/u);
	});

	test('activates the declared math capability and sends one ordered batch with message-scoped macros', async () => {
		const requests: unknown[] = [];
		let activated = false;
		using scope = services({
			list: async () => ({ ...snapshot(), extensions: snapshot().extensions.map(runtime => ({ ...runtime, lifecycle: 'dormant', incarnation: undefined, registrations: [] })) }),
			activateByEvent: async request => { requests.push(request.event); activated = true; return snapshot(); },
			invoke: (request, signal) => { requests.push(request.payload); return math.invoke(request.registrationId, request.operation, request.payload, signal); },
		});
		await scope.get(IConfigurationService).updateValue('markdown.math.macros', { '\\RR': '\\mathbb{R}' });
		using resultRenderer = scope.createInstance(ChatContentMarkdownRenderer);
		using result = resultRenderer.render({ value: '$\\newcommand{\\chatfoo}{x^2}\\chatfoo$\n\n$\\chatfoo+\\RR$' });
		await changedUntil(result.element, () => result.element.querySelectorAll('math').length === 2);
		assert.equal(activated, true);
		assert.deepEqual(requests, [
			{ type: 'capability', capability: 'math.render.v2' },
			{ formulas: [{ source: '\\newcommand{\\chatfoo}{x^2}\\chatfoo', display: 'inline' }, { source: '\\chatfoo+\\RR', display: 'inline' }], macros: { '\\RR': '\\mathbb{R}' } },
		]);
		assert.doesNotMatch(result.element.innerHTML, /katex-error|#cc0000/);
	});

	test('follows settings and provider revocation without rerendering unrelated fleet output', async () => {
		using changed = new Emitter<number>();
		let current = snapshot();
		let calls = 0;
		using scope = services({
			list: async () => current,
			onDidChange: listener => changed.event(listener),
			invoke: (request, signal) => { calls++; return math.invoke(request.registrationId, request.operation, request.payload, signal); },
		});
		const configuration = scope.get(IConfigurationService);
		using resultRenderer = scope.createInstance(ChatContentMarkdownRenderer);
		using result = resultRenderer.render({ value: '$x$' });
		await changedUntil(result.element, () => !!result.element.querySelector('math'));
		current = { ...current, generation: 2 }; changed.fire(2);
		await Promise.resolve(); await Promise.resolve();
		assert.equal(calls, 1);
		await configuration.updateValue('markdown.math.enabled', false);
		assert.equal(result.element.textContent?.trim(), '$x$');
		await configuration.updateValue('markdown.math.enabled', true);
		await changedUntil(result.element, () => !!result.element.querySelector('math'));
		current = { generation: 3, extensions: [] }; changed.fire(3);
		await changedUntil(result.element, () => !result.element.querySelector('math'));
		assert.equal(result.element.textContent?.trim(), '$x$');
	});

	test('does not leak macro definitions into another message', async () => {
		using scope = services();
		using firstRenderer = scope.createInstance(ChatContentMarkdownRenderer);
		using first = firstRenderer.render({ value: '$\\newcommand{\\isolated}{x}\\isolated$' });
		await changedUntil(first.element, () => !!first.element.querySelector('math'));
		using secondRenderer = scope.createInstance(ChatContentMarkdownRenderer);
		using second = secondRenderer.render({ value: '$\\isolated$' });
		await changedUntil(second.element, () => !!second.element.querySelector('[data-math-diagnostic=invalidFormula]'));
		assert.match(second.element.querySelector('[data-math-diagnostic]')?.getAttribute('title') ?? '', /This formula could not be rendered/);
		assert.match(second.element.textContent ?? '', /\\isolated/u);
	});

	test('aborts rendering on connection loss and restores formulas after reconnecting', async () => {
		using connection = new Emitter<'ready' | 'stopped'>();
		let entered!: () => void;
		const pending = new Promise<void>(resolve => { entered = resolve; });
		let signal: AbortSignal | undefined;
		let disconnected = false;
		using scope = services({
			onConnectionState: listener => connection.event(listener),
			invoke: (request, cancellation) => {
				if (disconnected) { return math.invoke(request.registrationId, request.operation, request.payload, cancellation); }
				signal = cancellation; entered();
				return new Promise(() => { });
			},
		});
		using resultRenderer = scope.createInstance(ChatContentMarkdownRenderer);
		using result = resultRenderer.render({ value: '$x$' });
		await pending;
		connection.fire('stopped'); disconnected = true;
		assert.equal(signal?.aborted, true);
		assert.equal(result.element.textContent?.trim(), '$x$');
		connection.fire('ready');
		await changedUntil(result.element, () => !!result.element.querySelector('math'));
	});

	test('streaming keeps async math on the current nodes while reusing ordinary paragraphs', async () => {
		let entered!: () => void;
		const pending = new Promise<void>(resolve => { entered = resolve; });
		let firstSignal: AbortSignal | undefined;
		let finish!: (value: JsonValue) => void;
		using scope = services({
			invoke: (request, signal) => {
				if (!firstSignal) {
					firstSignal = signal; entered();
					return new Promise(resolve => { finish = resolve; });
				}
				return math.invoke(request.registrationId, request.operation, request.payload, signal);
			}
		});
		using part = scope.createInstance(ChatMarkdownContentPart, { ownerDocument: document, markdown: 'Stable paragraph\n\n$x$' });
		await pending;
		const paragraph = part.domNode.querySelector('p');
		part.tryIncrementalUpdate({ value: 'Stable paragraph\n\n$x$\n\nAppended text' }, true);
		assert.equal(firstSignal?.aborted, false);
		assert.equal(part.domNode.querySelector('p'), paragraph);
		finish(await math.invoke('math.render.v2', 'receiveData', { formulas: [{ source: 'x', display: 'inline' }], macros: {} }));
		await changedUntil(part.domNode, () => !!part.domNode.querySelector('math'));
		await Promise.resolve(); await Promise.resolve();
		assert.ok(part.domNode.querySelector('math'));
		assert.doesNotMatch(part.domNode.textContent ?? '', /stale formula/);
	});

	test('cancels retired renders and ignores late results even when the output element is reused', async () => {
		let finish!: (value: JsonValue) => void;
		let entered!: () => void;
		const pending = new Promise<void>(resolve => { entered = resolve; });
		let invocationSignal: AbortSignal | undefined;
		let cancelled!: () => void;
		const aborted = new Promise<void>(resolve => { cancelled = resolve; });
		using scope = services({ invoke: (_request, signal) => { invocationSignal = signal; signal?.addEventListener('abort', cancelled, { once: true }); entered(); return new Promise(resolve => { finish = resolve; }); } });
		const target = document.createElement('div');
		using resultRenderer = scope.createInstance(ChatContentMarkdownRenderer);
		const result = resultRenderer.render({ value: '$old$' }, {}, target);
		await pending;
		result.dispose();
		await aborted;
		assert.equal(invocationSignal?.aborted, true);
		using nextRenderer = scope.createInstance(ChatContentMarkdownRenderer);
		using next = nextRenderer.render({ value: 'New message' }, {}, target);
		finish({ results: [{ status: 'rendered', html: '<span>Stale math</span>' }] });
		await Promise.resolve(); await Promise.resolve();
		assert.equal(target.textContent?.trim(), 'New message');
	});

	test('retains source for unavailable, malformed and failed providers and sanitizes successful output', async () => {
		const responses: readonly JsonValue[] = [null, { html: ['old contract'] }, { results: [] }, { results: [{ status: 'rendered', html: 42 }] }, { results: [{ status: 'source', diagnostic: { code: 'unknown' } }] }];
		for (const response of responses) {
			let entered!: () => void;
			const invoked = new Promise<void>(resolve => { entered = resolve; });
			using scope = services({ invoke: async () => { entered(); return response; } });
			using resultRenderer = scope.createInstance(ChatContentMarkdownRenderer);
			using result = resultRenderer.render({ value: '$x$' });
			await invoked;
			await new Promise<void>(resolve => setImmediate(resolve));
			assert.equal(result.element.textContent?.trim(), '$x$');
		}
		using scope = services({ invoke: async () => ({ results: [{ status: 'rendered', html: '<math><mi>x</mi></math><img src="https://example.com/tracker" onerror="alert(1)"><script>alert(1)</script><span style="position:fixed;color:red">safe</span>' }] }) });
		using resultRenderer = scope.createInstance(ChatContentMarkdownRenderer);
		using result = resultRenderer.render({ value: '$x$' });
		await changedUntil(result.element, () => !!result.element.querySelector('math'));
		assert.equal(result.element.querySelector('img,script,[onerror]'), null);
		assert.doesNotMatch(result.element.innerHTML, /position:fixed|https:\/\/example.com/);
	});

	test('retains source when the provider rejects or throws before returning a promise', async () => {
		for (const synchronous of [true, false]) {
			let entered!: () => void;
			const invoked = new Promise<void>(resolve => { entered = resolve; });
			using scope = services({
				invoke: () => {
					entered();
					if (synchronous) { throw new Error('Unavailable'); }
					return Promise.reject(new Error('Unavailable'));
				}
			});
			using renderer = scope.createInstance(ChatContentMarkdownRenderer);
			using result = renderer.render({ value: '$x$' });
			await invoked;
			await new Promise<void>(resolve => setImmediate(resolve));
			assert.equal(result.element.textContent?.trim(), '$x$');
		}
	});

	test('disabled math does not query or activate the optional provider', async () => {
		const unexpected = async (): Promise<never> => { throw new Error('Disabled math must not request a provider'); };
		let calls = 0;
		using scope = services({ list: () => { calls++; return unexpected(); }, activateByEvent: unexpected, invoke: unexpected });
		await scope.get(IConfigurationService).updateValue('markdown.math.enabled', false);
		using renderer = scope.createInstance(ChatContentMarkdownRenderer);
		using result = renderer.render({ value: '$x$' });
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.equal(calls, 0);
		assert.equal(result.element.textContent?.trim(), '$x$');
	});

	test('keeps SVG dimensions from real formulas and rejects executable or unbounded lengths', async () => {
		using scope = services();
		using resultRenderer = scope.createInstance(ChatContentMarkdownRenderer);
		using result = resultRenderer.render({ value: '$\\sqrt{x}+\\overbrace{a+b}+\\widehat{ABC}$' });
		await changedUntil(result.element, () => !!result.element.querySelector('svg'));
		for (const svg of result.element.querySelectorAll('svg')) {
			assert.match(svg.getAttribute('width') ?? '', /^(?:400em|100%)$/);
			assert.match(svg.getAttribute('height') ?? '', /^[\d.]+em$/);
		}
		using unsafe = services({ invoke: async () => ({ results: [{ status: 'rendered', html: '<svg width="url(https://example.com)" height="100000em"><path d="M0 0"/></svg>' }] }) });
		using rejectedRenderer = unsafe.createInstance(ChatContentMarkdownRenderer);
		using rejected = rejectedRenderer.render({ value: '$x$' });
		await changedUntil(rejected.element, () => !!rejected.element.querySelector('svg'));
		assert.equal(rejected.element.querySelector('svg')?.hasAttribute('width'), false);
		assert.equal(rejected.element.querySelector('svg')?.hasAttribute('height'), false);
	});

	test('preserves successful siblings and presents structured diagnostic reasons as inert text', async () => {
		using scope = services({
			invoke: async (): Promise<JsonValue> => ({
				results: [
					{ status: 'rendered', html: '<math><mi>x</mi></math>' },
					{ status: 'source', diagnostic: { code: 'invalidFormula', message: '<img src=x onerror=alert(1)>' } },
					{ status: 'source', diagnostic: { code: 'outputLimit' } },
				]
			})
		});
		using resultRenderer = scope.createInstance(ChatContentMarkdownRenderer);
		using result = resultRenderer.render({ value: '$x$ $bad$ $large$' });
		await changedUntil(result.element, () => !!result.element.querySelector('[data-math-diagnostic=outputLimit]'));
		assert.equal(result.element.querySelectorAll('math').length, 1);
		assert.equal(result.element.querySelector('[data-math-diagnostic=invalidFormula]')?.textContent, '$bad$');
		assert.match(result.element.querySelector('[data-math-diagnostic=invalidFormula]')?.getAttribute('title') ?? '', /<img src=x/);
		assert.equal(result.element.querySelector('[data-math-diagnostic=outputLimit]')?.textContent, '$large$');
		assert.equal(result.element.querySelector('img,[onerror]'), null);
	});

});

/** Observe the DOM effect of an asynchronous provider instead of sleeping for IPC. */
function changedUntil(element: HTMLElement, predicate: () => boolean): Promise<void> {
	if (predicate()) { return Promise.resolve(); }
	return new Promise(resolve => {
		const observer = new element.ownerDocument.defaultView!.MutationObserver(() => {
			if (predicate()) { observer.disconnect(); resolve(); }
		});
		observer.observe(element, { childList: true, subtree: true, attributes: true });
	});
}
