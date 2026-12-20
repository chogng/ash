import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';

suite('chatDebug browser component', () => {
	const browserTests = useBrowserTests();
	test('Agent Window trace views share the standalone search field', async () => {
		const { page } = browserTests;
		await page.goto('/chatDebug.html?sessions');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.chatDebugIntegration.setTheme('ash-light'));
		const viewer = page.locator('.ash-chat-debug');
		const check = async (name: string, file: string) => {
			const input = viewer.getByRole('textbox', { name });
			await expect(input).toBeVisible();
			await expect(input.locator('..')).toHaveClass(/ash-input-box-search/);
			await expect(input.locator('..')).toHaveCSS('height', '28px');
			await viewer.screenshot({ path: browserTests.info.outputPath(file) });
		};
		await check('Search Debug Sessions', 'trace-home.png');
		await viewer.getByRole('button', { name: 'Catalog fixture' }).click();
		await expect(viewer.getByRole('status')).toContainText('Live');
		await viewer.getByRole('button', { name: 'Wire Log', exact: true }).click();
		await check('Filter by method, type, or ID', 'trace-wire.png');
		await viewer.locator('input[type=file]').setInputFiles({ name: 'graph.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(capture)) });
		await viewer.getByRole('button', { name: 'Flow Chart', exact: true }).click();
		await check('Filter Flow Chart', 'trace-flow.png');
		await viewer.locator('[data-graph-node=turn]').press('Enter');
		await check('Filter execution events', 'trace-events.png');
	});


	test('only live model details and cache comparison offer recording settings when recording is off', async () => {
		const { page } = browserTests;
		await page.goto('/chatDebug.html?sessions');
		const viewer = page.locator('.ash-chat-debug');
		const enable = viewer.getByRole('button', { name: 'Enable in Settings' });
		await viewer.getByRole('button', { name: 'Catalog fixture' }).click();
		await expect(viewer.getByRole('status')).toContainText('Live');
		await viewer.locator('[data-event-id="invocation"]').click();
		await expect(enable).toHaveCount(0);
		for (const tab of ['Input', 'Output']) {
			await viewer.getByRole('tab', { name: tab, exact: true }).click();
			await expect(enable).toBeVisible();
		}
		await viewer.getByRole('button', { name: 'Cache Explorer', exact: true }).click();
		await expect(enable).toBeVisible();
		const offline = { ...capture, diagnostics: { formatVersion: 2, captureId: null, recordingStatus: 'disabled', droppedRecords: 0, pendingRecords: 0, events: [] } };
		await viewer.locator('input[type=file]').setInputFiles({ name: 'offline.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(offline)) });
		await expect(viewer.getByRole('status')).toContainText('Imported');
		await viewer.getByRole('button', { name: 'Cache Explorer', exact: true }).click();
		await expect(viewer.getByText(/Import a trace with saved requests/)).toBeVisible();
		await expect(enable).toHaveCount(0);
	});

	test('Agent Window shows the UUID of a legacy desktop Thread and preserves its saved identity', async () => {
		const { page } = browserTests;
		await page.goto('/chatDebug.html?sessions');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.chatDebugIntegration.setTheme('ash-light'));
		const viewer = page.locator('.ash-chat-debug');
		const uuid = '4365d402-c2a0-46d3-9ead-20bce219f561';
		const threadId = `thread:desktop-session-${uuid}`;
		const recordedAt = Date.parse('2026-12-19T10:22:21.581Z');
		const events = [
			{ eventId: 'e-1', sequence: 1, recordedAt, event: { type: 'threadCreated', threadId, title: 'Desktop session' } },
			{ eventId: 'e-2', sequence: 2, recordedAt: recordedAt + 1, event: { type: 'sessionCatalogVisibilityChanged', threadId, listed: false } },
		];
		const trace = { formatVersion: 3, sessionId: threadId, historyPrefixes: [], threads: [{ threadId, events }] };
		await viewer.locator('input[type=file]').setInputFiles({ name: 'desktop.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(trace)) });
		await viewer.locator('.ash-chat-debug-overview[open] summary').click();
		await viewer.locator('[data-event-id="e-2"]').click();
		await expect(viewer.locator('.ash-chat-debug-inspector-identity')).toHaveText(`event · ${uuid}`);
		const panel = viewer.getByRole('tabpanel');
		await expect(panel.locator('dt:text-is("Thread") + dd')).toHaveText(uuid);
		await viewer.screenshot({ path: browserTests.info.outputPath('trace-desktop-thread.png') });
		const filter = viewer.getByRole('textbox', { name: 'Filter execution events' });
		for (const id of [uuid, threadId]) {
			await filter.fill(`thread:${id}`);
			await expect(viewer.locator('.ash-chat-debug-event')).toHaveCount(2);
		}
		await viewer.getByRole('tab', { name: 'Raw record', exact: true }).click();
		const raw = viewer.getByRole('region', { name: 'Saved execution body' });
		// Wrapped lines in the read-only editor include indentation in the DOM.
		await expect.poll(async () => (await raw.textContent())?.replace(/\s/g, '')).toContain(`"threadId":"${threadId}"`);
	});

	test('Chat Debug opens a discovered session through editor navigation and returns Home with the keyboard', async () => {
		const { page } = browserTests;
		await page.goto('/chatDebug.html');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const viewer = page.locator('.ash-chat-debug');
		const home = viewer.getByRole('region', { name: 'Debug Sessions' });
		await expect(home).toBeVisible();
		await home.getByRole('textbox').fill('missing');
		await expect(home.getByRole('button', { name: 'Catalog fixture' })).toHaveCount(0);
		await home.getByRole('textbox').fill('catalog');
		const session = home.getByRole('button', { name: 'Catalog fixture' });
		await session.focus();
		await session.press('Enter');
		await expect(home).toBeHidden();
		await expect(viewer.getByRole('status')).toContainText('Live');
		await expect(viewer.getByRole('navigation', { name: 'Debug Views' })).toBeVisible();
		await viewer.getByRole('button', { name: 'Home', exact: true }).focus();
		await page.keyboard.press('Enter');
		await expect(home).toBeVisible();
		await expect(home.getByRole('button', { name: 'Catalog fixture' })).toBeVisible();
	});
	const capture = {
		formatVersion: 3, sessionId: 'theme-fixture', historyPrefixes: [],
		threads: [{
			threadId: 'root', events: [
				{ eventId: 'e-1', sequence: 1, recordedAt: 1, event: { type: 'threadCreated', threadId: 'root', title: 'Theme fixture' } },
				{ eventId: 'e-2', sequence: 2, recordedAt: 2, event: { type: 'turnCompleted', threadId: 'root', turnId: 'turn' } },
				{ eventId: 'e-3', sequence: 3, recordedAt: 3, event: { type: 'turnFailed', threadId: 'root', turnId: 'turn', error: { message: 'Fixture failure' } } },
			]
		}],
		graph: {
			nodes: {
				root: { id: 'root', kind: 'thread', label: 'Theme fixture', threadId: 'root', turnId: null, eventKey: 'root:1' },
				turn: { id: 'turn', kind: 'turn', label: 'Completed turn', threadId: 'root', turnId: 'turn', eventKey: 'root:2' },
			}, edges: [{ from: 'root', to: 'turn', kind: 'owns' }], warnings: ['Missing causal witness fixture']
		},
	};

	test('Chat Debug filters saved graph nodes, zooms and opens the corresponding log event', async () => {
		const { page } = browserTests;
		await page.goto('/chatDebug.html');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const viewer = page.locator('.ash-chat-debug');
		await viewer.locator('input[type=file]').setInputFiles({ name: 'graph.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(capture)) });
		await viewer.getByRole('button', { name: 'Flow Chart', exact: true }).click();
		const flow = viewer.getByRole('region', { name: 'Flow Chart', exact: true });
		await expect(flow).toBeVisible();
		await expect(flow.locator('[data-graph-node]')).toHaveCount(2);
		await expect(flow.locator('[data-graph-edge]')).toHaveCount(1);
		await expect(flow).toContainText('Missing causal witness fixture');
		const node = flow.locator('[data-graph-node=turn]');
		const width = (await node.boundingBox())!.width;
		await flow.getByRole('button', { name: 'Zoom In', exact: true }).click();
		await expect.poll(async () => (await node.boundingBox())!.width).toBeGreaterThan(width);
		for (const theme of ['ash-dark', 'ash-light', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await page.evaluate(id => window.chatDebugIntegration.setTheme(id), theme);
			const foreground = await flow.evaluate(element => getComputedStyle(element).color);
			await expect(flow.locator('[data-graph-edge]')).toHaveCSS('stroke', foreground);
			await node.focus();
			await expect(node).toBeFocused();
		}
		const filter = flow.getByRole('textbox', { name: 'Filter Flow Chart' });
		await filter.fill('turnCompleted');
		await expect(flow.locator('[data-graph-node]')).toHaveCount(1);
		await expect(flow.locator('[data-graph-edge]')).toHaveCount(0);
		await node.focus();
		await node.press('Enter');
		await expect(flow).toBeHidden();
		await expect(viewer.getByRole('tree')).toBeFocused();
		await expect(viewer.locator('[role=treeitem][aria-selected=true] [data-event-id="e-2"]')).toBeVisible();
		await expect(viewer.getByRole('textbox', { name: 'Filter execution events' })).toHaveValue('');
	});

	test('Cache Explorer compares the same Thread and boundary and keeps imported evidence offline', async () => {
		const { page } = browserTests;
		await page.goto('/chatDebug.html');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const ref = (id: string, kind = 'coreRequest') => ({ payloadId: id, kind, byteLength: 1, status: 'saved', digest: `sha256:${'0'.repeat(64)}` });
		const records = [
			{ threadId: 'root', event: { type: 'modelAttemptStarted', attemptId: 'first', requestPayload: ref('payload-1') } },
			{ threadId: 'child', event: { type: 'modelAttemptStarted', attemptId: 'other', requestPayload: ref('payload-2') } },
			{ threadId: 'root', event: { type: 'modelAttemptStarted', attemptId: 'second', requestPayload: ref('payload-3') } },
			{ threadId: 'root', event: { type: 'modelRequestPrepared', attemptId: 'second', requestPayload: ref('payload-4', 'materializedRequest') } },
		].map((record, index) => ({ ...record, eventId: `request-${index}`, sequence: index + 1, recordedAt: index, turnId: 'turn' }));
		const artifact = {
			formatVersion: 3, sessionId: 'offline', historyPrefixes: [], threads: [],
			diagnostics: {
				formatVersion: 1, captureId: 'capture', recordingStatus: 'recording', droppedRecords: 0, events: records,
				payloads: { 'payload-1': { instructions: 'stable instructions', input: ['first prompt'] }, 'payload-2': { input: ['other Thread'] }, 'payload-3': { instructions: 'stable instructions', input: ['first prompt', 'new prompt'] }, 'payload-4': { input: ['materialized body'] } },
			},
		};
		const viewer = page.locator('.ash-chat-debug');
		await viewer.locator('input[type=file]').setInputFiles({ name: 'requests.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(artifact)) });
		await viewer.getByRole('button', { name: 'Cache Explorer', exact: true }).click();
		const cache = viewer.getByRole('region', { name: 'Cache Explorer', exact: true });
		await expect(cache.getByRole('region', { name: 'Previous Request', exact: true })).toContainText('first prompt');
		await expect(cache.getByRole('region', { name: 'Selected Request', exact: true })).toContainText('new prompt');
		await expect(cache.locator('.ash-chat-debug-request-pair')).not.toContainText('other Thread');
		for (const theme of ['ash-dark', 'ash-light', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await page.evaluate(id => window.chatDebugIntegration.setTheme(id), theme);
			for (const width of [900, 500]) {
				await page.evaluate(width => window.chatDebugIntegration.layout(width, 650), width);
				const previous = (await cache.getByRole('region', { name: 'Previous Request', exact: true }).boundingBox())!;
				const selected = (await cache.getByRole('region', { name: 'Selected Request', exact: true }).boundingBox())!;
				if (width === 500) { expect(selected.y).toBeGreaterThanOrEqual(previous.y + previous.height); }
				else { expect(selected.x).toBeGreaterThanOrEqual(previous.x + previous.width); }
			}
		}
		await page.evaluate(() => window.chatDebugIntegration.layout(900, 650));
		const beforeDiff = await page.evaluate(() => window.chatDebugIntegration.resources());
		await cache.getByRole('button', { name: 'Compare in Diff Editor', exact: true }).click();
		const diff = cache.locator('.ash-chat-debug-cache-diff');
		await expect(diff).toBeVisible();
		await expect.poll(() => diff.locator('.stanza-diff-line-added').count()).toBeGreaterThan(0);
		const values = await page.evaluate(() => window.chatDebugIntegration.diffValues());
		expect(values?.original).toContain('first prompt'); expect(values?.modified).toContain('new prompt');
		await expect.poll(async () => (await page.evaluate(() => window.chatDebugIntegration.resources())).editors).toBe(beforeDiff.editors + 2);
		await viewer.getByRole('button', { name: 'Logs', exact: true }).click();
		await expect.poll(async () => (await page.evaluate(() => window.chatDebugIntegration.resources())).editors).toBe(beforeDiff.editors);
		await viewer.getByRole('button', { name: 'Cache Explorer', exact: true }).click();
		await cache.getByRole('button', { name: 'Materialized Requests', exact: true }).click();
		await expect(cache).toContainText('No earlier request from this Thread');
		await expect(cache.getByRole('region', { name: 'Selected Request', exact: true })).toContainText('materialized body');
		await cache.getByRole('button', { name: 'Show Request in Logs', exact: true }).click();
		await expect(cache).toBeHidden();
		await expect(viewer.locator('[role=treeitem][aria-selected=true] [data-event-id="request-3"]')).toBeVisible();
		delete (artifact.diagnostics as { payloads?: unknown; }).payloads;
		await viewer.locator('input[type=file]').setInputFiles({ name: 'missing.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(artifact)) });
		await viewer.getByRole('button', { name: 'Cache Explorer', exact: true }).click();
		await expect(cache).toContainText('This capture does not include the selected payload.');
		await expect(cache).not.toContainText('Imported trace fixtures must not read live captures');
	});

	test('Agent Debug Logs uses shared tree, tabs and resizable panes across themes and narrow layouts', async function () {
		const { page } = browserTests;
		const testInfo = browserTests.info;

		const errors: string[] = [];
		page.on('pageerror', error => errors.push(error.message));
		await page.goto('/chatDebug.html');
		await expect.poll(() => page.locator('body').getAttribute('data-ready')).toBe('true');
		const viewer = page.locator('.ash-chat-debug');
		await viewer.locator('input[type=file]').setInputFiles({ name: 'themes.trace.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(capture)) });
		await expect(viewer.getByRole('status')).toContainText('Imported');
		await expect(viewer.getByRole('tab')).toHaveCount(5);
		await expect(viewer.getByRole('tab', { name: 'Overview', exact: true })).toHaveAttribute('aria-selected', 'true');
		await expect(viewer.getByRole('region', { name: 'Saved execution body', exact: true })).toHaveCount(0);
		const tree = viewer.getByRole('tree');
		const failure = viewer.locator('[role=treeitem]:has([data-key="root:3"])');
		for (const id of ['ash-dark', 'ash-light', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await page.evaluate(id => window.chatDebugIntegration.setTheme(id), id);
			await expect(page.locator('#root')).toHaveAttribute('data-color-theme', id);
			await expect.poll(async () => (await viewer.locator('.ash-chat-debug-tree').boundingBox())!.height).toBeGreaterThan(44);
			await failure.click();
			await expect(failure).toHaveCSS('height', '22px');
			await expect(failure).toHaveCSS('line-height', '22px');
			await expect(failure).toHaveAttribute('aria-selected', 'true');
			await expect(viewer.getByRole('tabpanel')).toBeVisible();
			await expect(viewer.getByRole('tabpanel')).toContainText('Fixture failure');
			const colors = await failure.evaluate(row => {
				const span = document.createElement('span'); row.append(span);
				span.style.color = 'var(--ash-error-foreground)'; const error = getComputedStyle(span).color;
				span.style.color = 'var(--ash-list-activeSelectionForeground)'; const selected = getComputedStyle(span).color;
				span.remove();
				return { error, selected };
			});
			await expect(failure.locator('.ash-chat-debug-failure')).toHaveCSS('color', colors.error);
			await tree.focus();
			await tree.press('Home');
			await tree.press('End');
			await expect(failure).toHaveAttribute('aria-selected', 'true');
			await expect(tree).toBeFocused();
			await expect(failure).toHaveCSS('color', colors.selected);
			const overview = viewer.getByRole('tab', { name: 'Overview', exact: true });
			await overview.focus();
			await overview.press('ArrowRight');
			await expect(viewer.getByRole('tab', { name: 'Input', exact: true })).toBeFocused();
			await expect(overview).toHaveAttribute('aria-selected', 'true');
			await page.keyboard.press('Enter');
			await expect(viewer.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', /-input$/);
			await viewer.getByRole('tab', { name: 'Relations', exact: true }).click();
			await expect(viewer.locator('.ash-chat-debug-relation-warning')).toContainText('Missing causal witness');
			await viewer.getByRole('tab', { name: 'Overview', exact: true }).click();
			await viewer.getByRole('textbox', { name: 'Filter execution events' }).fill('no match here');
			await expect(tree.getByRole('treeitem')).toHaveCount(0);
			await expect(viewer.getByRole('tabpanel')).toContainText('Fixture failure');
			await viewer.getByRole('textbox', { name: 'Filter execution events' }).fill('');
			await page.evaluate(() => window.chatDebugIntegration.layout(900, 650));
			const before = await viewer.locator('.ash-chat-debug-navigation').boundingBox();
			const sash = viewer.getByRole('separator');
			await sash.focus();
			await sash.press('ArrowRight');
			await expect.poll(async () => (await viewer.locator('.ash-chat-debug-navigation').boundingBox())!.width).toBeGreaterThan(before!.width);
			await testInfo.attach(`${id}-wide`, { body: await viewer.screenshot(), contentType: 'image/png' });
			await page.evaluate(() => window.chatDebugIntegration.layout(500, 650));
			await expect(viewer.getByRole('separator')).toHaveAttribute('aria-orientation', 'horizontal');
			await expect(viewer.getByRole('tabpanel')).toBeVisible();
			await testInfo.attach(`${id}-narrow`, { body: await viewer.screenshot(), contentType: 'image/png' });
		}
		expect(errors).toEqual([]);
		await page.evaluate(() => window.chatDebugIntegration.dispose());
		await expect(viewer).toHaveCount(0);
		expect(await page.evaluate(() => window.chatDebugIntegration.resources())).toEqual({ models: 0, editors: 0 });
	});

	test('Agent Debug Logs keeps long history virtual and exposes offscreen events to Accessible View', async function () {
		const { page } = browserTests;
		const testInfo = browserTests.info;

		const errors: string[] = [];
		page.on('pageerror', error => errors.push(error.message));
		await page.goto('/chatDebug.html');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const viewer = page.locator('.ash-chat-debug');
		const events = Array.from({ length: 20000 }, (_, i) => ({ eventId: `event-${i}`, sequence: i + 1, recordedAt: i, event: { type: 'itemCompleted', threadId: 'root', turnId: `turn-${Math.floor(i / 200)}`, item: { type: 'agentMessage', text: `message ${i}` } } }));
		const started = Date.now();
		await viewer.locator('input[type=file]').setInputFiles({ name: 'long.trace.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ formatVersion: 3, sessionId: 'long', historyPrefixes: [], threads: [{ threadId: 'root', events }] })) });
		await expect(viewer.getByRole('status')).toContainText('Imported');
		const firstMs = Date.now() - started;
		const mounted = await viewer.locator('.ash-chat-debug-row').count();
		expect(mounted).toBeLessThan(60);
		const search = viewer.getByRole('textbox', { name: 'Filter execution events' });
		const searching = Date.now();
		await search.fill('event-19999');
		await expect(viewer.locator('.ash-chat-debug-event')).toHaveCount(1);
		await viewer.locator('.ash-chat-debug-event').click();
		await expect(viewer.getByRole('tabpanel')).toContainText('event-19999');
		const searchMs = Date.now() - searching;
		await search.fill('');
		const content = await page.evaluate(() => window.chatDebugIntegration.accessibleContent());
		expect(content).toContain('message 0'); expect(content).toContain('message 19999');
		await viewer.getByRole('tab', { name: 'Raw record', exact: true }).click();
		await expect(viewer.getByRole('region', { name: 'Saved execution body', exact: true })).toHaveCount(1);
		await expect(viewer.getByRole('tabpanel')).toBeVisible();
		await viewer.getByRole('tab', { name: 'Overview', exact: true }).click();
		await viewer.getByRole('tab', { name: 'Raw record', exact: true }).click();
		await expect(viewer.getByRole('region', { name: 'Saved execution body', exact: true })).toHaveCount(1);
		const beforeClose = await page.evaluate(() => window.chatDebugIntegration.resources());
		expect(beforeClose).toEqual({ models: 1, editors: 1 });
		expect(errors).toEqual([]);
		await testInfo.attach('long-history-measurements', { body: Buffer.from(JSON.stringify({ events: events.length, firstMs, searchMs, mounted, beforeClose })), contentType: 'application/json' });
		await page.evaluate(() => window.chatDebugIntegration.dispose());
		await expect(viewer).toHaveCount(0);
		expect(await page.evaluate(() => window.chatDebugIntegration.resources())).toEqual({ models: 0, editors: 0 });
	});

	test('Chat Debug shows backend coverage and keeps capture metrics stable across structured filters', async function () {
		const { page } = browserTests;
		const testInfo = browserTests.info;

		await page.goto('/chatDebug.html');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const viewer = page.locator('.ash-chat-debug');
		const ledger = (invocationId: string, usage: unknown, outcome: string) => ({ type: 'modelInvocationRecorded', record: { invocationId, outcome, usage } });
		const first = ledger('first', { inputTokens: 100, outputTokens: 20, cachedInputTokens: 80 }, 'completed');
		const decisions = [
			{ action: 'executeTools', reason: 'toolRequests', stopReason: { type: 'toolUse' }, messagePhases: ['final_answer'], toolCallCount: 1 },
			{ action: 'continue', reason: 'nonterminalMessage', stopReason: { type: 'completed' }, messagePhases: ['partial_answer'], toolCallCount: 0 },
			{ action: 'complete', reason: 'compatibleCompletion', stopReason: { type: 'completed' }, messagePhases: [null], toolCallCount: 0 },
			{ action: 'fail', reason: 'truncatedOutput', stopReason: { type: 'maxOutputTokens' }, messagePhases: ['partial_answer'], toolCallCount: 0 },
			{ action: 'superseded', reason: 'newInput', stopReason: { type: 'completed' }, messagePhases: ['final_answer'], toolCallCount: 0 },
		];
		const events = [
			{ type: 'threadCreated', title: 'Coverage fixture' }, first, first,
			ledger('second', { inputTokens: null, outputTokens: 0, cachedInputTokens: null }, 'failed'),
			{ type: 'itemCompleted', item: { type: 'toolCall', toolCallId: 'call', name: 'shell-command' } },
			{ type: 'itemCompleted', item: { type: 'toolResult', toolCallId: 'call', text: 'private output', isError: true } },
			{ type: 'turnFailed', error: { message: 'Failed Turn' } },
			...decisions.map(decision => ({ type: 'modelResponseEvaluated', sourceThreadSequence: 0, decision })),
		].map((event, index) => ({ eventId: `coverage-${index}`, sequence: index + 1, recordedAt: Date.UTC(2026, 9, 18, 12) + index, event: { ...event, threadId: 'root', turnId: event.type === 'threadCreated' ? undefined : 't' } }));
		const metric = (reported: string | null, reportedCalls: number, missingCalls: number) => ({ reported, reportedCalls, missingCalls });
		const artifact = {
			formatVersion: 3, sessionId: 'coverage', historyPrefixes: [], threads: [{ threadId: 'root', events }],
			overview: {
				formatVersion: 1, threadCursors: { root: 12 }, eventCount: 12, modelCalls: 2, toolCalls: 1, failedModelCalls: 1, cancelledModelCalls: 0, excludedModelCalls: 0,
				inputTokens: metric('100', 1, 1), outputTokens: metric('20', 2, 0), cachedInputTokens: metric('80', 1, 1), totalTokens: metric('120', 1, 1)
			},
			diagnostics: { formatVersion: 2, captureId: null, recordingStatus: 'incomplete', droppedRecords: 2, pendingRecords: 1, events: [] },
		};
		await viewer.locator('input[type=file]').setInputFiles({ name: 'coverage.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(artifact)) });
		await expect(viewer.getByRole('status')).toContainText('Imported');
		const overview = viewer.locator('.ash-chat-debug-overview');
		const cell = (label: string) => overview.locator('.ash-chat-debug-metrics > div').filter({ has: page.getByText(label, { exact: true }) });
		await expect(cell('Committed model calls').locator('dd')).toHaveText('2');
		await expect(cell('Input tokens').locator('dd')).toHaveText(['100', 'Reported by 1/2 included calls']);
		await expect(cell('Input + output tokens').locator('dd')).toHaveText(['120', 'Reported by 1/2 included calls']);
		await expect(overview).toContainText('2 records omitted');
		const before = await overview.innerText();
		await viewer.getByRole('button', { name: 'Models', exact: true }).focus();
		await page.keyboard.press('Space');
		await expect(viewer.getByRole('button', { name: 'Models', exact: true })).toHaveAttribute('aria-pressed', 'false');
		const search = viewer.getByRole('textbox', { name: 'Filter execution events' });
		await search.fill('thread:root turn:t, !private, after:2026-10-18, before:2026-10-18');
		await expect(viewer.locator('.ash-chat-debug-event')).toHaveCount(2);
		expect(await overview.innerText()).toBe(before);
		await search.fill('after:2026-02-30');
		await expect(search).toHaveAttribute('aria-invalid', 'true');
		await expect(viewer.locator('.ash-chat-debug-event')).toHaveCount(0);
		await viewer.getByRole('button', { name: 'Clear filters', exact: true }).click();
		await expect(search).not.toHaveAttribute('aria-invalid');
		await expect(viewer.getByRole('button', { name: 'Models', exact: true })).toHaveAttribute('aria-pressed', 'true');
		await expect(viewer.locator('.ash-chat-debug-event')).toHaveCount(12);
		const timeline = viewer.locator('.ash-chat-debug-tree');
		await expect(timeline).toContainText('Execute tools · Pending tool requests · stop: Tool use · phases: Final answer');
		await expect(timeline).toContainText('Continue generation · Nonterminal message received');
		await expect(timeline).toContainText('Complete Turn · Completed without a known phase');
		await expect(timeline).toContainText('Superseded by new input · New input arrived during generation');
		await testInfo.attach('chat-debug-overview-wide', { body: await viewer.screenshot(), contentType: 'image/png' });
		await page.evaluate(() => window.chatDebugIntegration.layout(500, 650));
		await expect(overview).not.toHaveAttribute('open');
		await expect(viewer.getByRole('tree')).toBeVisible();
		await overview.locator('summary').focus();
		await page.keyboard.press('Enter');
		await expect(overview).toHaveAttribute('open', '');
		await expect.poll(() => viewer.locator('.ash-chat-debug-tree').evaluate(element => element.clientHeight)).toBeGreaterThan(80);
		await expect(viewer.getByRole('tabpanel')).not.toBeVisible();
		await testInfo.attach('chat-debug-overview-narrow', { body: await viewer.screenshot(), contentType: 'image/png' });
		await viewer.locator('[data-event-id="coverage-4"]').click();
		await expect(overview).not.toHaveAttribute('open');
		await expect(viewer.getByRole('tabpanel')).toBeVisible();
		const content = await page.evaluate(() => window.chatDebugIntegration.accessibleContent());
		expect(content).toContain('Reported by 1/2 included calls');
		await page.evaluate(() => window.chatDebugIntegration.dispose());
	});
});
