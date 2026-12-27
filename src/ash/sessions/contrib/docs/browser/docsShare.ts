import type { IAction } from '../../../../base/common/actions.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { mainWindow } from '../../../../base/browser/window.js';
import type { URI } from '../../../../base/common/uri.js';
import { sharePage } from '../../share/browser/sharePage.js';
import type { IShareSource } from '../../share/browser/shareService.js';
import { getDocsExportFormats, renderSharedDocument } from './docsImportExport.js';

export function docsExportActions(run: (format: string) => Promise<void>): readonly IAction[] {
	return getDocsExportFormats().map(format => ({
		id: 'sessions.docs.export.' + format.id, label: format.label, icon: format.icon, tooltip: '', enabled: true,
		run: () => run(format.id),
	}));
}

export function docsShareSource(resource: URI, title: () => string, read: (signal: AbortSignal) => string | Promise<string>, exportActions: readonly IAction[], active: () => boolean = () => true): IShareSource {
	return {
		resource, exportActions, icon: Lxicon.docs,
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
