import { localize } from '../../../../nls.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { LearningOrigin, LearningSpace } from '../../../../platform/learning/common/learningService.js';
import { IProjectService, type ProjectMaterial } from '../../../../platform/projects/common/projectService.js';
import type { IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { IAssetLibraryService, type SavedAsset } from '../../assets/browser/assetLibraryService.js';

export interface LearningDraft extends IQuickPickItem {
	readonly body: string;
	readonly collection: string;
	readonly origin: LearningOrigin | null;
}

/** Only explicit text copies are supported. File paths and embedded instructions never grant access. */
export function draftChoices(materials: readonly ProjectMaterial[], assets: readonly SavedAsset[]): LearningDraft[] {
	const choices: LearningDraft[] = [];
	for (const source of materials) {
		if (source.kind !== 'text' || !source.content.trim()) continue;
		choices.push({
			label: source.name, body: source.content, collection: '', description: localize('learning.projectText', 'Project text'),
			origin: { kind: 'projectText', id: source.id, title: source.name },
		});
	}
	for (const asset of assets) {
		if (asset.kind !== 'text' || !asset.text.trim()) continue;
		choices.push({
			label: asset.title, body: asset.text, collection: '', description: localize('learning.libraryText', 'Saved text'),
			origin: { kind: 'asset', id: asset.id, title: asset.title },
		});
	}
	choices.push({
		label: localize('learning.brand', 'Brand guidelines'), collection: localize('learning.brandCollection', 'Brand'),
		description: localize('learning.template', 'Template'), origin: null,
		body: localize('learning.brandContent', 'Audience and positioning\n\nVoice and examples\n\nColors, typography and imagery\n\nRestrictions and exceptions\n\nApproved references\n'),
	});
	return choices;
}

export async function loadDraftChoices(services: IInstantiationService, space: LearningSpace): Promise<LearningDraft[]> {
	const [project, library] = await Promise.all([
		space.project ? services.get(IProjectService).read(space.project, space.mode) : undefined,
		services.getOptional(IAssetLibraryService)?.snapshot(),
	]);
	if (project && (project.archived || project.id !== space.project)) throw new Error(localize('learning.projectUnavailable', 'Unavailable project'));
	return draftChoices(project?.materials ?? [], library?.assets ?? []);
}
