import type { IAction } from '../../../../base/common/actions.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { extUri } from '../../../../base/common/resources.js';
import type { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IUserDataProfileService } from '../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { IWorkingCopyService } from '../../../../workbench/services/workingCopy/common/workingCopyService.js';
import { sharePage } from '../../share/browser/sharePage.js';
import type { IShareSource } from '../../share/browser/shareService.js';
import { DOCX_MAX_BYTES, isDocsResource } from '../common/docs.js';
import { exportDocsFile, getDocsExportFormats, renderSharedDocument } from './docsImportExport.js';
import { decodeDocsDocument, DocsWorkingCopy } from './docsWorkingCopy.js';

export async function documentBytes(services: IInstantiationService, resource: URI, signal: AbortSignal, duplicate = false) {
	const working = services.get(IWorkingCopyService).get(resource).find(copy => copy.isDirty);
	return working instanceof DocsWorkingCopy ? working.serialize(signal, duplicate)
		: working?.backupKind === 'text' ? new TextEncoder().encode(working.backup())
			: (await services.get(IFileService).readFileBytes(resource, { size: DOCX_MAX_BYTES })).bytes;
}

/** Chat and library cards can share the latest working copy without activating its editor. */
export function docsCardShareSource(services: IInstantiationService, resource: URI, title: string, isCurrent: () => boolean = () => true): IShareSource {
	async function read(signal: AbortSignal) {
		const working = services.get(IWorkingCopyService).get(resource).find(copy => copy.isDirty);
		if (working instanceof DocsWorkingCopy) return working.model.getValue();
		if (working?.backupKind === 'text') return working.backup();
		const files = services.get(IFileService);
		if (!isDocsResource(resource)) return (await files.readFile(resource)).content;
		const profile = services.get(IUserDataProfileService).currentProfile.location;
		const { bytes } = await files.readFileBytes(resource, { size: DOCX_MAX_BYTES });
		return (await decodeDocsDocument(bytes, extUri.isEqualOrParent(resource, profile), mainWindow.document, signal)).source;
	}
	return docsShareSource(resource, () => title, read, docsExportActions(async format => {
		const signal = new AbortController().signal;
		const source = format === 'docx' && isDocsResource(resource) ? await documentBytes(services, resource, signal) : await read(signal);
		await services.invokeFunction(exportDocsFile, source, resource, format, mainWindow.document, isCurrent);
	}), isCurrent);
}

export function docsExportActions(run: (format: string) => Promise<void>): readonly IAction[] {
	return getDocsExportFormats().map(format => ({
		id: 'sessions.docs.export.' + format.id, label: format.label, icon: format.icon, tooltip: '', enabled: true,
		run: () => run(format.id),
	}));
}

export function docsShareSource(resource: URI, title: () => string, read: (signal: AbortSignal) => string | Promise<string>, exportActions: readonly IAction[], active: () => boolean = () => true): IShareSource {
	return {
		resource, exportActions, icon: Lxicon.docsLarge,
		get description() { return getArtifactTitle('docs'); },
		get title() { return title(); },
		isCurrent: active,
		async render() {
			const signal = AbortSignal.timeout(30_000);
			const source = await read(signal);
			if (!active()) return [];
			const content = await renderSharedDocument(source, mainWindow.document, signal);
			if (!content.textContent?.trim() && !content.querySelector('img,hr,table')) return [];
			return [sharePage(title(), content, 'body{max-width:780px}article{padding-bottom:40px}pre{overflow:auto}img{max-width:100%}')];
		},
	};
}
