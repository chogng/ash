import type { IArtifactDraftService } from '../../artifact/common/artifactDraftService.js';
import { invalidVersion, versionConflict, type ArtifactVersionTarget } from '../../artifact/browser/artifactVersionHistory.js';
import { isDataContent } from '../common/dataDocument.js';
import type { DataModel } from '../common/dataModel.js';
import { labels } from './dataLabels.js';

export function dataVersions(store: IArtifactDraftService, data: DataModel): ArtifactVersionTarget {
	function parse(content: string) {
		const value: unknown = JSON.parse(content);
		if (!isDataContent(value)) throw invalidVersion();
		return value;
	}
	return {
		resource: store.resource(data),
		lines(content) {
			const value = parse(content);
			return [
				...JSON.stringify({ queries: value.queries, dashboard: value.dashboard, comments: value.comments }, undefined, 2).split('\n'),
				...value.sources.flatMap(({ id, rows, source, header }) => [
					(id === value.activeSourceId ? '● ' : '') + (source?.name ?? labels.manual) + ' · ' + id,
					JSON.stringify({ header, kind: source?.kind, updatedAt: source?.updatedAt }),
					...rows.map(row => row.map(cell => JSON.stringify(cell)).join('  |  ')),
				]),
			];
		},
		capture() {
			const version = data.version.get();
			const check = () => {
				if (store.forKind('data').drafts.get().get(data.id) !== data || version !== data.version.get()) throw versionConflict();
			};
			return {
				content: JSON.stringify(data.content), check, save: () => store.save(data),
				async restore(content) {
					const value = parse(content);
					check();
					data.restore(value);
					await store.save(data);
				},
			};
		},
	};
}
