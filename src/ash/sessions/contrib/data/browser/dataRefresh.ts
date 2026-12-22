import { basename } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import type { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import type { IFileService } from '../../../../platform/files/common/files.js';
import { maxImportSize, parseTableText } from '../../../common/delimitedText.js';
import type { DataModel } from '../common/dataModel.js';
import { isSource, refreshContent, type SourceInput, type DataSource } from '../common/dataSources.js';
import { labels } from './dataLabels.js';

export async function fileDataset(files: IFileService, file: URI): Promise<SourceInput> {
	if (!/\.(csv|tsv)$/iu.test(file.path)) throw new Error(labels.invalid);
	const { bytes } = await files.readFileBytes(file, { size: maxImportSize }).catch(() => {
		// File service errors may contain an absolute path. Keep that out of tool responses.
		throw new Error(labels.loadFailed);
	});
	const rows = parseTableText(new TextDecoder('utf-8', { fatal: true }).decode(bytes), /\.tsv$/iu.test(file.path) ? '\t' : ',');
	if (!rows?.some(row => row.some(cell => cell.trim()))) throw new Error(labels.invalid);
	const name = basename(file);
	const updatedAt = Date.now();
	const link: DataSource = { kind: 'file', name, uri: file.toString(), updatedAt };
	// Files from virtual pickers can still be imported as snapshots.
	return { rows, source: isSource(link) ? link : { kind: 'snapshot', name, updatedAt } };
}

/** Only a host-selected file may be read. The caller checkpoints and commits after checking the revision. */
export async function refreshData(data: DataModel, files: IFileService, dialogs: IDialogService, agent: boolean, signal?: AbortSignal): Promise<DataModel['content'] | undefined> {
	const current = data.current;
	const link = current.source;
	if (!link?.uri || !isSource(link)) throw new Error(labels.unlinked);
	const file = URI.parse(link.uri, true);
	const version = data.version.get();
	if (agent) {
		const confirmed = await dialogs.confirm({
			message: labels.confirmRefresh,
			detail: [file.fsPath, labels.agentRefresh].join('\n'),
			primaryButton: labels.refresh,
		});
		if (!confirmed.confirmed) return undefined;
	}
	signal?.throwIfAborted();
	if (version !== data.version.get()) throw new Error(labels.changed);
	const updated = await fileDataset(files, file);
	signal?.throwIfAborted();
	if (version !== data.version.get()) throw new Error(labels.changed);
	return refreshContent(data.content, current, data.analysis.header, {
		rows: updated.rows, source: { ...link, updatedAt: Date.now() },
	});
}
