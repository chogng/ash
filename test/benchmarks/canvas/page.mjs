import fixture from '../../../crates/canvas/tests/fixtures/rotated-frame.json';
import { openWasmCanvasDocument } from '../../../src/ash/sessions/contrib/canvasEditor/browser/engine/wasmCanvasDocument.ts';
import { canvasKinds, canvasModes } from '../../../src/ash/sessions/contrib/canvasEditor/common/canvasKinds.ts';
import { parseCanvasDocument, serializeCanvasDocument } from '../../../src/ash/sessions/contrib/canvasEditor/common/model/canvasDocument.ts';
import { ExistingDocument } from '../../../src/ash/sessions/contrib/canvasEditor/test/common/existingDocument.ts';

const template = parseCanvasDocument(JSON.stringify(fixture));
const [frame] = template.shapes;
const [rectangle] = frame.children;

function input(kind, size) {
	const children = Array.from({ length: size }, (_, i) => i === 0 ? rectangle : {
		...rectangle, id: '00000000-0000-4000-8000-' + String(i).padStart(12, '0'),
		x: (i % 100) * 24, y: Math.floor(i / 100) * 24,
	});
	return serializeCanvasDocument({ ...template, mode: canvasModes[kind], shapes: [{ ...frame, children }] });
}

async function measure(open, initial) {
	const start = performance.now();
	const document = await open(initial);
	const opened = performance.now();
	try {
		document.translate(document.version, rectangle.id, { x: 12, y: 0 });
		const moved = document.serialized;
		const gesture = performance.now();
		document.undo(document.version);
		if (document.serialized !== initial) throw new Error('Undo diverged');
		const restored = performance.now();
		document.apply(document.version, [{ type: 'update', id: rectangle.id, fields: { y: 18 } }]);
		const edited = document.serialized;
		const end = performance.now();
		if (moved !== edited || !moved.includes('"y": 18,')) throw new Error('Editor and tool diverged');
		return { moved, open: opened - start, gesture: gesture - opened, tool: end - restored };
	} finally {
		document.dispose();
	}
}

export async function compare(size, rounds) {
	const results = [];
	for (const kind of canvasKinds) {
		const initial = input(kind, size);
		const engines = { legacy: value => new ExistingDocument(kind, value), wasm: openWasmCanvasDocument };
		const samples = { legacy: [], wasm: [] };
		for (let round = 0; round <= rounds; round++) {
			let expected;
			for (const engine of round % 2 ? ['legacy', 'wasm'] : ['wasm', 'legacy']) {
				const { moved, ...times } = await measure(engines[engine], initial);
				if (expected !== undefined && moved !== expected) throw new Error('Canvas engines diverged in ' + kind);
				expected = moved;
				if (round > 0) samples[engine].push(times);
			}
		}
		for (const [engine, times] of Object.entries(samples)) {
			const median = key => times.map(row => row[key]).sort((a, b) => a - b)[Math.floor(rounds / 2)].toFixed(2);
			results.push({ kind, engine, size, rounds, openMs: median('open'), gestureMs: median('gesture'), toolMs: median('tool') });
		}
	}
	return results;
}
