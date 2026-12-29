import { flattenCanvasShapes, translateCanvasMotion, type CanvasSceneChart, type CanvasShape } from './canvasDocument.js';
import { updateCanvasText } from './canvasText.js';

export function cloneSceneChart(chart: CanvasSceneChart, ids: ReadonlyMap<string, string>): CanvasSceneChart {
	const clone = (id: string) => ids.get(id) ?? id;
	const headline = clone(chart.headline);
	return chart.kind === 'dots'
		? { ...chart, headline, markers: chart.markers.map(clone) }
		: { ...chart, headline, columns: chart.columns.map(({ bar, label }) => ({ bar: clone(bar), label: clone(label) })) };
}

function percentage(shape: CanvasShape | undefined): number | undefined {
	if (shape?.kind !== 'text') return undefined;
	const match = /^(\d{1,3})(?:\s*[%％]|\s+.*)?$/u.exec(shape.text.trim());
	if (match && Number(match[1]) <= 100) return Number(match[1]);
	return undefined;
}

function editable(shapes: readonly CanvasShape[]): CanvasShape[] {
	return shapes.flatMap(shape => {
		if (shape.locked || shape.kind === 'frame' && shape.instance) return [];
		return shape.kind === 'group' || shape.kind === 'frame' ? editable(shape.children) : [shape];
	});
}

/** Recompute linked layers in the same history entry as a text edit. IDs are scoped to their own scene. */
export function resolveSceneCharts(shapes: readonly CanvasShape[], previous: readonly CanvasShape[] | Set<string>): readonly CanvasShape[] {
	if (!shapes.some(shape => shape.kind === 'frame' && shape.scene?.chart)) return shapes;
	const scenes = shapes.flatMap(shape => shape.kind === 'frame' && !shape.locked && !shape.instance && shape.scene?.chart ? [{ frame: shape, chart: shape.scene.chart }] : []);
	if (!scenes.length) return shapes;
	const changed = previous instanceof Set ? previous : new Set<string>();
	if (!(previous instanceof Set)) {
		const before = new Map(flattenCanvasShapes(previous).filter(item => item.kind === 'text').map(item => [item.id, item.text]));
		for (const { frame } of scenes) {
			for (const item of flattenCanvasShapes(frame.children)) {
				if (item.kind === 'text' && before.has(item.id) && before.get(item.id) !== item.text) changed.add(item.id);
			}
		}
	}
	if (!changed.size) return shapes;
	const links = new Map<string, number>();
	const layers = scenes.map(({ frame, chart }) => {
		const objects = new Map(editable(frame.children).map(shape => [shape.id, shape]));
		const primary = chart.kind === 'columns' ? chart.columns[chart.primary].label : undefined;
		const source = changed.has(chart.headline) ? chart.headline : primary && changed.has(primary) ? primary : undefined;
		const value = source && percentage(objects.get(source));
		if (typeof value === 'number') links.set(chart.link, value);
		return { chart, objects };
	});
	const updates = new Map<string, CanvasShape>();
	for (const { chart, objects } of layers) {
		const value = links.get(chart.link);
		const headline = objects.get(chart.headline);
		if (value !== undefined && headline?.kind === 'text' && !changed.has(headline.id) && percentage(headline) !== undefined) {
			updates.set(headline.id, updateCanvasText(headline, headline.text.replace(/\d+/, String(value))));
		}
		if (chart.kind === 'dots') {
			if (value === undefined) continue;
			const count = Math.round(value * chart.markers.length / 100);
			for (const [index, id] of chart.markers.entries()) {
				const marker = objects.get(id);
				if (marker?.kind === 'ellipse') updates.set(id, { ...marker, opacity: index < count ? 1 : 0 });
			}
			continue;
		}
		if (value === undefined && !chart.columns.some(item => changed.has(item.label))) continue;
		const amounts = chart.columns.map(({ label }, index) => index === chart.primary && value !== undefined ? value : percentage(objects.get(label)));
		const maximum = amounts.reduce<number>((max, amount) => Math.max(max, amount ?? 0), chart.maximum);
		for (const [index, item] of chart.columns.entries()) {
			const amount = amounts[index], bar = objects.get(item.bar), label = objects.get(item.label);
			if (amount === undefined || bar?.kind !== 'rectangle' || label?.kind !== 'text') continue;
			const height = Math.max(0.01, amount / maximum * chart.height);
			const delta = bar.height - height;
			const resized = { ...bar, y: bar.y + delta, height };
			const moved = { ...label, y: label.y + delta };
			updates.set(bar.id, bar.motion ? { ...resized, motion: translateCanvasMotion(bar.motion, bar, resized) } : resized);
			const text = index === chart.primary && value !== undefined && !changed.has(label.id) ? updateCanvasText(moved, label.text.replace(/\d+/, String(amount))) : moved;
			updates.set(label.id, label.motion ? { ...text, motion: translateCanvasMotion(label.motion, label, text) } : text);
		}
	}
	const apply = (shape: CanvasShape): CanvasShape => shape.kind === 'group' || shape.kind === 'frame'
		? { ...shape, children: shape.children.map(apply) } : updates.get(shape.id) ?? shape;
	return updates.size ? shapes.map(apply) : shapes;
}
