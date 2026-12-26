/** Same price list for the renderer replay and the App Server's incremental SSE response. */
export function streamingPriceList(): string {
	return Array.from({ length: 512 }, (_, index) => `- Item ${index}: **$${index + 1}.00** [link](https://example.com) and \`code\` 中文`).join('\n') + '\n\nFinal visible marker.';
}

type RendererCounters = { metrics: { name: string; value: number }[] };

export function rendererCost(before: RendererCounters, after: RendererCounters) {
	const change = (name: string) => after.metrics.find(metric => metric.name === name)!.value - before.metrics.find(metric => metric.name === name)!.value;
	return {
		taskMs: change('TaskDuration') * 1000, layoutCount: change('LayoutCount'),
		layoutMs: change('LayoutDuration') * 1000, styleMs: change('RecalcStyleDuration') * 1000
	};
}
