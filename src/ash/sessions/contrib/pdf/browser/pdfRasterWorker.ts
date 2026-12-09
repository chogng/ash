import { maxPdfLocalRasterPixels } from '../../../../platform/pdf/common/pdfLocalRaster.js';

globalThis.addEventListener('message', (event: MessageEvent<unknown>) => {
	const [reply] = event.ports;
	if (!reply) { return; }
	void renderBitmap(event.data, reply);
});

async function renderBitmap(data: unknown, reply: MessagePort): Promise<void> {
	let bitmap: ImageBitmap | undefined;
	try {
		if (!data || typeof data !== 'object') { throw new TypeError('Invalid PDF bitmap request'); }
		const { rgba, width, height } = data as Record<string, unknown>;
		if (typeof width !== 'number' || !Number.isSafeInteger(width) || width <= 0
			|| typeof height !== 'number' || !Number.isSafeInteger(height) || height <= 0
			|| width * height > maxPdfLocalRasterPixels || !(rgba instanceof Uint8ClampedArray)
			|| !(rgba.buffer instanceof ArrayBuffer) || rgba.length !== width * height * 4) {
			throw new TypeError('Invalid PDF bitmap pixels');
		}
		bitmap = await createImageBitmap(new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.length), width, height));
		reply.postMessage(bitmap, [bitmap]);
	} catch {
		reply.postMessage(null);
	} finally {
		bitmap?.close();
		reply.close();
	}
}
