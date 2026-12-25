import type { IResourceEditorInput } from '../../../common/editor.js';
import { containsDragType, DataTransfers } from '../../../../base/browser/dnd.js';
import { UriList } from '../../../../base/common/dataTransfer.js';
import { ResourceSet } from '../../../../base/common/map.js';
import { Mimes } from '../../../../base/common/mime.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { getPathForFile } from '../../../../platform/dnd/browser/dnd.js';

/** Returns whether a native drag exposes resources the editor can open. */
export function containsExternalEditorDrop(event: DragEvent): boolean {
	return containsDragType(event, Mimes.uriList, DataTransfers.INTERNAL_URI_LIST, DataTransfers.FILES);
}

/** Converts native URI and file transfers into frontend-owned editor inputs. */
export async function extractExternalEditorInputs(dataTransfer: DataTransfer): Promise<readonly IResourceEditorInput[]> {
	const uriList = dataTransfer.getData(DataTransfers.INTERNAL_URI_LIST) || dataTransfer.getData(Mimes.uriList);
	const files = [...dataTransfer.files];
	const inputs: IResourceEditorInput[] = [];
	const resources = new ResourceSet();
	for (const value of UriList.parse(uriList)) {
		const candidate = value.trim();
		if (!candidate) continue;
		const resource = URI.parse(candidate);
		if (resources.has(resource)) continue;
		resources.add(resource);
		inputs.push({ resource });
	}
	for (const file of files) {
		const nativePath = getPathForFile(file);
		const resource = nativePath
			? URI.file(nativePath)
			: URI.parse(`untitled:/dropped/${generateUuid()}/${encodeURIComponent(file.name || 'Dropped file')}`);
		if (resources.has(resource)) continue;
		resources.add(resource);
		inputs.push({
			resource,
			label: file.name || undefined,
			contentType: file.type || undefined,
			...(resource.scheme === 'untitled' ? { initialText: await file.text() } : {}),
		});
	}
	return inputs;
}
