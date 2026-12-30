import { isUUID } from '../../../base/common/uuid.js';
import { sharedTexture, type WebContents } from 'electron';
import type { IpcRoute } from '../../ipc/electron-main/trustedIpcRouter.js';

interface CaptureRequest { session: string; fps: number; }

/** The trusted IPC router supplies the caller's own window. No window ID, URL
 * or native handle is accepted from the renderer. */
export function rendererCaptureRoute(contents: WebContents, onReset: (reset: () => void) => void): IpcRoute<unknown, unknown> {
	let session: string | undefined;
	let throttling: boolean | undefined;
	let pending = 0;
	let refresh: ReturnType<typeof setInterval> | undefined;
	let lastFrame = 0;
	const stop = () => {
		if (throttling !== undefined && !contents.isDestroyed()) { contents.setBackgroundThrottling(throttling); }
		throttling = undefined;
		session = undefined;
		clearInterval(refresh);
		refresh = undefined;
	};
	onReset(stop);
	if (contents.isOffscreen()) {
		contents.setFrameRate(120);
		contents.on('paint', event => {
			const texture = event.texture;
			if (!texture) { return; }
			if (!session || pending >= 3 || texture.textureInfo.widgetType !== 'frame') {
				texture.release();
				return;
			}
			// Electron owns the IOSurface / NT handle. Keep the originating paint
			// texture alive until every imported reference (including GPU work) ends.
			let imported: Electron.SharedTextureImported;
			try {
				imported = sharedTexture.importSharedTexture({
					textureInfo: texture.textureInfo,
					allReferencesReleased: () => { pending--; texture.release(); },
				});
			} catch {
				texture.release();
				return;
			}
			pending++;
			lastFrame = performance.now();
			const active = session;
			void sharedTexture.sendSharedTexture({ frame: contents.mainFrame, importedSharedTexture: imported }, active)
				.catch(() => { if (session === active) { stop(); } })
				.finally(() => imported.release());
		});
	}

	return {
		channel: 'ash:call:ownWebContents',
		validate: value => {
			const request = value as CaptureRequest;
			if (typeof request?.session !== 'string' || !isUUID(request.session) || ![0, 30, 60, 120].includes(request.fps)) {
				throw new TypeError('Invalid workbench capture request');
			}
			return request;
		},
		invoke: value => {
			const request = value as CaptureRequest;
			if (!request.fps) {
				if (session === request.session) { stop(); }
				return;
			}
			stop();
			session = request.session;
			if (!contents.isOffscreen()) {
				throttling = contents.getBackgroundThrottling();
				contents.setBackgroundThrottling(false);
				return 'workbench';
			}
			contents.setFrameRate(request.fps);
			// Static pages need an occasional refresh for late subscribers.
			refresh = setInterval(() => {
				if (performance.now() - lastFrame >= 950) { contents.invalidate(); }
			}, 1000);
			contents.invalidate();
			return 'texture';
		},
	};
}
