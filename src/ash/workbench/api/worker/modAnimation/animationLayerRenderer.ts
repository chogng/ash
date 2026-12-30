import type { ModAnimationLayer, ModAnimationWebGL2 } from '@ash/sdk';

export function drawLayers2D(ctx: OffscreenCanvasRenderingContext2D, layers: readonly ModAnimationLayer[]): void {
	for (const { kind, color, points } of layers) {
		ctx.fillStyle = color;
		if (kind === 'dots') {
			for (let i = 0; i < points.length; i += 4) {
				ctx.globalAlpha = points[i + 3];
				ctx.beginPath();
				ctx.arc(points[i], points[i + 1], points[i + 2], 0, Math.PI * 2);
				ctx.fill();
			}
			ctx.globalAlpha = 1;
		} else {
			ctx.beginPath();
			for (let i = 0; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
			ctx.fill();
		}
	}
}

export function createWebGL2LayerRenderer(gl: WebGL2RenderingContext): ModAnimationWebGL2<readonly ModAnimationLayer[]> | undefined {
	const program = gl.createProgram();
	const buffer = gl.createBuffer();
	const dispose = () => {
		gl.deleteBuffer(buffer);
		gl.deleteProgram(program);
	};
	if (!buffer || !program) {
		dispose();
		return;
	}
	const shader = (type: number, source: string) => {
		const shader = gl.createShader(type);
		if (!shader) return;
		gl.shaderSource(shader, source);
		gl.compileShader(shader);
		gl.attachShader(program, shader);
		gl.deleteShader(shader);
	};
	shader(gl.VERTEX_SHADER, `#version 300 es
		layout(location = 0) in vec4 particle;
		uniform vec2 size;
		uniform float scale;
		out float opacity;
		void main() {
			gl_Position = vec4((particle.xy / size * 2.0 - 1.0) * vec2(1, -1), 0, 1);
			gl_PointSize = particle.z * scale * 2.0;
			opacity = particle.w;
		}`);
	shader(gl.FRAGMENT_SHADER, `#version 300 es
		precision mediump float;
		in float opacity;
		uniform vec3 color;
		uniform bool dots;
		out vec4 pixel;
		void main() {
			float alpha = opacity;
			if (dots) {
				float radius = length(gl_PointCoord - 0.5);
				float edge = fwidth(radius) * 0.5;
				alpha *= 1.0 - smoothstep(0.5 - edge, 0.5 + edge, radius);
			}
			pixel = vec4(color * alpha, alpha);
		}`);
	gl.linkProgram(program);
	if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
		dispose();
		return;
	}
	gl.useProgram(program);
	gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
	gl.enableVertexAttribArray(0);
	gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
	gl.enable(gl.BLEND);
	gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
	const size = gl.getUniformLocation(program, 'size');
	const ratio = gl.getUniformLocation(program, 'scale');
	const color = gl.getUniformLocation(program, 'color');
	const dots = gl.getUniformLocation(program, 'dots');
	let data = new Float32Array(0);
	const paint = ({ kind, points, color: hex }: ModAnimationLayer) => {
		const length = kind === 'dots' ? points.length : kind === 'triangle' ? 12 : (points.length - 4) * 4;
		if (!length) return;
		const packed = kind === 'dots' && points instanceof Float32Array;
		if (!packed && data.length < length) data = new Float32Array(length + 512);
		if (kind === 'dots') {
			if (!packed) data.set(points);
		} else {
			// Areas run between two endpoints on a horizontal baseline. Pair each
			// interior sample with its projection onto that line to form a strip.
			let offset = 0;
			const vertex = (x: number, y: number) => {
				data[offset++] = x;
				data[offset++] = y;
				data[offset++] = 1;
				data[offset++] = 1;
			};
			if (kind === 'area') {
				for (let i = 2; i < points.length - 2; i += 2) {
					vertex(points[i], points[1]);
					vertex(points[i], points[i + 1]);
				}
			} else {
				for (let i = 0; i < points.length; i += 2) vertex(points[i], points[i + 1]);
			}
		}
		const rgb = parseInt(hex.slice(1), 16);
		gl.uniform3f(color, (rgb >> 16) / 255, ((rgb >> 8) & 255) / 255, (rgb & 255) / 255);
		gl.uniform1i(dots, kind === 'dots' ? 1 : 0);
		gl.bufferData(gl.ARRAY_BUFFER, packed ? points : data, gl.STREAM_DRAW, 0, length);
		gl.drawArrays(kind === 'dots' ? gl.POINTS : gl.TRIANGLE_STRIP, 0, length / 4);
	};
	return {
		dispose,
		draw(layers, { layout, scale }) {
			gl.uniform2f(size, layout.width, layout.height);
			gl.uniform1f(ratio, scale);
			for (const layer of layers) paint(layer);
		},
	};
}
