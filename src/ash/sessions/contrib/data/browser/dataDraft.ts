import { IArtifactDraftService, mismatchedEdit } from '../../artifact/common/artifactDraftService.js';
import type { ArtifactVersionTarget } from '../../artifact/browser/artifactVersionHistory.js';
import { isDataContent, newData } from '../common/dataDocument.js';
import { DataModel } from '../common/dataModel.js';
import { labels } from './dataLabels.js';
import { csvExport } from '../../../common/delimitedText.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { refreshData } from './dataRefresh.js';
import { dataShareSource } from './dataShare.js';
import { registerStoredDraft } from '../../artifact/browser/artifactDraftCatalog.js';
import { draftVersions, resolveDraftForEdit, versionRows } from '../../artifact/browser/artifactDraftService.js';
import { dataEdits, dataPage, initialData } from './dataEdits.js';

declare module '../../artifact/common/artifactDraftService.js' {
	interface ArtifactDraftModels { readonly data: DataModel; }
}

export const dataDraft = registerStoredDraft('data', {
	exportFormat: csvExport,
	restoreCommand: 'sessions.restore.artifactsData',
	editorId: 'sessions.editor.data', entryId: 'artifacts.data', paneClass: 'ash-data-editor-pane',
	read: file => file.data,
	create(id, content = newData(), revision, save, title, createdAt) {
		if (!isDataContent(content)) throw new TypeError('Invalid dashboard');
		return new DataModel(id, content, revision, save, title, createdAt);
	},
}, {
	share: dataShareSource,
	initialContent(content, title) {
		if (content.type !== 'data' && content.type !== 'blank') throw new Error('Expected dashboard data.');
		return content.type === 'blank' ? undefined : initialData(content, title ?? 'Data');
	},
	async withContent(accessor, context, run) {
		const instantiation = accessor.get(IInstantiationService);
		const { book, check, save } = await resolveDraftForEdit(accessor.get(IArtifactDraftService), 'data', context);
		const snapshot = () => ({ content: JSON.stringify(book.content), version: String(book.version.get()) });
		return run({
			...snapshot(), format: 'data-dashboard-json',
			page: offset => { check(); return dataPage(book, offset); },
			commit: async edit => {
				check();
				if (edit.type !== 'editBoundData') throw mismatchedEdit();
				const next = edit.edits.length === 1 && edit.edits[0].type === 'refresh'
					? await refreshData(book, instantiation.get(IFileService), instantiation.get(IDialogService), true, context.signal)
					: dataEdits(book, edit.edits);
				if (!next) throw new Error('Data refresh cancelled.');
				return save(() => book.restore(next), snapshot);
			},
		});
	},
});

export function dataVersions(store: IArtifactDraftService, data: DataModel): ArtifactVersionTarget {
	return draftVersions(store, data, isDataContent, value => {
		return [
			...JSON.stringify({ queries: value.queries, dashboard: value.dashboard, comments: value.comments, links: value.links }, undefined, 2).split('\n'),
			...value.sources.flatMap(({ id, rows, source, header }) => [
				(id === value.activeSourceId ? '● ' : '') + (source?.name ?? labels.manual) + ' · ' + id,
				JSON.stringify({ header, kind: source?.kind, updatedAt: source?.updatedAt }),
				...versionRows(rows),
			]),
		];
	});
}
