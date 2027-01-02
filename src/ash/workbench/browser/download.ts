import { triggerDownload } from '../../base/browser/fileAccess.js';
import { VSBuffer } from '../../base/common/buffer.js';
import { getExtensionForMimeType, getMediaOrTextMime, normalizeMimeType } from '../../base/common/mime.js';
import { isNative } from '../../base/common/platform.js';
import { URI } from '../../base/common/uri.js';
import { IFileDialogService } from '../../platform/dialogs/common/dialogs.js';
import { IDesktopFileDownloadService, type IDesktopFileDownloadFilter } from '../../platform/files/common/diskFileSystemProviderClient.js';
import { IFileService } from '../../platform/files/common/files.js';
import type { ServicesAccessor } from '../../platform/instantiation/common/instantiation.js';

export function resourceFileName(name: string, mimeType: string): string {
	const safeName = name.split(/[\\/]/u).at(-1)?.replace(/[<>:"|?*\u0000-\u001f]/gu, '_').replace(/[. ]+$/u, '') || 'download';
	const type = normalizeMimeType(mimeType).split(';', 1)[0]!;
	const extension = getExtensionForMimeType(type);
	return extension && getMediaOrTextMime(safeName) !== type ? safeName + extension : safeName;
}

/** Save existing or exported bytes using the destination policy of the caller's action. */
export async function saveResourceAs(
	accessor: ServicesAccessor,
	content: Blob | Uint8Array,
	name: string,
	document: Document,
	options: {
		readonly signal?: AbortSignal;
		readonly download?: boolean;
		readonly title?: string;
		readonly filters?: readonly IDesktopFileDownloadFilter[];
		readonly validateTarget?: (resource: URI) => void;
		readonly isCurrent?: () => boolean;
		readonly selectTarget?: () => Promise<URI | undefined>;
	} = {},
): Promise<void> {
	if (options.signal?.aborted) return;
	if (options.download || !isNative && !options.selectTarget) {
		const blob = content instanceof Uint8Array ? new Blob([new Uint8Array(content)]) : content;
		triggerDownload(blob, name, document);
		return;
	}
	const desktop = !options.selectTarget ? accessor.getOptional(IDesktopFileDownloadService) : undefined;
	if (desktop) {
		const bytes = content instanceof Uint8Array ? content : new Uint8Array(await content.arrayBuffer());
		if (options.signal?.aborted || options.isCurrent?.() === false) return;
		await desktop.save(name, async target => {
			if (options.signal?.aborted || options.isCurrent?.() === false) { target.cancel(); return; }
			await target.write(VSBuffer.wrap(bytes));
			if (options.signal?.aborted || options.isCurrent?.() === false) { target.cancel(); return; }
			await target.finish();
		}, { title: options.title, filters: options.filters, validateTarget: options.validateTarget });
		return;
	}
	const files = accessor.get(IFileService);
	const target = await (options.selectTarget?.() ?? accessor.get(IFileDialogService).pickFileToSave(URI.file('/' + name)));
	if (!target || options.signal?.aborted || options.isCurrent?.() === false) return;
	options.validateTarget?.(target);
	const bytes = content instanceof Uint8Array ? content : new Uint8Array(await content.arrayBuffer());
	if (!options.signal?.aborted && options.isCurrent?.() !== false) await files.writeFileBytes(target, bytes, { create: true, overwrite: true });
}
