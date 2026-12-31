import type { IAction } from '../../../../base/common/actions.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { artifactUnavailable } from '../common/artifactDraftService.js';

export interface ArtifactExportFormat extends Pick<IAction, 'id' | 'label' | 'icon' | 'run' | 'onDidChange'> {
	readonly enabled?: boolean;
	/** Properties defaults to the action id and label unless the format supplies shorter names. */
	readonly property?: { readonly value: string; readonly label: string; };
}

/** The owner resolves the resource once and keeps it alive through the save. */
export interface ArtifactExportSource {
	readonly title: string;
	readonly formats: readonly ArtifactExportFormat[];
	isCurrent(): boolean;
}

/** Properties and card pickers use the same actions, scoped to the original target. */
export function artifactExportActions(source: ArtifactExportSource): readonly IAction[] {
	return source.formats.map(format => ({
		id: format.id, label: format.label, icon: format.icon, tooltip: '', onDidChange: format.onDidChange,
		get enabled() { return source.isCurrent() && format.enabled !== false; },
		run() { if (this.enabled) return format.run(); },
	}));
}

export async function exportArtifact(services: IInstantiationService, source: ArtifactExportSource): Promise<void> {
	const actions = artifactExportActions(source);
	if (actions.length === 1) {
		if (!actions[0].enabled) throw artifactUnavailable();
		await actions[0].run();
		return;
	}
	const items = actions.filter(action => action.enabled).map(action => ({
		label: action.label, iconClass: action.icon && ThemeIcon.asClassName(action.icon), action,
	}));
	if (!items.length) throw artifactUnavailable();
	const item = await services.get(IQuickInputService).pick(items, {
		title: localize('sessions.artifacts.exportTitle', 'Export {0}', source.title), sortByLabel: false,
	});
	await item?.action.run();
}
