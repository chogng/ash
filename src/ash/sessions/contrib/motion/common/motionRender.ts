import type { IByteSource } from '../../../../base/common/byteStream.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { CanvasAssetVersion, CanvasVideoSource } from '../../canvasEditor/common/model/canvasDocument.js';
import type { MotionFrame } from './motion.js';

export type MotionFormat = 'mp4' | 'gif' | 'png';

export interface MotionScene {
	readonly frame: MotionFrame;
	readonly videos: readonly (Pick<CanvasVideoSource, 'sha256' | 'mediaType'> & { readonly shapeId: string; })[];
}

/** Only the requested shots and content identities cross the renderer boundary. */
export interface MotionRenderRequest {
	readonly settings: { readonly format: MotionFormat; readonly width: number; readonly height: number; readonly duration: number; readonly sound: boolean; };
	readonly background?: string;
	readonly sourceTime?: number;
	readonly scenes: readonly MotionScene[];
	readonly images: readonly Pick<CanvasAssetVersion, 'id' | 'width' | 'height' | 'sha256' | 'mediaType'>[];
}

export interface MotionRenderPlan {
	readonly format: MotionFormat;
	readonly width: number;
	readonly height: number;
	readonly frameRate: number;
	readonly frames: number;
	readonly sound: boolean;
}

export interface MotionOutput extends IByteSource {
	dispose(): Promise<void>;
}

export interface IMotionExportService {
	readonly _serviceBrand: undefined;
	render(request: MotionRenderRequest, read: (digest: string) => Promise<IByteSource>, signal: AbortSignal, report: (progress: number) => void): Promise<MotionOutput>;
}
export const IMotionExportService = createServiceIdentifier<IMotionExportService>('motionExportService');
