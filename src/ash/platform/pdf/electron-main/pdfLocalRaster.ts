import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IpcRoute } from '../../ipc/electron-main/trustedIpcRouter.js';
import { maxPdfLocalRasterPixels, pdfLocalRasterChannel } from '../common/pdfLocalRaster.js';

const maximumBytes = maxPdfLocalRasterPixels * 4;

/** The native document cache issues unguessable references. Only its raster files can be read here. */
export function pdfLocalRasterRoute(isLocalWindow: () => boolean): IpcRoute<unknown, Uint8Array<ArrayBuffer> | undefined> {
	return {
		channel: pdfLocalRasterChannel,
		validate: value => value,
		invoke: async value => {
			const parts = typeof value === 'string' && /^([a-f0-9]{32})\.([1-9][0-9]{0,19})$/u.exec(value);
			if (!parts) { throw new TypeError('Invalid PDF raster reference'); }
			const [, directory, sequence] = parts;
			if (!isLocalWindow()) { return undefined; }
			try {
				const path = join(await realpath(tmpdir()), `ash-pdf-${directory}`, `page-${sequence}.rgba`);
				if (await realpath(path) !== path) { return undefined; }
				await using file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
				const stat = await file.stat();
				const { size, nlink } = stat;
				if (!stat.isFile() || nlink !== 1 || size <= 0 || size > maximumBytes || size % 4) { return undefined; }
				const bytes = new Uint8Array(size);
				for (let offset = 0; offset < size;) {
					const { bytesRead } = await file.read(bytes, offset, size - offset, offset);
					if (!bytesRead) { return undefined; }
					offset += bytesRead;
				}
				return bytes;
			} catch {
				// The artifact may have been evicted or its owning document closed.
				return undefined;
			}
		},
	};
}
