// Chromium 156 exposes these methods with CanvasDrawElement enabled on the
// workbench WebContents. Keep the experimental surface local to this source.
interface WorkbenchCanvas extends HTMLCanvasElement {
	requestPaint(): void;
	updateElementGeometry(element: HTMLElement): void;
}
interface WorkbenchContext extends CanvasRenderingContext2D {
	drawElementImage(element: HTMLElement, x: number, y: number, width: number, height: number): void;
}

export function supportsWorkbenchFrames(): boolean {
	return typeof HTMLCanvasElement !== 'undefined' && 'requestPaint' in HTMLCanvasElement.prototype
		&& 'updateElementGeometry' in HTMLCanvasElement.prototype && 'moveBefore' in Element.prototype
		&& 'drawElementImage' in CanvasRenderingContext2D.prototype;
}

/** Paint the live workbench once for display and encode its GPU canvas. The
 * original DOM owns focus, selection, editing, scrolling and hit testing. */
export function workbenchFrames(width: number, height: number, fps: number): ReadableStream<VideoFrame> {
	const root = document.getElementById('app');
	if (!root || !supportsWorkbenchFrames() || root.parentElement !== document.body) {
		throw new Error('This workbench cannot share its rendering surface.');
	}
	const canvas = document.createElement('canvas') as WorkbenchCanvas;
	canvas.setAttribute('content', 'drawable');
	canvas.style.cssText = 'display:block;width:100%;height:100%;';
	const context = canvas.getContext('2d', { alpha: false }) as WorkbenchContext | null;
	if (!context) { throw new Error('Failed to create a workbench rendering surface.'); }
	const interval = 1000 / fps;
	let next = 0;
	let last = 0;
	let pending: number | undefined;
	let refresh: number | undefined;
	let scaled: CanvasRenderingContext2D | undefined;
	let active = true;
	let sink: ReadableStreamDefaultController<VideoFrame>;

	const restore = (): void => {
		if (!active) { return; }
		active = false;
		window.clearInterval(refresh);
		window.clearTimeout(pending);
		canvas.removeEventListener('paint', paint);
		canvas.removeEventListener('contextlost', lost);
		scaled?.canvas.removeEventListener('contextlost', lost);
		window.removeEventListener('resize', resize);
		if (root.parentNode === canvas) {
			if (canvas.parentNode === document.body) { document.body.moveBefore(root, canvas); }
			else { document.body.prepend(root); }
		}
		canvas.remove();
	};

	function lost(): void {
		restore();
		sink.error(new Error('Lost the workbench rendering surface.'));
	}

	function resize(): void {
		if (!innerWidth || !innerHeight) { return; }
		const w = Math.round(innerWidth * devicePixelRatio);
		const h = Math.round(innerHeight * devicePixelRatio);
		if (canvas.width !== w || canvas.height !== h) {
			// Changing the backing size clears the bitmap. Wait for the next paint
			// before submitting another frame.
			window.clearTimeout(pending);
			pending = undefined;
			canvas.width = w;
			canvas.height = h;
		}
		canvas.requestPaint();
	}

	function snapshot(now: number): void {
		// Keep the local backing store at native resolution. Only the encoded
		// surface is fitted to the selected size when the window changes shape.
		let image: HTMLCanvasElement = canvas;
		if (canvas.width !== width || canvas.height !== height) {
			if (!scaled) {
				const target = document.createElement('canvas');
				target.width = width;
				target.height = height;
				scaled = target.getContext('2d', { alpha: false }) ?? undefined;
				if (!scaled) { throw new Error('Failed to resize the workbench surface.'); }
				target.addEventListener('contextlost', lost);
			}
			const scale = Math.min(width / canvas.width, height / canvas.height);
			const w = canvas.width * scale;
			const h = canvas.height * scale;
			scaled.clearRect(0, 0, width, height);
			scaled.drawImage(canvas, (width - w) / 2, (height - h) / 2, w, h);
			image = scaled.canvas;
		}
		sink.enqueue(new VideoFrame(image, { timestamp: Math.round(now * 1000) }));
		next = (now < next + interval ? next : now) + interval;
		last = now;
	}

	// Sample the most recent paint at the requested cadence. A trailing timer
	// also delivers the last edit when the workbench stops animating.
	function emit(): void {
		pending = undefined;
		if (!active || (sink.desiredSize ?? 0) <= 0) { return; }
		const now = performance.now();
		if (now + 0.5 < next) {
			pending = window.setTimeout(emit, Math.max(1, Math.round(next - now)));
			return;
		}
		try { snapshot(now); } catch { lost(); }
	}

	const paint = (): void => {
		try {
			context.drawElementImage(root, 0, 0, canvas.width, canvas.height);
			canvas.updateElementGeometry(root);
			if (pending === undefined) { emit(); }
		} catch { lost(); }
	};

	return new ReadableStream({
		start(controller) {
			sink = controller;
			try {
				document.body.insertBefore(canvas, root);
				canvas.moveBefore(root, null);
				canvas.addEventListener('paint', paint);
				canvas.addEventListener('contextlost', lost);
				window.addEventListener('resize', resize);
				resize();
				refresh = window.setInterval(() => {
					if (performance.now() - last >= 950) { canvas.requestPaint(); }
				}, 1000);
			} catch (error) { restore(); throw error; }
		},
		cancel: restore,
	});
}
