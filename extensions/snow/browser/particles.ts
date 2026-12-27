// Draw the whole flurry in one call. The smaller foreground layers stay on the 2D canvas.
export function createParticles() {
	const canvas = new OffscreenCanvas(1, 1);
	const gl = canvas.getContext('webgl2', { depth: false, antialias: false, failIfMajorPerformanceCaveat: true });
	if (!gl) return;
	const program = gl.createProgram();
	const buffer = gl.createBuffer();
	const dispose = () => {
		gl.deleteBuffer(buffer);
		gl.deleteProgram(program);
		gl.getExtension('WEBGL_lose_context')?.loseContext();
	};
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
		out vec4 pixel;
		void main() {
			float radius = length(gl_PointCoord - 0.5);
			float edge = fwidth(radius) * 0.5;
			float alpha = opacity * (1.0 - smoothstep(0.5 - edge, 0.5 + edge, radius));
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
	let data = new Float32Array(0);
	return {
		dispose,
		draw(ctx: OffscreenCanvasRenderingContext2D, points: number[], scale: number, dark: boolean): boolean {
			if (gl.isContextLost()) return false;
			const { width, height } = ctx.canvas;
			if (width !== canvas.width || height !== canvas.height) {
				canvas.width = width;
				canvas.height = height;
				gl.viewport(0, 0, width, height);
			}
			gl.clear(gl.COLOR_BUFFER_BIT);
			gl.uniform2f(size, width / scale, height / scale);
			gl.uniform1f(ratio, scale);
			if (dark) gl.uniform3f(color, 1, 1, 1);
			else gl.uniform3f(color, 170 / 255, 197 / 255, 230 / 255);
			if (data.length < points.length) data = new Float32Array(points.length + 512);
			data.set(points);
			gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW, 0, points.length);
			gl.drawArrays(gl.POINTS, 0, points.length / 4);
			ctx.drawImage(canvas, 0, 0, width / scale, height / scale);
			return true;
		},
	};
}
