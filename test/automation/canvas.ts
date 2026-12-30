import { readFileSync } from 'node:fs';
import { initSync } from '../../.build/canvas/web/ash_canvas.js';

// Playwright prepares package fixtures in Node, where fetch cannot read a file URL.
initSync({ module: readFileSync(new URL('../../.build/canvas/web/ash_canvas_bg.wasm', import.meta.url)) });
