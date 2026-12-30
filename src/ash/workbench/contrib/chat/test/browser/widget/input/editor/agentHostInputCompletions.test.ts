import { createChatInputUri } from '../../../../../browser/widget/input/chatInputEditorRegistry.js';
import { IChatSessionsService } from '../../../../../common/chatSessionsService.js';
import { ChatSessionsService } from '../../../../../browser/chatSessions/chatSessions.contribution.js';
import { AgentHostQuestionAnswerCompletions } from '../../../../../browser/widget/input/editor/agentHostQuestionAnswerCompletions.js';
import { CHAT_QUESTION_ANSWER_SCHEME } from '../../../../../browser/widget/chatContentParts/chatQuestionAnswerEditor.js';
import { ChatSessionContentProvider } from '../../../../../browser/chatSessions/chatSession.js';
import { LocalChatSessionUri } from '../../../../../common/model/chatUri.js';
import { IChatWidgetService, type IChatWidget } from '../../../../../browser/chat.js';
import { CancellationTokenSource, CancellationToken } from '../../../../../../../../base/common/cancellation.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { expect } from '@playwright/test';
import { useBrowserTests } from '../../../../../../../../../../test/unit/browser/context.js';
import { DeferredPromise } from '../../../../../../../../base/common/async.js';
import { Emitter } from '../../../../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../../../base/common/uri.js';
import { Position } from '../../../../../../../../editor/common/core/position.js';
import { createLanguageCompletionInvokeContext, type LanguageCompletionProviderRequest } from '../../../../../../../../editor/common/languages.js';
import { TextModel } from '../../../../../../../../editor/common/model/textModel.js';
import { ILanguageFeaturesService } from '../../../../../../../../editor/common/services/languageFeatures.js';
import { LanguageFeaturesService } from '../../../../../../../../editor/common/services/languageFeaturesService.js';
import { LanguageCompletionService } from '../../../../../../../../editor/contrib/suggest/browser/suggest.js';
import { InstantiationService } from '../../../../../../../../platform/instantiation/common/instantiationService.js';
import { IAgentHostInputCompletionService } from '../../../../../../../../platform/agentHost/common/agentService.js';
import type { AgentHostInputCompletionItem } from '../../../../../../../../platform/agentHost/common/agent.js';
import { IWorkspaceContextService, type IWorkspace } from '../../../../../../../../platform/workspace/common/workspace.js';
import { AgentHostInputCompletions } from '../../../../../browser/widget/input/editor/agentHostInputCompletions.js';
import { SkillSelectorCatalog, toSkillSelectors } from '../../../../../common/skillSelectors.js';

suite('AgentHostInputCompletions', () => {
	const resource = URI.parse('vscode-remote://ssh-remote+test/project/src/main.ts');
	const file: AgentHostInputCompletionItem = { label: '#src/main.ts', insertText: '#src/main.ts ', start: 7, end: 17, preselect: true, value: { kind: 'resource', resource, isDirectory: false } };
	async function fixture(resources: DisposableStore, complete: IAgentHostInputCompletionService['complete'], skills: SkillSelectorCatalog | false = new SkillSelectorCatalog()) {
		const services = resources.add(new InstantiationService());
		const features = resources.add(new LanguageFeaturesService());
		const model = resources.add(new TextModel('Review #src/ma.ts after', { languageId: 'ash-chat-input', resource: createChatInputUri() }));
		const changes = resources.add(new Emitter<void>());
		const connection = resources.add(new Emitter<void>());
		let workspace: IWorkspace = { id: 'workspace', folders: [{ id: 'authorized-dir', name: 'project', index: 0, uri: URI.parse('vscode-remote://ssh-remote+test/project') }] };
		let lifecycle = new AbortController();
		let enabled = true;
		let triggers = ['/', '$', '@', '#'];
		const accepted: unknown[] = [];
		services.registerInstance(ILanguageFeaturesService, features);
		services.registerInstance(IAgentHostInputCompletionService, { _serviceBrand: undefined, complete, onDidChangeConnection: connection.event, getTriggerCharacters: () => triggers });
		services.registerInstance(IWorkspaceContextService, { getWorkspace: () => workspace, onDidChangeWorkspace: changes.event } as unknown as IWorkspaceContextService);
		const widget = {
			input: {
				inputEditor: { getModel: () => model },
				completionSkills: skills || undefined,
				get inputSignal() { return lifecycle.signal; },
				get completionSessionResource() { return enabled ? LocalChatSessionUri.forSession('session', 'thread') : undefined; },
				captureSkill: (skill: unknown) => { accepted.push(skill); },
				acceptResourceCompletion: async (resource: URI, directory: boolean, range: { start: number; end: number; }) => { accepted.push([resource, directory, range]); },
			}
		} as unknown as IChatWidget;
		services.registerInstance(IChatWidgetService, { getWidgetByInputUri: (uri: URI) => uri.toString() === model.uri.toString() ? widget : undefined } as IChatWidgetService);
		services.registerSingleton(IChatSessionsService, () => services.createInstance(ChatSessionsService));
		const completions = resources.add(services.createInstance(AgentHostInputCompletions));
		await Promise.resolve();
		const request = (): LanguageCompletionProviderRequest => ({ languageId: 'ash-chat-input', resource: model.uri, position: new Position(1, 15), requestId: 1, snapshot: model.createVersionedSnapshot(), context: createLanguageCompletionInvokeContext() });
		return {
			model, request, accepted, completions, features, services,
			get provider() { return features.completionProvider.getProviders('ash-chat-input', createLanguageCompletionInvokeContext(), model)[0]!; },
			changeTriggers: (value: string[]) => { triggers = value; connection.fire(); },
			disable: () => { enabled = false; }, reconnect: () => connection.fire(),
			switchDraft: () => { lifecycle.abort(); lifecycle = new AbortController(); },
			switchWorkspace: () => { workspace = { ...workspace, id: 'replacement' }; changes.fire(); },
		};
	}

	test('answer providers follow scheme capabilities and discard removed or superseded registrations', async () => {
		using resources = new DisposableStore();
		const value = await fixture(resources, async () => assert.fail('wrong session provider'));
		const sessions = value.services.get(IChatSessionsService);
		const answers = resources.add(value.services.createInstance(AgentHostQuestionAnswerCompletions));
		const changed = resources.add(new Emitter<void>());
		const first = new DeferredPromise<readonly string[]>();
		let triggers = first.p;
		const session = URI.parse('test-host:/session-1');
		const document = resources.add(new TextModel('#src', {
			resource: URI.from({ scheme: CHAT_QUESTION_ANSWER_SCHEME, path: '/x', query: session.toString() }),
			isForSimpleWidget: true,
		}));
		const service = resources.add(new LanguageCompletionService(document, value.features.completionProvider));
		const calls: string[] = [];
		const registration = resources.add(sessions.registerChatSessionContentProvider(session.scheme, Object.assign(
			new ChatSessionContentProvider(async () => []), {
			onDidChangeChatInputCompletionTriggerCharacters: changed.event,
			provideChatInputCompletionTriggerCharacters: () => triggers,
			provideChatInputCompletions: async (resource: URI) => {
				calls.push(resource.toString());
				return { items: [{ insertText: '#src/main.ts ', start: new Position(1, 1), end: new Position(1, 5), attachment: { kind: 'resource' as const, uri: resource } }] };
			},
		},
		)));
		const supports = (key: string) => service.supportsTriggerCharacter(document.getLanguageId(), key);
		triggers = Promise.resolve(['!']);
		changed.fire();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.equal(supports('!'), true);
		await first.complete(['~']);
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.equal(supports('~'), false);
		await service.request(document.getLanguageId(), new Position(1, 5), createLanguageCompletionInvokeContext());
		assert.deepEqual(calls, []);
		triggers = Promise.resolve(['#']);
		changed.fire();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.equal(supports('!'), false);
		await service.request(document.getLanguageId(), new Position(1, 5), createLanguageCompletionInvokeContext());
		assert.deepEqual(calls, [session.toString()]);
		assert.equal(service.results.result!.value.suggestions[0]!.command, undefined);
		const pending = new DeferredPromise<readonly string[]>();
		triggers = pending.p;
		changed.fire();
		registration.dispose();
		await pending.complete(['!']);
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.equal(supports('!'), false);
		answers.dispose();
		assert.equal(supports('#'), false);
	});

	test('requires the host domain service during production construction', () => {
		using services = new InstantiationService();
		using features = new LanguageFeaturesService();
		services.registerInstance(ILanguageFeaturesService, features);
		assert.throws(() => services.createInstance(ChatSessionsService), /Unknown service: agentHostInputCompletionService/u);
	});

	for (const skills of [false, true]) test(`host discovery keeps resources, excludes slash commands and respects Skills capability (${skills})`, async () => {
		using resources = new DisposableStore();
		const skill = { id: { source: 'host', name: 'review' }, version: { type: 'pinnedDigest' as const, digest: 'original' } };
		const catalog = new SkillSelectorCatalog();
		catalog.setSkills([{ name: 'review', source: 'host', skill, description: 'Review' }]);
		const value = await fixture(resources, async () => [
			file,
			{ ...file, label: '/init', value: { kind: 'command' } },
			{ ...file, label: '$review', value: { kind: 'skill', skill } },
		], skills && catalog);
		assert.deepEqual(value.provider.triggerCharacters, ['$', '@', '#']);
		value.model.setValue('$rev');
		const skillResult = await value.provider.provideCompletionItems(value.model, new Position(1, 5), value.request().context, CancellationToken.None);
		assert.equal(!!skillResult, skills);
		value.model.setValue('Review #src/ma.ts after');
		const result = await value.provider.provideCompletionItems(value.model, value.request().position, value.request().context, CancellationToken.None);
		assert.deepEqual(result?.suggestions.map(item => item.label), skills ? [file.label, '$review'] : [file.label]);
	});

	test('sends full context and UTF-16 cursor to the host and admits a remote resource without an early edit', async () => {
		using resources = new DisposableStore();
		const calls: unknown[] = [];
		const value = await fixture(resources, async request => { calls.push(request); return [file]; });
		const service = resources.add(new LanguageCompletionService(value.model, value.features.completionProvider, { resource: value.model.uri }));
		await service.request('ash-chat-input', value.request().position, createLanguageCompletionInvokeContext());
		const result = service.results.result?.value;
		assert.deepEqual(calls, [{ text: 'Review #src/ma.ts after', offset: 14, sessionId: 'session', threadId: 'thread', directories: [{ resource: URI.parse('vscode-remote://ssh-remote+test/project'), target: { type: 'workspace', dirId: 'authorized-dir' } }] }]);
		const item = result!.suggestions[0]!;
		assert.equal(item.insertText, '#src/ma.ts');
		assert.deepEqual([item.range.startColumn, item.range.endColumn], [8, 18]);
		await service.executeCompletionCommand('ash-chat-input', item, CancellationToken.None);
		assert.deepEqual(value.accepted, [[resource, false, { start: 7, end: 17 }]]);
	});

	test('commands survive editor cloning but cannot attach across drafts or run twice', async () => {
		using resources = new DisposableStore();
		const value = await fixture(resources, async () => [file]);
		const request = value.request();
		const provider = value.provider;
		const getCommand = async () => {
			const result = await provider.provideCompletionItems(value.model, request.position, request.context, CancellationToken.None);
			return structuredClone(result!.suggestions[0]!.command!);
		};
		const retired = await getCommand();
		value.switchDraft();
		await provider.executeCompletionCommand!({ ...request, command: retired }, CancellationToken.None);
		assert.deepEqual(value.accepted, []);
		const command = await getCommand();
		await provider.executeCompletionCommand!({ ...request, command }, CancellationToken.None);
		await provider.executeCompletionCommand!({ ...request, command }, CancellationToken.None);
		assert.deepEqual(value.accepted, [[resource, false, { start: 7, end: 17 }]]);
	});

	test('adopts the exact pinned skill after the editor inserts the host replacement', async () => {
		using resources = new DisposableStore();
		const skill = { id: { source: 'host', name: 'review' }, version: { type: 'pinnedDigest' as const, digest: 'original' } };
		const catalog = new SkillSelectorCatalog();
		catalog.setSkills([{ name: 'review', source: 'host', skill, description: 'Review' }]);
		const value = await fixture(resources, async () => [{ label: '$review', insertText: '$review ', start: 0, end: 4, preselect: true, value: { kind: 'skill', skill } }], catalog);
		value.model.setValue('$rev');
		const request = { ...value.request(), position: new Position(1, 5) };
		const result = await value.provider.provideCompletionItems(value.model, request.position, request.context, CancellationToken.None);
		value.model.setValue('$review ');
		await value.provider.executeCompletionCommand!({ ...request, snapshot: value.model.createVersionedSnapshot(), command: result!.suggestions[0]!.command! }, CancellationToken.None);
		assert.deepEqual(value.accepted, [skill]);
	});

	test('host and local dollar completions omit built-ins with and without visibility metadata', async () => {
		using resources = new DisposableStore();
		const skills = new SkillSelectorCatalog();
		const selectors = toSkillSelectors(['guide', 'code-review', 'notes'].map(name => ({
			id: { name, source: name === 'notes' ? 'user' : 'builtin:skill-source:ash-release' }, sourceKind: name === 'notes' ? 'user' : 'builtIn',
			description: name, enabled: true, compatible: true, contentDigest: 'sha256:' + name,
			metadata: name === 'guide' ? { 'composer-visibility': 'hidden' } : undefined,
		})));
		skills.setSkills(selectors);
		const value = await fixture(resources, async () => selectors.map(({ name, skill }) => ({
			label: '$' + name, insertText: '$' + name + ' ', start: 0, end: 1, preselect: false, value: { kind: 'skill', skill },
		})), skills);
		value.model.setValue('$');
		const complete = async () => {
			const result = await value.provider.provideCompletionItems(value.model, new Position(1, 2), value.request().context, CancellationToken.None);
			return result?.suggestions.map(item => [item.label, item.insertText]);
		};
		assert.deepEqual(await complete(), [['$notes', '$notes ']]);
		await value.changeTriggers(['#']);
		assert.deepEqual(await complete(), [['$notes', '$notes ']]);
	});

	test('keeps attachment aliases local and falls back to enabled Skills only when the host does not advertise them', async () => {
		using resources = new DisposableStore();
		const skills = new SkillSelectorCatalog();
		skills.setSkills([{
			name: 'review', source: 'user', description: 'Review changes',
			skill: { id: { name: 'review', source: 'user:skill-source:test' }, version: { type: 'pinnedDigest', digest: 'sha256:review' } }
		}]);
		const requests: string[] = [];
		const value = await fixture(resources, async request => { requests.push(request.text); return []; }, skills);
		const service = resources.add(new LanguageCompletionService(value.model, value.features.completionProvider, { resource: value.model.uri }));
		const complete = async (text: string) => {
			value.model.setValue(text);
			await service.request('ash-chat-input', value.model.getPositionAt(text.length), createLanguageCompletionInvokeContext());
		};
		await value.changeTriggers(['#']);
		await complete('#attachment:design');
		await complete('$rev');
		assert.deepEqual(requests, []);
		assert.equal(service.results.result?.value.suggestions[0]?.insertText, '$review ');
		await value.changeTriggers(['#', '$']);
		await complete('$review');
		assert.deepEqual(requests, ['$review']);
	});

	test('queries the host only for advertised tokens through the production completion service', async () => {
		using resources = new DisposableStore();
		const calls: { text: string; offset: number; }[] = [];
		const value = await fixture(resources, async ({ text, offset }) => { calls.push({ text, offset }); return []; });
		const service = resources.add(new LanguageCompletionService(value.model, value.features.completionProvider, { resource: value.model.uri }));
		const cases: readonly [string, number, boolean][] = [
			['', 0, false],
			['Review ordinary text', 12, false],
			['mail@example.com', 9, false],
			['Review #src/main.ts', 7, false],
			['Review #src/main.ts', 8, true],
			['Review #src/main.ts', 14, true],
			['Review #src/main.ts ', 20, false],
			['Review\t@src/main.ts', 12, true],
			['中文 😀\n  $review', 15, true],
			['  /mcp enable server', 20, false],
			['say /mcp enable server', 22, false],
			['/mcp enable\nordinary text', 25, false],
		];
		for (const [text, offset, expected] of cases) {
			calls.length = 0;
			value.model.setValue(text);
			await service.request('ash-chat-input', value.model.getPositionAt(offset), createLanguageCompletionInvokeContext());
			assert.deepEqual(calls, expected ? [{ text, offset }] : [], JSON.stringify({ text, offset }));
		}
	});

	test('uses changed host capabilities to gate tokens, including punctuation triggers', async () => {
		using resources = new DisposableStore();
		let queries = 0;
		const value = await fixture(resources, async () => { queries++; return []; });
		const service = resources.add(new LanguageCompletionService(value.model, value.features.completionProvider, { resource: value.model.uri }));
		value.model.setValue('/mcp enable server');
		for (const triggers of [[], ['#'], ['/']] as const) {
			await value.changeTriggers([...triggers]);
			await service.request('ash-chat-input', value.model.getPositionAt(value.model.length), createLanguageCompletionInvokeContext());
		}
		assert.equal(queries, 0);
		await value.changeTriggers(['[', ']', '-', '^', '\\']);
		for (const trigger of ['[', ']', '-', '^', '\\']) {
			value.model.setValue(`Review ${trigger}source`);
			await service.request('ash-chat-input', value.model.getPositionAt(value.model.length), createLanguageCompletionInvokeContext());
		}
		assert.equal(queries, 5);
	});

	test('rejects an outdated input snapshot before querying the host', async () => {
		using resources = new DisposableStore();
		let queries = 0;
		const value = await fixture(resources, async () => { queries++; return []; });
		const request = value.request();
		value.model.setValue('Ordinary text');
		assert.equal(await value.provider.provideCompletionItems(value.model, request.position, request.context, CancellationToken.None), undefined);
		assert.equal(queries, 0);
	});

	for (const retirement of ['draft', 'workspace', 'connection', 'dispose', 'request'] as const) {
		test(`cancels an outstanding host query on ${retirement} retirement`, async () => {
			using resources = new DisposableStore();
			const pending = new DeferredPromise<readonly AgentHostInputCompletionItem[]>();
			let backendSignal: AbortSignal | undefined;
			const value = await fixture(resources, async (_request, signal) => { backendSignal = signal; return pending.p; });
			const cancellation = new CancellationTokenSource();
			const request = value.provider.provideCompletionItems(value.model, value.request().position, value.request().context, cancellation.token);
			if (retirement === 'draft') value.switchDraft();
			if (retirement === 'workspace') value.switchWorkspace();
			if (retirement === 'connection') value.reconnect();
			if (retirement === 'dispose') value.completions.dispose();
			if (retirement === 'request') cancellation.cancel();
			assert.equal(await request, undefined);
			assert.equal(backendSignal?.aborted, true);
			await pending.complete([]);
		});
	}

	test('replaces the editor trigger catalog when initialization or reconnection changes capabilities', async () => {
		using resources = new DisposableStore();
		const value = await fixture(resources, async () => []);
		const service = resources.add(new LanguageCompletionService(value.model, value.features.completionProvider, { resource: value.model.uri }));
		await value.changeTriggers([]);
		assert.equal(service.supportsTriggerCharacter('ash-chat-input', '#'), false);
		await value.changeTriggers(['#']);
		assert.equal(service.supportsTriggerCharacter('ash-chat-input', '#'), true);
		assert.equal(service.supportsTriggerCharacter('ash-chat-input', '$'), true);
		assert.equal(value.features.completionProvider.providerCatalog.providers.length, 1);
	});

	test('ignores other inputs and disabled AI and releases registration', async () => {
		using resources = new DisposableStore();
		let queries = 0;
		const value = await fixture(resources, async () => { queries++; return []; });
		using other = new TextModel(value.model.getValue(), { resource: URI.parse('inmemory:/another-input') });
		assert.equal(await value.provider.provideCompletionItems(other, value.request().position, value.request().context, CancellationToken.None), undefined);
		value.disable();
		assert.equal(await value.provider.provideCompletionItems(value.model, value.request().position, value.request().context, CancellationToken.None), undefined);
		assert.equal(queries, 0);
		value.completions.dispose();
		assert.deepEqual(value.features.completionProvider.providerCatalog.providers, []);
	});
});

suite('Agent host completion browser input', () => {
	const browser = useBrowserTests();
	test('creating and retiring answer forms never changes the window completion catalog', async () => {
		const { page } = browser;
		await page.goto('/chatInput.html?hostInputCompletions&inlineCode&conversationDrop&locale=en');
		const revision = () => page.evaluate(() => window.ashChatInputIntegration.completionProviderRevision());
		const before = await revision();
		await page.evaluate(() => window.ashChatInputIntegration.showQuestions(true));
		await expect(page.getByRole('textbox', { name: 'Your answer' })).toBeVisible();
		assert.equal(await revision(), before);
		await page.evaluate(() => window.ashChatInputIntegration.refresh());
		await expect(page.getByRole('textbox', { name: 'Your answer' })).toHaveCount(0);
		assert.equal(await revision(), before);
	});

	test('answer suggestions insert plain text, keep required validation and never attach or submit a message', async () => {
		const { page } = browser;
		await page.goto('/chatInput.html?hostInputCompletions&inlineCode&conversationDrop&locale=en');
		await page.evaluate(() => window.ashChatInputIntegration.showQuestions());
		const answer = page.locator('.ash-chat-question-answer .stanza-editor-input');
		await answer.pressSequentially('Review #');
		const options = page.locator('.ash-chat-answer-completions');
		await expect(options).toBeVisible();
		await expect(options.locator('.focused')).toHaveCount(0);
		await expect(options).toHaveCSS('border-radius', '12px');
		await expect(options).toHaveCSS('padding-block', '4px');
		await answer.press('Enter');
		await expect.poll(() => page.evaluate(() => window.ashChatInputIntegration.answerValue())).toBe('Review #');
		await answer.pressSequentially('src');
		await expect(options.getByRole('option').filter({ hasText: '#src/nested.txt' })).toBeVisible();
		const active = options.locator('.focused');
		await expect(active.locator('.stanza-editor-completion-label')).toHaveText('#src/nested.txt');
		const item = active.locator('.stanza-editor-completion-item');
		await expect(item).toHaveCSS('height', '32px');
		await expect(item).toHaveCSS('border-radius', '8px');
		const card = (await page.locator('.ash-chat-interaction').filter({ has: answer }).boundingBox())!;
		const panel = (await options.boundingBox())!;
		expect(panel.width).toBeCloseTo(card.width, 0);
		expect(Math.round(Math.max(panel.y - card.y - card.height, card.y - panel.y - panel.height))).toBe(8);
		await answer.press('ArrowDown');
		await expect(active.locator('.stanza-editor-completion-label')).toHaveText('#src/');
		await expect(answer).toHaveAttribute('aria-activedescendant', (await active.getAttribute('id'))!);
		await answer.press('ArrowUp');
		await expect(active.locator('.stanza-editor-completion-label')).toHaveText('#src/nested.txt');
		await answer.press('Enter');
		await expect.poll(() => page.evaluate(() => window.ashChatInputIntegration.answerValue())).toBe('Review #src/nested.txt ');
		await expect(answer).toBeFocused();
		await expect(answer).not.toHaveAttribute('aria-activedescendant');
		await expect(options).toBeHidden();
		await expect(page.locator('.ash-chat-code-reference')).toHaveCount(0);
		assert.equal(await page.evaluate(() => window.ashChatInputIntegration.dropState().text), '');
		await answer.pressSequentially('#src');
		await expect(options).toBeVisible();
		await answer.press('Escape');
		await expect(options).toBeHidden();
		await expect.poll(() => page.evaluate(() => window.ashChatInputIntegration.answerValue())).toBe('Review #src/nested.txt #src');
		await answer.press('ControlOrMeta+a');
		await answer.press('Backspace');
		await expect(answer).toHaveAttribute('aria-invalid', 'true');
	});

	test('an answer editor undoes an accepted completion, inserts a line break and tabs to the next field', async () => {
		const { page } = browser;
		await page.goto('/chatInput.html?hostInputCompletions&inlineCode&conversationDrop&locale=en');
		await page.evaluate(() => window.ashChatInputIntegration.showQuestions());
		const answer = page.getByRole('textbox', { name: 'Your answer' });
		const value = () => page.evaluate(() => window.ashChatInputIntegration.answerValue());
		await answer.pressSequentially('#src');
		await expect(page.locator('.ash-chat-answer-completions .focused')).toBeVisible();
		await answer.press('Enter');
		await expect.poll(value).toBe('#src/nested.txt ');
		await answer.press('ControlOrMeta+z');
		await expect.poll(value).toBe('#src');
		await answer.press('Shift+Enter');
		await expect.poll(value).toBe('#src\n');
		await answer.press('Tab');
		await expect(page.getByRole('combobox', { name: 'Your choice' })).toBeFocused();
	});

	test('a custom answer shares the form provider and Enter submits both independent editor values', async () => {
		const { page } = browser;
		await page.goto('/chatInput.html?hostInputCompletions&inlineCode&conversationDrop&locale=en');
		await page.evaluate(() => window.ashChatInputIntegration.showQuestions(true));
		const text = page.getByRole('textbox', { name: 'Your answer' });
		const choice = page.getByRole('combobox', { name: 'Your choice' });
		await text.pressSequentially('Review');
		await choice.selectOption({ index: 2 });
		const custom = page.getByRole('textbox', { name: /Custom answer for/ });
		await custom.press('ArrowUp');
		await expect(choice).toBeFocused();
		await custom.pressSequentially('#src');
		await expect(page.locator('.ash-chat-answer-completions .focused')).toHaveCount(1);
		await custom.press('Enter');
		await expect(page.locator('output').first()).toBeEmpty();
		await expect(page.locator('[data-question-id="choice"] .stanza-editor-line-text')).toHaveText('#src/nested.txt');
		await custom.press('Enter');
		await expect(page.locator('output').first()).toHaveText(JSON.stringify({
			answers: { text: { value: 'Review' }, choice: { value: '#src/nested.txt ' } },
		}));
	});

	test('Escape cancels a pending answer query before its suggestions appear', async () => {
		const { page } = browser;
		await page.goto('/chatInput.html?hostInputCompletions&inlineCode&conversationDrop&deferFileSearch&locale=en');
		await page.evaluate(() => window.ashChatInputIntegration.showQuestions());
		const answer = page.locator('.ash-chat-question-answer .stanza-editor-input');
		await answer.pressSequentially('#');
		await expect(page.getByLabel('File search reads', { exact: true })).toHaveText('1');
		await answer.press('Escape');
		await page.evaluate(() => window.ashChatInputIntegration.releaseFileSearch(1));
		await expect(page.getByLabel('Completed file search reads', { exact: true })).toHaveText('1');
		await expect(answer).toBeFocused();
		await expect.poll(() => page.evaluate(() => window.ashChatInputIntegration.answerValue())).toBe('#');
		await expect(page.locator('.ash-chat-answer-completions')).toBeHidden();
		await expect(answer).not.toHaveAttribute('aria-controls');
	});

	test('answer suggestions accept Tab and pointer input without moving focus or submitting the form', async () => {
		const { page } = browser;
		await page.goto('/chatInput.html?hostInputCompletions&inlineCode&conversationDrop&locale=en');
		await page.evaluate(() => window.ashChatInputIntegration.showQuestions());
		const answer = page.locator('.ash-chat-question-answer .stanza-editor-input');
		const popup = page.locator('.ash-chat-answer-completions');
		await answer.pressSequentially('#src');
		await expect(popup.locator('.focused .stanza-editor-completion-label')).toHaveText('#src/nested.txt');
		await answer.press('Tab');
		await expect.poll(() => page.evaluate(() => window.ashChatInputIntegration.answerValue())).toBe('#src/nested.txt ');
		await expect(answer).toBeFocused();
		await expect(popup).toBeHidden();
		await answer.pressSequentially('#src');
		await popup.getByText('#src/', { exact: true }).click();
		await expect.poll(() => page.evaluate(() => window.ashChatInputIntegration.answerValue())).toBe('#src/nested.txt #src ');
		await expect(answer).toBeFocused();
		await expect(popup).toBeHidden();
		await expect(answer).not.toHaveAttribute('aria-controls');
		await expect(answer).not.toHaveAttribute('aria-activedescendant');
		await expect(page.locator('.ash-chat-code-reference')).toHaveCount(0);
	});

	test('typing the attachment alias keeps fuzzy matches across the colon and reuses the captured file', async () => {
		const { page } = browser;
		await page.goto('/chatInput.html?hostInputCompletions&inlineCode&locale=en');
		const input = page.getByRole('textbox', { name: 'Chat message', exact: true });
		await page.evaluate(() => window.ashChatInputIntegration.addHistoryContext());
		const references = page.locator('.ash-chat-code-reference');
		await expect(references).toHaveText(['draft.txt']);
		await input.pressSequentially('#attachment:dft');
		const options = page.locator('.stanza-editor-completion.visible').getByRole('option');
		await expect(options).toHaveCount(1);
		await expect(options).toContainText('draft.txt');
		const requests = await page.evaluate(() => window.ashChatInputIntegration.hostCompletionRequests());
		assert.ok(!requests.some(request => request.text.includes('#attachment:')));
		await input.press('Enter');
		await expect(references).toHaveText(['draft.txt', 'draft.txt']);
		await expect(page.getByLabel('Submission', { exact: true })).toBeEmpty();
	});

	test('the session entry opens the current host catalog and accepts a title without submitting', async () => {
		const { page } = browser;
		await page.goto('/chatInput.html?hostInputCompletions&inlineCode&conversationDrop&locale=en');
		const input = page.getByRole('textbox', { name: 'Chat message', exact: true });
		await input.pressSequentially('Check #');
		const options = page.locator('.stanza-editor-completion.visible').getByRole('option');
		await options.filter({ hasText: '#session' }).click();
		await expect(options.filter({ hasText: 'Earlier design' })).toBeVisible();
		assert.equal(await page.evaluate(() => window.ashChatInputIntegration.dropState().text), 'Check #session:');
		await input.pressSequentially('Earlier');
		await expect(options).toHaveCount(1);
		await input.press('Enter');
		await expect(page.getByRole('button', { name: 'Open Earlier design', exact: true })).toBeVisible();
		await expect(page.getByLabel('Submission', { exact: true })).toBeEmpty();
	});

	test('groups IDE context suggestions and accepts a conversation without sending', async () => {
		const { page } = browser;
		await page.goto('/chatInput.html?hostInputCompletions&inlineCode&conversationDrop&locale=zh-CN');
		const input = page.getByRole('textbox', { name: 'Chat message', exact: true });
		await input.pressSequentially('@');
		const list = page.locator('.stanza-editor-completion.visible');
		await expect(list.getByRole('option').and(list.locator('[aria-description="会话"]')).filter({ hasText: 'Earlier design' })).toBeVisible();
		await expect(list.getByRole('option').and(list.locator('[aria-description="文件"]')).filter({ hasText: 'nested.txt' })).toBeVisible();
		await expect(list.getByRole('option').and(list.locator('[aria-description="文件夹"]')).filter({ hasText: 'src/' })).toBeVisible();
		await input.pressSequentially('Earlier');
		await expect(list.getByRole('option')).toHaveCount(1);
		await input.press('Tab');
		await expect(page.getByRole('button', { name: '打开 Earlier design', exact: true })).toBeVisible();
		await expect(input).toBeFocused();
	});

	for (const locale of ['en', 'zh-CN']) {
		test(`ordinary typing skips host queries and a reference token still completes in ${locale}`, async () => {
			const { page } = browser;
			await page.goto(`/chatInput.html?hostInputCompletions&inlineCode&locale=${locale}`);
			const input = page.getByRole('textbox', { name: 'Chat message', exact: true });
			await input.pressSequentially('Write hello@there');
			await page.evaluate(() => window.ashChatInputIntegration.triggerInputSuggestions());
			assert.deepEqual(await page.evaluate(() => window.ashChatInputIntegration.hostCompletionRequests()), []);
			await input.press('ControlOrMeta+A');
			await input.pressSequentially('Review #src');
			await expect(page.locator('.stanza-editor-completion-label').filter({ hasText: '#src/nested.txt' })).toBeVisible();
			const calls = await page.evaluate(() => window.ashChatInputIntegration.hostCompletionRequests());
			assert.ok(calls.length > 0);
			assert.ok(calls.every(call => call.text.slice(0, call.offset).startsWith('Review #')));
			await expect(input).toBeFocused();
			await input.press('Enter');
			await expect(page.locator('.ash-chat-code-reference')).toHaveText('nested.txt');
			await expect.poll(() => page.evaluate(() => window.ashChatInputIntegration.dropState().text)).toBe('Review nested.txt ');
			await expect(input).toBeFocused();
		});
	}
});
