import type { ArtifactTableModel } from '../common/artifactTableModel.js';
import type { IArtifactTableService } from '../common/artifactTableService.js';
import { isTableRows } from './artifactTableService.js';
import { invalidVersion, versionConflict, type ArtifactVersionTarget } from '../../artifact/browser/artifactVersionHistory.js';

export function tableVersions(tables: IArtifactTableService, table: ArtifactTableModel): ArtifactVersionTarget {
	return {
		resource: tables.resource(table),
		lines(content) {
			const rows: unknown = JSON.parse(content);
			if (!isTableRows(rows)) throw invalidVersion();
			return rows.map(row => row.map(cell => JSON.stringify(cell)).join('  |  '));
		},
		capture() {
			const version = table.version.get();
			const check = () => {
				if (tables.drafts.get().get(table.id) !== table || version !== table.version.get()) throw versionConflict();
			};
			return {
				content: JSON.stringify(table.rows), check, save: () => tables.save(table),
				async restore(content) {
					const rows: unknown = JSON.parse(content);
					if (!isTableRows(rows)) throw invalidVersion();
					check();
					table.replaceRows(rows);
					await tables.save(table);
				},
			};
		},
	};
}
