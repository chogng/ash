import { VSBuffer } from '../../../../base/common/buffer.js';
import { extUri } from '../../../../base/common/resources.js';
import { localize } from '../../../../nls.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IDesktopFileDownloadService } from '../../../../platform/files/common/diskFileSystemProviderClient.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { draftCodec, IArtifactDraftService, type ArtifactDraft } from '../common/artifactDraftService.js';
import { getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import type { ArtifactExportSource } from './artifactExport.js';

/** Sheets and Data each provide a single text export through their draft codec. */
export function draftExportSource(services: IInstantiationService, draft: ArtifactDraft, active?: () => boolean): ArtifactExportSource {
	const store = services.get(IArtifactDraftService);
	const resource = store.resource(draft);
	const { exportFormat: format, editorId } = draftCodec(draft.kind);
	const isCurrent = () => (active?.() ?? true) && store.forKind(draft.kind).drafts.get().get(draft.id) === draft;
	async function save(): Promise<void> {
		const filters = [{ name: format.name, extensions: [format.extension] }];
		const desktop = services.getOptional(IDesktopFileDownloadService);
		if (desktop) {
			const name = `${(draft.title.get() || draft.kind).replace(/[\\/:*?"<>|\u0000-\u001f]/gu, '_')}.${format.extension}`;
			await desktop.save(name, async output => {
				if (!isCurrent()) { output.cancel(); return; }
				await output.write(VSBuffer.fromString(draft.exportText()));
				if (!isCurrent()) { output.cancel(); return; }
				await output.finish();
			}, {
				title: format.label,
				filters,
				validateTarget: target => {
					if (extUri.isEqual(target, resource)) throw new Error(localize('document.output.sourceTarget', 'Choose a separate output file to preserve the open document.'));
				},
			});
			return;
		}
		const target = await services.get(IFileDialogService).showSaveDialog({
			title: format.label, filters,
		});
		if (!target || !isCurrent()) return;
		if (extUri.isEqual(target, resource)) throw new Error(localize('document.output.sourceTarget', 'Choose a separate output file to preserve the open document.'));
		await services.get(IFileService).writeFile({ resource: target, content: draft.exportText() });
	}
	return {
		title: draft.title.get() ?? localize('sessions.artifacts.untitled', 'Untitled {0}', getArtifactTitle(draft.kind)),
		isCurrent,
		formats: [{ id: editorId + '.export', label: format.label, run: save }],
	};
}
