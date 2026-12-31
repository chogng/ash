import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { initSync } from '../../.build/canvas/web/ash_canvas.js';

// Playwright prepares package fixtures in Node, where fetch cannot read a file URL.
initSync({ module: readFileSync(new URL('../../.build/canvas/web/ash_canvas_bg.wasm', import.meta.url)) });

/** Check the committed bytes independently of the editor and its caches. */
export async function readSavedCanvas(manifest: string, web?: { page: Page; folder: string; }) {
	const { canvasDirectory, decodeCanvasPackage } = await import('../../src/ash/sessions/contrib/canvasEditor/common/model/canvasPackage.js');
	const { parseCanvasDocument } = await import('../../src/ash/sessions/contrib/canvasEditor/common/model/canvasDocument.js');
	const read = async (path: string) => {
		if (!web) return readFile(path);
		const data = await web.page.evaluate(async ({ path, folder }) => {
			let handle = await (await navigator.storage.getDirectory()).getDirectoryHandle(folder);
			const parts = path.split('/');
			for (const part of parts.slice(0, -1)) handle = await handle.getDirectoryHandle(part);
			const file = await (await handle.getFileHandle(parts.at(-1)!)).getFile();
			return Array.from(new Uint8Array(await file.arrayBuffer()));
		}, { path: path.replaceAll('\\', '/'), folder: web.folder });
		return Buffer.from(data);
	};
	if (manifest.endsWith('.ash')) return (await readCanvasSource(await read(manifest))).document;
	const text = (await read(manifest)).toString('utf8');
	const directory = canvasDirectory(text);
	if (!directory) return parseCanvasDocument(text);
	return (await decodeCanvasPackage(directory, hash => read(join(dirname(manifest), 'blocks', hash)))).document;
}

export async function readCanvasSource(bytes: Uint8Array) {
	const { openArtifactArchive } = await import('../../src/ash/sessions/contrib/artifact/browser/artifactArchive.js');
	const { decodeCanvasSource } = await import('../../src/ash/sessions/contrib/canvasEditor/browser/canvasSource.js');
	const { canvasKinds } = await import('../../src/ash/sessions/contrib/canvasEditor/common/canvasKinds.js');
	const archive = await openArtifactArchive(bytes, new AbortController().signal);
	const kind = canvasKinds.find(item => item === archive.kind);
	if (!kind) throw new TypeError('Unexpected canvas kind');
	const { collectBytes } = await import('../../src/ash/base/common/byteStream.js');
	const { document, media } = await decodeCanvasSource(kind, archive.entries);
	const images = new Map<string, Uint8Array>();
	for (const [hash, source] of media) images.set(hash, await collectBytes(source));
	return { document, media: images };
}
