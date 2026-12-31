/** Rendering primitives for the product-owned Media Processing extension. */
export { timeout } from '../../src/ash/base/common/async.js';
export { byteSource } from '../../src/ash/base/common/byteStream.js';
export { MediaBuffer } from '../../src/ash/platform/media/browser/mediaBuffer.js';
export { assembleMp4, type LayoutProvider } from '../../src/ash/platform/media/browser/mp4.js';
export type { AacTrack, AvcTrack } from '../../src/ash/platform/media/common/mp4.js';
export { decodeCanvasSvg, waitForVideo, type CanvasImageSource } from '../../src/ash/sessions/contrib/canvasEditor/browser/rendering/canvasMedia.js';
export { loadCanvasVectorGeometry } from '../../src/ash/sessions/contrib/canvasEditor/browser/rendering/canvasVectorGeometry.js';
export { flattenCanvasShapes } from '../../src/ash/sessions/contrib/canvasEditor/common/model/canvasShapes.js';
export { MotionRenderer } from '../../src/ash/sessions/contrib/motion/browser/motionRenderer.js';
export { MotionTimeline, type MotionShot } from '../../src/ash/sessions/contrib/motion/common/motion.js';
export type { MotionRenderPlan, MotionRenderRequest, MotionOutput } from '../../src/ash/sessions/contrib/motion/common/motionRender.js';
