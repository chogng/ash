import { mainWindow } from '../../../../base/browser/window.js';
import type { URI } from '../../../../base/common/uri.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { exportArtifact, type ArtifactExportSource } from '../../artifact/browser/artifactExport.js';
import { isDocsResource } from '../common/docs.js';
import { exportDocsFile, getDocsExportFormats } from './docsImportExport.js';
import { documentBytes, readDocsSource } from './docsWorkingCopy.js';

export function docsExportSource(title: string, isCurrent: () => boolean, run: (format: string) => Promise<void>): ArtifactExportSource {
	return {
		title, isCurrent,
		formats: getDocsExportFormats().map(format => ({
			id: 'sessions.docs.export.' + format.id, label: format.label, icon: format.icon,
			run: () => run(format.id),
		})),
	};
}

export function exportDocsCard(services: IInstantiationService, resource: URI, title: string, isCurrent: () => boolean = () => true): Promise<void> {
	return exportArtifact(services, docsExportSource(title, isCurrent, async format => {
		const signal = new AbortController().signal;
		const source = format === 'docx' && isDocsResource(resource)
			? await documentBytes(services, resource, signal)
			: await readDocsSource(services, resource, mainWindow.document, signal);
		await services.invokeFunction(exportDocsFile, source, resource, format, mainWindow.document, isCurrent);
	}));
}
