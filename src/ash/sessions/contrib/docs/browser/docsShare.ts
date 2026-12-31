import { Lxicon } from '../../../../base/common/lxicons.js';
import { getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { mainWindow } from '../../../../base/browser/window.js';
import type { URI } from '../../../../base/common/uri.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { sharePage } from '../../share/browser/sharePage.js';
import type { IShareSource } from '../../share/browser/share.js';
import { defaultDocsTypography, readDocsTypography } from '../../../../workbench/contrib/markdown/common/arkdownTypography.js';
import { isArtifactWebLink } from '../../artifact/common/artifactWebLink.js';
import { createDocsExportContent } from './docsImportExport.js';
import { readDocsSource } from './docsWorkingCopy.js';

export async function renderSharedDocument(source: string, owner: Document, signal: AbortSignal): Promise<HTMLElement> {
	const typography = readDocsTypography(source)?.value ?? defaultDocsTypography;
	const content = await createDocsExportContent(source, typography, owner, signal, true);
	const targets = new Set([...content.querySelectorAll('h1[id],h2[id],h3[id],h4[id],h5[id],h6[id]')].map(heading => '#' + heading.id));
	for (const link of content.querySelectorAll('a[href]')) {
		const href = link.getAttribute('href')!;
		if (targets.has(href)) continue;
		if (!isArtifactWebLink(href)) link.removeAttribute('href');
		else link.setAttribute('rel', 'noopener noreferrer');
	}
	return content;
}

/** Chat and library cards can share the latest working copy without activating its editor. */
export function docsCardShareSource(services: IInstantiationService, resource: URI, title: string, isCurrent: () => boolean = () => true): IShareSource {
	return docsShareSource(resource, () => title, signal => readDocsSource(services, resource, mainWindow.document, signal), isCurrent);
}

export function docsShareSource(resource: URI, title: () => string, read: (signal: AbortSignal) => string | Promise<string>, active: () => boolean = () => true): IShareSource {
	return {
		resource, icon: Lxicon.docsLarge,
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
