import { writeFileSync } from 'node:fs';
import { model } from './model-adapter.mjs';
import { workload, rowSample } from './model-bench.mjs';
const builds = { rust: (await import(process.env.POC + '/rust.cjs')).default.TextModel };
const modes = ['vs', 'typescript', 'rust'],
	runs = [];
if (process.env.TX_BEFORE) {
	builds.before = (await import(process.env.TX_BEFORE)).default.TextModel;
	modes.push('before');
}
const widths = [1, 'scattered', 16, 128];
for (const width of widths) {
	const w = workload('large', width === 'scattered' ? 1 : width, width === 'scattered');
	const docs = modes.map((mode) => model(mode, builds));
	for (let r = -2; r < 6; r++)
		for (let j = 0; j < modes.length; j++) {
			const i = (r + j + modes.length) % modes.length;
			for (const capture of r % 2 ? [true, false] : [false, true]) {
				const sample = rowSample(docs[i], w, capture);
				if (r >= 0) runs.push({ width, mode: modes[i], capture, sample, round: r });
			}
		}
	docs.forEach((d) => d.dispose());
	console.error('verified', width);
}
if (process.env.TX_REPORT)
	writeFileSync(process.env.TX_REPORT, JSON.stringify({ node: process.version, vs: process.env.VS_REV, runs }));
console.table(
	widths.flatMap((width) =>
		modes.map((mode) => {
			const median = (i, capture = false) => {
				const a = runs
					.filter((r) => r.width === width && r.mode === mode && r.capture === capture)
					.map((r) => r.sample[i])
					.sort((a, b) => a - b);
				return +((a[2] + a[3]) / 2).toFixed(2);
			};
			return {
				width,
				mode,
				edit: median(1),
				undo: median(2),
				redo: median(3),
				editWithSnapshot: median(1, true),
				snapshot: median(4),
				read: median(5),
			};
		}),
	),
);
