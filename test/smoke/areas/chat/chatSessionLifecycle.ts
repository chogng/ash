import type { Locator } from '@playwright/test';
import { expect } from '../../../automation/test.js';
import { Editor } from '../../../automation/editor.js';
import { rendererCost, streamingPriceList } from '../../../fixtures/chatStreamingMarkdown.js';

export const historyTurns = 48;

interface Destination {
	readonly title: string;
	readonly threadId: string;
}

/** Measure from the trusted click to a frame with the requested transcript and focused composer. */
export async function measureSessionLifecycle(
	chat: Locator, long: Destination, others: readonly Destination[],
	emit: (fragment: string) => void, complete: () => Promise<void>,
) {
	const page = chat.page();
	const cdp = await page.context().newCDPSession(page);
	const frames = () => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
	const snapshot = async () => {
		await frames();
		await cdp.send('HeapProfiler.collectGarbage');
		const heap = await cdp.send('Runtime.getHeapUsage');
		return { heapBytes: heap.usedSize, ...await cdp.send('Memory.getDOMCounters') };
	};
	const open = async (destination: Destination) => {
		const row = page.locator('.ash-sessions-list-item').filter({ hasText: destination.title });
		const timing = await row.evaluateHandle((element, { id, marker }) => {
			let start = 0;
			let ready = 0;
			const check = () => {
				const pane = document.querySelector('.ash-sessions-chat-slot.active .ash-chat');
				if (pane?.getAttribute('data-thread-id') === id && pane.querySelector('.stanza-editor-input:focus')
					&& (!marker || pane.textContent?.includes(marker))) {
					ready = performance.now() - start;
				} else if (performance.now() - start < 10_000) requestAnimationFrame(check);
			};
			element.addEventListener('click', () => { start = performance.now(); requestAnimationFrame(check); }, { once: true, capture: true });
			return { elapsed: () => ready };
		}, { id: destination.threadId, marker: destination === long ? 'Final visible marker.' : '' });
		try {
			await row.click();
			await expect(chat).toHaveAttribute('data-thread-id', destination.threadId);
			await expect.poll(() => timing.evaluate(t => t.elapsed()), { intervals: [16, 32, 64], timeout: 10_000 }).toBeGreaterThan(0);
			return await timing.evaluate(t => t.elapsed());
		} finally { await timing.dispose(); }
	};

	try {
		await cdp.send('Performance.enable');
		const source = streamingPriceList();
		const draft = 'draft in another session';
		const hidden = await chat.evaluateHandle(element => {
			let changes = 0;
			const observer = new MutationObserver(records => { changes += records.length; });
			const transcript = element.querySelector('.ash-chat-list-widget')!;
			return {
				start() { observer.observe(transcript, { subtree: true, characterData: true, childList: true }); },
				stop() { observer.disconnect(); return changes; },
			};
		});
		await open(others[0]);
		const input = new Editor(chat);
		await input.waitForTypeInEditor(draft);
		await frames();
		await hidden.evaluate(t => t.start());
		const before = await cdp.send('Performance.getMetrics');
		const start = performance.now();
		for (let i = 0; i < 128; i++) {
			emit(source.slice(Math.ceil(source.length * i / 128), Math.ceil(source.length * (i + 1) / 128)));
			await new Promise(resolve => setTimeout(resolve, 16));
		}
		await complete();
		await frames();
		const after = await cdp.send('Performance.getMetrics');
		const background = {
			...rendererCost(before, after), elapsedMs: performance.now() - start,
			mutations: await hidden.evaluate(t => t.stop()),
		};
		await hidden.dispose();
		await expect(input.input).toBeFocused();
		await input.waitForEditorContents(text => text === draft);
		const resumeMs = await open(long);
		await expect(chat.locator('.ash-chat-markdown-part').filter({ hasText: 'Final visible marker.' }).locator('li')).toHaveCount(512);
		const leaveMs: number[] = [];
		const returnMs: number[] = [];
		const switches = await cdp.send('Performance.getMetrics');
		for (let i = 0; i < 6; i++) {
			leaveMs.push(await open(others[0]));
			await input.waitForEditorContents(text => text === draft);
			returnMs.push(await open(long));
		}
		const switching = rendererCost(switches, await cdp.send('Performance.getMetrics'));
		// Visiting three different sessions evicts the long transcript from the two recent views.
		const cycles = [];
		const views = [];
		for (let i = 0; i < 3; i++) {
			const reopenMs = i ? await open(long) : undefined;
			const view = await chat.evaluateHandle(element => new WeakRef(element));
			views.push(view);
			const loaded = await snapshot();
			for (const other of others) await open(other);
			const evicted = await snapshot();
			cycles.push({ reopenMs, loaded, evicted });
		}
		const final = await snapshot();
		const released = await Promise.all(views.map(view => view.evaluate(ref => !ref.deref())));
		await Promise.all(views.map(view => view.dispose()));
		return { historyTurns, bytes: Buffer.byteLength(source), background, resumeMs, leaveMs, returnMs, switching, cycles, final, released };
	} finally { await cdp.detach(); }
}
