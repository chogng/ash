import { loadCanvasRuntime } from '../../../src/ash/sessions/contrib/canvas/common/engine/canvasRuntime.ts';
import { parseCanvasDocument, serializeCanvasDocument } from '../../../src/ash/sessions/contrib/canvas/common/model/canvasDocument.ts';
import { resolveCanvasLayout } from '../../../src/ash/sessions/contrib/canvas/common/model/layout.ts';
import { measureCanvasText } from '../../../src/ash/sessions/contrib/canvas/browser/rendering/text/canvasTextRendering.ts';

await loadCanvasRuntime();

export const workloads = ['paths', 'rich text', 'nested layout'];

function curve(count, radius, phase) {
	const round = value => Math.round(value * 10000) / 10000;
	return Array.from({ length: count }, (_, index) => {
		const angle = index * 2 * Math.PI / count + phase;
		const r = radius * (index % 2 ? 0.72 : 1);
		const point = tangent => ({
			x: round(0.5 + r * Math.cos(angle) - tangent * Math.sin(angle)),
			y: round(0.5 + r * Math.sin(angle) + tangent * Math.cos(angle)),
		});
		return { ...point(0), incoming: point(-0.06), outgoing: point(0.06) };
	});
}

function richText(index) {
	const text = 'Release notes · Version ' + index + '\nRead the field guide for more details.';
	return {
		kind: 'text', text, fontSize: 16, textAutoResize: 'height',
		textRuns: [
			{ start: 0, end: 13, style: { fontWeight: 700, fontSize: 18 } },
			{ start: 16, end: text.indexOf('\n'), style: { fontStyle: 'italic' } },
			{ start: text.indexOf('field'), end: text.indexOf(' for'), style: { fill: '#007acc', textDecoration: 'underline' } },
			{ start: text.indexOf('more'), end: text.length, style: { letterSpacing: 0.5 } },
		],
	};
}

function card(leaf, id, frame) {
	const container = (direction, children) => ({
		...frame, id: id(), x: 0, y: 0, rotation: 0, width: 240, height: 144, children,
		sizing: { width: 'fill', height: 'fill' },
		autoLayout: {
			direction, gap: 4, align: 'center', justify: 'start', width: 'fixed', height: 'fixed',
			padding: { top: 6, right: 6, bottom: 6, left: 6 },
		},
	});
	// Move an absolute child through three layout frames. Flow siblings still participate in allocation.
	const rows = Array.from({ length: 3 }, () => container('horizontal', Array.from({ length: 3 }, () => ({
		...leaf, id: id(), sizing: { width: 'fill', height: 'fill' },
	}))));
	rows[0].children.unshift({ ...leaf, id: id(), layoutPositioning: 'absolute' });
	return container('vertical', [container('vertical', rows)]);
}

export function featureInput(workload, size, template) {
	const [frame] = template.shapes;
	const [leaf] = frame.children;
	let sequence = 0;
	const id = () => '00000000-0000-4000-8000-' + String(++sequence).padStart(12, '0');
	const children = Array.from({ length: workload === 'nested layout' ? size / 10 : size }, (_, i) => {
		const shape = workload === 'nested layout' ? card(leaf, id, frame) : {
			...leaf, id: id(), width: 220, height: 120,
			...(workload === 'paths' ? {
				kind: 'path', strokeWidth: 2, closed: true, fillRule: 'evenodd',
				nodes: curve(12, 0.45, i / 20), subpaths: [{ nodes: curve(4, 0.13, i / 20), closed: true }],
			} : richText(i)),
		};
		return { ...shape, x: 20 + i % 10 * 260, y: 30 + Math.floor(i / 10) * 180 };
	});
	// Resolve browser metrics and canonical field order outside both engines' timed opens.
	const raw = serializeCanvasDocument({ ...template, shapes: [{ ...frame, width: 2700, height: 10000, children }] });
	const doc = parseCanvasDocument(raw);
	return serializeCanvasDocument({ ...doc, shapes: resolveCanvasLayout(doc.shapes, doc.shapes, measureCanvasText) });
}
