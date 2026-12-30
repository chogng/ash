import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

async function loadBindings() {
	const url = pathToFileURL('.build/canvas/web/ash_canvas.js');
	const bindings = await import(url.href) as typeof import('../../../../../../../.build/canvas/web/ash_canvas.js');
	bindings.initSync({ module: await readFile(new URL('ash_canvas_bg.wasm', url)) });
	return bindings;
}

export const canvasTestBindings = loadBindings();
