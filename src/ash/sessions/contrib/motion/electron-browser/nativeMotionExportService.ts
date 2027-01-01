import type { IByteSource } from '../../../../base/common/byteStream.js';
import { IExtensionHostApi } from '../../../../platform/extensions/common/extensionHostApi.js';
import { openMediaProcessor, runMediaJob } from '../../../../platform/media/browser/mediaProcessing.js';
import type { IMotionExportService, MotionOutput, MotionRenderRequest } from '../common/motionRender.js';
import { nativeMotionScene } from './motionScene.js';

export class NativeMotionExportService implements IMotionExportService {
	declare readonly _serviceBrand: undefined;

	constructor(@IExtensionHostApi private readonly host: IExtensionHostApi) { }

	async render(request: MotionRenderRequest, read: (digest: string) => Promise<IByteSource>, signal: AbortSignal, report: (progress: number) => void): Promise<MotionOutput> {
		const processor = await openMediaProcessor(this.host, signal);
		const { manifest, assets } = await nativeMotionScene(request);
		return runMediaJob(processor, manifest, assets, read, signal, report);
	}
}
