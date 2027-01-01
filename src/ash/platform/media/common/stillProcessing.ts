import type { IByteSource } from '../../../base/common/byteStream.js';
import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';

type StillSource =
	| {
		readonly type: 'drawing'; readonly root: object; readonly viewWidth: number; readonly viewHeight: number;
		readonly background?: string; readonly format: 'png' | 'jpeg'; readonly images: readonly { id: string; sha256: string; }[];
	}
	| { readonly type: 'videoPoster'; readonly sha256: string; readonly mediaType: 'video/mp4' | 'video/webm'; };

export interface StillRequest {
	readonly width: number;
	readonly height: number;
	readonly source: StillSource;
}

export interface StillOutput extends IByteSource {
	dispose(): Promise<void>;
}

export const IStillProcessingService = createServiceIdentifier<IStillProcessingService>('stillProcessingService');

/** Missing capability is reported before allocation. An allocated job is never
 * replayed against a different extension generation. */
export interface IStillProcessingService {
	readonly _serviceBrand: undefined;
	render(request: StillRequest, read: (hash: string) => Promise<IByteSource>, signal: AbortSignal, report?: (progress: number) => void): Promise<StillOutput | undefined>;
}
