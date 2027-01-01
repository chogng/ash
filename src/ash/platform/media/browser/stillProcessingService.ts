import type { IByteSource } from '../../../base/common/byteStream.js';
import { IExtensionHostApi } from '../../extensions/common/extensionHostApi.js';
import type { IStillProcessingService, StillRequest } from '../common/stillProcessing.js';
import { MediaProcessorUnavailable, openMediaProcessor, runMediaJob } from './mediaProcessing.js';

export class StillProcessingService implements IStillProcessingService {
	declare readonly _serviceBrand: undefined;

	constructor(@IExtensionHostApi private readonly host: IExtensionHostApi) { }

	async render(request: StillRequest, read: (hash: string) => Promise<IByteSource>, signal: AbortSignal, report = (_progress: number) => { }) {
		const processor = await openMediaProcessor(this.host, signal, 'media.still.v1').catch(error => {
			signal.throwIfAborted();
			if (error instanceof MediaProcessorUnavailable) return undefined;
			throw error;
		});
		if (!processor) return undefined;
		const { source } = request;
		const assets = new Set(source.type === 'drawing' ? source.images.map(image => image.sha256) : [source.sha256]);
		return runMediaJob(processor, JSON.stringify({ version: 1, ...request }), assets, read, signal, report);
	}
}
