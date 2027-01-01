// Run a real browser process per sample. Only the profile directory survives.
import { execFileSync } from 'node:child_process';
import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// Load the retired cache only for a restart comparison. Both implementations
// use today's parser, lazy paths and store. See baseline.mjs for the P0 engine.
export function cacheControl() {
	const baseline = '30049453593a65c666f773cb45b9062754f298b5';
	const directory = 'src/ash/sessions/contrib/canvas/browser';
	return {
		name: 'indexed-db-control',
		setup(build) {
			build.onResolve({ filter: /^historical-canvas-cache$/ }, () => ({ path: 'canvasDocumentCache.ts', namespace: 'control' }));
			build.onLoad({ filter: /.*/, namespace: 'control' }, ({ path }) => ({
				contents: execFileSync('git', ['show', baseline + ':' + directory + '/' + path], { encoding: 'utf8' })
					.replace('../common/model/canvasPackage.js', '../common/storage/canvasPackage.js'),
				loader: 'ts', resolveDir: join(process.cwd(), directory),
			}));
		},
	};
}

export async function measureRestarts(serve, rounds) {
	await using profile = await mkdtempDisposable(join(tmpdir(), 'ash-canvas-restart-'));
	const modes = ['legacy', 'indexedDB', 'file', 'parallel'];
	const samples = Object.fromEntries(modes.map(phase => [phase, []]));
	let interrupted = false;
	const stop = () => { interrupted = true; };
	process.on('SIGINT', stop);
	process.on('SIGTERM', stop);
	try {
		for (let round = -1; round < rounds; round++) {
			const order = round < 0 ? ['seed'] : round % 2 ? modes.slice().reverse() : modes;
			for (const phase of order) {
				if (interrupted) throw new Error('Interrupted');
				const context = await chromium.launchPersistentContext(profile.path, { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
				try {
					const page = context.pages()[0];
					await serve(page);
					const result = await page.evaluate(async phase => (await import('/page.js')).measureRestart(phase), phase);
					if (phase !== 'seed') samples[phase].push(result);
				} finally { await context.close(); }
			}
		}
	} finally {
		process.off('SIGINT', stop);
		process.off('SIGTERM', stop);
	}
	const medians = modes.map(phase => ({
		phase, ...Object.fromEntries(Object.keys(samples[phase][0]).map(name => {
			const sorted = samples[phase].map(row => row[name]).sort((a, b) => a - b);
			return [name, +sorted[Math.floor(rounds / 2)].toFixed(3)];
		})),
	}));
	console.table(medians);
	console.log('RESTART', JSON.stringify({ medians, samples }));
}
