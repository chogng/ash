import type { ModAnimation, ModAnimationAlternateCanvas, ModAnimationBounds, ModAnimationFrame, ModAnimationLayout, ModAnimationManagedRenderer, ModAnimationPointer, ModAnimationSurface, ModAnimationWebGL2 } from '@ash/sdk';
import { AnimationBudgetController } from './animationBudgetController.js';
import { AnimationClock } from './animationClock.js';

function resize(canvas: OffscreenCanvas, width: number, height: number): void {
	if (canvas.width !== width) canvas.width = width;
	if (canvas.height !== height) canvas.height = height;
}

function clearMask(gl: WebGL2RenderingContext, { mask, scale }: ModAnimationFrame, height: number): void {
	if (!mask) return;
	const x = Math.round(mask.x * scale), y = Math.round(mask.y * scale);
	const right = Math.round((mask.x + mask.width) * scale);
	const bottom = Math.round((mask.y + mask.height) * scale);
	gl.enable(gl.SCISSOR_TEST);
	gl.scissor(x, height - bottom, right - x, bottom - y);
	gl.clear(gl.COLOR_BUFFER_BIT);
	gl.disable(gl.SCISSOR_TEST);
}

/** One clock and one simulation per mount. Both renderers consume the same update. */
export function createAnimationRenderer<State, Layout extends ModAnimationLayout = ModAnimationLayout>(
	{ canvas, getAlternateCanvas, setHandles }: Pick<ModAnimationSurface<Layout>, 'canvas' | 'getAlternateCanvas' | 'setHandles'>,
	animation: ModAnimation<State, Layout>,
	getMask?: (layout: Layout) => ModAnimationBounds | undefined,
): ModAnimationManagedRenderer<Layout> {
	const ctx = canvas.getContext('2d');
	if (!ctx) throw new Error('Canvas 2D unavailable');

	const pointers: ModAnimationPointer[] = [];
	let layout: Layout;
	let mask: ModAnimationBounds | undefined;
	let lastHandles: readonly ModAnimationBounds[] = [];
	let disposed = false;
	let requested = false;
	let alternate: ModAnimationAlternateCanvas | undefined;
	let gpu: { gl: WebGL2RenderingContext; renderer: ModAnimationWebGL2<State, Layout>; } | undefined;
	let showingWebGL = false;
	const budgetController = new AnimationBudgetController();
	let frames = 0, drawMs = 0, scale = 1;
	let budget = budgetController.budget;

	function releaseGPU(): void {
		if (!gpu) return;
		const { gl, renderer } = gpu;
		gpu = undefined;
		try { renderer.dispose(); }
		finally { gl.getExtension('WEBGL_lose_context')?.loseContext(); }
	}

	function drawWebGL(state: State, frame: ModAnimationFrame<Layout>, width: number, height: number): boolean {
		if (!animation.createWebGL2 || !getAlternateCanvas) return false;
		if (!requested) {
			requested = true;
			void getAlternateCanvas().then(target => {
				if (!disposed) alternate = target;
			});
		}
		if (!alternate) return false;

		resize(alternate.canvas, width, height);
		if (!gpu) {
			const gl = alternate.canvas.getContext('webgl2', { depth: false, antialias: false, failIfMajorPerformanceCaveat: true });
			if (!gl) return false;
			try {
				const renderer = animation.createWebGL2(gl);
				if (!renderer) return false;
				gpu = { gl, renderer };
			} finally {
				if (!gpu) gl.getExtension('WEBGL_lose_context')?.loseContext();
			}
		}
		const { gl, renderer } = gpu;
		if (gl.isContextLost()) return false;
		gl.viewport(0, 0, width, height);
		gl.clear(gl.COLOR_BUFFER_BIT);
		renderer.draw(state, frame);
		clearMask(gl, frame, height);
		return !gl.isContextLost();
	}

	const clock = new AnimationClock(delta => {
		const { width, height, pixelRatio, reducedMotion } = layout;
		const start = performance.now();
		budget = budgetController.budget;
		scale = Math.min(pixelRatio, budget.maxScale, Math.sqrt(budget.maxPixels / (width * height)));
		const w = Math.max(1, Math.floor(width * scale)), h = Math.max(1, Math.floor(height * scale));
		const frame: ModAnimationFrame<Layout> = { layout, mask, scale, delta, pointers, budget, highRefresh: budgetController.highRefresh };
		const { state, preferWebGL2, handles = [], moving } = animation.update(frame);
		const accelerated = !!preferWebGL2 && !reducedMotion;
		let useGPU = false;
		if (accelerated) {
			try { useGPU = drawWebGL(state, frame, w, h); }
			catch (error) { console.warn('Animation WebGL2 failed, switching to Canvas 2D', error); }
		}
		if (!useGPU) {
			resize(canvas, w, h);
			ctx.clearRect(0, 0, w, h);
			ctx.beginPath();
			ctx.save();
			try {
				ctx.scale(scale, scale);
				animation.draw2D(ctx, state, frame);
			} finally { ctx.restore(); }
			if (mask) ctx.clearRect(mask.x * scale, mask.y * scale, mask.width * scale, mask.height * scale);
		}
		pointers.length = 0;
		if (alternate && showingWebGL !== useGPU) {
			alternate.setActive(useGPU);
			showingWebGL = useGPU;
			resize(useGPU ? canvas : alternate.canvas, 1, 1);
		}
		// Failed initialization or context loss retires this path for the mount.
		if (accelerated && alternate && !useGPU) {
			resize(alternate.canvas, 1, 1);
			alternate = undefined;
			releaseGPU();
		}
		if (handles.length !== lastHandles.length || handles.some((box, i) => {
			const last = lastHandles[i];
			return box.x !== last.x || box.y !== last.y || box.width !== last.width || box.height !== last.height;
		})) {
			// An animation can reuse mutable geometry. Snapshot only when it changes.
			lastHandles = handles.map(({ x, y, width, height }) => ({ x, y, width, height }));
			setHandles(lastHandles);
		}
		frames++;
		drawMs = performance.now() - start;
		budgetController.record(delta, drawMs);
		return !!moving;
	});

	return {
		get stats() {
			return { backend: showingWebGL ? 'webgl2' as const : '2d' as const, frames, drawMs, scale, budget };
		},
		layout(value) {
			if (disposed) return;
			// Keep a pending leave so a suspended drag is released on resume.
			if ((!value.visible || value.reducedMotion) && pointers.length) {
				const last = pointers.at(-1)!;
				pointers.length = 0;
				if (last.kind === 'leave' || last.kind === 'up') pointers.push(last);
			}
			if (!value.visible) {
				resize(canvas, 1, 1);
				if (alternate) resize(alternate.canvas, 1, 1);
			}
			layout = value;
			mask = getMask?.(value);
			clock.layout(value.visible, value.reducedMotion);
		},
		inputActivity() { clock.interact(); },
		pointer(event) {
			if (disposed || !layout?.visible || layout.reducedMotion) return;
			if (pointers.length >= 64) pointers.shift();
			pointers.push(event);
			if (event.kind !== 'leave') clock.interact();
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			clock.dispose();
			try { releaseGPU(); }
			finally { animation.dispose?.(); }
		},
	};
}
