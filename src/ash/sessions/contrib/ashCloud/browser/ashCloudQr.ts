import { getWindow, h } from '../../../../base/browser/dom.js';
import { pickFiles } from '../../../../base/browser/fileAccess.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { localize } from '../../../../nls.js';
import { type CloudPairingInvite, parsePairingInvite } from '../../../../platform/ashCloud/common/ashCloud.js';
import { type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';

type Decode = (source: CanvasImageSource, width: number, height: number) => CloudPairingInvite | undefined;

async function decoder(document: Document): Promise<Decode> {
	const { default: module } = await import('jsqr');
	const jsQR = typeof module === 'function' ? module : module.default;
	const canvas = h(document, 'canvas');
	const context = canvas.getContext('2d', { willReadFrequently: true });
	if (!context) throw new Error('Canvas unavailable');
	return (source, width, height) => {
		if (!width || !height) return undefined;
		const scale = Math.min(1, 1600 / Math.max(width, height));
		canvas.width = Math.round(width * scale);
		canvas.height = Math.round(height * scale);
		context.drawImage(source, 0, 0, canvas.width, canvas.height);
		const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
		const result = jsQR(pixels.data, pixels.width, pixels.height, { inversionAttempts: 'attemptBoth' });
		return result ? parsePairingInvite(result.data) : undefined;
	};
}

async function fromImage(document: Document): Promise<CloudPairingInvite | undefined> {
	const files = await pickFiles({ ownerDocument: document, accept: ['image/png', 'image/jpeg', 'image/webp'] });
	const file = files?.[0];
	if (!file) return undefined;
	try {
		if (file.size <= 10 * 1024 * 1024 && ['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
			const bitmap = await createImageBitmap(file);
			try {
				const invite = (await decoder(document))(bitmap, bitmap.width, bitmap.height);
				if (invite) return invite;
			} finally { bitmap.close(); }
		}
	} catch { /* The input and decoder errors can contain private data. */ }
	throw new Error(localize('sessions.cloud.qrInvalid', 'Choose a clear PNG, JPEG or WebP image of the Ash Cloud pairing QR code (up to 10 MB).'));
}

export async function scanPairingInvite(accessor: ServicesAccessor, camera: boolean): Promise<CloudPairingInvite | undefined> {
	const container = accessor.get(ILayoutService).activeContainer;
	const document = container.ownerDocument;
	if (!camera) return fromImage(document);
	const host = accessor.get(IHostService);
	const window = getWindow(container);
	const video = h(document, 'video');
	video.muted = true;
	video.playsInline = true;
	video.style.width = '100%';
	video.style.maxHeight = '45vh';
	const dialog = new Dialog(container, localize('sessions.cloud.qrCamera', 'Scan with camera'),
		[localize('sessions.cloud.qrCancel', 'Cancel')], createWorkbenchDialogOptions({
			type: 'none', cancelId: 0,
			detail: localize('sessions.cloud.qrAim', 'Point the camera at the QR code shown by ash-cloud up or ash-cloud pair.'),
			renderBody: body => body.append(video),
		}, host));

	let closed = false;
	let failed = false;
	let invite: CloudPairingInvite | undefined;
	let stream: MediaStream | undefined;
	let timer: number | undefined;
	const close = () => { void dialog.requestClose(); };
	const stop = (capture: MediaStream) => capture.getTracks().forEach(track => track.stop());
	const start = async () => {
		const decode = await decoder(document);
		if (closed) return;
		const capture = await window.navigator.mediaDevices.getUserMedia({
			video: { facingMode: { ideal: 'environment' }, width: { ideal: 960 } }, audio: false,
		});
		if (closed) { stop(capture); return; }
		stream = capture;
		video.srcObject = capture;
		await video.play();
		if (closed) return;
		timer = window.setInterval(() => {
			try {
				if (!capture.active) { failed = true; close(); return; }
				if (video.readyState >= 2) invite = decode(video, video.videoWidth, video.videoHeight);
				if (invite) close();
			} catch { failed = true; close(); }
		}, 250);
	};
	try {
		const result = dialog.show();
		window.addEventListener('pagehide', close);
		void start().catch(() => { if (!closed) { failed = true; close(); } });
		await result;
	} finally {
		closed = true;
		window.removeEventListener('pagehide', close);
		window.clearInterval(timer);
		if (stream) stop(stream);
		video.srcObject = null;
		dialog.dispose();
	}
	if (failed) throw new Error(localize('sessions.cloud.qrUnavailable', 'Camera unavailable. Check camera access, choose a QR image or enter the pairing code.'));
	return invite;
}
