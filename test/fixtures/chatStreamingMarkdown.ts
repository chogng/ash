/** Same price list for the renderer replay and the App Server's incremental SSE response. */
export function streamingPriceList(): string {
	return Array.from({ length: 512 }, (_, index) => `- Item ${index}: **$${index + 1}.00** [link](https://example.com) and \`code\` 中文`).join('\n') + '\n\nFinal visible marker.';
}
