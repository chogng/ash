import { languagePackCatalog } from '../../../../.build/desktop/localization/localizationCatalog.zh-CN.js';
import { expandChatModelList } from './chatModelPicker.js';
import { connectProfile } from './sessionProfileFixture.js';
import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page, TestInfo } from '@playwright/test';
import { expect, test } from '../../../automation/test.js';
import { QuickAccess } from '../../../automation/quickaccess.js';
import { sessionsSettingsNavigation } from '../../../automation/sessionsSettings.js';
import { Workbench } from '../../../automation/workbench.js';
import type { PlaywrightApplication } from '../../../automation/playwrightDriver.js';
import type { WebLaunchResult } from '../../../automation/playwrightWeb.js';
import type { AppServerProtocolClient } from '../../../../src/ash/platform/agentHost/browser/appServerProtocolClient.js';
import { APP_SERVER_METHODS, type ModelRef, type ProviderModelsUpdated } from '../../../../.build/protocol/typescript/index.js';

test.use({ video: 'on' });

interface ModelTraffic {
	dispose(): void;
	readonly catalogReplies: { sessionId: string; model: ModelRef | null | undefined; }[];
	readonly modelReads: string[];
	readonly starts: { threadId: string; model: ModelRef | null | undefined; }[];
}

// Observe product transport traffic without replacing services or replies.
// Every recorded connection belongs to this scenario's isolated profile.
function observeModels(): void {
	const watched = new Map<EventTarget, { methods: Map<string | number, string>; incoming: EventListener; }>();
	// Electron carries a newline-delimited UTF-8 byte stream. A MessagePort
	// delivery may split a JSON frame or a multibyte character, unlike WebSocket.
	const frameReader = (): ((value: unknown) => string[]) => {
		const decoder = new TextDecoder();
		let pending = '';
		return value => {
			if (typeof value === 'string') return [value];
			if (!value || typeof value !== 'object') return [];
			const envelope = value as { frame?: unknown; data?: unknown; };
			if (typeof envelope.frame === 'string') return [envelope.frame];
			if (!(envelope.data instanceof Uint8Array)) return [];
			pending += decoder.decode(envelope.data, { stream: true });
			const frames = pending.split('\n');
			pending = frames.pop()!;
			return frames.filter(frame => frame.trim().length > 0);
		};
	};
	const outgoingReaders = new WeakMap<MessagePort, ReturnType<typeof frameReader>>();
	const send = WebSocket.prototype.send;
	const post = MessagePort.prototype.postMessage;
	const traffic: ModelTraffic = {
		catalogReplies: [],
		starts: [],
		modelReads: [],
		dispose() {
			for (const [target, channel] of watched) target.removeEventListener('message', channel.incoming);
			WebSocket.prototype.send = send;
			MessagePort.prototype.postMessage = post;
			watched.clear();
		},
	};
	(window as Window & { sessionModelTraffic?: ModelTraffic; }).sessionModelTraffic = traffic;
	const outgoing = (target: EventTarget, frame: string): void => {
		let channel = watched.get(target);
		if (!channel) {
			// Request IDs are local to one socket or port, including the fixture connection.
			const methods = new Map<string | number, string>();
			const read = frameReader();
			const incoming = ((event: MessageEvent): void => {
				for (const frame of read(event.data)) {
					const message = JSON.parse(frame);
					if (methods.get(message.id) === 'session/catalog/read' && message.result?.session) {
						traffic.catalogReplies.push({
							sessionId: message.result.session.sessionId,
							model: message.result.session.model,
						});
					}
					if (message.id !== undefined && !message.method) methods.delete(message.id);
				}
			}) as EventListener;
			channel = { methods, incoming };
			watched.set(target, channel);
			target.addEventListener('message', incoming);
		}
		const message = JSON.parse(frame);
		if (message.id !== undefined && message.method) channel.methods.set(message.id, message.method);
		if (message.method === 'model/list') traffic.modelReads.push(new Date().toISOString());
		if (message.method === 'session/request' && message.params?.request?.type === 'startTurn') {
			traffic.starts.push({ threadId: message.params.request.threadId, model: message.params.request.model });
		}
	};
	WebSocket.prototype.send = function (data): void {
		if (this.url.includes('/ash/app-server') && typeof data === 'string') outgoing(this, data);
		send.call(this, data);
	};
	MessagePort.prototype.postMessage = function (message, options?: Transferable[] | StructuredSerializeOptions): void {
		let read = outgoingReaders.get(this);
		if (!read) {
			read = frameReader();
			outgoingReaders.set(this, read);
		}
		for (const frame of read(message)) outgoing(this, frame);
		post.call(this, message, Array.isArray(options) ? { transfer: options } : options);
	};
}

async function selectModel(page: Page, composer: ReturnType<Page['locator']>, name: string): Promise<void> {
	await composer.locator('.ash-chat-input-model-action').press('ArrowDown');
	const picker = page.getByRole('dialog', { name: 'Choose a chat model', exact: true });
	await expandChatModelList(picker);
	const auto = picker.getByRole('switch', { name: 'Auto', exact: true });
	if (await auto.isChecked()) await auto.press('Space');
	const search = picker.getByRole('searchbox').or(picker.getByRole('combobox'));
	await search.fill(name);
	await expect(picker.getByRole('menuitemradio')).toHaveCount(1);
	await search.press('Enter');
	if (await picker.locator('.ash-chat-slider-model-button[aria-expanded="false"]').isVisible()) await page.keyboard.press('Escape');
	await expect(composer.locator('.ash-chat-input-model-action')).toHaveText(name);
}

// The real observer has a five-minute remote cadence. Keep this long scenario
// opt-in: its installed Codex source is version-checked and never uses real credentials.
for (const scenario of [
	{
		title: 'Persisted root and child models survive profile reopen without changing the backend default',
		subscription: false,
	},
	{
		title: 'Rust subscription notifications update open Code and Chat model pickers within the same account',
		subscription: true,
	},
]) {
	test(scenario.title, { tag: ['@browser-app-server', '@electron-app-server'] }, async ({ application, target, webAppServer, workbench, testWorkspace }, testInfo) => {
		test.skip(scenario.subscription && process.env.ASH_SMOKE_SUBSCRIPTION_CATALOG_FIXTURE !== '1', 'Opt in to the isolated, version-checked Codex catalog source.');
		test.setTimeout(scenario.subscription ? 900_000 : 150_000);
		const provider = 'custom-session-model-fixture';
		await workbench.page.context().addInitScript(observeModels);
		await workbench.page.evaluate(observeModels);
		const rootModel: ModelRef = { provider, model: 'root-a' };
		const childModel: ModelRef = { provider, model: 'child-b' };
		const defaultModel: ModelRef = { provider, model: 'default-c' };
		const invokedModels: string[] = [];
		const server = createServer(async (request, response) => {
			if (request.method === 'GET') {
				response.writeHead(200, { 'content-type': 'application/json' });
				response.end(
					JSON.stringify({
						data: [rootModel, childModel, defaultModel].map(model => ({ id: model.model })),
					}),
				);
				return;
			}
			const chunks: Buffer[] = [];
			for await (const chunk of request) chunks.push(Buffer.from(chunk));
			const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model: string; };
			invokedModels.push(body.model);
			response.writeHead(200, { 'content-type': 'text/event-stream' });
			response.end(
				'data: {"id":"model-fixture","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"Isolated fixture answer"},"finish_reason":null}]}\n\ndata: {"id":"model-fixture","object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
			);
		});
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
		let connection: Awaited<ReturnType<typeof connectProfile>> | undefined;
		try {
			connection = await connectProfile(application, webAppServer, testWorkspace.directory, workbench.page);
			const { client } = connection;
			const address = server.address();
			if (!address || typeof address === 'string') throw new Error('Model fixture has no port');
			const config = await client.request(APP_SERVER_METHODS['config/read'], {});
			await client.request(APP_SERVER_METHODS['provider/configure'], {
				commandId: 'models-provider',
				expectedRevision: config.revision,
				config: {
					connection: provider,
					provider,
					baseUrl: `http://127.0.0.1:${address.port}/v1`,
					custom: {
						name: 'Isolated Session models',
						protocol: 'chatCompletions',
						order: 0,
						contextWindow: 272_000,
					},
					modelContext: Object.fromEntries([rootModel, childModel, defaultModel].map(model => [model.model, { contextWindow: 272_000 }])),
				},
			});
			await client.request(APP_SERVER_METHODS['provider/apiKey/set'], {
				connection: provider,
				apiKey: 'isolated-fixture-key',
			});
			const configured = await client.request(APP_SERVER_METHODS['config/read'], {});
			await client.request(APP_SERVER_METHODS['config/update'], {
				commandId: 'models-default',
				expectedRevision: configured.revision,
				model: defaultModel,
			});
			const created = await client.request(APP_SERVER_METHODS['session/create'], {
				commandId: 'models-session', access: 'workspace',
				title: 'Persisted model choices',
				agent: { type: 'default' },
				executionTarget: { type: 'local', root: testWorkspace.directory },
			});
			const sessionId = created.session.sessionId;
			// Session creation already owns its root; createThread would add another root branch.
			expect(created.session.threads).toHaveLength(1);
			const root = created.session.threads[0];
			if (!root || root.parentThreadId) throw new Error('Expected the created Session root');
			const rootThreadId = root.threadId;
			const start = async (threadId: string, model: ModelRef, commandId: string): Promise<void> => {
				const before = await client.request(APP_SERVER_METHODS['session/thread/read'], {
					sessionId,
					threadId,
				});
				await client.request(APP_SERVER_METHODS['session/request'], {
					commandId,
					sessionId,
					request: {
						type: 'startTurn',
						threadId,
						expectedSequence: before.thread.sequence,
						approvalMode: 'bypassPermissions',
						model,
						input: [{ type: 'text', text: '/ask Return the fixture answer without using tools.' }],
					},
				});
				await expect
					.poll(
						async () =>
							(
								await client.request(APP_SERVER_METHODS['session/thread/read'], {
									sessionId,
									threadId,
								})
							).thread.turns.at(-1)?.status,
					)
					.toBe('completed');
			};
			await start(rootThreadId, rootModel, 'models-root-turn');
			const fork = await client.request(APP_SERVER_METHODS['session/request'], {
				commandId: 'models-child',
				sessionId,
				request: { type: 'forkThread', parentThreadId: rootThreadId, title: 'Child model choice' },
			});
			if (fork.type !== 'thread') throw new Error('Expected child Thread');
			await start(fork.value.threadId, childModel, 'models-child-turn');
			await expect.poll(async () => (await client.request(APP_SERVER_METHODS['session/catalog/read'], { sessionId })).session?.model).toEqual(rootModel);
			expect(
				(
					await client.request(APP_SERVER_METHODS['session/thread/read'], {
						sessionId,
						threadId: fork.value.threadId,
					})
				).thread.turns.at(-1)?.model,
			).toEqual(childModel);

			const empty = await client.request(APP_SERVER_METHODS['session/create'], {
				commandId: 'models-empty', access: 'workspace',
				title: 'No persisted model',
				agent: { type: 'default' },
				executionTarget: { type: 'local', root: testWorkspace.directory },
			});
			expect(empty.session.threads).toHaveLength(1);
			const emptyThread = empty.session.threads[0];
			if (!emptyThread || emptyThread.parentThreadId) throw new Error('Expected the model-less Session root');
			expect(
				(
					await client.request(APP_SERVER_METHODS['session/catalog/read'], {
						sessionId: empty.session.sessionId,
					})
				).session?.model ?? null,
			).toBeNull();

			await workbench.settingsEditor.openUserSettingsUI();
			await workbench.settingsEditor.selectGroup('agents');
			await workbench.settingsEditor.selectCategory('models');
			const settings = workbench.page.getByRole('dialog', { name: 'Ash Settings', exact: true });
			for (const model of [rootModel, childModel, defaultModel]) {
				await settings.getByPlaceholder('Search model name or ID').fill(model.model);
				const enabled = settings.getByRole('switch', { name: `Show ${model.model} in model picker`, exact: true });
				if (!(await enabled.isChecked())) await enabled.press('Space');
				await expect(enabled).toBeChecked();
			}
			await workbench.page.locator('.ash-modal-editor-close').click();

			// History is the product's public Thread selection path. Keep the source
			// Workbench alive while the Agents Window independently changes its picker.
			const history = (await client.request(APP_SERVER_METHODS['session/catalog/read'], { sessionId })).session;
			if (!history) throw new Error('Expected Session history');
			const historyThreads = history.threads.filter(thread => thread.status === 'active');
			expect(historyThreads).toHaveLength(2);
			const historyDescription = (threadId: string): string => {
				const index = historyThreads.findIndex(thread => thread.threadId === threadId);
				if (index < 0) throw new Error(`Expected history Thread ${threadId}`);
				// History labels follow catalog order; root and fork IDs are not ordered by lineage.
				return `Thread ${index + 1}`;
			};
			const source = workbench.page;
			await new QuickAccess(source).runCommand('workbench.action.chat.showHistory');
			await source
				.locator('.ash-quick-pick .ash-list-row')
				.filter({ hasText: 'Persisted model choices' })
				.filter({ hasText: historyDescription(fork.value.threadId) })
				.click();
			const sourceChat = source.locator('.ash-chat-view-pane :is(.ash-chat,.ash-native-chat):visible');
			await expect(sourceChat).toHaveAttribute('data-thread-id', fork.value.threadId);
			await expect(sourceChat.locator('.ash-chat-input-model-action')).toHaveText(childModel.model);
			await new QuickAccess(source).runCommand('workbench.action.chat.showHistory');
			await source
				.locator('.ash-quick-pick .ash-list-row')
				.filter({ hasText: 'Persisted model choices' })
				.filter({ hasText: historyDescription(rootThreadId) })
				.click();
			await expect(sourceChat).toHaveAttribute('data-thread-id', rootThreadId);
			await expect(sourceChat.locator('.ash-chat-input-model-action')).toHaveText(rootModel.model);
			let agentsWorkbench = workbench;
			if (target.kind === 'browser') {
				// Browser navigation replaces its source page; a second authenticated page
				// keeps the first connection and its unsent selection independently observable.
				const agentsSource = await source.context().newPage();
				await agentsSource.goto(source.url(), { waitUntil: 'domcontentloaded' });
				agentsWorkbench = new Workbench(agentsSource);
				await agentsWorkbench.waitForReady();
			}
			let page = await agentsWorkbench.openAgentsWindow(target.kind);
			expect(page).not.toBe(source);
			await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
			await page.locator('.ash-sessions-list-item').filter({ hasText: 'Persisted model choices' }).click();
			const active = (): ReturnType<Page['locator']> => page.locator('.ash-sessions-chat-slot.active:visible :is(.ash-chat,.ash-native-chat)');
			await expect(active()).toHaveAttribute('data-thread-id', rootThreadId);
			await expect(active().locator('.ash-chat-input-model-action')).toHaveText(rootModel.model);
			await page.locator('.ash-sessions-list-item').filter({ hasText: 'No persisted model' }).click();
			await expect(active()).toHaveAttribute('data-thread-id', emptyThread.threadId);
			await active().locator('.ash-chat-input-model-action').press('ArrowDown');
			await expandChatModelList(page.getByRole('dialog', { name: 'Choose a chat model', exact: true }));
			await expect(page.getByRole('dialog', { name: 'Choose a chat model', exact: true }).getByRole('switch', { name: 'Auto', exact: true })).not.toBeChecked();
			await page.keyboard.press('Escape');
			await page.locator('.ash-sessions-list-item').filter({ hasText: 'Persisted model choices' }).click();
			await selectModel(page, active(), childModel.model);
			const catalogCount = async (): Promise<number> =>
				page.evaluate(
					sessionId => (window as Window & { sessionModelTraffic?: ModelTraffic; }).sessionModelTraffic!.catalogReplies.filter(reply => reply.sessionId === sessionId).length,
					sessionId,
				);
			let beforeRefresh = await catalogCount();
			await start(fork.value.threadId, childModel, 'models-manual-refresh');
			await expect.poll(catalogCount).toBeGreaterThan(beforeRefresh);
			await expect(active().locator('.ash-chat-input-model-action')).toHaveText(childModel.model);
			await active().locator('.ash-chat-input-model-action').press('ArrowDown');
			await expandChatModelList(page.getByRole('dialog', { name: 'Choose a chat model', exact: true }));
			await page.getByRole('dialog', { name: 'Choose a chat model', exact: true }).getByRole('switch', { name: 'Auto', exact: true }).press('Space');
			await page.keyboard.press('Escape');
			beforeRefresh = await catalogCount();
			await start(fork.value.threadId, childModel, 'models-auto-refresh');
			await expect.poll(catalogCount).toBeGreaterThan(beforeRefresh);
			await active().locator('.ash-chat-input-model-action').press('ArrowDown');
			await expandChatModelList(page.getByRole('dialog', { name: 'Choose a chat model', exact: true }));
			await expect(page.getByRole('dialog', { name: 'Choose a chat model', exact: true }).getByRole('switch', { name: 'Auto', exact: true })).toBeChecked();
			await page.keyboard.press('Escape');
			await expect(sourceChat.locator('.ash-chat-input-model-action')).toHaveText(rootModel.model);
			await expect.poll(async () => (await client.request(APP_SERVER_METHODS['session/catalog/read'], { sessionId })).session?.model).toEqual(rootModel);
			expect((await client.request(APP_SERVER_METHODS['config/read'], {})).model).toEqual(defaultModel);
			const openChat = async () => {
				await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Ash', exact: true }).click();
				await expect(active()).toHaveClass(/\bash-native-chat\b/);
			};
			const selectCodeConversation = async (title: string) => {
				await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
				await page.locator('.ash-sessions-list-item').filter({ hasText: title }).click();
			};
			await openChat();
			await expect(active().locator('.ash-chat-input-model-action')).toHaveText(rootModel.model);
			await selectCodeConversation('No persisted model');
			await openChat();
			await expect(active()).toHaveAttribute('data-thread-id', emptyThread.threadId);
			await active().locator('.ash-chat-input-model-action').press('ArrowDown');
			await expandChatModelList(page.getByRole('dialog', { name: 'Choose a chat model', exact: true }));
			await expect(page.getByRole('dialog', { name: 'Choose a chat model', exact: true }).getByRole('switch', { name: 'Auto', exact: true })).not.toBeChecked();
			await page.keyboard.press('Escape');
			await selectCodeConversation('Persisted model choices');
			await openChat();
			page = await agentsWorkbench.reopenAgentsWindow(application, page);
			await expect(active()).toHaveAttribute('data-thread-id', rootThreadId);
			await expect(active().locator('.ash-chat-input-model-action')).toHaveText(rootModel.model);
			await selectModel(page, active(), childModel.model);
			await active().getByRole('textbox', { name: 'Chat message', exact: true }).focus();
			await page.keyboard.insertText('Accept the retained model choice.');
			await active().locator('[data-action-id="ash.chat.input.send"] button').click();
			await expect
				.poll(
					async () =>
						(
							await client.request(APP_SERVER_METHODS['session/thread/read'], {
								sessionId,
								threadId: rootThreadId,
							})
						).thread.turns.at(-1)?.model,
				)
				.toEqual(childModel);
			await expect
				.poll(
					async () =>
						(
							await client.request(APP_SERVER_METHODS['session/thread/read'], {
								sessionId,
								threadId: rootThreadId,
							})
						).thread.turns.at(-1)?.status,
				)
				.toBe('completed');
			await expect(sourceChat.locator('.ash-chat-input-model-action')).toHaveText(childModel.model);
			expect(invokedModels).toEqual([rootModel.model, childModel.model, childModel.model, childModel.model, childModel.model]);
			expect(await page.evaluate(() => (window as Window & { sessionModelTraffic?: ModelTraffic; }).sessionModelTraffic!.starts)).toEqual([{ threadId: rootThreadId, model: childModel }]);
			if (scenario.subscription) await verifySubscriptionUpdates(application, webAppServer, client, source, sourceChat, page, active(), childModel, testInfo);
			await attachJson(testInfo, 'durable-models', {
				rootThreadId,
				childThreadId: fork.value.threadId,
				defaultModel,
				invokedModels,
				session: (await client.request(APP_SERVER_METHODS['session/catalog/read'], { sessionId })).session,
			});
			const screenshot = testInfo.outputPath('session-model-choice.png');
			await page.screenshot({ path: screenshot });
			await testInfo.attach('session-model-choice', { path: screenshot, contentType: 'image/png' });
		} finally {
			try {
				for (const page of workbench.page.context().pages()) {
					if (!page.isClosed()) await page.evaluate(() => (window as Window & { sessionModelTraffic?: ModelTraffic; }).sessionModelTraffic?.dispose());
				}
			} finally {
				try {
					await connection?.close();
				} finally {
					server.closeAllConnections();
					await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
				}
			}
		}
	});
}

/** Only writes the launcher-owned HOME; the real Codex source validates cache identity. */
async function verifySubscriptionUpdates(
	application: PlaywrightApplication,
	web: WebLaunchResult | undefined,
	client: AppServerProtocolClient,
	source: Page,
	sourceChat: ReturnType<Page['locator']>,
	collab: Page,
	collabChat: ReturnType<Page['locator']>,
	profileModel: ModelRef,
	testInfo: TestInfo,
): Promise<void> {
	const cli = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
	const cliVersion = '0.165.0-alpha.1.2';
	const cacheVersion = '0.165.0';
	expect(execFileSync(cli, ['--version'], { encoding: 'utf8' }).trim()).toBe(`codex-cli ${cliVersion}`);
	const home = web ? web.profileDirectory : 'evaluate' in application ? await application.evaluate(() => process.env.HOME) : undefined;
	if (!home) throw new Error('Expected the fixture launcher-owned HOME');
	const directory = join(home, '.codex');
	await mkdir(directory, { recursive: true });
	// This schema and identity returned the synthetic row from the installed CLI
	// with OS-level outbound network denial and an isolated HOME. Prereleases keep
	// the full version in the identity header, but use its whole version for cache eligibility.
	// Keep the exact binary guard so a new schema cannot silently fall back to discovery.
	const digest = createHash('sha256');
	const count = (value: number): Buffer => {
		const buffer = Buffer.alloc(8);
		buffer.writeBigUInt64LE(BigInt(value));
		return buffer;
	};
	for (const value of [
		Buffer.from('models-cache-v1'),
		Buffer.from('OpenAI'),
		Buffer.from('https://chatgpt.com/backend-api/codex'),
		count(0),
		Buffer.from([1]),
		Buffer.from([0]),
		Buffer.from('Some(Chatgpt)'),
		Buffer.from('Some("catalog-fixture-account")'),
		Buffer.from('Some("catalog-fixture-user")'),
		Buffer.from('Some("catalog-fixture@example.invalid")'),
		Buffer.from('Some(Plus)'),
		Buffer.from('Some("plus")'),
		Buffer.from([0]),
		count(1),
		Buffer.from('version'),
		Buffer.from(cliVersion),
	]) {
		digest.update(count(value.length));
		digest.update(value);
	}
	const identity = digest.digest('hex');
	const writeCache = async (name: string, effort: 'medium' | 'high', invalid: boolean): Promise<void> => {
		// ModelId rejects whitespace after trimming; the CLI still returns this nonempty row.
		const model = {
			slug: invalid ? ' ' : 'gpt-6.1-sol',
			display_name: name,
			description: 'Offline fixture',
			default_reasoning_level: effort,
			supported_reasoning_levels: [
				{ effort: 'low', description: 'Quick fixture' },
				{ effort, description: 'Deep fixture' },
			],
			shell_type: 'shell_command',
			visibility: 'list',
			minimal_client_version: '0.1.0',
			supported_in_api: true,
			priority: 0,
			upgrade: null,
			base_instructions: 'Synthetic fixture instructions',
			model_messages: {
				instructions_template: 'Synthetic fixture instructions',
				approvals: null,
				auto_review: null,
				permissions: null,
			},
			support_verbosity: false,
			default_verbosity: null,
			apply_patch_tool_type: null,
			truncation_policy: { mode: 'bytes', limit: 10000 },
			supports_image_detail_original: false,
			context_window: 272000,
			max_context_window: 272000,
			experimental_supported_tools: [],
		};
		// Atomic renewal keeps the source fresh through the real five-minute tick;
		// metadata and account identity stay fixed while waiting for the notification.
		const temporary = join(directory, 'models_cache.fixture.json');
		await writeFile(
			temporary,
			JSON.stringify({
				fetched_at: new Date().toISOString(),
				client_version: cacheVersion,
				identity,
				models: [model],
			}),
		);
		await rename(temporary, join(directory, 'models_cache.json'));
	};
	const updates: { at: string; value: ProviderModelsUpdated; }[] = [];
	let accountUpdates = 0;
	using listener = client.onNotification(notification => {
		if (notification.method === 'provider/models/updated' && notification.params.connection === 'chatgpt-subscription') {
			updates.push({ at: new Date().toISOString(), value: notification.params });
			console.log(`Real subscription notification: ${JSON.stringify(updates.at(-1))}`);
		} else if (notification.method === 'account/updated' || notification.method === 'account/login/completed') {
			accountUpdates++;
		}
	});
	const initial = 'Synthetic catalog initial';
	const updated = 'Synthetic catalog updated';
	await writeFile(join(directory, 'config.toml'), 'cli_auth_credentials_store = "file"\n[features]\nsecret_auth_storage = false\n');
	await writeCache(initial, 'medium', false);
	const jwt = (value: unknown): string => `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify(value)).toString('base64url')}.fixture`;
	await writeFile(
		join(directory, 'auth.json'),
		JSON.stringify({
			auth_mode: 'chatgpt',
			OPENAI_API_KEY: null,
			tokens: {
				id_token: jwt({
					email: 'catalog-fixture@example.invalid',
					'https://api.openai.com/auth': {
						chatgpt_user_id: 'catalog-fixture-user',
						chatgpt_account_id: 'catalog-fixture-account',
						chatgpt_plan_type: 'plus',
					},
				}),
				access_token: jwt({ exp: 4102444800 }),
				refresh_token: 'synthetic-never-used',
				account_id: 'catalog-fixture-account',
			},
			last_refresh: new Date().toISOString(),
		}),
	);
	await client.request(APP_SERVER_METHODS['account/read'], {});
	const waitFor = async (name: string, effort: 'medium' | 'high', invalid: boolean, from: number, timeout: number): Promise<Extract<ProviderModelsUpdated, { accountId: string; }>> => {
		let found: Extract<ProviderModelsUpdated, { accountId: string; }> | undefined;
		await expect
			.poll(
				async () => {
					await writeCache(name, effort, invalid);
					found = updates
						.slice(from)
						.map(update => update.value)
						.find(
							(update): update is Extract<ProviderModelsUpdated, { accountId: string; }> =>
								'accountId' in update &&
								(invalid ? update.result.type === 'failed' : update.result.type === 'models' && update.result.models.some(entry => entry.display_name === name)),
						);
					return !!found;
				},
				{
					message: `Expected real Rust ${invalid ? 'failed' : name} notification`,
					timeout,
					intervals: [1000, 5000, 10000],
				},
			)
			.toBe(true);
		return found!;
	};
	await waitFor(initial, 'medium', false, 0, 90_000);
	const account = await client.request(APP_SERVER_METHODS['account/read'], {});
	const accountCount = accountUpdates;
	const config = await client.request(APP_SERVER_METHODS['config/read'], {});
	expect(config.model).toEqual(profileModel);
	// Code and Chat retain separate composer modes. Keep an explicit Auto
	// choice in Agents Code while both manually selected pickers remain open.
	await collab.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
	await collabChat.locator('.ash-chat-input-model-action').press('ArrowDown');
	const codePicker = collab.getByRole('dialog', { name: 'Choose a chat model', exact: true });
	await expandChatModelList(codePicker);
	const codeAuto = codePicker.getByRole('switch', { name: 'Auto', exact: true });
	if (!(await codeAuto.isChecked())) await codeAuto.press('Space');
	await expect(codeAuto).toBeChecked();
	await collab.keyboard.press('Escape');
	await collab.locator('.ash-window-mode-control').getByRole('button', { name: 'Ash', exact: true }).click();
	await selectModel(source, sourceChat, initial);
	await selectModel(collab, collabChat, initial);
	await expect(sourceChat.locator('.ash-chat-input-configuration-action')).toHaveText('Medium');
	await expect(collabChat.locator('.ash-chat-input-configuration-action')).toHaveText('Medium');
	const picker = (page: Page): ReturnType<Page['getByRole']> => page.getByRole('dialog', { name: 'Choose a chat model', exact: true });
	for (const [page, chat] of [
		[source, sourceChat],
		[collab, collabChat],
	] as const) {
		await chat.locator('.ash-chat-input-model-action').press('ArrowDown');
		await picker(page).getByRole('combobox').fill('Synthetic catalog');
		await expect(picker(page).getByRole('menuitemradio')).toHaveCount(1);
		await expect(picker(page).getByRole('menuitemradio')).toContainText(initial);
	}
	const reads = (page: Page): Promise<number> => page.evaluate(() => (window as Window & { sessionModelTraffic?: ModelTraffic; }).sessionModelTraffic!.modelReads.length);
	const expectCodeAuto = async (): Promise<void> => {
		await collab.keyboard.press('Escape');
		await collab.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await collabChat.locator('.ash-chat-input-model-action').press('ArrowDown');
		await expandChatModelList(codePicker);
		await expect(codeAuto).toBeChecked();
		await collab.keyboard.press('Escape');
		await collab.locator('.ash-window-mode-control').getByRole('button', { name: 'Ash', exact: true }).click();
		await expect(collabChat.locator('.ash-chat-input-model-action')).toHaveText(updated);
		await collabChat.locator('.ash-chat-input-model-action').press('ArrowDown');
		await picker(collab).getByRole('combobox').fill('Synthetic catalog');
	};
	const beforeMetadataReads = await Promise.all([reads(source), reads(collab)]);
	const beforeMetadata = updates.length;
	await writeCache(updated, 'high', false);
	console.log('Waiting for unchanged-account metadata at the real five-minute observer tick.');
	const changed = await waitFor(updated, 'high', false, beforeMetadata, 370_000);
	expect(changed).toMatchObject({ accountId: 'catalog-fixture-account', plan: 'plus', result: { type: 'models' } });
	if (changed.result.type !== 'models') throw new Error('Expected successful subscription catalog');
	const model = changed.result.models.find(entry => entry.display_name === updated);
	expect(model).toMatchObject({
		model: { provider: 'openai', model: 'gpt-6.1-sol' },
		default_reasoning_effort: 'high',
		supported_reasoning_efforts: [{ effort: 'low' }, { effort: 'high' }],
	});
	for (const [page, chat] of [
		[source, sourceChat],
		[collab, collabChat],
	] as const) {
		await expect(picker(page)).toBeVisible();
		await expect(picker(page).getByRole('menuitemradio')).toHaveCount(1);
		await expect(picker(page).getByRole('menuitemradio')).toContainText(updated);
		await expect(picker(page).getByRole('switch', { name: 'Auto', exact: true })).not.toBeChecked();
		await expect(chat.locator('.ash-chat-input-model-action')).toHaveText(updated);
		await expect(chat.locator('.ash-chat-input-configuration-action')).toHaveText('High');
	}
	for (const [index, page] of [source, collab].entries()) await expect.poll(() => reads(page)).toBeGreaterThan(beforeMetadataReads[index]!);
	await expectCodeAuto();
	expect(accountUpdates).toBe(accountCount);
	expect(await client.request(APP_SERVER_METHODS['account/read'], {})).toEqual(account);
	const after = await client.request(APP_SERVER_METHODS['config/read'], {});
	expect({ model: after.model, gui: after.gui }).toEqual({
		model: { provider: 'openai', model: 'gpt-6.1-sol' },
		gui: config.gui,
	});
	const authoritative = await client.request(APP_SERVER_METHODS['model/list'], {});
	if (!model) throw new Error('Expected the updated subscription model');
	// Provider discovery adds its source flag; global list exposes the shared
	// model metadata without that per-discovery marker (local.rs catalog owner).
	const { discovered, ...metadata } = model;
	expect(discovered).toBe(true);
	expect(authoritative.models.find(entry => entry.model.provider === 'openai' && entry.model.model === 'gpt-6.1-sol')).toEqual(metadata);
	await attachJson(testInfo, 'subscription-models-before-failure', {
		updates,
		account,
		config: { model: config.model, gui: config.gui },
		authoritative,
	});
	for (const [name, page] of [
		['code', source],
		['collab', collab],
	] as const) {
		const path = testInfo.outputPath(`subscription-${name}-updated.png`);
		await page.screenshot({ path });
		await testInfo.attach(`subscription-${name}-updated`, { path, contentType: 'image/png' });
	}
	const beforeFailureReads = await Promise.all([reads(source), reads(collab)]);
	const beforeFailure = updates.length;
	await writeCache(updated, 'high', true);
	console.log('Waiting for unchanged-account invalidResponse at the next real five-minute observer tick.');
	const failed = await waitFor(updated, 'high', true, beforeFailure, 370_000);
	expect(failed).toMatchObject({
		accountId: changed.accountId,
		organization: changed.organization,
		plan: changed.plan,
		result: { type: 'failed', failure: { code: 'invalidResponse' } },
	});
	for (const [index, page] of [source, collab].entries()) await expect.poll(() => reads(page)).toBeGreaterThan(beforeFailureReads[index]!);
	await expectCodeAuto();
	for (const [page, chat] of [
		[source, sourceChat],
		[collab, collabChat],
	] as const) {
		await expect(picker(page)).toBeVisible();
		await expect(picker(page).getByRole('menuitemradio')).toContainText(updated);
		await expect(picker(page).getByRole('switch', { name: 'Auto', exact: true })).not.toBeChecked();
		await expect(chat.locator('.ash-chat-input-model-action')).toHaveText(updated);
		await expect(chat.locator('.ash-chat-input-configuration-action')).toHaveText('High');
		await page.keyboard.press('Escape');
		await chat.locator('.ash-chat-input-configuration-action').press('ArrowDown');
		const options = page.getByRole('menu', { name: 'Model options', exact: true });
		await expect(options.getByRole('menuitemradio', { name: 'High', exact: true })).toBeChecked();
		await expect(options.getByRole('menuitemradio', { name: 'Low', exact: true })).not.toBeChecked();
		await expect(options.getByRole('menuitemradio', { name: 'Medium', exact: true })).toHaveCount(0);
		await page.keyboard.press('Escape');
	}
	expect(accountUpdates).toBe(accountCount);
	const final = await client.request(APP_SERVER_METHODS['config/read'], {});
	expect({ model: final.model, gui: final.gui }).toEqual({ model: after.model, gui: config.gui });
	expect((await client.request(APP_SERVER_METHODS['model/list'], {})).models.find(entry => entry.model.provider === 'openai' && entry.model.model === 'gpt-6.1-sol')).toEqual(metadata);
	await attachJson(testInfo, 'subscription-model-notifications', {
		updates,
		account,
		accountUpdates: accountCount,
		cacheIdentity: identity,
		cliVersion,
		cacheVersion,
		beforeMetadataReads,
		beforeFailureReads,
		finalReads: await Promise.all([reads(source), reads(collab)]),
	});
}

async function attachJson(testInfo: TestInfo, name: string, value: unknown): Promise<void> {
	const path = testInfo.outputPath(`${name}.json`);
	await writeFile(path, JSON.stringify(value, null, 2) + '\n');
	await testInfo.attach(name, { path, contentType: 'application/json' });
}

interface DefaultsFixtureRequest {
	readonly model: string;
	readonly reasoning?: { readonly effort?: string; };
	readonly input: readonly unknown[];
	readonly tools?: readonly { readonly name?: string; }[];
}

function persistentDeadlines(request: DefaultsFixtureRequest): string[] {
	return Array.from(JSON.stringify(request).matchAll(/The task deadline is (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC)\./g), match => match[1]);
}

function waitFixtureOutput(request: DefaultsFixtureRequest) {
	const input = JSON.stringify(request.input);
	const call = (name: string, args: unknown) => ({
		type: 'function_call', id: `item-${name}`, call_id: `call-${name}`, name, arguments: JSON.stringify(args),
	});
	if (request.reasoning?.effort !== 'high' && !input.includes('call-curr_time')) return [call('curr_time', {})];
	if (request.reasoning?.effort !== 'high' && !input.includes('call-update_up_next')) return [
		call('send_message_to_user_async', { message: 'The report is ready. The remaining checks need more quota.' }),
		call('update_up_next', { status: 'Check the quota again.', result_ready: true, history_summary: 'Report ready. Waiting for quota recovery.' }),
	];
	if (!input.includes('call-sleep')) return [call('sleep', { duration_ms: 120_000 })];
	return [{ type: 'message', id: 'awake', role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text: 'Quota checked.' }] }];
}

const defaultsTest = test.extend<{
	defaultsEndpoint: { readonly url: string; readonly requests: DefaultsFixtureRequest[]; };
}>({
	defaultsEndpoint: async ({ }, use) => {
		const requests: DefaultsFixtureRequest[] = [];
		const server = createServer(async (request, response) => {
			if (request.method === 'GET') {
				response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'gpt-6.1-sol' }, { id: 'gpt-6-astra' }, { id: 'gpt-6.3-astra' }] }));
				return;
			}
			try {
				const chunks: Buffer[] = [];
				for await (const chunk of request) chunks.push(Buffer.from(chunk));
				const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as DefaultsFixtureRequest;
				if (typeof body.model !== 'string' || !Array.isArray(body.input)) throw new Error('Expected a Responses model request');
				requests.push(body);
				const consult = body.model === 'gpt-6.1-sol' && JSON.stringify(body.input).includes('defaults-fixture-consult') && !JSON.stringify(body.input).includes('defaults-advice-call');
				if (consult && !body.tools?.some(tool => tool.name === 'advisor')) throw new Error('The real Turn did not expose its configured Advisor');
				const output = body.model === 'gpt-6.3-astra' ? waitFixtureOutput(body) : consult
					? [
						{
							type: 'function_call',
							id: 'defaults-advice-item',
							call_id: 'defaults-advice-call',
							name: 'advisor',
							arguments: JSON.stringify({ question: 'Confirm the persisted Advisor preference.' }),
						},
					]
					: [
						{
							type: 'message',
							id: `defaults-answer-${requests.length}`,
							role: 'assistant',
							phase: 'final_answer',
							content: [
								{
									type: 'output_text',
									text: body.model === 'gpt-6-astra' ? 'Persisted Advisor consulted.' : 'Saved defaults accepted.',
								},
							],
						},
					];
				response
					.writeHead(200, { 'content-type': 'text/event-stream' })
					.end(
						`event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: { id: `defaults-response-${requests.length}`, status: 'completed', output, usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } })}\n\n`,
					);
			} catch (error) {
				response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: String(error), type: 'invalid_request_error' } }));
			}
		});
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
		const address = server.address();
		if (!address || typeof address === 'string') throw new Error('Expected the isolated model endpoint');
		try {
			await use({ url: `http://127.0.0.1:${address.port}/v1`, requests });
		} finally {
			server.closeAllConnections();
			await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
		}
	},
	backendConfiguration: async ({ defaultsEndpoint }, use) => {
		// The product's OpenAI metadata/effort validation remains authoritative. Only HTTP responses are scripted.
		await use(`schemaVersion = 10\n[connections.openai]\nconnection = "openai"\nprovider = "openai"\nbaseUrl = ${JSON.stringify(defaultsEndpoint.url)}\n`);
	},
});

// Seed Code projects before window startup so its first catalog read includes the fixture.
async function createEffortFixtureProject(client: AppServerProtocolClient, directory: string): Promise<string> {
	const { project } = await client.request(APP_SERVER_METHODS['project/create'], {
		commandId: randomUUID(), projectId: randomUUID(), scope: 'code', name: 'Effort fixture project', description: '',
		materials: [{ kind: 'folder', name: 'Workspace', path: pathToFileURL(directory).href }],
	});
	return project.name;
}

async function chooseEffortFixtureProject(page: Page, composer: ReturnType<Page['locator']>, name: string): Promise<void> {
	const projectPicker = composer.locator('.ash-sessions-workspace-picker');
	await projectPicker.click();
	await page.getByRole('menu').getByText(name, { exact: true }).click();
	await expect(projectPicker).toHaveText(name);
}

// A new process must be able to read the simulated provider key from the isolated profile.
const restartTest = defaultsTest.extend({ useInMemorySecretStorage: false });

for (const { restart, effort } of [
	{ restart: true, effort: 'persistent' },
	{ restart: true, effort: 'high' },
	{ restart: false, effort: 'persistent' },
] as const) restartTest(restart
	? `${effort === 'persistent' ? 'Persistent' : 'High'} effort continues once after a managed restart without resubmitting the message`
	: 'Persistent effort stays interrupted after an explicit stop and cold start', { tag: '@electron-app-server' }, async ({ application, webAppServer, workbench, testWorkspace, defaultsEndpoint }) => {
		restartTest.setTimeout(120_000);
		if (!('windows' in application)) throw new Error('Expected Electron');
		const connect = () => connectProfile(application, webAppServer, testWorkspace.directory, workbench.page, { directoryGrantsHost: true });
		const connection = await connect();
		const { client } = connection;
		const model = { provider: 'openai', model: 'gpt-6.3-astra' };
		const text = 'Prepare a report and watch for quota recovery after restart.';
		const beforeRestart = effort === 'persistent' ? 3 : 1;
		let identity: { sessionId: string; threadId: string; };
		try {
			await client.request(APP_SERVER_METHODS['provider/apiKey/set'], { connection: 'openai', apiKey: 'isolated-effort-fixture-key' });
			const config = await client.request(APP_SERVER_METHODS['config/read'], {});
			await client.request(APP_SERVER_METHODS['config/update'], { commandId: 'restart-profile', expectedRevision: config.revision, model });
			const { session } = await client.request(APP_SERVER_METHODS['session/create'], {
				commandId: 'restart-session', access: 'workspace', title: 'Managed restart', agent: { type: 'default' },
				executionTarget: { type: 'local', root: testWorkspace.directory },
			});
			identity = { sessionId: session.sessionId, threadId: session.threads[0].threadId };
			await client.request(APP_SERVER_METHODS['queue/enqueue'], {
				...identity, commandId: 'before-restart', approvalMode: 'manual', model,
				reasoningEffort: effort, input: [{ type: 'text', text }],
			});
			await expect.poll(async () => (await client.request(APP_SERVER_METHODS['session/thread/read'], identity)).thread.turns[0]?.startedToolCallIds, { timeout: 25_000 }).toContain('call-sleep');
			const { launcher } = connection;
			if (!launcher) throw new Error('Expected a managed daemon launcher');
			if (restart) {
				await launcher.restart();
			} else {
				await promisify(execFile)(launcher.executable, ['stop'], { env: launcher.environment, timeout: 45_000, windowsHide: true });
			}
		} finally {
			await connection.close();
		}
		if (!restart) {
			// The first connection after an explicit stop cold-starts the daemon.
			const fresh = await connect();
			try {
				const { thread } = await fresh.client.request(APP_SERVER_METHODS['session/thread/read'], identity);
				expect(thread.turns.map(turn => turn.status)).toEqual(['interrupted']);
				expect(defaultsEndpoint.requests).toHaveLength(beforeRestart);
			} finally {
				await fresh.close();
			}
			return;
		}
		// No fixture client or user submission should be necessary to trigger the next request.
		await expect.poll(() => defaultsEndpoint.requests.length, { timeout: 30_000 }).toBe(beforeRestart + 1);
		const resumed = defaultsEndpoint.requests[beforeRestart];
		if (effort === 'persistent') {
			expect(resumed.reasoning).toEqual({ experimental: { persistent: { deadline: '24h' } } });
			expect(persistentDeadlines(resumed)).toHaveLength(1);
		} else {
			expect(resumed.reasoning).toMatchObject({ effort });
			expect(persistentDeadlines(resumed)).toHaveLength(0);
			expect(resumed.tools?.map(tool => tool.name)).not.toContain('update_up_next');
			expect(resumed.tools).not.toContainEqual({ type: 'clock' });
		}
		expect(JSON.stringify(resumed)).toContain('The managed server restarted');
		expect(JSON.stringify(resumed)).toContain('was due at Unix time');
		const restored = await connect();
		try {
			const read = async () => (await restored.client.request(APP_SERVER_METHODS['session/thread/read'], identity)).thread.turns;
			await expect.poll(async () => (await read()).map(turn => turn.status)).toEqual(['interrupted', 'completed']);
			const turns = await read();
			expect(turns.map(turn => turn.reasoningEffort)).toEqual([effort, effort]);
			expect(turns[1].directory).toEqual(turns[0].directory);
			expect(turns.flatMap(turn => turn.items.filter(item => item.type === 'userMessage'))).toMatchObject([{ text }]);
			expect(defaultsEndpoint.requests).toHaveLength(beforeRestart + 1);
		} finally {
			await restored.close();
		}
	});

for (const locale of ['en', 'zh-CN']) defaultsTest.describe(`Persistent effort in ${locale}`, () => {
	defaultsTest.use({ electronUserSettings: { 'workbench.locale': locale, 'chat.requestQueuing.defaultAction': 'queue', 'chat.notifyWindowOnResponseReceived': 'always' } });

	defaultsTest('Sleeps and wakes from the composer in the same Turn', { tag: '@electron-app-server' }, async ({ application, target, webAppServer, workbench, testWorkspace, defaultsEndpoint }, testInfo) => {
		const label = (key: string, english: string) => locale === 'en' ? english : languagePackCatalog.bundles.ash[key];
		if (!('windows' in application)) throw new Error('Expected Electron');
		const connection = await connectProfile(application, webAppServer, testWorkspace.directory, workbench.page, { directoryGrantsHost: true });
		const { client } = connection;
		// Exercise the renderer, catalog and native IPC while keeping banners off the desktop.
		const notifications = await application.evaluateHandle(({ Notification }) => {
			const { show } = Notification.prototype;
			const supported = Notification.isSupported;
			const bodies: string[] = [];
			Notification.isSupported = () => true;
			Notification.prototype.show = function () { bodies.push(this.body); };
			return {
				bodies,
				restore() {
					Notification.prototype.show = show;
					Notification.isSupported = supported;
				},
			};
		});
		try {
			const model = { provider: 'openai', model: 'gpt-6.3-astra' };
			await client.request(APP_SERVER_METHODS['provider/apiKey/set'], { connection: 'openai', apiKey: 'isolated-effort-fixture-key' });
			const config = await client.request(APP_SERVER_METHODS['config/read'], {});
			await client.request(APP_SERVER_METHODS['config/update'], { commandId: 'persistent-profile', expectedRevision: config.revision, model });
			const page = await workbench.openAgentsWindow(target.kind, 'code');
			const chat = page.locator('.ash-sessions-chat-slot.active:visible .ash-chat');
			const { session } = await client.request(APP_SERVER_METHODS['session/create'], {
				commandId: 'persistent-session', access: 'workspace', title: 'Persistent quota test', agent: { type: 'default' },
				executionTarget: { type: 'local', root: testWorkspace.directory },
			});
			const { sessionId, threads: [{ threadId }] } = session;
			await page.locator('.ash-sessions-list-item').filter({ hasText: session.title }).click();
			await expect(chat).toHaveAttribute('data-thread-id', threadId);
			await chat.locator('.ash-chat-input-model-action').press('ArrowDown');
			const picker = page.getByRole('dialog', { name: label('chat.modelPicker.aria', 'Choose a chat model'), exact: true });
			await expandChatModelList(picker);
			await picker.getByRole('searchbox').fill(model.model);
			await picker.getByRole('menuitemradio', { name: 'GPT-6.3-Astra', exact: true }).click();
			await picker.locator('.ash-chat-slider-persistent').click();
			await expect(picker.getByRole('slider', { name: label('chat.modelPicker.thinkingEffort', 'Effort') })).toHaveAttribute('aria-valuetext', label('chat.modelPicker.effortPersistent', 'Persistent'));
			await page.keyboard.press('Escape');
			const input = chat.locator('.stanza-editor-input');
			await input.focus();
			await page.keyboard.insertText('Prepare a report and watch for quota recovery.');
			await input.press('Enter');
			const read = async () => (await client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId, threadId })).thread;
			const pill = chat.locator('.ash-chat-persistent-pill');
			await expect.poll(async () => (await read()).turns[0]?.startedToolCallIds, { timeout: 25_000 }).toContain('call-sleep');
			const catalogThread = async () => (await client.request(APP_SERVER_METHODS['session/catalog/read'], { sessionId })).session?.threads.find(thread => thread.threadId === threadId);
			const { turnId } = (await read()).turns[0];
			await expect.poll(async () => (await catalogThread())?.manager).toMatchObject({
				status: 'working', readyResult: { turnId, summary: 'Report ready. Waiting for quota recovery.' },
			});
			const readyBanners = () => notifications.evaluate(({ bodies }) => bodies.filter(body => body === 'Report ready. Waiting for quota recovery.'));
			await expect.poll(readyBanners).toHaveLength(1);
			await expect(pill).toContainText(label('chat.persistent.sleeping', 'Sleeping'));
			await expect(chat).toContainText('The report is ready.');
			await expect(chat.locator('.ash-chat-up-next')).toHaveText('Check the quota again.');
			await expect(chat.locator('.ash-chat-up-next')).toHaveAttribute('title', 'Report ready. Waiting for quota recovery.');
			await expect(pill.getByRole('timer')).toHaveText(locale === 'en' ? /\(1m \d+s remaining\)/ : /1\D+\d+/);
			await expect(chat).toContainText(label('chat.persistent.wake', 'Send a message to wake Ash'));
			const remaining = await pill.getByRole('timer').innerText();
			const path = testInfo.outputPath(`persistent-wait-${locale}.png`);
			const bounds = (await chat.boundingBox())!;
			const height = Math.min(220, bounds.height);
			await page.screenshot({ path, clip: { ...bounds, y: bounds.y + bounds.height - height, height } });
			await testInfo.attach('persistent-wait', { path, contentType: 'image/png' });
			await expect(pill.getByRole('timer')).not.toHaveText(remaining);
			// Desktop may request a title using another model.
			const primary = () => defaultsEndpoint.requests.filter(request => request.model === model.model);
			expect(primary()).toHaveLength(3);
			expect(primary()[0].tools?.map(tool => tool.name)).toEqual(expect.arrayContaining(['curr_time', 'sleep', 'update_up_next', 'send_message_to_user_async']));
			// Responses may wrap a text result in content parts for prompt caching.
			const clock = primary()[1].input.find(item => item && typeof item === 'object' && 'type' in item
				&& item.type === 'function_call_output' && 'call_id' in item && item.call_id === 'call-curr_time');
			expect(JSON.stringify(clock)).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC/);
			const initial = persistentDeadlines(primary()[0]);
			expect(initial).toHaveLength(1);
			const start = (await catalogThread())?.activeTurnStartedAtUnixMs;
			expect(start).toBeDefined();
			expect(Date.parse(initial[0])).toBe(Math.floor(start! / 1000) * 1000 + 86_400_000);
			for (const request of primary()) {
				expect(persistentDeadlines(request)).toEqual(initial);
				expect(request.reasoning).toEqual({ experimental: { persistent: { deadline: '24h' } } });
				expect(request.tools).toContainEqual({ type: 'clock' });
			}
			await input.focus();
			await page.keyboard.insertText('Check now.');
			await input.press('Enter');
			await expect(chat).toContainText('Quota checked.');
			await expect(pill).toHaveCount(0);
			expect((await read()).turns).toMatchObject([{ status: 'completed', reasoningEffort: 'persistent' }]);
			expect(primary()).toHaveLength(4);
			expect(persistentDeadlines(primary()[3])).toEqual(initial);
			await expect.poll(async () => (await catalogThread())?.manager?.readyResult).toBeFalsy();
			expect(JSON.stringify(primary()[3].input)).toContain('Check now.');
			expect(await readyBanners()).toHaveLength(1);
		} finally {
			await connection.close();
			await notifications.evaluate(recorder => recorder.restore());
			await notifications.dispose();
		}
	});
});

defaultsTest('Effective effort reaches direct and queued model requests', { tag: '@electron-app-server' }, async ({ application, target, webAppServer, workbench, testWorkspace, defaultsEndpoint }) => {
	const connection = await connectProfile(application, webAppServer, testWorkspace.directory, workbench.page, { directoryGrantsHost: true });
	const { client } = connection;
	try {
		const model = { provider: 'openai', model: 'gpt-6.1-sol' };
		await client.request(APP_SERVER_METHODS['provider/apiKey/set'], { connection: 'openai', apiKey: 'isolated-effort-fixture-key' });
		const config = await client.request(APP_SERVER_METHODS['config/read'], {});
		await client.request(APP_SERVER_METHODS['config/update'], {
			commandId: 'effort-profile', expectedRevision: config.revision, model, modelReasoningEffort: 'high',
		});
		const catalog = await client.request(APP_SERVER_METHODS['model/list'], { picker: 'auto' });
		expect(catalog.models.find(entry => entry.model.provider === model.provider && entry.model.model === model.model)).toMatchObject({
			display_name: 'GPT-6.1-Sol', default_reasoning_effort: 'medium', effective_reasoning_effort: 'high',
		});
		const projectName = await createEffortFixtureProject(client, testWorkspace.directory);
		const page = await workbench.openAgentsWindow(target.kind, 'code');
		const composer = page.locator('.ash-sessions-chat-slot.active:visible .ash-chat');
		await chooseEffortFixtureProject(page, composer, projectName);
		const modelButton = composer.locator('.ash-chat-input-model-action');
		await modelButton.press('ArrowDown');
		const picker = page.getByRole('dialog', { name: 'Choose a chat model', exact: true });
		await expandChatModelList(picker);
		await picker.getByRole('searchbox').fill(model.model);
		await picker.getByRole('menuitemradio', { name: 'GPT-6.1-Sol', exact: true }).click();
		await expect(picker.getByRole('slider', { name: 'Effort', exact: true })).toHaveAttribute('aria-valuetext', 'High');
		await page.keyboard.press('Escape');
		await expect(modelButton).toHaveAccessibleName('GPT-6.1-Sol High');

		const input = composer.locator('.stanza-editor-input');
		await input.focus();
		await page.keyboard.insertText('Verify the inherited model effort.');
		await input.press('Enter');
		await expect(composer).toHaveAttribute('data-thread-id', /.+/);
		const threadId = (await composer.getAttribute('data-thread-id'))!;
		const sessionId = (await composer.getAttribute('data-session-id'))!;
		const completed = async () => (await client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId, threadId })).thread.turns.filter(turn => turn.status === 'completed').length;
		const requests = () => defaultsEndpoint.requests.filter(request => request.model === model.model);
		await expect.poll(completed).toBe(1);
		expect(requests()[0]).toMatchObject({ reasoning: { effort: 'high' } });

		await client.request(APP_SERVER_METHODS['queue/enqueue'], {
			commandId: 'stale-queued-effort', sessionId, threadId, approvalMode: 'manual',
			model, reasoningEffort: 'none', input: [{ type: 'text', text: 'Verify fallback from an unsupported queued effort.' }],
		});
		await expect.poll(completed).toBe(2);
		expect(requests()[1]).toMatchObject({ reasoning: { effort: 'high' } });
	} finally {
		await connection.close();
	}
});

for (const locale of ['en', 'zh-CN']) {
	defaultsTest(
		`Saved model, effort, Advisor and permission defaults reach a real Turn after reopen in ${locale}`,
		{ tag: ['@browser-app-server', '@electron-app-server'] },
		async ({ application, target, webAppServer, workbench, restartWorkbench, testWorkspace, defaultsEndpoint }, testInfo) => {
			test.setTimeout(240_000);
			if (locale === 'zh-CN') {
				await workbench.page.keyboard.press('ControlOrMeta+,');
				const editor = workbench.page.locator('.ash-settings-editor');
				await editor.locator('[data-settings-category-id="display-language"]').click();
				const language = editor.locator('[data-settings-item-id="workbench.locale"]').getByRole('combobox');
				await language.click();
				await workbench.page.keyboard.press('End');
				await workbench.page.keyboard.press('Enter');
				await expect(language).toHaveText('简体中文');
				({ application, workbench } = await restartWorkbench());
			}
			const copy =
				locale === 'zh-CN'
					? {
						code: '代码',
						picker: '选择聊天模型',
						auto: '自动',
						medium: '中',
						high: '高',
						environment: '环境',
						approval: '默认审批模式',
						files: '命令文件访问',
						readOnly: '只读',
						save: '保存执行默认值',
						refresh: '刷新',
						stale: '后端设置已变化',
						agents: '智能体',
						advisor: '顾问模型',
						disableAdvisor: '禁用',
					}
					: {
						code: 'Code',
						picker: 'Choose a chat model',
						auto: 'Auto',
						medium: 'Medium',
						high: 'High',
						environment: 'Environment',
						approval: 'Default approval mode',
						files: 'Command file access',
						readOnly: 'Read only',
						save: 'Save execution defaults',
						refresh: 'Refresh',
						stale: 'Backend settings changed',
						agents: 'Agents',
						advisor: 'Advisor model',
						disableAdvisor: 'Disable',
					};
			const connection = await connectProfile(application, webAppServer, testWorkspace.directory, workbench.page, { directoryGrantsHost: true });
			const { client } = connection;
			try {
				await client.request(APP_SERVER_METHODS['provider/apiKey/set'], {
					connection: 'openai',
					apiKey: 'isolated-defaults-fixture-key',
				});
				if (webAppServer) {
					const grants = await client.request(APP_SERVER_METHODS['config/directoryGrants/list'], {});
					await client.request(APP_SERVER_METHODS['config/directoryGrants/set'], {
						commandId: `defaults-directory-${locale}`,
						expectedRevision: grants.revision,
						path: testWorkspace.directory,
						permissions: ['readFiles', 'watchFiles', 'browseFiles', 'searchFiles', 'inspectRepository'],
					});
				}
				const catalog = await client.request(APP_SERVER_METHODS['model/list'], {});
				const primary = catalog.models.find(entry => entry.model.provider === 'openai' && entry.model.model === 'gpt-6.1-sol');
				const advisor = catalog.models.find(entry => entry.model.provider === 'openai' && entry.model.model === 'gpt-6-astra');
				if (!primary || !advisor) throw new Error('Expected the real product model metadata');
				expect(primary.supported_reasoning_efforts.some(option => option.effort === 'high')).toBe(true);
				let page = await workbench.openAgentsWindow(target.kind, 'code');
				const composer = (): ReturnType<Page['locator']> => page.locator('.ash-sessions-chat-slot.active:visible .ash-chat');
				const modelButton = () => composer().locator('.ash-chat-input-model-action');
				await modelButton().press('ArrowDown');
				const picker = page.getByRole('dialog', { name: copy.picker, exact: true });
				await expandChatModelList(picker);
				const auto = picker.getByRole('switch', { name: copy.auto, exact: true });
				if (await auto.isChecked()) {
					await auto.press('Space');
					await expect(auto).not.toBeChecked();
				}
				await picker.getByRole('searchbox').fill(primary.model.model);
				await picker.getByRole('searchbox').press('Enter');
				await expect(picker.getByRole('slider')).toBeVisible();
				await page.keyboard.press('Escape');
				await expect(modelButton()).toHaveAccessibleName(`${primary.display_name} ${copy.medium}`);
				const defaults = await client.request(APP_SERVER_METHODS['config/read'], {});
				await client.request(APP_SERVER_METHODS['config/update'], {
					commandId: `defaults-model-effort-${locale}`, expectedRevision: defaults.revision, model: primary.model, modelReasoningEffort: 'high',
				});
				await expect(modelButton()).toHaveAccessibleName(`${primary.display_name} ${copy.high}`);
				await new QuickAccess(page).runCommand('workbench.action.openSettings');
				const settings = () => page.locator('.ash-sessions-settings');
				await sessionsSettingsNavigation(settings()).getByRole('button', { name: copy.environment, exact: true }).click();
				let approval = settings().getByRole('combobox', { name: copy.approval, exact: true });
				await approval.click();
				await page.getByRole('option', { name: copy.auto, exact: true }).click();
				// Another real connection changes a revision while the UI has a draft; the editor must block a stale save.
				const before = await client.request(APP_SERVER_METHODS['config/read'], {});
				await client.request(APP_SERVER_METHODS['config/update'], {
					commandId: `defaults-conflict-${locale}`,
					expectedRevision: before.revision,
					execution: { ...before.execution, commandNetworkAccess: 'allowed' },
				});
				await expect(settings()).toContainText(copy.stale);
				await expect(settings().getByRole('button', { name: copy.save, exact: true })).toBeDisabled();
				await settings().getByRole('button', { name: copy.refresh, exact: true }).click();
				approval = settings().getByRole('combobox', { name: copy.approval, exact: true });
				await approval.click();
				await page.getByRole('option', { name: copy.auto, exact: true }).click();
				await settings().getByRole('combobox', { name: copy.files, exact: true }).click();
				await page.getByRole('option', { name: copy.readOnly, exact: true }).click();
				await settings().getByRole('button', { name: copy.save, exact: true }).click();
				await expect(settings().getByRole('button', { name: copy.save, exact: true })).toBeDisabled();
				await expect
					.poll(async () => (await client.request(APP_SERVER_METHODS['config/read'], {})).execution)
					.toEqual({ approvalMode: 'auto', commandFileAccess: 'readOnly', commandNetworkAccess: 'allowed' });
				await sessionsSettingsNavigation(settings()).getByRole('button', { name: copy.agents, exact: true }).click();
				const advisorPicker = () => settings().getByRole('combobox', { name: copy.advisor, exact: true });
				await advisorPicker().click();
				await page.getByRole('option').filter({ hasText: advisor.display_name }).first().click();
				await expect.poll(async () => (await client.request(APP_SERVER_METHODS['config/read'], {})).advisor).toMatchObject({ model: advisor.model, enabled: true });
				await page.keyboard.press('Escape');
				const projectName = await createEffortFixtureProject(client, testWorkspace.directory);
				page = await workbench.reopenAgentsWindow(application, page);
				await expect(modelButton()).toHaveAccessibleName(`${primary.display_name} ${copy.high}`);
				await chooseEffortFixtureProject(page, composer(), projectName);
				const input = composer().locator('.stanza-editor-input');
				await input.focus();
				await page.keyboard.insertText(`/plan defaults-fixture-consult-${locale}: Check the saved defaults.`);
				// Code submits from the editor; its composer has no send button.
				await input.press('Enter');
				await expect(composer()).toHaveAttribute('data-thread-id', /.+/);
				const threadId = (await composer().getAttribute('data-thread-id'))!;
				const sessionId = (await composer().getAttribute('data-session-id'))!;
				await expect.poll(async () => (await client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId, threadId })).thread.turns.at(-1)?.status).toBe('completed');
				const thread = await client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId, threadId });
				const turn = thread.thread.turns.at(-1)!;
				expect({
					model: turn.model,
					effort: turn.reasoningEffort ?? null,
					approval: turn.approvalMode,
					mode: turn.instructions?.taskCommand,
					advisor: turn.advisor?.model,
				}).toEqual({
					model: primary.model,
					effort: null,
					approval: 'auto',
					mode: 'plan',
					advisor: advisor.model,
				});
				const primaryRequests = defaultsEndpoint.requests.filter(request => request.model === primary.model.model);
				expect(primaryRequests.length).toBeGreaterThanOrEqual(2);
				expect(primaryRequests.every(request => request.reasoning?.effort === 'high')).toBe(true);
				expect(defaultsEndpoint.requests.some(request => request.model === advisor.model.model)).toBe(true);
				await new QuickAccess(page).runCommand('workbench.action.openSettings');
				await sessionsSettingsNavigation(settings()).getByRole('button', { name: copy.agents, exact: true }).click();
				await expect(advisorPicker()).toContainText(advisor.display_name);
				await advisorPicker().click();
				await page.getByRole('option', { name: copy.disableAdvisor, exact: true }).click();
				await expect.poll(async () => (await client.request(APP_SERVER_METHODS['config/read'], {})).advisor?.enabled).toBe(false);
				expect((await client.request(APP_SERVER_METHODS['config/read'], {})).advisor?.model).toEqual(advisor.model);
				await page.keyboard.press('Escape');
				await attachJson(testInfo, `defaults-${locale}`, {
					source: 'Real frontend/App Server/Core/SQLite; scripted isolated HTTP model responses',
					locale,
					config: await client.request(APP_SERVER_METHODS['config/read'], {}),
					thread: thread.thread,
					requests: defaultsEndpoint.requests,
				});
				await page.screenshot({ path: testInfo.outputPath(`model-defaults-${locale}.png`) });
			} finally {
				await connection.close();
			}
		},
	);
}
