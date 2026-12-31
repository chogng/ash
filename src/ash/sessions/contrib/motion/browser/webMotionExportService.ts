import type { IByteSource } from '../../../../base/common/byteStream.js';
import type { IMotionExportService, MotionRenderRequest } from '../common/motionRender.js';
import { mediaStream, parseMotionPlan } from './motionRender.js';

/** The standalone browser owns its codecs and loads the extension only on export. */
export class WebMotionExportService implements IMotionExportService {
	declare readonly _serviceBrand: undefined;

	async render(request: MotionRenderRequest, read: (digest: string) => Promise<IByteSource>, signal: AbortSignal, report: (progress: number) => void) {
		const [{ renderMotion }, wasm] = await Promise.all([
			import('../../../../../../extensions/media-processing/browser/renderer.js'),
			import('../../../../../../.build/media-processing/web/ash_media_processing.js'),
		]);
		await wasm.default();
		signal.throwIfAborted();
		const plan = parseMotionPlan(JSON.parse(wasm.motionPlan(JSON.stringify(request.settings))), request);
		return renderMotion(request, plan, {
			report,
			load: async digest => new Response(mediaStream(await read(digest), signal)).blob(),
			layout: async payload => JSON.parse(wasm.mp4Layout(JSON.stringify(payload))),
		}, signal);
	}
}
