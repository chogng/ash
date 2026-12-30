import { languagePackCatalog as chineseCatalog } from '../../../../../../../../../.build/desktop/localization/localizationCatalog.zh-CN.js';
import assert from 'node:assert/strict';
import { suite, suiteSetup, test } from 'mocha';
import { expect } from '@playwright/test';
import { useBrowserTests } from '../../../../../../../../../test/unit/browser/context.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { getWindows } from '../../../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { createCodeEditorServices } from '../../../../../../../editor/test/browser/testCodeEditor.js';
import { browserEnvironment } from '../../../../../../../editor/test/browser/testEditorDom.js';
import { createTestEditorServices } from '../../../../../../test/common/testEditorServices.js';
import { resetNlsResolver, setNlsMessages } from '../../../../../../../nls.js';
import { IAccessibleViewService } from '../../../../../../../platform/accessibility/browser/accessibleView.js';
import type { ChatToolCallBinding } from '../../../../../../../platform/agentHost/common/agent.js';
import type { ToolResultPresentation } from '../../../../../../../platform/agentHost/common/agent.js';
import { IChatSessionNavigationService } from '../../../../../../services/chat/common/chatSessionNavigationService.js';
import { IAgentThreadService } from '../../../../../../../platform/agentHost/common/agentService.js';
import { IOpenerService } from '../../../../../../../platform/opener/common/opener.js';
import { ChatGroundedSearchPart } from '../../../../browser/widget/chatContentParts/toolInvocationParts/chatGroundedSearchPart.js';
import { ChatToolInvocationPart } from '../../../../browser/widget/chatContentParts/toolInvocationParts/chatToolInvocationPart.js';
import { ChatToolOutputSubPart } from '../../../../browser/widget/chatContentParts/toolInvocationParts/chatToolOutputPart.js';
import { groupChatTools } from '../../../../browser/widget/chatContentParts/chatToolGroupSummary.js';
import { ChatListWidget } from '../../../../browser/widget/chatListWidget.js';
import { chatTranscriptListItems, type IChatListItem } from '../../../../common/model/chatViewModel.js';
import type { ThreadTranscriptEntry, Turn } from '../../../../../../services/chat/common/chatService.js';

const document = browserEnvironment.window.document;

function toolItem(activity?: ChatToolCallBinding['activity']): IChatListItem {
	return chatTranscriptListItems([{
		type: 'item', entryId: 'tool-call', turnId: 'turn', transient: false,
		item: {
			type: 'toolCall', itemId: 'call', turnId: 'turn', toolCallId: 'call',
			name: 'fixture_tool', argumentsJson: '{"path":"src/main.ts"}',
			binding: { registryGeneration: 1, definitionDigest: 'fixture', sourceChain: [], caller: { type: 'direct' }, activity },
		},
	}])[0];
}

function createToolTestServices(resources: DisposableStore) {
	const services = resources.add(createTestEditorServices(undefined, createCodeEditorServices(resources)));
	services.registerInstance(IAccessibleViewService, {
		_serviceBrand: undefined,
		...Disposable.None, getOpenAriaHint: () => undefined, show: () => false,
		disableHint: async () => { }, showAccessibleViewHelp() { },
	});
	return services;
}

function approvalTurn(pendingInteraction: Turn['pendingInteraction'], status: Turn['status'] = 'waitingForApproval'): Turn {
	const total = { reported: 0, complete: true };
	return {
		turnId: 'turn', status, execution: 'agent', kind: 'coding', approvalMode: 'manual', items: [], pendingInteraction,
		usage: { modelInvocations: 0, inputTokens: total, outputTokens: total, cachedInputTokens: total, cacheWriteInputTokens: total, reasoningTokens: total },
	};
}

suite('Tool activity and input/output presentation', () => {
	suiteSetup(() => { getWindows(); });
	ensureNoDisposablesAreLeakedInTestSuite();

	test('built-in shell output has separate streams and exit details, including restored results', () => {
		using resources = new DisposableStore();
		const services = createToolTestServices(resources);
		using widget = services.createInstance(ChatListWidget, document.createElement('main'), {});
		const item = toolItem({ type: 'command', program: 'git', arguments: ['status', '--short'], workingDirectory: '/workspace' });
		const invocation = item.toolInvocation!;
		const call = { ...invocation.call, name: 'shell-command', binding: { ...invocation.call.binding!, sourceChain: [{ type: 'product' as const, component: 'ash-app-server' }] } };
		const resultText = (stdout: string, stderr: string, exit_code: number) => JSON.stringify({ tool: 'shell-command', result: { stdout, stderr, exit_code, stdout_truncated: false, stderr_truncated: !!stderr } });
		const text = resultText(' M settings.ts\n', 'warning\n', 2);
		const result = { type: 'toolResult' as const, itemId: 'result', turnId: call.turnId, toolCallId: call.toolCallId, isError: false, text };
		const output = [{ type: 'toolOutput' as const, entryId: 'output', turnId: call.turnId, toolCallId: call.toolCallId, stream: 'stdout' as const, text }];
		const section = (name: string) => widget.element.querySelector<HTMLDetailsElement>(`[data-tool-section="${name}"]`)!;
		widget.render([{ ...item, toolInvocation: { ...invocation, call, output } }]);
		assert.equal(section('stdout').querySelector('pre')!.textContent, ' M settings.ts\n');
		assert.equal(section('stderr').querySelector('pre')!.textContent, 'warning\n');
		widget.render([{ ...item, toolInvocation: { ...invocation, call, result } }]);
		assert.equal(section('stdout').querySelector('pre')!.textContent, ' M settings.ts\n');
		assert.equal(section('result').querySelector('pre')!.textContent, 'Exit code: 2\nStandard error was truncated.');
		widget.render([{ ...item, toolInvocation: { ...invocation, call, result: { ...result, text: resultText('', '', 0) } } }]);
		assert.equal(section('stdout').hidden, true);
		assert.equal(section('stderr').hidden, true);
		assert.equal(section('result').querySelector('pre')!.textContent, 'Exit code: 0\nNo output.');
		setNlsMessages('zh-CN', chineseCatalog.bundles);
		try {
			widget.render([{ ...item, toolInvocation: { ...invocation, call, result: { ...result, text: resultText('', '', 0) } } }]);
			assert.equal(section('result').querySelector('pre')!.textContent, '退出码：0\n无输出。');
		} finally {
			resetNlsResolver();
		}
	});

	test('approval matches the exact Turn and Item and never spreads to parallel or completed calls', () => {
		const call = { ...toolItem().toolInvocation!.call, toolCallId: 'provider-call' };
		const entries: ThreadTranscriptEntry[] = [
			{ type: 'item', entryId: 'render-entry', turnId: 'turn', transient: false, item: call },
			{ type: 'item', entryId: 'parallel-entry', turnId: 'turn', transient: false, item: { ...call, itemId: 'parallel-item', toolCallId: 'parallel-call' } },
			{ type: 'item', entryId: 'older-entry', turnId: 'older-turn', transient: false, item: { ...call, turnId: 'older-turn' } },
		];
		const pending = { requestId: 'request', itemId: call.itemId, kind: 'approval' as const };
		const flags = (turn: Turn, transcript = entries): boolean[] => chatTranscriptListItems(transcript, undefined, [turn]).map(item => item.toolInvocation?.waitingFor === 'approval');
		assert.deepEqual(flags(approvalTurn(pending)), [true, false, false]);
		for (const [kind, status] of [['approval', 'waitingForApproval'], ['permissions', 'waitingForUserInput'], ['userInput', 'waitingForUserInput'], ['dynamicTool', 'waitingForCapability']] as const) {
			const turn = approvalTurn({ ...pending, kind }, status);
			const items = chatTranscriptListItems(entries, undefined, [{ ...turn, startedToolCallIds: [call.toolCallId] }]);
			assert.deepEqual(items.map(item => item.toolInvocation?.waitingFor), [kind, undefined, undefined]);
			assert.deepEqual(items.map(item => item.toolInvocation?.executionStarted), [true, false, false]);
		}
		for (const itemId of [undefined, null, 'render-entry', 'provider-call', 'missing-item']) {
			assert.deepEqual(flags(approvalTurn({ ...pending, itemId })), [false, false, false]);
		}
		for (const status of ['running', 'cancelling', 'completed', 'failed', 'interrupted'] as const) {
			assert.deepEqual(flags(approvalTurn(pending, status)), [false, false, false]);
		}
		for (const kind of ['userInput', 'dynamicTool', 'permissions'] as const) {
			assert.deepEqual(flags(approvalTurn({ ...pending, kind })), [false, false, false]);
		}
		assert.deepEqual(flags(approvalTurn(null)), [false, false, false]);
		for (const isError of [false, true]) {
			const result: ThreadTranscriptEntry = { type: 'item', entryId: 'result', turnId: 'turn', transient: false, item: { type: 'toolResult', itemId: 'result', turnId: 'turn', toolCallId: call.toolCallId, text: 'done', isError } };
			assert.deepEqual(flags(approvalTurn(pending), [...entries, result]), [false, false, false]);
		}
	});

	test('the transcript uses backend activity for summaries without inferring success or guessing tool arguments', () => {
		using resources = new DisposableStore();
		const services = createToolTestServices(resources);
		using widget = services.createInstance(ChatListWidget, document.createElement('main'), {});
		const activities: readonly [ChatToolCallBinding['activity'], string][] = [
			[{ type: 'fileRead', path: 'src/main.ts', offset: 0, limit: 10 }, 'Read src/main.ts'],
			[{ type: 'read', target: 'resource://data' }, 'Read resource://data'],
			[{ type: 'fileSearch', pattern: 'needle', path: '/workspace' }, 'Search needle in /workspace'],
			[{ type: 'search', target: 'needle' }, 'Search needle'],
			[{ type: 'fileList', pattern: '*.ts', path: '/workspace' }, 'List *.ts in /workspace'],
			[{ type: 'list', target: '/workspace' }, 'List /workspace'],
			[{ type: 'fileEdit', path: 'src/main.ts' }, 'Edit src/main.ts'],
			[{ type: 'edit', target: 'draft' }, 'Edit draft'],
			[{ type: 'command', program: 'git', arguments: ['diff', 'two words'], workingDirectory: '/workspace' }, 'Run git "diff" "two words"'],
			[{ type: 'run' }, 'Run fixture_tool'],
			[undefined, 'fixture_tool'],
		];
		for (const [activity, label] of activities) {
			const item = toolItem(activity);
			widget.render([item]);
			assert.equal(widget.element.querySelector('summary')!.textContent, `${label} · Awaiting result`);
			widget.render([{ ...item, transient: false, toolInvocation: { ...item.toolInvocation!, stopped: true } }]);
			assert.equal(widget.element.querySelector('summary')!.textContent, `${label} · No result`);
		}
	});

	for (const replaced of ['call', 'turn', 'content'] as const) {
		test(`a changed ${replaced} retires the old tool owner even when the row text is unchanged`, () => {
			using resources = new DisposableStore();
			const services = createToolTestServices(resources);
			using widget = services.createInstance(ChatListWidget, document.createElement('main'), {});
			const item = toolItem();
			widget.render([item]);
			const old = widget.element.querySelector('[data-tool-call-id]')!;
			const invocation = item.toolInvocation!;
			widget.render([{
				...item,
				toolInvocation: replaced === 'content' ? undefined : {
					...invocation, call: { ...invocation.call, ...(replaced === 'turn' ? { turnId: 'next-turn' } : { toolCallId: 'next-call' }) },
				},
			}]);
			assert.equal(widget.element.contains(old), false);
			const next = widget.element.querySelector('[data-tool-call-id]');
			if (replaced === 'content') { assert.equal(next, null); }
			else { assert.equal(next?.getAttribute('data-tool-call-id'), replaced === 'call' ? 'next-call' : invocation.call.toolCallId); }
		});
	}

	for (const locale of ['en', 'zh-CN']) {
		test(`tool status follows call evidence and preserves the focused disclosure in ${locale}`, () => {
			if (locale === 'zh-CN') {
				setNlsMessages(locale, chineseCatalog.bundles);
			}
			try {
				using resources = new DisposableStore();
				const services = createToolTestServices(resources);
				const container = document.createElement('main');
				document.body.append(container);
				resources.add(toDisposable(() => container.remove()));
				using widget = services.createInstance(ChatListWidget, container, {});
				const call: ThreadTranscriptEntry = {
					type: 'item', entryId: 'call', turnId: 'turn', transient: false,
					item: toolItem().toolInvocation!.call,
				};
				const output: ThreadTranscriptEntry = {
					type: 'toolOutput', entryId: 'output', turnId: 'turn', toolCallId: 'call', stream: 'stderr', text: 'warning, still running',
				};
				const stopped: ThreadTranscriptEntry = {
					type: 'turnError', entryId: 'error', turnId: 'turn', error: { code: 'connectionFailed', message: 'lost connection', retryable: true },
				};
				const result = {
					type: 'item' as const, entryId: 'result', turnId: 'turn', transient: false,
					item: { type: 'toolResult' as const, itemId: 'result', turnId: 'turn', toolCallId: 'call', text: 'done', isError: false },
				};
				const approval = approvalTurn({ requestId: 'request', itemId: call.item.itemId, kind: 'approval' });
				const started = { ...approvalTurn(null, 'running'), startedToolCallIds: ['call'] };
				widget.render(chatTranscriptListItems([call]));
				const details = widget.element.querySelector<HTMLDetailsElement>('.ash-chat-tool-invocation')!;
				const summary = details.querySelector('summary')!;
				details.open = true;
				summary.focus();
				const states: readonly [readonly ThreadTranscriptEntry[], string, string, string, string, (readonly Turn[])?][] = [
					[[call], 'pending', 'Awaiting result', '等待结果', 'clockface'],
					[[call], 'waitingForApproval', 'Awaiting approval', '等待批准', 'lock', [approval]],
					[[call], 'pending', 'Awaiting result', '等待结果', 'clockface', [approvalTurn(null, 'running')]],
					[[call], 'running', 'Running', '执行中', 'play', [started]],
					[[call], 'waitingForPermissions', 'Awaiting permissions', '等待授予权限', 'lock', [{ ...started, status: 'waitingForUserInput', pendingInteraction: { requestId: 'permissions', itemId: 'call', kind: 'permissions' } }]],
					[[call], 'waitingForUserInput', 'Awaiting your response', '等待你的回复', 'question', [{ ...started, status: 'waitingForUserInput', pendingInteraction: { requestId: 'input', itemId: 'call', kind: 'userInput' } }]],
					[[call], 'waitingForCapability', 'Awaiting client tool', '等待客户端工具', 'plug', [{ ...started, status: 'waitingForCapability', pendingInteraction: { requestId: 'dynamic', itemId: 'call', kind: 'dynamicTool' } }]],
					[[call], 'running', 'Running', '执行中', 'play', [started]],
					[[call, output], 'running', 'Running', '执行中', 'play'],
					[[call, output], 'waitingForApproval', 'Awaiting approval', '等待批准', 'lock', [approval]],
					[[call, output, stopped], 'stopped', 'No result', '无结果', 'stop'],
					[[call, output, stopped, result], 'completed', 'Completed', '已完成', 'check'],
					[[call, output, stopped, { ...result, item: { ...result.item, isError: true } }], 'failed', 'Failed', '失败', 'error'],
				];
				for (const [entries, state, english, chinese, icon, turns] of states) {
					widget.render(chatTranscriptListItems(entries, undefined, turns));
					assert.equal(summary.textContent, `fixture_tool · ${locale === 'en' ? english : chinese}`);
					assert.equal(details.dataset.state, state);
					assert.equal(details.getAttribute('aria-busy'), String(state === 'pending' || state === 'running'));
					assert.equal(details.classList.contains('error'), state === 'failed');
					assert.equal(summary.querySelector('.ash-chat-tool-status-icon')!.getAttribute('aria-hidden'), 'true');
					assert.ok(summary.querySelector(`.ash-icon-${icon}`));
					assert.equal(widget.element.querySelector('.ash-chat-tool-invocation'), details);
					assert.equal(details.open, true);
					assert.equal(document.activeElement, summary);
				}
			} finally {
				resetNlsResolver();
			}
		});
	}

	test('streaming retains independently expanded regions, selected output, focus and literal tool evidence', () => {
		using resources = new DisposableStore();
		const services = createToolTestServices(resources);
		const container = document.createElement('main');
		document.body.append(container);
		resources.add(toDisposable(() => container.remove()));
		using widget = services.createInstance(ChatListWidget, container, {});
		const item = toolItem({ type: 'read', target: '<img src=x onerror=alert(1)>' });
		const output: Extract<ThreadTranscriptEntry, { type: 'toolOutput'; }>[] = [{
			type: 'toolOutput', entryId: 'out', turnId: 'turn', toolCallId: 'call', stream: 'stdout', text: 'selected output',
		}];
		widget.render([{ ...item, toolInvocation: { ...item.toolInvocation!, output } }]);
		const outer = widget.element.querySelector<HTMLDetailsElement>('.ash-chat-tool-invocation')!;
		const input = outer.querySelector<HTMLDetailsElement>('[data-tool-section="input"]')!;
		const stdout = outer.querySelector<HTMLDetailsElement>('[data-tool-section="stdout"]')!;
		outer.open = true;
		stdout.open = true;
		const region = stdout.querySelector('pre')!;
		region.focus();
		const range = document.createRange();
		range.setStart(region.firstChild!, 0);
		range.setEnd(region.firstChild!, region.textContent!.length);
		const selection = document.getSelection()!;
		selection.removeAllRanges();
		selection.addRange(range);
		const textNode = region.firstChild;
		const result = { type: 'toolResult' as const, itemId: 'result', turnId: 'turn', toolCallId: 'call', text: '<script>neverRun()</script>', isError: true, content: [] };
		widget.render([{ ...item, toolInvocation: { ...item.toolInvocation!, output: [...output, { ...output[0], entryId: 'next', text: '\u001b[31m<script>literal()</script>' }], result } }]);
		assert.equal(outer.querySelector('[data-tool-section="stdout"]'), stdout);
		assert.equal(region.firstChild, textNode);
		assert.equal(stdout.open, true);
		assert.equal(input.open, false);
		assert.equal(document.activeElement, region);
		assert.equal(selection.toString(), 'selected output');
		assert.equal(region.textContent, 'selected output\n\u001b[31m<script>literal()</script>');
		assert.equal(outer.querySelector('[data-tool-section="result"] pre')!.textContent, result.text);
		assert.equal(outer.querySelector('[data-tool-section="result"] summary')!.textContent, 'Error');
		assert.equal(outer.querySelector('[data-tool-section="stderr"]')!.hasAttribute('hidden'), true);
		assert.equal(outer.querySelector('img, script, a'), null);
		selection.removeAllRanges();
	});

	for (const locale of ['en', 'zh-CN']) {
		test(`streaming argument evidence binds in place and never implies execution in ${locale}`, () => {
			if (locale === 'zh-CN') setNlsMessages(locale, chineseCatalog.bundles);
			try {
				using resources = new DisposableStore();
				const services = createToolTestServices(resources);
				const container = document.createElement('main'); document.body.append(container);
				resources.add(toDisposable(() => container.remove()));
				using widget = services.createInstance(ChatListWidget, container, {});
				const initial = toolItem().toolInvocation!.call;
				const entry: ThreadTranscriptEntry = { type: 'item', entryId: 'streamed', turnId: initial.turnId, transient: true, item: { ...initial, argumentsJson: '{"path":', binding: undefined } };
				widget.render(chatTranscriptListItems([entry]));
				const details = container.querySelector<HTMLDetailsElement>('.ash-chat-tool-invocation')!;
				const summary = details.querySelector('summary')!;
				const streamingProgress = [...details.querySelectorAll('p')].find(p => p.textContent?.startsWith(locale === 'en' ? 'Receiving tool arguments:' : '正在接收工具参数：'))!;
				assert.equal(streamingProgress.hidden, false);
				assert.equal(summary.textContent, `fixture_tool · ${locale === 'en' ? 'Receiving arguments' : '正在接收参数'}`);
				details.open = true; summary.focus();
				const final: ThreadTranscriptEntry = { ...entry, transient: false, item: { ...initial, argumentsJson: '{"path":"a"}', binding: { ...initial.binding!, activity: { type: 'command' as const, program: 'cat', arguments: ['a'], workingDirectory: '/workspace' } } } };
				widget.render(chatTranscriptListItems([final]));
				assert.equal(container.querySelector('.ash-chat-tool-invocation'), details);
				assert.equal(document.activeElement, summary);
				assert.equal(details.open, true);
				assert.equal(details.dataset.state, 'pending');
				assert.equal(streamingProgress.hidden, true);
				assert.equal(details.querySelector('[data-tool-section="input"] pre')!.textContent, '{"path":"a"}');
			} finally { resetNlsResolver(); }
		});
	}

	test('Web Search lists safe sources, preserves the original response and retires old links', () => {
		using resources = new DisposableStore();
		const services = createToolTestServices(resources);
		const opened: string[] = [];
		services.registerInstance(IOpenerService, { open: async (href: string) => { opened.push(href); return true; } } as unknown as IOpenerService);
		using part = services.createInstance(ChatToolOutputSubPart, document);
		const base = toolItem({ type: 'search', target: 'web' }).toolInvocation!;
		const call = { ...base.call, name: 'web_search', binding: { ...base.call.binding!, sourceChain: [{ type: 'extension' as const, id: 'web_search' }] } };
		const text = JSON.stringify({
			results: [
				{ title: '<img src=x> Release', url: 'https://example.org/release', snippet: 'Text' },
				{ title: 'Duplicate', url: 'https://example.org/release' },
				{ title: 'Unsafe', url: 'command:danger' },
				{ title: 'Credentials', url: 'https://user:secret@example.org' },
				{ title: 'Other', url: 'http://example.org/other' },
			]
		});
		const result = { type: 'toolResult' as const, toolCallId: call.toolCallId, turnId: call.turnId, itemId: 'result', isError: false, text };
		const invocation = { ...base, call, result };
		using unrelated = services.createInstance(ChatToolOutputSubPart, document);
		unrelated.inputOutput.render({ ...invocation, call: { ...call, binding: base.call.binding } });
		assert.equal(unrelated.domNode.querySelector('a'), null);
		part.inputOutput.render(invocation);
		const section = part.inputOutput.getSection('result').details;
		const link = section.querySelector<HTMLAnchorElement>('a')!;
		assert.equal(section.open, true);
		assert.deepEqual([...section.querySelectorAll('a')].map(a => a.href), ['https://example.org/release', 'http://example.org/other']);
		assert.equal(section.querySelector('img'), null);
		assert.equal(link.querySelector('.ash-chat-citation-title')?.textContent, '<img src=x> Release');
		assert.equal(section.querySelector('.ash-chat-tool-raw pre')?.textContent, text);
		link.click();
		part.inputOutput.render({ ...invocation, result: { ...result, isError: true } });
		assert.equal(section.querySelector('a'), null);
		link.click();
		assert.deepEqual(opened, ['https://example.org/release']);
	});

	test('Google Search displays the intact answer and safe suggestions outside collapsed tool details exactly once', async () => {
		using resources = new DisposableStore();
		const services = createToolTestServices(resources);
		const opened: string[] = [];
		const requests: unknown[] = [];
		const answer = {
			text: 'Answer <b>verbatim</b>',
			sources: [{ title: 'Docs', url: 'https://example.org/read' }],
			suggestionsHtml: '<style>.chip { color: blue }</style><a class="chip" href="https://www.google.com/search?q=one" onclick="bad()"><svg viewBox="0 0 2 2"><path d="M0 0"/></svg>One</a><script>bad()</script><img src="https://tracker.test">',
		};
		services.registerInstance(IAgentThreadService, { takeWebSearchAnswer: async (source: unknown) => { requests.push(source); return answer; } } as unknown as IAgentThreadService);
		services.registerInstance(IOpenerService, { open: async (uri: unknown) => { opened.push(String(uri)); return true; } } as unknown as IOpenerService);
		const base = toolItem().toolInvocation!;
		const source = { sessionId: 'origin', threadId: 'thread', itemId: 'result', kind: 'toolResult' as const };
		const invocation = {
			...base, call: { ...base.call, name: 'web_search' },
			result: {
				type: 'toolResult' as const, toolCallId: 'call', turnId: 'turn', itemId: 'result', isError: false, text: 'receipt',
				content: [{ type: 'artifact' as const, artifact: { source: { type: 'viewMetadata' as const }, mimeType: 'application/vnd.ash.google-search', data: { type: 'text' as const, text: '' }, contentDigest: 'metadata', truncated: false } }],
			},
		};
		using part = services.createInstance(ChatToolInvocationPart, document, invocation, source, undefined);
		document.body.append(part.domNode);
		resources.add(toDisposable(() => part.domNode.remove()));
		await Promise.resolve();
		part.render(invocation, source);
		assert.deepEqual(requests, [{ sessionId: 'origin', threadId: 'thread', turnId: 'turn', toolCallId: 'call' }]);
		assert.equal(part.domNode.querySelector('.ash-chat-grounded-answer')?.textContent, answer.text);
		assert.equal(part.domNode.querySelector('details .ash-chat-grounded-answer'), null);
		assert.equal(part.keepMounted, true);
		const shadow = part.domNode.querySelector('.ash-chat-search-suggestions')!.shadowRoot!;
		assert.equal(shadow.querySelector('script, img, [onclick]'), null);
		assert.ok(shadow.querySelector('svg path'));
		assert.ok(shadow.querySelector('style'));
		shadow.querySelector('a')!.click();
		part.domNode.querySelector<HTMLAnchorElement>('.ash-chat-grounded-sources a')!.click();
		assert.deepEqual(opened, ['https://www.google.com/search?q=one', 'https://example.org/read']);
	});

	test('Google Search never separates an answer from required suggestions or loads unsafe markup', async () => {
		const source = { sessionId: 's', threadId: 't', turnId: 'turn', toolCallId: 'call' };
		for (const suggestionsHtml of ['', '<a href="javascript:alert(1)">unsafe</a>', '<style>div{background:url(https://tracker.test)}</style><a href="https://www.google.com/">Test</a>']) {
			using resources = new DisposableStore();
			const services = createToolTestServices(resources);
			services.registerInstance(IAgentThreadService, { takeWebSearchAnswer: async () => ({ text: 'hidden', sources: [{ title: 'Docs', url: 'https://example.org' }], suggestionsHtml }) } as unknown as IAgentThreadService);
			using part = services.createInstance(ChatGroundedSearchPart, document, source);
			await Promise.resolve();
			assert.equal(part.domNode.querySelector('.ash-chat-grounded-answer'), null);
			assert.ok(!part.domNode.textContent?.includes('hidden'));
			assert.equal(part.keepMounted, false);
		}
	});

	test('typed result navigation carries its original host and cancels retired actions without parsing ordinary JSON', async () => {
		using resources = new DisposableStore();
		const services = createToolTestServices(resources);
		const requests: { source: string; target: ToolResultPresentation; signal: AbortSignal; }[] = [];
		services.registerInstance(IChatSessionNavigationService, { openToolResult: async (source: string, target: ToolResultPresentation, signal: AbortSignal) => { requests.push({ source, target, signal }); await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true })); } } as unknown as IChatSessionNavigationService);
		using part = services.createInstance(ChatToolOutputSubPart, document);
		document.body.append(part.domNode);
		const base = toolItem().toolInvocation!;
		const source = { sessionId: 'originating-host-session', threadId: 'originating-thread', itemId: 'result', kind: 'toolResult' as const };
		const targets: ToolResultPresentation[] = [
			{ type: 'sessionTarget', sessionId: 'child-session', threadId: 'child-thread', label: '<script>Child</script>' },
			{ type: 'automationConfigured', automationId: 'automation', label: '<script>Automation</script>' },
		];
		const result = (target: ToolResultPresentation) => ({ type: 'toolResult' as const, itemId: 'result', turnId: 'turn', toolCallId: 'call', isError: false, text: 'created', content: [{ type: 'artifact' as const, artifact: { source: { type: 'viewMetadata' as const }, mimeType: 'application/vnd.ash.tool-result+json', data: { type: 'text' as const, text: '' }, contentDigest: 'metadata', truncated: false, presentation: target } }] });
		part.render({ ...base, result: { ...result(targets[0]), content: undefined, text: JSON.stringify(targets[0]) } }, source, { generatedImages: false });
		assert.equal(part.domNode.querySelectorAll('button').length, 0);
		for (const target of targets) {
			part.render({ ...base, result: result(target) }, source, { generatedImages: false });
			assert.equal(part.domNode.querySelector('script'), null);
			const button = part.domNode.querySelector('button')!;
			button.focus();
			button.click();
			button.click();
			assert.equal(document.activeElement, button);
			assert.equal(button.getAttribute('aria-busy'), 'true');
			assert.equal(requests.length, targets.indexOf(target) + 1);
			assert.equal(requests.at(-1)?.source, source.sessionId);
			assert.deepEqual(requests.at(-1)?.target, target);
			assert.equal(requests.at(-1)?.signal.aborted, false);
			part.setVisible(false);
			assert.equal(requests.at(-1)?.signal.aborted, true);
			button.click(); assert.equal(requests.length, targets.indexOf(target) + 1);
			part.setVisible(true);
			assert.equal(button.hasAttribute('aria-busy'), false);
			assert.equal(button.disabled, false);
		}
		part.render({ ...base, result: { ...result(targets[0]), isError: true } }, source, { generatedImages: false });
		assert.equal(part.domNode.querySelectorAll('button').length, 0);
	});

	test('completed parameterless tools use a literal compact result and restore full output when evidence grows', () => {
		using resources = new DisposableStore();
		const services = createToolTestServices(resources);
		using widget = services.createInstance(ChatListWidget, document.createElement('main'), {});
		const item = toolItem();
		const invocation = { ...item.toolInvocation!, call: { ...item.toolInvocation!.call, argumentsJson: '{}' }, result: { type: 'toolResult' as const, itemId: 'result', turnId: 'turn', toolCallId: 'call', text: '<script>literal</script>', isError: false } };
		widget.render([{ ...item, toolInvocation: invocation }]);
		const compact = [...widget.element.querySelectorAll<HTMLElement>('pre[aria-label="Result"]')].find(element => !element.closest('[hidden]'))!;
		assert.equal(compact.textContent, '<script>literal</script>');
		assert.equal(compact.hidden, false);
		assert.equal(compact.querySelector('script'), null);
		widget.render([{ ...item, toolInvocation: { ...invocation, output: [{ type: 'toolOutput', entryId: 'late', turnId: 'turn', toolCallId: 'call', stream: 'stderr', text: 'late evidence' }] } }]);
		assert.equal(compact.hidden, true);
		assert.equal(widget.element.querySelector('[data-tool-section="stderr"] pre')!.textContent, 'late evidence');
	});

	test('Chinese activity summaries and region labels retain untranslated evidence', () => {
		setNlsMessages('zh-CN', chineseCatalog.bundles);
		try {
			using resources = new DisposableStore();
			const services = createToolTestServices(resources);
			using widget = services.createInstance(ChatListWidget, document.createElement('main'), {});
			widget.render([toolItem({ type: 'fileSearch', path: '/workspace', pattern: 'TODO' })]);
			assert.equal(widget.element.querySelector('summary')!.textContent, '在 /workspace 中搜索 TODO · 等待结果');
			assert.equal(widget.element.querySelector('[data-tool-section="input"] summary')!.textContent, '输入');
			assert.equal(widget.element.querySelector('[data-tool-section="input"] pre')!.getAttribute('aria-label'), '输入');
			assert.equal(widget.element.querySelector('[data-tool-section="input"] pre')!.textContent, '{"path":"src/main.ts"}');
		} finally {
			resetNlsResolver();
		}
	});
});

suite('Rendered tool input/output', () => {
	const browserTests = useBrowserTests();

	function completedCommand(index: number, program: string, args: string[], directory: string, stdout: string): IChatListItem {
		const id = String(index);
		const item = toolItem({ type: 'command', program, arguments: args, workingDirectory: directory });
		const invocation = item.toolInvocation!;
		const call = {
			...invocation.call, itemId: id, toolCallId: id, name: 'shell-command',
			argumentsJson: JSON.stringify({ program, arguments: args, working_directory: directory }),
			binding: { ...invocation.call.binding!, sourceChain: [{ type: 'product' as const, component: 'ash-app-server' }] },
		};
		const text = JSON.stringify({
			tool: 'shell-command', result: {
				stdout, stderr: 'warning\n', stdout_truncated: false, stderr_truncated: false, exit_code: 0,
			}
		});
		const result = { type: 'toolResult' as const, itemId: 'result-' + id, turnId: call.turnId, toolCallId: id, isError: false, text };
		return { ...item, id, transient: false, toolInvocation: { ...invocation, call, result } };
	}

	test('Web Search opens a result with the keyboard and keeps its original JSON collapsed', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?sessions&workbench&recordChatLinks');
		const item = toolItem({ type: 'search', target: 'web' });
		const base = item.toolInvocation!;
		const call = { ...base.call, name: 'web_search', binding: { ...base.call.binding!, sourceChain: [{ type: 'extension' as const, id: 'web_search' }] } };
		const url = 'https://example.org/release';
		const text = JSON.stringify({ results: [{ title: 'Release notes', url, snippet: 'Details' }] });
		const result = { type: 'toolResult' as const, toolCallId: call.toolCallId, turnId: call.turnId, itemId: 'result', isError: false, text };
		const items = groupChatTools([{ ...item, transient: false, toolInvocation: { ...base, call, result } }]);
		await page.evaluate(items => window.ashChatTranscriptIntegration.renderItems(items), items);
		const tool = page.locator('details.ash-chat-tool-invocation');
		await tool.locator(':scope > summary').click();
		const link = tool.getByRole('link', { name: /Release notes/ });
		await expect(link).toBeVisible();
		await expect(link).toHaveAttribute('href', url);
		await link.focus();
		await page.keyboard.press('Enter');
		assert.deepEqual(await page.evaluate(() => window.ashChatTranscriptIntegration.openedAppLinks().map(entry => entry.uri)), [url]);
		const raw = tool.locator('[data-tool-section="result"] .ash-chat-tool-raw');
		await expect(raw.locator('pre')).toBeHidden();
		await raw.locator('summary').click();
		await expect(raw.locator('pre')).toHaveText(text);
	});

	test('Google Search stays visible and keyboard accessible beside a closed tool in Agent Window', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?sessions&workbench');
		const item = toolItem({ type: 'search', target: 'web' });
		const tool = item.toolInvocation!;
		const invocation = {
			...tool, call: { ...tool.call, name: 'web_search' },
			result: {
				type: 'toolResult' as const, toolCallId: 'call', turnId: 'turn', itemId: 'result', isError: false, text: 'receipt',
				content: [{ type: 'artifact' as const, artifact: { source: { type: 'viewMetadata' as const }, mimeType: 'application/vnd.ash.google-search', data: { type: 'text' as const, text: '' }, contentDigest: 'metadata', truncated: false } }],
			},
		};
		const items = groupChatTools([{ ...item, toolInvocation: invocation, attachmentSource: { sessionId: 'session', threadId: 'thread', itemId: 'result', kind: 'toolResult' } }]);
		await page.evaluate(items => window.ashChatTranscriptIntegration.renderItems(items), items);
		const answer = page.locator('.ash-chat-grounded-search');
		await expect(answer).toBeVisible();
		await expect(answer.locator('.ash-chat-grounded-answer')).toHaveText('The release is available today.');
		await expect(page.locator('[data-tool-call-id="call"] > details')).not.toHaveAttribute('open');
		for (const theme of ['dark', 'light', 'hc', 'hcLight'] as const) {
			await page.setViewportSize({ width: theme === 'dark' || theme === 'hc' ? 380 : 920, height: 680 });
			await page.evaluate(theme => window.ashChatTranscriptIntegration.setTheme(theme), theme);
			const first = answer.getByRole('link', { name: 'Latest release' });
			await expect(first).toBeVisible();
			await first.hover();
			await answer.getByRole('link', { name: 'Release notes' }).focus();
			await page.keyboard.press('Tab');
			await expect(first).toBeFocused();
			assert.ok(await answer.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
		}
	});

	test('Agent Window appends tools below the latest heading without losing focus or hiding failures', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?sessions&workbench&locale=zh-CN');
		setNlsMessages('zh-CN', chineseCatalog.bundles);
		using restore = toDisposable(resetNlsResolver);
		const thought = (id: string, title: string): IChatListItem => ({
			id, type: 'reasoning', reasoningTurnId: 'turn', isResponseProgress: true, transient: false, text: '**' + title + '**\n检查记录 ' + id,
		});
		const entries = [thought('start', '检查工作区'), completedCommand(0, 'git', ['status'], '/workspace', 'clean')];
		const fallback = groupChatTools([entries[1], completedCommand(1, 'git', ['diff'], '/workspace', 'diff')], {});
		assert.equal(fallback[0].text, '已运行 2 条命令');
		const render = (useHeading = true) => page.evaluate(items => {
			document.querySelector('main')!.classList.add('ash-sessions-window');
			window.ashChatTranscriptIntegration.setTheme('light');
			window.ashChatTranscriptIntegration.renderItems(items);
		}, groupChatTools(entries, {
			title: useHeading ? calls => ['检查工作区', '核对发布脚本', '验证构建流程'][Number(calls.at(-1)!.call.itemId)] : undefined,
		}));
		await render();
		const group = page.locator('[data-item-id="start"] .ash-chat-tool-group > details');
		const title = group.locator(':scope > summary');
		await expect(title).toHaveText('检查工作区');
		await title.focus();
		await page.keyboard.press('Enter');
		const calls = group.locator('.ash-chat-tool-invocation > summary');
		const card = group.locator('.ash-chat-tool-rows');
		await expect(card).toHaveCSS('border-right-style', 'solid');
		assert.ok(await card.evaluate(node => parseFloat(getComputedStyle(node).borderRadius) > 0));
		await calls.first().focus();
		entries.push(thought('next', '核对发布脚本'), completedCommand(1, 'git', ['diff', 'release.py'], '/workspace', 'diff'));
		await render();
		await expect(title).toHaveText('核对发布脚本');
		await expect(card.locator(':scope > [data-tool-call-id]').last()).toHaveCSS('border-top-style', 'solid');
		await render(false);
		await expect(title).toHaveText('已运行 2 条命令');
		await expect(calls.first()).toBeFocused();
		await render();
		await expect(title).toHaveText('核对发布脚本');
		await expect(calls).toHaveCount(2);
		await expect(calls.first()).toBeFocused();
		await expect(calls.last()).toBeVisible();
		entries.push(
			{ id: 'progress', type: 'agentMessage', isResponseProgress: true, text: '发布脚本已有改动，测试还缺少产物损坏的用例。', transient: false },
			thought('verify', '验证构建流程'), completedCommand(2, 'python3', ['-m', 'unittest'], '/workspace', 'ok'),
		);
		await render();
		await expect(page.locator('.ash-chat-tool-group')).toHaveCount(2);
		await expect(calls).toHaveCount(2);
		await expect(page.locator('[data-item-id="progress"]')).toBeVisible();
		await title.evaluate(node => (node.ownerDocument.activeElement as HTMLElement)?.blur());
		await page.locator('main').screenshot({ path: browserTests.info.outputPath('dynamic-activity.png') });
		await group.locator('.ash-chat-thinking > summary').click();
		await expect(group.locator('.ash-chat-thinking')).toContainText('检查记录 start');
		await expect(group.locator('.ash-chat-thinking')).toContainText('检查记录 next');
		const failed = entries[3].toolInvocation!;
		entries[3] = { ...entries[3], toolInvocation: { ...failed, result: { ...failed.result!, isError: true } } };
		await render();
		await title.click();
		await expect(title).toContainText('失败');
		await expect(calls).toHaveCount(0);
		await page.setViewportSize({ width: 340, height: 480 });
		await page.evaluate(() => window.ashChatTranscriptIntegration.setTheme('dark'));
		await expect(title).toBeVisible();
		assert.ok(await title.evaluate(node => node.scrollWidth <= node.clientWidth));
		await title.focus();
		await page.keyboard.press('Space');
		await expect(calls.last()).toBeVisible();
	});

	test('Agent Window aligns disclosure titles with the reply and only selects expanded content', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?sessions&workbench&locale=zh-CN');
		setNlsMessages('zh-CN', chineseCatalog.bundles);
		using restore = toDisposable(resetNlsResolver);
		const items = groupChatTools([
			{ id: 'thought', type: 'reasoning', isResponseProgress: true, text: '先检查 **Git** 工作区。', transient: false },
			{ id: 'reply', type: 'agentMessage', isResponseProgress: true, text: '检查工作区的改动。', transient: false },
			completedCommand(0, 'git', ['diff'], '/workspace', 'changes'),
			completedCommand(1, 'git', ['status'], '/workspace', 'clean'),
			{ id: 'next', type: 'agentMessage', isResponseProgress: true, text: '查看最近的提交。', transient: false },
			completedCommand(2, 'git', ['log'], '/workspace', 'initial'),
		]);
		await page.evaluate(items => {
			document.querySelector('main')!.classList.add('ash-sessions-window');
			window.ashChatTranscriptIntegration.setTheme('light');
			window.ashChatTranscriptIntegration.renderItems(items);
		}, items);

		const thought = page.locator('.ash-chat-thinking > summary');
		const group = page.locator('.ash-chat-tool-group:not(.single)');
		const groupTitle = group.locator(':scope > details > summary');
		const single = page.locator('.ash-chat-tool-group.single .ash-chat-tool-invocation > summary');
		const textLeft = (element: Element) => {
			const range = document.createRange();
			range.selectNodeContents(element);
			return range.getBoundingClientRect().left;
		};
		const left = await page.locator('[data-item-id="reply"] p').evaluate(textLeft);
		for (const title of [thought, groupTitle, single]) {
			assert.equal(await title.evaluate(textLeft), left);
			await expect(title).toHaveCSS('cursor', 'default');
			await title.dblclick({ position: { x: 12, y: 10 } });
			assert.equal(await page.evaluate(() => window.getSelection()!.toString()), '');
			await expect(title).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		}

		await page.locator('main').screenshot({ path: browserTests.info.outputPath('disclosure-titles.png') });
		await thought.click();
		await page.locator('.ash-chat-thinking strong').dblclick();
		// Native word selection on Windows can include the space after the word.
		assert.match(await page.evaluate(() => window.getSelection()!.toString()), /^Git ?$/u);
		await groupTitle.click();
		const command = group.locator('.ash-chat-tool-invocation').first();
		const commandTitle = command.locator(':scope > summary');
		await commandTitle.hover();
		await expect(commandTitle).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await group.screenshot({ path: browserTests.info.outputPath('command-hover.png') });
		await commandTitle.click();
		await commandTitle.hover();
		await expect(commandTitle).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		const output = command.locator('[data-tool-section="stdout"]');
		await expect(output.locator('summary')).toHaveCSS('user-select', 'none');
		await output.locator('pre').dblclick({ position: { x: 16, y: 14 } });
		assert.equal(await page.evaluate(() => window.getSelection()!.toString()), 'changes');
	});

	for (const locale of ['en', 'zh-CN']) {
		test(`failed rows keep the command or file operation before a single-line status in ${locale}`, async () => {
			const { page } = browserTests;
			await page.goto(`/chatTranscript.html?sessions&workbench&locale=${locale}`);
			if (locale === 'zh-CN') setNlsMessages(locale, chineseCatalog.bundles);
			using restore = toDisposable(resetNlsResolver);
			const path = '/workspace/' + 'subdirectory/'.repeat(12) + 'report.md';
			const command = completedCommand(0, 'git', ['diff', '--', path], '/workspace', '');
			const read = toolItem({ type: 'fileRead', path, offset: 1, limit: 100 });
			const failed = (item: IChatListItem): IChatListItem => {
				const invocation = item.toolInvocation!;
				const result = { type: 'toolResult' as const, itemId: 'result-' + item.id, turnId: 'turn', toolCallId: invocation.call.toolCallId, isError: true, text: 'Missing file' };
				return { ...item, transient: false, toolInvocation: { ...invocation, result } };
			};
			const items = groupChatTools([completedCommand(1, 'git', ['status'], '/workspace', 'clean'), failed(command), failed(read)]);
			await page.evaluate(async items => {
				const host = document.querySelector('main')!;
				host.classList.add('ash-sessions-window');
				host.style.width = '320px';
				const ui = window.ashChatTranscriptIntegration;
				ui.setTheme('light');
				await ui.setAutoExpandToolFailures(false);
				ui.renderItems(items);
			}, items);

			const group = page.locator('.ash-chat-tool-group');
			await group.locator(':scope > details > summary').click();
			const rows = group.locator('.ash-chat-tool-invocation.error');
			const titles = rows.locator(':scope > summary');
			const status = locale === 'en' ? 'Operation failed' : '操作失败';
			const commandText = `git diff -- ${path}`;
			await expect(titles.locator('.ash-chat-tool-target')).toHaveText([commandText, `${locale === 'en' ? 'Read' : '读取'} ${path}`]);
			await expect(titles.locator('.ash-chat-tool-action')).toHaveText([status, status]);
			for (const title of await titles.all()) {
				await expect(title.locator('.ash-chat-tool-target')).toHaveCSS('text-overflow', 'ellipsis');
				assert.ok(await title.evaluate(node => {
					const target = node.querySelector('.ash-chat-tool-target')!;
					const icon = node.querySelector('.ash-chat-tool-status-icon')!;
					const label = node.querySelector('.ash-chat-tool-action')!;
					const range = document.createRange();
					range.selectNodeContents(label);
					return range.getClientRects().length === 1 && target.scrollWidth > target.clientWidth
						&& target.getBoundingClientRect().right <= icon.getBoundingClientRect().left
						&& icon.getBoundingClientRect().right <= label.getBoundingClientRect().left
						&& node.scrollWidth <= node.clientWidth;
				}));
			}
			await group.screenshot({ path: browserTests.info.outputPath(`failed-tools-${locale}.png`) });
			await titles.first().click();
			await expect(titles.first().locator('.ash-chat-tool-target')).toBeVisible();
			await expect(rows.first().locator('.ash-chat-tool-command-line pre')).toHaveText(commandText);
			await rows.first().locator('.ash-chat-tool-command-line button').click();
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().copied)).toBe(commandText);
		});
	}

	test('wheel input scrolls output, then the command group, then the conversation in both directions', async () => {
		const { page } = browserTests;
		await page.setViewportSize({ width: 960, height: 900 });
		await page.goto('/chatTranscript.html?sessions&workbench');
		const items = groupChatTools([
			completedCommand(0, 'git', ['diff', '--stat'], '/workspace', 'modified: example.ts\n'.repeat(60)),
			completedCommand(1, 'git', ['status'], '/workspace', 'clean'),
			{ id: 'answer', type: 'agentMessage', text: 'Following answer.\n\n'.repeat(30), transient: false },
		]);
		await page.evaluate(items => {
			const host = document.querySelector('main')!;
			host.classList.add('ash-sessions-window');
			host.style.height = '800px';
			window.ashChatTranscriptIntegration.renderItems(items);
		}, items);
		const viewport = page.locator('.ash-chat-transcript-viewport > .ash-scrollbar-viewport');
		const rows = viewport.locator('.ash-chat-tool-rows');
		const output = rows.locator('[data-tool-section="stdout"] pre');
		await viewport.locator('.ash-chat-tool-group > details > summary').click();
		await rows.locator('.ash-chat-tool-invocation > summary').first().click();
		await viewport.evaluate(node => { node.scrollTop = 0; });
		await expect(output).toBeInViewport({ ratio: 1 });
		await expect(output).toHaveCSS('scrollbar-width', 'thin');
		await expect(rows).toHaveCSS('scrollbar-width', 'thin');
		const positions = () => Promise.all([output, rows, viewport].map(region => region.evaluate(node => {
			if (node.scrollTop === 0) return 'top';
			if (node.scrollHeight - node.clientHeight - node.scrollTop <= 1) return 'bottom';
			return node.scrollTop;
		})));
		await output.hover();
		await page.mouse.wheel(0, 2000);
		await expect.poll(positions).toEqual(['bottom', 'top', 'top']);
		await page.mouse.wheel(0, 2000);
		await expect.poll(positions).toEqual(['bottom', 'bottom', 'top']);
		await page.mouse.wheel(0, 24);
		await expect.poll(positions).toEqual(['bottom', 'bottom', 24]);

		// The output is now partially clipped. Locator.hover() would scroll the group
		// back up to reveal the whole output before the first upward wheel event.
		const bounds = await output.boundingBox();
		assert.ok(bounds);
		await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
		assert.ok(await output.evaluate(node => node.matches(':hover')));
		assert.deepEqual(await positions(), ['bottom', 'bottom', 24]);
		await page.mouse.wheel(0, -2000);
		await expect.poll(positions).toEqual(['top', 'bottom', 24]);
		await page.mouse.wheel(0, -2000);
		await expect.poll(positions).toEqual(['top', 'top', 24]);
		await page.mouse.wheel(0, -48);
		await expect.poll(positions).toEqual(['top', 'top', 'top']);
	});

	test('a single command scrolls its script and output independently and lets short streams pass through', async () => {
		const { page } = browserTests;
		await page.setViewportSize({ width: 960, height: 900 });
		await page.goto('/chatTranscript.html?sessions&workbench&locale=zh-CN');
		const items = groupChatTools([
			completedCommand(0, 'sh', ['-c', 'echo hello\n'.repeat(40)], '/workspace', 'hello\n'.repeat(40)),
			{ id: 'answer', type: 'agentMessage', text: 'Following answer.\n\n'.repeat(30), transient: false },
		]);
		await page.evaluate(items => {
			const host = document.querySelector('main')!;
			host.style.width = '320px';
			host.style.height = '680px';
			window.ashChatTranscriptIntegration.setTheme('light');
			window.ashChatTranscriptIntegration.renderItems(items);
		}, items);
		const viewport = page.locator('.ash-chat-transcript-viewport > .ash-scrollbar-viewport');
		await viewport.locator('.ash-chat-tool-invocation > summary').click();
		await viewport.evaluate(node => { node.scrollTop = 0; });
		const script = viewport.locator('.ash-chat-tool-command-line pre');
		const stdout = viewport.locator('[data-tool-section="stdout"] pre');
		const stderr = viewport.locator('[data-tool-section="stderr"] pre');
		const positions = () => Promise.all([script, stdout, stderr, viewport].map(region => region.evaluate(node => node.scrollTop)));
		await expect(stderr).toBeInViewport({ ratio: 1 });
		await script.hover();
		await page.mouse.wheel(0, 48);
		await expect.poll(positions).toEqual([48, 0, 0, 0]);
		await stdout.hover();
		await page.mouse.wheel(0, 48);
		await expect.poll(positions).toEqual([48, 48, 0, 0]);
		await stderr.hover();
		assert.deepEqual(await positions(), [48, 48, 0, 0]);
		await page.mouse.wheel(0, 48);
		await expect.poll(positions).toEqual([48, 48, 0, 48]);
	});

	test('grouped commands keep long batches compact and copy the command and output independently', async () => {
		const { page } = browserTests;
		await page.setViewportSize({ width: 420, height: 720 });
		await page.goto('/chatTranscript.html?sessions&workbench&locale=zh-CN');
		setNlsMessages('zh-CN', chineseCatalog.bundles);
		using restore = toDisposable(resetNlsResolver);
		await page.evaluate(() => window.ashChatTranscriptIntegration.setTheme('light'));
		await page.locator('main').evaluate(main => { main.style.width = '360px'; main.style.height = '680px'; });
		const directory = '/workspace/' + 'a'.repeat(180);
		const script = Array.from({ length: 50 }, (_, i) => `echo "line ${i}"`).join('\n');
		const command = (index: number, program: string, args: string[]) => completedCommand(index, program, args, directory, ' 2 files changed\n');
		const calls = [command(0, 'git', ['diff', '--cached', '--stat']), command(1, 'sh', ['-c', script])];
		const render = () => page.evaluate(items => window.ashChatTranscriptIntegration.renderItems(items), groupChatTools(calls));
		await render();
		const group = page.locator('.ash-chat-tool-group > details');
		const rows = group.locator('.ash-chat-tool-rows');
		const first = rows.locator('.ash-chat-tool-invocation').first();
		const summary = first.locator(':scope > summary');
		const copied = () => page.evaluate(() => window.ashChatTranscriptIntegration.state().copied);
		await expect(group.locator(':scope > summary')).toHaveText('已运行 2 条命令');
		await expect(group).not.toHaveAttribute('open');
		// Both levels must render and release synchronously, even if the browser
		// coalesces every native toggle before the next frame.
		assert.deepEqual(await group.evaluate(node => {
			const header = node.querySelector('summary')!;
			const panel = node.querySelector('.ash-chat-tool-rows')!;
			header.click();
			const opened = panel.querySelectorAll('[data-tool-call-id]').length;
			panel.querySelector('summary')!.click();
			const outputs = panel.querySelectorAll('.ash-chat-tool-command-line').length;
			header.click();
			const released = panel.childElementCount;
			header.click();
			const restored = panel.querySelectorAll('.ash-chat-tool-command-line').length;
			panel.querySelector('summary')!.click();
			header.click();
			return [opened, outputs, released, restored, panel.childElementCount];
		}), [2, 1, 0, 1, 0]);
		await group.locator(':scope > summary').click();
		await expect(summary.locator('.ash-chat-tool-target')).toHaveText('git diff --cached --stat');
		await expect(rows.locator('.ash-chat-tool-command-line')).toHaveCount(0);
		await summary.press('Enter');
		const technical = first.locator('.ash-chat-tool-technical');
		await expect(technical.locator('[data-tool-section="input"]')).toBeHidden();
		const copy = first.getByRole('button', { name: '复制命令', exact: true });
		await expect(first.getByText('退出码：0')).toBeVisible();
		await page.locator('main').screenshot({ path: browserTests.info.outputPath('grouped-commands.png') });
		const size = await copy.boundingBox();
		await page.evaluate(() => window.ashChatTranscriptIntegration.holdClipboard());
		await copy.press('Enter');
		await expect(copy).toHaveAttribute('aria-busy', 'true');
		await expect(copy.locator('.ash-icon-copy')).toBeVisible();
		await page.evaluate(() => window.ashChatTranscriptIntegration.releaseClipboard());
		await expect.poll(copied).toBe('git diff --cached --stat');
		await expect(copy.locator('.ash-icon-check')).toBeVisible();
		assert.deepEqual(await copy.boundingBox(), size);
		await expect(copy).toBeFocused();
		await expect(first.getByRole('button', { name: '复制结果' })).toBeHidden();
		const stdout = first.getByRole('button', { name: '复制标准输出' });
		await stdout.click();
		await expect.poll(copied).toBe(' 2 files changed\n');
		await expect(stdout.locator('.ash-icon-check')).toBeVisible();
		await first.getByRole('button', { name: '复制标准错误' }).click();
		await expect.poll(copied).toBe('warning\n');
		await technical.locator(':scope > summary').click();
		await technical.locator('[data-tool-section="input"] summary').click();
		await expect(technical.getByRole('region', { name: '请求' })).toHaveText(calls[0].toolInvocation!.call.argumentsJson);
		assert.equal((await first.innerText()).split(directory).length - 1, 1);
		assert.equal(await rows.evaluate(node => node.scrollWidth <= node.clientWidth), true);
		await summary.click();
		calls.push(...Array.from({ length: 98 }, (_, i) => command(i + 2, 'git', ['show', 'HEAD~' + i])));
		await render();
		await expect(group.locator(':scope > summary')).toHaveText('已运行 100 条命令');
		const commands = rows.locator('.ash-chat-tool-invocation');
		// At the top, cover the viewport and keep a Tab target beyond its edge.
		// An exact row boundary can put one more row outside the visible area.
		await expect.poll(() => rows.evaluate(panel => {
			const bottom = panel.getBoundingClientRect().top + panel.clientTop + panel.clientHeight;
			const mounted = [...panel.querySelectorAll('[data-tool-call-id]')];
			const offscreen = mounted.filter(row => row.getBoundingClientRect().top >= bottom - 0.5).length;
			return offscreen >= 1 && offscreen <= 2;
		})).toBe(true);
		await expect(rows.locator('.ash-chat-tool-command-line')).toHaveCount(0);
		await expect(technical.locator('[data-tool-section="input"]')).toHaveCount(0);
		await summary.press('Enter');
		await expect(technical.getByRole('region', { name: '请求' })).toBeVisible();
		await summary.press('Enter');
		await expect(rows.locator('.ash-chat-tool-command-line')).toHaveCount(0);
		assert.equal(await rows.evaluate(node => node.scrollHeight > node.clientHeight && node.clientHeight <= innerHeight / 2), true);
		// Native Tab must cross the edge of the mounted window in both directions.
		await summary.focus();
		for (let i = 0; i < 32; i++) await page.keyboard.press('Tab');
		await expect(rows.locator('[data-tool-call-id="32"] > details > summary')).toBeFocused();
		for (let i = 0; i < 32; i++) await page.keyboard.press('Shift+Tab');
		await expect(summary).toBeFocused();
		const second = rows.locator('[data-tool-call-id="1"] > details');
		await expect(second.locator('summary .ash-chat-tool-target')).toHaveText(`sh -c 'echo "line 0"…`);
		await second.locator(':scope > summary').click();
		const line = second.locator('.ash-chat-tool-command-line pre');
		assert.equal(await line.evaluate(node => node.scrollHeight > node.clientHeight && node.scrollWidth <= node.clientWidth), true);
		await second.getByRole('button', { name: '复制命令', exact: true }).click();
		await expect.poll(copied).toBe(`sh -c '${script}'`);
		await line.evaluate(node => { node.scrollTop = 96; });
		await second.locator(':scope > summary').click();
		await expect(rows.locator('.ash-chat-tool-command-line, [data-tool-section], button')).toHaveCount(0);
		assert.equal(await second.evaluate(node => getComputedStyle(node, '::details-content').display), 'none');
		await second.locator(':scope > summary').click();
		await expect.poll(() => line.evaluate(node => node.scrollTop)).toBe(96);

		// Visit every command, leaving all disclosures open. Rows beyond the viewport
		// can be retired, but the focused summary stays attached.
		await summary.focus();
		await line.evaluate(node => {
			const range = document.createRange();
			range.selectNodeContents(node);
			document.getSelection()!.removeAllRanges();
			document.getSelection()!.addRange(range);
		});
		assert.equal(await page.evaluate(() => document.getSelection()?.toString()), `sh -c '${script}'`);
		const last = rows.locator('[data-tool-call-id="99"] > details');
		await rows.evaluate(node => { node.scrollTop = node.scrollHeight; });
		await expect(last).toBeVisible();
		await expect(summary).toBeFocused();
		assert.equal(await page.evaluate(() => document.getSelection()?.toString()), `sh -c '${script}'`);
		await page.evaluate(() => document.getSelection()?.removeAllRanges());
		await rows.evaluate(node => { node.scrollTop = 0; });
		await expect(line).toBeVisible();
		await expect.poll(() => line.evaluate(node => node.scrollTop)).toBe(96);
		await group.locator(':scope > summary').focus();
		await rows.evaluate(async node => {
			for (let index = 0; index < 100; index++) {
				const command = node.querySelector<HTMLDetailsElement>(`[data-tool-call-id="${index}"] > details`)!;
				const header = command.querySelector('summary')!;
				header.scrollIntoView({ block: 'start' });
				if (!command.open) header.click();
				await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
				if (!command.querySelector('.ash-chat-tool-command-line')) throw new Error('Missing command ' + index);
			}
		});
		assert.ok(await commands.count() < 32);
		await last.getByRole('button', { name: '复制命令', exact: true }).click();
		await expect.poll(copied).toBe("git show 'HEAD~97'");
		await last.locator('[data-tool-section="stdout"] summary').click();
		const header = group.locator(':scope > summary');
		await header.click();
		await expect(rows.locator('*')).toHaveCount(0);
		await expect(header).toBeFocused();
		await header.press('Enter');
		await expect(last).toBeInViewport();
		await expect(last).toHaveAttribute('open');
		await expect(last.locator('[data-tool-section="stdout"]')).not.toHaveAttribute('open');
		assert.ok(await commands.count() < 32);
		await page.evaluate(() => window.ashChatTranscriptIntegration.recreateTranscript());
		await expect(last).toBeInViewport();
		await expect(last.locator('[data-tool-section="stdout"]')).not.toHaveAttribute('open');
		await last.locator('[data-tool-section="stdout"] summary').click();
		await last.getByRole('button', { name: '复制标准输出' }).click();
		await expect.poll(copied).toBe(' 2 files changed\n');
		await rows.evaluate(node => { node.scrollTop = 0; });
		await expect(technical.getByRole('region', { name: '请求' })).toBeVisible();
		await expect.poll(() => line.evaluate(node => node.scrollTop)).toBe(96);

		// Screen readers can browse the full open group without scrolling its viewport.
		await page.evaluate(() => window.ashChatTranscriptIntegration.setTypography({ 'editor.accessibilitySupport': 'on' }));
		await expect(rows.locator('.ash-chat-tool-invocation[open]')).toHaveCount(100);
		await header.click();
		await expect(rows.locator('*')).toHaveCount(0);
	});

	test('virtual history releases open command groups after focus leaves and restores the output position', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?sessions&workbench');
		const commands = [0, 1].map(index => completedCommand(index, 'git', ['status'], '/workspace', 'modified: example.ts\n'.repeat(50)));
		await page.evaluate(group => {
			const ui = window.ashChatTranscriptIntegration;
			ui.showChatApp(false, true);
			ui.clearCopiedMessage();
			for (let i = 0; i < 100; i++) ui.appendChatItem({ ...group, id: 'group-' + i });
		}, groupChatTools(commands)[0]);
		const viewport = page.locator('#app-chat .ash-chat-transcript-viewport > .ash-scrollbar-viewport');
		const group = viewport.locator('[data-item-id="group-99"] .ash-chat-tool-group > details');
		await group.locator(':scope > summary').press('Enter');
		const header = group.locator('[data-tool-call-id="1"] > details > summary');
		await header.press('Enter');
		const output = group.locator('[data-tool-section="stdout"] pre');
		await expect(output).toBeVisible();
		await output.evaluate(node => { node.scrollTop = 96; });
		await viewport.evaluate(node => { node.scrollTop = 0; });
		await expect(viewport.locator('[data-item-id="group-0"]')).toBeAttached();
		await expect(header).toBeFocused();
		await viewport.locator('.ash-chat-transcript-content').focus();
		await viewport.evaluate(node => { node.scrollTop = 120; });
		await expect(group).toHaveCount(0);
		await viewport.evaluate(node => { node.scrollTop = node.scrollHeight; });
		await expect(group).toHaveAttribute('open');
		await expect(output).toBeVisible();
		await expect.poll(() => output.evaluate(node => node.scrollTop)).toBe(96);
	});

	test('a single grouped command preserves literal arguments and copies updated output without the directory', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html?sessions&workbench');
		const item = toolItem({ type: 'command', program: 'printf', arguments: ['%s', '', "it's $HOME", '&&', 'x'.repeat(500)], workingDirectory: '/workspace' });
		const invocation = item.toolInvocation!;
		const render = (text: string) => page.evaluate(items => window.ashChatTranscriptIntegration.renderItems(items), groupChatTools([{
			...item, toolInvocation: {
				...invocation, output: [{
					type: 'toolOutput', entryId: 'out', turnId: 'turn', toolCallId: 'call', stream: 'stdout', text,
				}]
			},
		}]));
		await page.locator('main').evaluate(main => { main.style.width = '320px'; });
		await render('first');
		const row = page.locator('.ash-chat-tool-invocation');
		await expect(row).toHaveAttribute('open');
		assert.equal(await row.evaluate(node => node.scrollWidth <= node.clientWidth), true);
		const copied = () => page.evaluate(() => window.ashChatTranscriptIntegration.state().copied);
		await row.getByRole('button', { name: 'Copy command', exact: true }).click();
		await expect.poll(copied).toBe(`printf %s '' 'it'"'"'s $HOME' '&&' ${'x'.repeat(500)}`);
		const stdout = row.getByRole('button', { name: 'Copy standard output' });
		await stdout.focus();
		await render('first\nsecond\n');
		await expect(stdout).toBeFocused();
		await stdout.press('Enter');
		await expect.poll(copied).toBe('first\nsecond\n');
		await row.locator(':scope > summary').click();
		await expect(row.locator('.ash-chat-tool-target')).toHaveCSS('text-overflow', 'ellipsis');
		assert.equal(await row.evaluate(node => node.scrollWidth <= node.clientWidth), true);
	});

	test('the accessible view reads only the focused terminal tool and follows its output', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html');
		const item = toolItem({ type: 'command', program: 'printf', arguments: ['%s', 'hello'], workingDirectory: '/workspace' });
		const invocation = item.toolInvocation!;
		const output = { type: 'toolOutput' as const, entryId: 'stdout', turnId: 'turn', toolCallId: 'call', stream: 'stdout' as const, text: '<script>literal output</script>' };
		const stderr = { ...output, entryId: 'stderr', stream: 'stderr' as const, text: 'diagnostic' };
		const other = { id: 'reply', type: 'agentMessage' as const, text: 'Separate response', transient: false };
		const render = (parts: typeof invocation.output) => page.evaluate(items => window.ashChatTranscriptIntegration.renderItems(items), [
			{ ...item, toolInvocation: { ...invocation, output: parts, executionStarted: true } }, other,
		]);
		await page.evaluate(() => window.ashChatTranscriptIntegration.setMessageForkEnabled(true));
		await render([output]);
		const tool = page.locator('.ash-chat-tool-invocation');
		const summary = tool.locator(':scope > summary');
		await expect(tool).toHaveAttribute('open');
		const stdout = tool.locator('[data-tool-section="stdout"]');
		await stdout.locator('summary').press('Space');
		await page.keyboard.press('Tab');
		const region = stdout.getByRole('region', { name: 'Standard output' });
		await expect(region).toBeFocused();
		const show = (help = false) => page.evaluate(help => window.ashChatTranscriptIntegration.openAccessibleView(help), help);
		assert.equal(await show(true), true);
		const accessible = page.locator('.ash-accessible-view-content');
		await expect(accessible).toHaveValue(/to read the command and its output as plain text/);
		await accessible.press('Escape');
		await expect(region).toBeFocused();
		assert.equal(await show(), true);
		await expect(accessible).toBeFocused();
		await expect(accessible).toHaveValue('printf ["%s","hello"]\nWorking directory: /workspace\n\nStandard output\n<script>literal output</script>');
		await render([{ ...output, text: 'more output' }, stderr]);
		await expect(accessible).toHaveValue(/Standard output\nmore output\n\nStandard error\ndiagnostic$/);
		await accessible.press('Escape');
		await expect(region).toBeFocused();

		assert.equal(await show(), true);
		await render([stderr]);
		await expect(accessible).toHaveValue(/Standard error\ndiagnostic$/);
		await accessible.press('Escape');
		await expect(summary).toBeFocused();
		await page.evaluate(item => window.ashChatTranscriptIntegration.renderItems([item]), other);
		await page.locator('[data-item-id="reply"]').focus();
		assert.equal(await show(), true);
		await expect(accessible).toHaveValue('Ash\n\nSeparate response');
	});

	for (const theme of ['light', 'dark', 'hc', 'hcLight'] as const) {
		test(`keyboard disclosures and bounded output survive updates in ${theme}`, async () => {
			const { page } = browserTests;
			await page.goto('/chatTranscript.html');
			const item = toolItem({ type: 'command', program: 'git', arguments: ['diff'], workingDirectory: '/workspace' });
			const invocation = item.toolInvocation!;
			const output: Extract<ThreadTranscriptEntry, { type: 'toolOutput'; }>[] = [{
				type: 'toolOutput', entryId: 'out', turnId: 'turn', toolCallId: 'call', stream: 'stdout',
				text: Array.from({ length: 60 }, (_, index) => `${index} ${'literal output '.repeat(30)}`).join('\n'),
			}];
			const rendering = { ...item, toolInvocation: { ...invocation, output } };
			await page.evaluate(({ theme, rendering }) => {
				window.ashChatTranscriptIntegration.setTheme(theme);
				document.body.style.background = 'var(--ash-editor-background)';
				window.ashChatTranscriptIntegration.renderItems([{ ...rendering, toolInvocation: { ...rendering.toolInvocation, output: [], executionStarted: false } }]);
			}, { theme, rendering });
			const outer = page.locator('.ash-chat-tool-invocation');
			const summary = outer.locator(':scope > summary');
			await expect(summary).toHaveText('Run git \"diff\" · Awaiting result');
			await page.evaluate(rendering => window.ashChatTranscriptIntegration.renderItems([{
				...rendering, toolInvocation: { ...rendering.toolInvocation, output: [], executionStarted: true },
			}]), rendering);
			await expect(summary).toHaveText('Run git "diff" · Running');
			await expect(outer).toHaveAttribute('aria-busy', 'true');
			await expect(summary.locator('.ash-chat-tool-status-icon')).toHaveAttribute('aria-hidden', 'true');
			await expect(summary.locator('.ash-icon-play')).toBeVisible();
			await summary.focus();
			await page.evaluate(rendering => window.ashChatTranscriptIntegration.renderItems([rendering]), rendering);
			await page.evaluate(rendering => window.ashChatTranscriptIntegration.renderItems([{
				...rendering, toolInvocation: { ...rendering.toolInvocation, waitingFor: 'approval' as const },
			}]), rendering);
			await expect(summary).toHaveText('Run git "diff" · Awaiting approval');
			await expect(summary.locator('.ash-icon-lock')).toBeVisible();
			await expect(outer).toHaveAttribute('aria-busy', 'false');
			await expect(summary).toBeFocused();
			await page.evaluate(rendering => window.ashChatTranscriptIntegration.renderItems([rendering]), rendering);
			await expect(summary).toHaveText('Run git "diff" · Running');
			await expect(summary).toBeFocused();
			await page.keyboard.press('Enter');
			// The first key establishes the user's choice even if output admission opened it.
			if (await outer.getAttribute('open') === null) await page.keyboard.press('Enter');
			await expect(outer.getByText('Working directory: /workspace', { exact: true })).toBeVisible();
			const copyCommand = outer.getByRole('button', { name: 'Copy command and arguments', exact: true });
			await copyCommand.focus();
			await copyCommand.press('Enter');
			await expect.poll(() => page.evaluate(() => window.ashChatTranscriptIntegration.state().copied)).toBe('git ["diff"]');
			const stdout = outer.locator('[data-tool-section="stdout"]');
			await stdout.locator('summary').focus();
			await page.keyboard.press('Space');
			const region = stdout.getByRole('region', { name: 'Standard output' });
			await expect(region).toBeVisible();
			await page.keyboard.press('Tab');
			await expect(region).toBeFocused();
			await expect(region).toHaveCSS('overflow-x', 'auto');
			await expect(region).toHaveCSS('white-space', 'pre');
			assert.equal(await region.evaluate(element => element.scrollHeight > element.clientHeight && element.scrollWidth > element.clientWidth), true);
			await page.keyboard.press('ArrowDown');
			await expect.poll(() => region.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
			const selected = await region.evaluate(element => {
				const selection = element.ownerDocument.getSelection()!;
				selection.setBaseAndExtent(element.firstChild!, 0, element.firstChild!, 14);
				return selection.toString();
			});
			const retained = await region.elementHandle();
			await page.evaluate(rendering => window.ashChatTranscriptIntegration.renderItems([{
				...rendering, transient: false,
				toolInvocation: {
					...rendering.toolInvocation,
					output: [...rendering.toolInvocation.output, { ...rendering.toolInvocation.output[0], entryId: 'tail', text: 'streamed tail' }],
					result: { type: 'toolResult', itemId: 'result', turnId: 'turn', toolCallId: 'call', text: 'done', isError: false },
				},
			}]), rendering);
			await expect(summary).toHaveText('Run git "diff" · Completed');
			await expect(outer).toHaveAttribute('aria-busy', 'false');
			await expect(summary.locator('.ash-icon-check')).toBeVisible();
			await expect(region).toBeFocused();
			assert.equal(await region.evaluate(element => element.ownerDocument.getSelection()!.toString()), selected);
			assert.equal(await region.evaluate((element, retained) => element === retained, retained), true);
			await expect(outer.locator('[data-tool-section="input"]')).not.toHaveAttribute('open');
			await page.setViewportSize({ width: 420, height: 720 });
			await page.locator('main').evaluate(element => { element.style.width = '360px'; });
			await expect.poll(() => outer.evaluate(element => element.getBoundingClientRect().width)).toBeLessThanOrEqual(360);
			await stdout.locator('summary').focus();
			await page.keyboard.press('Space');
			await expect(region).toBeHidden();
			await expect(stdout.locator('summary')).toBeFocused();
			await expect(stdout.locator('summary')).not.toHaveCSS('outline-style', 'none');
			await page.keyboard.press('Space');
			await expect(region).toBeVisible();
			await page.locator('main').evaluate(element => { element.style.height = '600px'; });
			await page.locator('.ash-chat-list-widget .ash-scrollbar-viewport').evaluate(element => { element.scrollTop = 0; });
			await page.locator('main').screenshot({ path: browserTests.info.outputPath(`tool-io-${theme}.png`) });
			await retained?.dispose();
		});
	}

	test('typed Markdown results keep raw resources, sanitize previews and retain the code editor', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html');
		const item = toolItem();
		const patch = ['```diff:ts', '-const previous = 1;', '+const next = 2;', '```'].join('\n');
		const text = ['# Report', '```ts\nconst value = 1;\n```', patch, '<script>window.toolPreviewExecuted=true</script>'].join('\n\n');
		const artifact = { source: { type: 'embeddedResource' as const, uri: 'docs://report' }, mimeType: 'text/markdown', data: { type: 'text' as const, text }, contentDigest: 'digest', truncated: false };
		const rendering = { ...item, toolInvocation: { ...item.toolInvocation!, result: { type: 'toolResult' as const, itemId: 'result', turnId: 'turn', toolCallId: 'call', text: 'report', isError: false, content: [{ type: 'artifact' as const, artifact }] } } };
		await page.evaluate(rendering => window.ashChatTranscriptIntegration.renderItems([rendering]), rendering);
		const outer = page.locator('.ash-chat-tool-invocation');
		await outer.locator(':scope > summary').click();
		const preview = outer.getByText('Preview formatted results', { exact: true }).locator('..');
		await preview.locator(':scope > summary').click();
		await expect(preview.getByRole('heading', { name: 'Report', exact: true })).toBeVisible();
		await expect(preview.locator('.ash-chat-markdown-diff .modified .view-lines')).toContainText('const next = 2;');
		await expect(preview.locator('script')).toHaveCount(0);
		await expect(outer.getByText('1 result resources', { exact: true })).toBeVisible();
		await expect(outer.locator('.ash-chat-resources pre')).toHaveText(artifact.data.text);
		const editor = preview.locator('.ash-chat-code-block-editor');
		const retained = await editor.elementHandle();
		await page.evaluate(rendering => window.ashChatTranscriptIntegration.renderItems([{ ...rendering, toolInvocation: { ...rendering.toolInvocation, result: { ...rendering.toolInvocation.result, content: [{ type: 'artifact', artifact: { ...rendering.toolInvocation.result.content[0].artifact, contentDigest: 'next', data: { type: 'text', text: '# Report\n\n```ts\nconst value = 2;\n```' } } }] } } }]), rendering);
		await expect(editor).toHaveCount(1);
		await expect(preview.locator('.ash-chat-markdown-diff')).toHaveCount(0);
		assert.equal(await editor.evaluate((element, retained) => element === retained, retained), true);
		await preview.locator(':scope > summary').click();
		await outer.locator(':scope > summary').click();
		await outer.locator(':scope > summary').focus();
		await page.evaluate(() => window.ashChatTranscriptIntegration.runNavigationCommand('workbench.action.chat.nextCodeBlock'));
		await expect(outer).toHaveAttribute('open');
		await expect(preview).toHaveAttribute('open');
		await expect(editor.locator('.stanza-editor-input')).toBeFocused();
		await retained?.dispose();
	});

	test('command output admission cancels fast completion and respects user disclosure choices', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html');
		const time = new Date('2026-11-02T00:00:00Z');
		await page.clock.install({ time });
		await page.clock.pauseAt(time);
		const item = toolItem({ type: 'command', program: 'git', arguments: ['diff'], workingDirectory: '/workspace' });
		const invocation = item.toolInvocation!;
		const output: Extract<ThreadTranscriptEntry, { type: 'toolOutput'; }>[] = [{
			type: 'toolOutput', entryId: 'out', turnId: 'turn', toolCallId: 'call', stream: 'stdout', text: 'changes',
		}];
		const running = { ...item, toolInvocation: { ...invocation, output, executionStarted: true } };
		const completed = {
			...running, toolInvocation: {
				...running.toolInvocation, result: {
					type: 'toolResult' as const, itemId: 'result', turnId: 'turn', toolCallId: 'call', text: 'done', isError: false,
				}
			}
		};
		const render = async (value: IChatListItem) => page.evaluate(value => window.ashChatTranscriptIntegration.renderItems([value]), value);
		const reset = async () => page.evaluate(() => window.ashChatTranscriptIntegration.renderItems([]));
		const outer = page.locator('.ash-chat-tool-invocation');
		await render(running);
		await outer.locator(':scope > summary').focus();
		await page.clock.runFor(49);
		await expect(outer).not.toHaveAttribute('open');
		await page.clock.runFor(2);
		await expect(outer).toHaveAttribute('open');
		await expect(outer.locator(':scope > summary')).toBeFocused();
		await render(completed);
		await expect(outer).not.toHaveAttribute('open');
		await reset();
		await render(running);
		await page.clock.runFor(20);
		await render(completed);
		await page.clock.runFor(600);
		await expect(outer).not.toHaveAttribute('open');
		await reset();
		await render(running);
		await page.clock.runFor(51);
		await outer.locator('button').first().focus();
		await render(completed);
		await expect(outer).toHaveAttribute('open');
		await reset();
		await render(running);
		await outer.locator(':scope > summary').evaluate(element => {
			element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
			(element.parentElement as HTMLDetailsElement).open = false;
		});
		await page.clock.runFor(600);
		await expect(outer).not.toHaveAttribute('open');
		await reset();
		await render({ ...running, toolInvocation: { ...running.toolInvocation, waitingFor: 'approval' } });
		await page.clock.runFor(600);
		await expect(outer).not.toHaveAttribute('open');
		await reset();
		const failed = { ...completed, toolInvocation: { ...completed.toolInvocation, result: { ...completed.toolInvocation.result, isError: true } } };
		await render(failed);
		await expect(outer).toHaveAttribute('open');
		await reset();
		// A correction to a deferred command must still surface a failure immediately.
		await render(groupChatTools([completed])[0]);
		await expect(outer.locator('.ash-chat-tool-command-line')).toHaveCount(0);
		await render(groupChatTools([failed])[0]);
		await expect(outer).toHaveAttribute('open');
		await expect(outer.getByRole('region', { name: 'Error' })).toHaveText('done');
		await reset();
		await page.evaluate(() => window.ashChatTranscriptIntegration.setAutoExpandToolFailures(false));
		await render(failed);
		await expect(outer).not.toHaveAttribute('open');
	});

	test('image generation suspends its progress surface while waiting for approval', async () => {
		const { page } = browserTests;
		await page.goto('/chatTranscript.html');
		const original = toolItem();
		const item = {
			...original,
			toolInvocation: { ...original.toolInvocation!, call: { ...original.toolInvocation!.call, name: 'imagegen' }, waitingFor: 'approval' as const },
		};
		await page.evaluate(item => window.ashChatTranscriptIntegration.renderItems([item]), item);
		const summary = page.locator('.ash-chat-tool-invocation > summary');
		const progress = page.locator('.ash-chat-image-generation-placeholder');
		await expect(summary).toHaveText('imagegen · Awaiting approval');
		await expect(progress).toHaveCount(0);
		await summary.focus();
		await page.evaluate(item => window.ashChatTranscriptIntegration.renderItems([{
			...item, toolInvocation: { ...item.toolInvocation, waitingFor: undefined },
		}]), item);
		await expect(summary).toHaveText('Generating image');
		await expect(progress).toBeVisible();
		await page.evaluate(item => window.ashChatTranscriptIntegration.renderItems([item]), item);
		await expect(summary).toHaveText('imagegen · Awaiting approval');
		await expect(progress).toHaveCount(0);
		await expect(summary).toBeFocused();
	});
});
