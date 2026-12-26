import { createServer, type ServerResponse } from 'node:http';
import type { Locator } from '@playwright/test';
import { expect, test } from '../../../automation/test.js';
import { rendererCost, streamingPriceList } from '../../../fixtures/chatStreamingMarkdown.js';
import { Editor } from '../../../automation/editor.js';
import { Workbench } from '../../../automation/workbench.js';
import { APP_SERVER_METHODS } from '../../../../.build/protocol/typescript/index.js';
import { connectProfile } from '../sessions/sessionProfileFixture.js';
import { historyTurns, measureSessionLifecycle } from './chatSessionLifecycle.js';

// Opt in to the same isolated provider and real submission path, with recording disabled.
// The default smoke scenario still covers selections, corrections and media.
const fixedRate = process.env.ASH_CHAT_STREAM_BENCHMARK === 'fixed';
const lifecycle = process.env.ASH_CHAT_STREAM_BENCHMARK === 'sessions';
const benchmark = lifecycle || fixedRate || process.env.ASH_CHAT_STREAM_BENCHMARK === '1';

async function measureDesktopStream(chat: Locator, input: Editor, emit: (fragment: string) => void) {
	const page = chat.page();
	const viewport = chat.locator('.ash-chat-list-widget .ash-scrollbar-viewport').first();
	const source = streamingPriceList();
	const draft = 'preserve my unsent draft while the long response is still streaming';
	await input.waitForEditorFocus();
	await viewport.hover();
	const cdp = await page.context().newCDPSession(page);
	await cdp.send('Performance.enable');
	const timing = await chat.evaluateHandle(element => {
		const frameMs: number[] = [];
		const inputMs: number[] = [];
		const keys: number[] = [];
		const lineUpdates: number[] = [];
		const composer = element.querySelector('.ash-chat-input-part')!;
		const keydown = (event: KeyboardEvent) => {
			if (!event.isTrusted || event.key.length !== 1) return;
			keys.push(event.timeStamp);
			requestAnimationFrame(() => requestAnimationFrame(() => inputMs.push(performance.now() - event.timeStamp)));
		};
		document.addEventListener('keydown', keydown, true);
		const lines = new MutationObserver(() => {
			const length = Array.from(composer.querySelectorAll('.stanza-editor-line-text'), node => node.textContent).join('').length;
			for (let i = lineUpdates.length; i < Math.min(length, keys.length); i++) lineUpdates.push(performance.now() - keys[i]);
		});
		lines.observe(composer.querySelector('.view-lines')!, { childList: true, characterData: true, subtree: true });
		const sample = { frameMs, keys, inputMs, lineUpdates, timeOrigin: performance.timeOrigin, width: innerWidth, height: innerHeight, runtime: navigator.userAgent, markerAt: 0 };
		const paragraphs = element.getElementsByTagName('p');
		let last = performance.now();
		let frame: number;
		const tick = () => {
			const now = performance.now();
			frameMs.push(now - last);
			if (!sample.markerAt && Array.from(paragraphs).some(p => p.textContent === 'Final visible marker.')) sample.markerAt = performance.timeOrigin + now;
			last = now;
			frame = requestAnimationFrame(tick);
		};
		frame = requestAnimationFrame(tick);
		return {
			stop() {
				document.removeEventListener('keydown', keydown, true);
				lines.disconnect();
				cancelAnimationFrame(frame);
			},
			sample,
		};
	});
	try {
		const before = await cdp.send('Performance.getMetrics');
		const sentMs: number[] = [];
		const start = performance.now();
		const stream = async () => {
			for (let i = 0; i < 128; i++) {
				sentMs.push(performance.now() - start);
				emit(source.slice(Math.ceil(source.length * i / 128), Math.ceil(source.length * (i + 1) / 128)));
				await new Promise(resolve => setTimeout(resolve, 16));
			}
		};
		const scroll = async () => {
			await new Promise(resolve => setTimeout(resolve, 850));
			const top = await viewport.evaluate(view => view.scrollTop);
			await page.mouse.wheel(0, -1500);
			await expect.poll(() => viewport.evaluate(view => view.scrollTop)).toBeLessThan(top - 500);
			return top;
		};
		// Serial typing waits for the renderer after each key. Also support an
		// independent producer so a busy renderer cannot slow down the test input.
		const issuedAt: number[] = [];
		const type = () => fixedRate ? Promise.all([...draft].map(async (key, index) => {
			await new Promise(resolve => setTimeout(resolve, index * 30));
			issuedAt[index] = performance.timeOrigin + performance.now();
			await page.keyboard.type(key);
		})) : page.keyboard.type(draft, { delay: 24 });
		const [, , scrollFrom] = await Promise.all([stream(), type(), scroll()]);
		const body = chat.locator('.ash-chat-markdown-part').filter({ hasText: 'Final visible marker.' });
		await expect(body).toBeAttached();
		await chat.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
		const after = await cdp.send('Performance.getMetrics');
		const elapsedMs = performance.now() - start;
		const sample = await timing.evaluate(t => { t.stop(); return t.sample; });
		await expect(input.input).toBeFocused();
		await input.waitForEditorContents(text => text === draft);
		await expect(body.locator('li')).toHaveCount(512);
		expect(scrollFrom).toBeGreaterThan(500);
		const distance = await viewport.evaluate(view => view.scrollHeight - view.clientHeight - view.scrollTop);
		expect(distance).toBeGreaterThan(500);
		expect(sample.inputMs).toHaveLength(draft.length);
		expect(sample.lineUpdates).toHaveLength(draft.length);
		const markerMs = sample.markerAt - (performance.timeOrigin + start + sentMs.at(-1)!);
		expect(markerMs).toBeGreaterThanOrEqual(0);
		const deliveryMs = issuedAt.map((at, i) => sample.timeOrigin + sample.keys[i] - at);
		return {
			...sample, bytes: Buffer.byteLength(source), sentMs, elapsedMs, markerMs, scrollFrom, distance,
			issuedAt, deliveryMs, ...rendererCost(before, after),
		};
	} finally {
		await timing.evaluate(t => t.stop());
		await timing.dispose();
		await cdp.detach();
	}
}

// The provider HTTP stream is controlled; profile daemon, Core, durable Thread,
// transport and response widgets are the same ones used by the product.
test.use({ video: benchmark ? 'off' : 'on' });

test(lifecycle ? 'Long sessions retain background updates and release evicted views' : benchmark ? 'Desktop latency during a streamed Markdown price list' : 'Real streamed Chat responses retain code selection, focus and reading position through media and corrections', { tag: ['@browser-app-server', '@electron-app-server'] }, async ({ application, target, webAppServer, workbench, testWorkspace }, testInfo) => {
	test.setTimeout(180_000);
	const provider = 'custom-chat-response-fixture';
	const model = { provider, model: 'chat-response-model' };
	const requests: unknown[] = [];
	const stages: { stage: string; at: string; }[] = [];
	let stream: ServerResponse | undefined;
	let modelRequestAt: number | undefined;
	let history = 0;
	const server = createServer(async (request, response) => {
		if (request.method === 'GET') {
			response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: model.model }] }));
			return;
		}
		try {
			const chunks: Buffer[] = [];
			for await (const chunk of request) chunks.push(Buffer.from(chunk));
			if (lifecycle && history < historyTurns) {
				const id = `history-${++history}`;
				const text = `History answer ${history}\n\n` + 'A **bold** item, [link](https://example.com) and `code`. '.repeat(10);
				const item = { ...message(1, text), id };
				response.writeHead(200, { 'content-type': 'text/event-stream' });
				for (const event of [
					{ type: 'response.output_item.added', output_index: 0, item: { ...message(1, ''), id } },
					{ type: 'response.output_text.delta', output_index: 0, item_id: id, delta: text },
					{ type: 'response.output_item.done', output_index: 0, item },
					{ type: 'response.completed', response: { id, status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } },
				]) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
				response.end();
				return;
			}
			modelRequestAt = performance.timeOrigin + performance.now();
			requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
			if (stream) throw new Error('The response fixture expected exactly one model request');
			stream = response;
			response.writeHead(200, { 'content-type': 'text/event-stream' });
			response.flushHeaders();
		} catch (error) { response.writeHead(500).end(String(error)); }
	});
	const send = (event: Record<string, unknown>): void => {
		if (!stream || stream.destroyed) throw new Error('The real model response stream is not open');
		stream.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
	};
	const source = { type: 'url_citation', url: 'https://example.com/response-source', title: 'Response source', start_index: 0, end_index: 8 };
	const message = (index: number, text: string, annotations: readonly typeof source[] = []) => ({ type: 'message', id: `response-message-${index}`, role: 'assistant', phase: index === 0 ? 'commentary' : 'final_answer', content: [{ type: 'output_text', text, annotations }] });
	const delta = (index: number, text: string): void => send({ type: 'response.output_text.delta', output_index: index, item_id: `response-message-${index}`, delta: text });
	const mark = (stage: string): void => { stages.push({ stage, at: new Date().toISOString() }); };
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	let connection: Awaited<ReturnType<typeof connectProfile>> | undefined;
	let readThread: (() => Promise<unknown>) | undefined;
	try {
		// The Browser connection belongs to this realm, so open Agents before creating it.
		const page = await workbench.openAgentsWindow(target.kind, 'code');
		if (benchmark) await new Workbench(page).waitForUiIdle();
		connection = await connectProfile(application, webAppServer, testWorkspace.directory, page);
		const { client } = connection;
		const address = server.address();
		if (!address || typeof address === 'string') throw new Error('Missing response fixture port');
		const config = await client.request(APP_SERVER_METHODS['config/read'], {});
		await client.request(APP_SERVER_METHODS['provider/configure'], { commandId: 'response-provider', expectedRevision: config.revision, config: { connection: provider, provider, baseUrl: `http://127.0.0.1:${address.port}/v1`, custom: { name: 'Isolated response stream fixture', protocol: 'responses', order: 0, contextWindow: 272_000 }, modelContext: { [model.model]: { contextWindow: 272_000 } } } });
		await client.request(APP_SERVER_METHODS['provider/apiKey/set'], { connection: provider, apiKey: 'synthetic-fixture-key' });
		const configured = await client.request(APP_SERVER_METHODS['config/read'], {});
		await client.request(APP_SERVER_METHODS['config/update'], { commandId: 'response-default', expectedRevision: configured.revision, model });
		const created = await client.request(APP_SERVER_METHODS['session/create'], { commandId: 'response-session', access: 'workspace', title: 'Controlled Chat response', agent: { type: 'default' }, executionTarget: { type: 'local', root: testWorkspace.directory } });
		const sessionId = created.session.sessionId;
		const threadId = created.session.threads[0]!.threadId;
		const read = async () => (await client.request(APP_SERVER_METHODS['session/thread/read'], { sessionId, threadId })).thread;
		readThread = read;
		const others = [];
		if (lifecycle) {
			// A traced click keeps the first transcript alive in Playwright's DOM snapshot cache.
			await page.context().tracing.stopChunk();
			for (let i = 1; i <= historyTurns; i++) {
				await client.request(APP_SERVER_METHODS['session/request'], {
					sessionId, commandId: `history-turn-${i}`, request: {
						type: 'startTurn', threadId, expectedSequence: (await read()).sequence, model,
						input: [{ type: 'text', text: `History prompt ${i}` }],
					},
				});
				await expect.poll(async () => (await read()).turns.at(-1)?.status, { intervals: [25, 50, 100] }).toBe('completed');
			}
			for (let index = 0; index < 3; index++) {
				const title = `Reading session ${index}`;
				const other = await client.request(APP_SERVER_METHODS['session/create'], { commandId: `reading-${index}`, access: 'workspace', title, agent: { type: 'default' }, executionTarget: { type: 'local', root: testWorkspace.directory } });
				others.push({ title, threadId: other.session.threads[0].threadId });
			}
		}
		await page.locator('.ash-sessions-list-item').filter({ hasText: 'Controlled Chat response' }).click();
		const chat = page.locator('.ash-sessions-chat-slot.active:visible .ash-chat');
		await expect(chat).toHaveAttribute('data-thread-id', threadId);
		if (lifecycle) await expect(chat).toContainText(`History answer ${historyTurns}`);
		const input = new Editor(chat);
		await input.waitForEditorFocus();
		await input.waitForTypeInEditor('Return the synthetic streamed response without using tools.');
		const submission = await chat.getByRole('button', { name: 'Send', exact: true }).evaluateHandle(button => {
			const timing = { clickedAt: 0 };
			button.addEventListener('click', () => { timing.clickedAt = performance.timeOrigin + performance.now(); }, { once: true, capture: true });
			return timing;
		});
		await chat.getByRole('button', { name: 'Send', exact: true }).click();
		await expect.poll(() => requests.length).toBe(1);
		await testInfo.attach('send-to-provider-latency.json', { body: JSON.stringify({ ...await submission.jsonValue(), modelRequestAt }, null, 2), contentType: 'application/json' });
		await submission.dispose();
		if (benchmark) {
			const intro = message(0, 'The following prices are in USD.');
			send({ type: 'response.output_item.added', output_index: 0, item: message(0, '') });
			delta(0, intro.content[0].text);
			send({ type: 'response.output_item.done', output_index: 0, item: intro });
			await expect(chat).toContainText(intro.content[0].text);
			send({ type: 'response.output_item.added', output_index: 1, item: message(1, '') });
			// The workbench fixture starts its own screenshot trace independently
			// of Playwright's --trace flag. Keep it out of the timed interaction.
			if (!lifecycle) await page.context().tracing.stopChunk();
			const complete = async () => {
				const reply = message(1, streamingPriceList());
				send({ type: 'response.output_item.done', output_index: 1, item: reply });
				send({ type: 'response.completed', response: { id: 'response-fixture', status: 'completed', output: [intro, reply], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } });
				stream!.end();
				await expect.poll(async () => (await read()).turns.at(-1)?.status).toBe('completed');
			};
			const emit = (fragment: string) => delta(1, fragment);
			if (lifecycle) {
				const metrics = await measureSessionLifecycle(chat, { title: 'Controlled Chat response', threadId }, others, emit, complete)
					.finally(() => page.context().tracing.startChunk({ title: 'Validate session history' }));
				await testInfo.attach('session-lifecycle.json', { body: JSON.stringify(metrics, null, 2), contentType: 'application/json' });
				expect(metrics.background.mutations).toBe(0);
				expect(metrics.released).toEqual([true, true, true]);
				expect((await read()).turns).toHaveLength(historyTurns + 1);
			} else {
				const metrics = await measureDesktopStream(chat, input, emit)
					.finally(() => page.context().tracing.startChunk({ title: 'Validate the completed response' }));
				await complete();
				await expect(chat.locator('.ash-chat-markdown-part li')).toHaveCount(512);
				await testInfo.attach('desktop-stream.json', { body: JSON.stringify(metrics, null, 2), contentType: 'application/json' });
			}
			const saved = (await read()).turns.at(-1)!.items.filter(item => item.type === 'agentMessage');
			expect(saved.map(item => item.text)).toEqual([intro.content[0].text, streamingPriceList()]);
			return;
		}
		const workingLogo = chat.locator('.ash-chat-working-logo');
		await expect(workingLogo).toBeVisible();
		await expect(workingLogo).toHaveClass(/atlas/);
		await expect.poll(() => workingLogo.locator('.ash-chat-working-logo-atlas').evaluate(element => element.getAnimations()[0]?.playState)).toBe('running');
		await expect(chat.getByRole('timer')).toHaveText(/^[1-9]\d*s$/);
		await testInfo.attach('working-logo.png', { body: await page.screenshot(), contentType: 'image/png' });
		const code = '```typescript\nconst value = 1;\n```';
		for (const index of [0, 1]) send({ type: 'response.output_item.added', output_index: index, item: message(index, '') });
		const latency = [];
		let commentary = '';
		for (const fragment of ['Synthetic', ' media is', ' being prepared.']) {
			commentary += fragment;
			const observation = await chat.evaluateHandle((element, text) => ({
				ready: new Promise<{ domAt: number; frameAt: number; }>((resolve, reject) => {
					const timer = setTimeout(() => { observer.disconnect(); reject(new Error('The real response did not reach the transcript')); }, 10_000);
					const observer = new MutationObserver(() => {
						const content = [...element.querySelectorAll<HTMLElement>('.ash-chat-markdown-part')].find(node => node.textContent?.includes(text));
						if (!content?.getClientRects().length) return;
						const domAt = performance.timeOrigin + performance.now();
						observer.disconnect(); clearTimeout(timer);
						requestAnimationFrame(() => resolve({ domAt, frameAt: performance.timeOrigin + performance.now() }));
					});
					observer.observe(element, { childList: true, characterData: true, subtree: true });
				}),
			}), commentary);
			try {
				const producedAt = performance.timeOrigin + performance.now();
				delta(0, fragment);
				latency.push({ fragment, producedAt, ...await observation.evaluate(value => value.ready) });
			} finally { await observation.dispose(); }
		}
		await testInfo.attach('provider-to-transcript-latency.json', { body: JSON.stringify(latency, null, 2), contentType: 'application/json' });
		delta(1, code);
		mark('initial-code');
		const block = chat.locator('.ash-chat-code-block');
		const editor = block.locator('.stanza-editor');
		await expect(editor).toBeVisible();
		const originalEditor = await editor.elementHandle();
		await block.locator('.stanza-editor-input').focus();
		await page.keyboard.press('ControlOrMeta+A');
		// Read the browser's public editing selection. No renderer service or model
		// is replaced, and no debug API is added to the product for this assertion.
		const selection = async () => block.locator('.stanza-editor-input').evaluate(element => {
			const context = (element as HTMLElement & { editContext?: { text: string; selectionStart: number; selectionEnd: number; }; }).editContext;
			const input = element as HTMLTextAreaElement;
			return context ? { start: context.selectionStart, end: context.selectionEnd } : { start: input.selectionStart, end: input.selectionEnd };
		});
		const selected = await selection();
		expect(selected.start).toBe(0);
		expect(selected.end).toBe('const value = 1;'.length);
		const copy = block.getByRole('button', { name: 'Copy', exact: true });
		await copy.focus();
		await expect(copy).toBeFocused();
		const viewport = chat.locator('.ash-chat-list-widget .ash-scrollbar-viewport');
		await viewport.evaluate(element => { element.scrollTop = element.scrollHeight; });
		const formulaTail = String.raw`Incomplete \( candidate **bold** and price $5. `.repeat(64) + ' Complete $x+1$.';
		const paragraphs = Array.from({ length: 32 }, (_, index) => `Response section ${index}. ${'Synthetic reading content. '.repeat(8)}`).join('\n\n') + '\n\n' + formulaTail;
		delta(1, '\n\n' + paragraphs);
		mark('streamed-following');
		await expect(chat).toContainText('Response section 31.');
		await expect(chat.locator('.ash-katex-container[data-latex="x+1"] math')).toHaveCount(1);
		// scrollHeight/clientHeight are rounded CSS pixels; Electron can report a
		// one-pixel difference at the physical bottom. Assert the reachable native
		// bound exactly, restoring the original position before returning.
		await expect.poll(() => viewport.evaluate(element => {
			const top = element.scrollTop;
			element.scrollTop = Number.MAX_SAFE_INTEGER;
			const maximum = element.scrollTop;
			element.scrollTop = top;
			return maximum - top;
		})).toBe(0);
		expect(await editor.evaluate((element, previous) => element === previous, originalEditor)).toBe(true);
		expect(await selection()).toEqual(selected);
		await expect(copy).toBeFocused();
		await testInfo.attach('streaming-follow.png', { body: await page.screenshot(), contentType: 'image/png' });

		const paragraph = chat.locator('.ash-chat-markdown-part p').filter({ hasText: /^Response section 12\./u });
		await viewport.evaluate((element, target) => { element.scrollTop += target!.getBoundingClientRect().top - element.getBoundingClientRect().top + 20; }, await paragraph.elementHandle());
		const geometry = async (anchor: Locator) => ({ top: await anchor.evaluate(element => element.getBoundingClientRect().top), scroll: await viewport.evaluate(element => ({ top: element.scrollTop, maximum: element.scrollHeight - element.clientHeight, distance: element.scrollHeight - element.scrollTop - element.clientHeight })) });
		await expect.poll(async () => (await geometry(paragraph)).scroll.distance).toBeGreaterThan(100);
		const reading = await geometry(paragraph);
		await testInfo.attach('reading-before-media.png', { body: await page.screenshot(), contentType: 'image/png' });
		const half = 'Large **stable** [Open](https://example.com) response content. '.repeat(192) + ' Halfway marker. ';
		const large = half + 'More **stable** [Open](https://example.com) response content. '.repeat(192) + '\n\nLarge final marker.';
		send({ type: 'response.output_item.added', output_index: 2, item: message(2, '') });
		delta(2, half);
		const largeBody = chat.locator('.ash-chat-markdown-part').filter({ hasText: 'Halfway marker.' });
		await expect(largeBody).toBeAttached();
		const retained = await largeBody.locator('strong').first().elementHandle();
		const rest = large.slice(half.length);
		for (let index = 0; index < 8; index++) delta(2, rest.slice(Math.ceil(rest.length * index / 8), Math.ceil(rest.length * (index + 1) / 8)));
		await expect(largeBody).toContainText('Large final marker.');
		expect(await largeBody.locator('strong').first().evaluate((element, old) => element === old, retained)).toBe(true);
		await expect(copy).toBeFocused();
		const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADklEQVR4nGP4z8DwHwQBEPgD/U6VwW8AAAAASUVORK5CYII=';
		const media = `Synthetic media is ready.\n\n![Synthetic response media](data:image/png;base64,${png}|width=320,height=320)`;
		const corrected = code.replace('= 1', '= 2') + '\n\n' + paragraphs;
		const output = [message(0, media), message(1, corrected), message(2, large, [source])];
		for (const [index, item] of output.entries()) send({ type: 'response.output_item.done', output_index: index, item });
		send({ type: 'response.completed', response: { id: 'response-fixture', status: 'completed', output, usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } });
		stream!.end();
		mark('completed-media-and-correction');
		await expect.poll(async () => (await read()).turns.at(-1)?.status).toBe('completed');
		await expect(workingLogo).toBeHidden();
		await expect.poll(() => workingLogo.evaluate(element => element.getAnimations({ subtree: true }).length)).toBe(0);
		await expect.poll(() => chat.getByRole('img', { name: 'Synthetic response media', exact: true }).evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(2);
		await expect(block.locator('.view-lines')).toContainText('const value = 2;');
		await expect.poll(async () => Math.abs((await geometry(paragraph)).top - reading.top)).toBeLessThanOrEqual(1);
		expect((await geometry(paragraph)).scroll.distance).toBeGreaterThan(100);
		expect(await editor.evaluate((element, previous) => element === previous, originalEditor)).toBe(true);
		expect(await selection()).toEqual(selected);
		await expect(copy).toBeFocused();
		const durable = await read();
		const messages = durable.turns.at(-1)!.items.filter(item => item.type === 'agentMessage');
		expect(messages.map(item => item.text)).toEqual([media, corrected, large]);
		expect(messages[2]?.citations).toEqual([{ type: 'web', url: source.url, title: source.title }]);
		await testInfo.attach('reading-after-media.png', { body: await page.screenshot(), contentType: 'image/png' });
		await testInfo.attach('response-state.json', { body: JSON.stringify({ target, sessionId, threadId, selected, restoredSelection: await selection(), readingBefore: reading, readingAfter: await geometry(paragraph), stages, durable }, null, 2), contentType: 'application/json' });
		const sources = chat.locator('.ash-chat-message-actions').getByRole('button', { name: 'Sources (1)', exact: true });
		await sources.press('Enter');
		const sourceCard = page.getByRole('dialog', { name: 'Sources (1)', exact: true });
		await expect(sourceCard.getByRole('link', { name: /Response source/u })).toHaveAttribute('href', source.url);
		await page.keyboard.press('Escape');
		await expect(sourceCard).toBeHidden();
		await expect(sources).toBeFocused();
		await originalEditor?.dispose();
		await retained?.dispose();
	} finally {
		try {
			await testInfo.attach('controlled-model-requests.json', { body: JSON.stringify({ requests, stages }, null, 2), contentType: 'application/json' });
			if (readThread) await testInfo.attach('actual-response-thread.json', { body: JSON.stringify(await readThread(), null, 2), contentType: 'application/json' });
		} finally {
			await connection?.close();
			server.closeAllConnections();
			await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
		}
	}
});
