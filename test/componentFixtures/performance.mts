import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { arch, cpus, hostname, platform, tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, type Page } from '@playwright/test';
import { createServer } from 'vite';

const { values } = parseArgs({
	options: {
		'source-ref': { type: 'string' }, baseline: { type: 'string' }, 'max-regression': { type: 'string' }, runs: { type: 'string', default: '3' }, out: { type: 'string' },
	}
});
const runs = Number(values.runs);
const limit = Number(values['max-regression']);
if (!Number.isInteger(runs) || runs < 1 || runs > 50) throw new Error('Expected 1 to 50 runs');
if (values['max-regression'] !== undefined && (!values.baseline || !Number.isFinite(limit) || limit < 0)) throw new Error('A regression percentage requires a baseline and a nonnegative number');
const output = resolve(values.out ?? '.build/component-fixtures/performance/' + Date.now() + '.json');
if (values.baseline && resolve(values.baseline) === output) throw new Error('Keep the baseline separate from the new report');

function percentile(samples: readonly number[], fraction: number): number {
	if (!samples.length) throw new Error('Missing timing samples');
	return [...samples].sort((a, b) => a - b)[Math.ceil(samples.length * fraction) - 1];
}

async function measure(page: Page, url: string) {
	const errors: string[] = [];
	page.on('pageerror', error => errors.push(error.message));
	page.on('response', response => {
		if (!response.ok() && response.status() >= 400) errors.push(response.status() + ' ' + response.url());
	});
	await page.goto(url + 'chatTranscript.html?sessions', { timeout: 90000 });
	if (!await page.evaluate(() => !!window.ashChatTranscriptIntegration)) throw new Error('Transcript fixture did not load. ' + errors.slice(0, 4).join(' '));
	const client = await page.context().newCDPSession(page);
	await client.send('Performance.enable');
	const heap = async () => {
		await client.send('HeapProfiler.collectGarbage');
		const { metrics } = await client.send('Performance.getMetrics');
		return metrics.find(metric => metric.name === 'JSHeapUsedSize')!.value;
	};
	const { prose, mixed, hidden } = await page.evaluate(async () => {
		const api = window.ashChatTranscriptIntegration;
		const prose = await api.runMarkdownBenchmark('prose');
		const mixed = await api.runMarkdownBenchmark('mixed');
		const frame = () => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
		api.stream('initial', false);
		await frame();
		const transcript = document.querySelector('[data-item-id="stream"]')!.closest('main')!;
		api.setTranscriptVisible(false);
		await frame();
		let mutations = 0;
		const observer = new MutationObserver(records => { mutations += records.length; });
		observer.observe(transcript, { childList: true, characterData: true, attributes: true, subtree: true });
		const start = performance.now();
		for (let index = 0; index < 128; index++) api.stream('background update ' + index, false);
		const updateMs = performance.now() - start;
		await frame();
		observer.disconnect();
		api.setTranscriptVisible(true);
		await frame();
		const resumed = transcript.textContent.includes('background update 127');
		api.renderItems([]);
		await frame();
		return { prose, mixed, hidden: { mutations, resumed, updateMs } };
	});
	if (![prose, mixed].every(result => result.codeTextMatches && result.finalVisible) || !hidden.resumed || hidden.mutations) {
		throw new Error('Incomplete Markdown, hidden DOM writes or stale transcript: ' + JSON.stringify(hidden));
	}
	const beforeBytes = await heap();
	await page.evaluate(() => window.ashChatTranscriptIntegration.showLongCodeHistory(100, true, true, true));
	await page.locator('.ash-chat-input-editor').last().click();
	const mountedRows = await page.locator('[data-item-id^="code-"]').count();
	if (!mountedRows || mountedRows >= 100) throw new Error('Unexpected number of mounted history rows: ' + mountedRows);
	const activeBytes = await heap();
	const draft = 'check keyboard focus during streaming';
	// Measure from a real keydown timestamp through the next rendering opportunity.
	// The second animation frame is a proxy, not a presentation timestamp.
	const sampling = page.evaluate(async () => {
		const api = window.ashChatTranscriptIntegration;
		const inputMs: number[] = [];
		const frameMs: number[] = [];
		const keydown = (event: KeyboardEvent) => {
			if (event.key.length === 1) requestAnimationFrame(() => requestAnimationFrame(() => inputMs.push(performance.now() - event.timeStamp)));
		};
		document.addEventListener('keydown', keydown, true);
		document.documentElement.dataset.sampling = 'true';
		const frame = () => new Promise<number>(done => requestAnimationFrame(done));
		let last = await frame();
		for (let index = 0; index < 90; index++) {
			api.appendChatItem({ id: 'live-' + index, type: 'agentMessage', text: 'Checked **file ' + index + '**', transient: false });
			const next = await frame();
			frameMs.push(next - last);
			last = next;
		}
		await frame();
		await frame();
		document.removeEventListener('keydown', keydown, true);
		return { frameMs, inputMs, text: await api.chatDraft() };
	});
	const type = async () => {
		await page.locator('html[data-sampling]').waitFor({ state: 'attached', timeout: 5000 });
		await page.keyboard.type(draft, { delay: 12 });
	};
	const [{ frameMs, inputMs, text }] = await Promise.all([sampling, type()]);
	if (text !== draft || inputMs.length !== draft.length) throw new Error('Typing was interrupted or missed samples: ' + JSON.stringify({ text, samples: inputMs.length }));
	const stream = await page.evaluate(async () => {
		const api = window.ashChatTranscriptIntegration;
		const frame = () => new Promise<void>(done => requestAnimationFrame(() => done()));
		const viewport = document.querySelector<HTMLElement>('#app-chat .ash-chat-transcript-viewport > .ash-scrollbar-viewport')!;
		const composer = document.querySelector<HTMLElement>('#app-chat .ash-chat-input-part')!;
		const reply = () => viewport.querySelector('[data-item-id="live-reply"]');
		const settle = async (ready: () => boolean) => {
			for (let i = 0; i < 60; i++) {
				await frame();
				if (ready()) return;
			}
			throw new Error('Virtual transcript did not settle');
		};
		const append = async (label: string) => {
			const before = api.presentationStats();
			const observer = new MutationObserver(() => { });
			observer.observe(composer, { subtree: true, childList: true, attributes: true, characterData: true });
			const batchesMs: number[] = [];
			let composerMutations = 0;
			for (let batch = 0; batch < 16; batch++) {
				const start = performance.now();
				for (let offset = 0; offset < 8; offset++) api.appendResponseText(' ' + label + (8 * batch + offset));
				batchesMs.push(performance.now() - start);
				composerMutations += observer.takeRecords().length;
				await frame();
			}
			observer.disconnect();
			const after = api.presentationStats();
			return {
				batchesMs, composerMutations, updateMs: batchesMs.reduce((a, b) => a + b, 0),
				inputReads: after.inputReads - before.inputReads, itemReads: after.itemReads - before.itemReads
			};
		};
		api.appendChatItem({ id: 'live-reply', type: 'agentMessage', transient: true, text: 'Progress' });
		await settle(() => !!reply());
		const visible = await append('visible');
		await settle(() => !!reply()?.textContent?.includes('visible127'));
		viewport.scrollTop = viewport.scrollHeight / 2;
		await settle(() => !reply());
		await frame();
		const top = viewport.scrollTop;
		const offscreen = await append('away');
		if (reply() || Math.abs(viewport.scrollTop - top) > 1) throw new Error('Reading position changed during streaming');
		viewport.scrollTop = viewport.scrollHeight;
		await settle(() => !!reply()?.textContent?.includes('away127'));
		const listeners = api.presentationStats().listeners;
		api.closeChatApp();
		const retained = api.presentationStats().listeners;
		if (retained) throw new Error('Detached chat still observes presentation updates');
		return { visible, offscreen, listeners, retained };
	});
	if (await page.locator('.ash-chat-input-editor').count()) throw new Error('Chat input retained after disposal');
	const closedBytes = await heap();
	if (errors.length) throw new Error(errors.join('\n'));
	return { prose, mixed, hidden, stream, mountedRows, beforeBytes, activeBytes, closedBytes, frameMs, inputMs };
}

type Sample = Awaited<ReturnType<typeof measure>>;
function summarize(samples: Sample[]) {
	const median = (get: (sample: Sample) => number) => percentile(samples.map(get), 0.5);
	return {
		proseUpdateP95Ms: median(sample => percentile(sample.prose.updateSamplesMs, 0.95)),
		mixedUpdateP95Ms: median(sample => percentile(sample.mixed.updateSamplesMs, 0.95)),
		mixedWallMs: median(sample => sample.mixed.wallMs),
		visibleAppendMs: median(sample => sample.stream.visible.updateMs),
		offscreenAppendMs: median(sample => sample.stream.offscreen.updateMs),
		frameP95Ms: median(sample => percentile(sample.frameMs, 0.95)),
		keyToSecondFrameP95Ms: median(sample => percentile(sample.inputMs, 0.95)),
		mountedRows: median(sample => sample.mountedRows),
		closedHeapBytes: median(sample => sample.closedBytes),
	};
}

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const ref = values['source-ref'];
const commit = git('rev-parse', '--verify', '--end-of-options', (ref ?? 'HEAD') + '^{commit}');
const scratch = await mkdtemp(resolve(await realpath(tmpdir()), 'ash-component-bench-'));
const abort = new AbortController();
const stop = () => abort.abort();
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
try {
	// Use the same test driver on both revisions. Only product imports resolve to the Git snapshot.
	delete process.env.ASH_COMPONENT_FIXTURE_SOURCE_ROOT;
	if (ref) {
		const archive = resolve(scratch, 'product.tar');
		git('archive', '--format=tar', '--output=' + archive, commit, 'src/ash', 'package.json', 'tsconfig.base.json', 'tsconfig.json');
		execFileSync('tar', ['-xf', archive, '-C', scratch]);
		for (const directory of ['node_modules', '.build', 'extensions']) await symlink(resolve(directory), resolve(scratch, directory), 'junction');
		process.env.ASH_COMPONENT_FIXTURE_SOURCE_ROOT = resolve(scratch, 'src/ash');
	}
	const server = await createServer({
		configFile: resolve(import.meta.dirname, '../fixtures/browser/vite.config.ts'), cacheDir: resolve(scratch, 'vite'),
		optimizeDeps: { entries: ['test/fixtures/browser/chatTranscript.html'] },
		server: { host: '127.0.0.1', port: 0, strictPort: false, open: false, hmr: false, fs: { allow: [process.cwd(), scratch] } }, logLevel: 'error',
	});
	try {
		await server.listen();
		const browser = await chromium.launch({ channel: 'chromium', handleSIGINT: false, handleSIGTERM: false });
		abort.signal.addEventListener('abort', () => { void browser.close(); });
		try {
			const viewport = { width: 1280, height: 900 };
			const environment = { version: 2, browser: browser.version(), host: hostname(), platform: platform(), arch: arch(), cpu: cpus()[0]?.model, viewport, runs };
			const baseline = values.baseline ? JSON.parse(await readFile(values.baseline, 'utf8')) : undefined;
			if (baseline && JSON.stringify(baseline.environment) !== JSON.stringify(environment)) throw new Error('Different machine, runtime or workload. Record a matching baseline.');
			const samples: Sample[] = [];
			for (let index = 0; index <= runs; index++) {
				abort.signal.throwIfAborted();
				const page = await browser.newPage({ viewport, reducedMotion: 'reduce' });
				try {
					const sample = await measure(page, server.resolvedUrls!.local[0]);
					if (index > 0) samples.push(sample);
				} finally { await page.close(); }
			}
			const summary = summarize(samples);
			const regressionPercent: Record<string, number> = {};
			if (baseline) for (const [key, value] of Object.entries(summary)) {
				const reference = baseline.summary[key];
				if (!Number.isFinite(reference) || reference <= 0) throw new Error('Invalid baseline metric ' + key);
				regressionPercent[key] = 100 * (value / reference - 1);
				if (Number.isFinite(limit) && regressionPercent[key] > limit) process.exitCode = 1;
			}
			const report = { environment, commit, source: ref ?? 'working tree', dirty: !ref && !!git('status', '--porcelain'), baseline: values.baseline, summary, regressionPercent, samples };
			await mkdir(dirname(output), { recursive: true });
			await writeFile(output, JSON.stringify(report, null, 2) + '\n');
			console.log({ output, summary, regressionPercent });
		} finally { await browser.close(); }
	} finally { await server.close(); }
} finally {
	process.off('SIGINT', stop);
	process.off('SIGTERM', stop);
	await rm(scratch, { recursive: true, force: true });
}
