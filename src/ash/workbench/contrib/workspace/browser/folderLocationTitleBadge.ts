import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { IWorkspaceFolderLocationService } from '../../../../platform/workspace/common/folderLocations.js';
import { getWorkspacePrimaryFolderUri, IWorkspaceContextService, WorkbenchState } from '../../../../platform/workspace/common/workspace.js';
import type { IWorkbenchContribution } from '../../../common/contributions.js';
import { IActivityService } from '../../../services/activity/common/activity.js';
import { VIEW_ID } from '../../files/common/files.js';

/** Both window types register their Explorer under the same view id. */
export class FolderLocationTitleBadgeContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.folderLocationTitleBadge';
	private readonly badge = this._register(new MutableDisposable());

	constructor(
		@IWorkspaceFolderLocationService private readonly locations: IWorkspaceFolderLocationService,
		@IWorkspaceContextService private readonly context: IWorkspaceContextService,
		@ILabelService private readonly labels: Pick<ILabelService, '_serviceBrand' | 'getUriBasenameLabel' | 'onDidChangeFormatters'>,
		@IActivityService private readonly activity: Pick<IActivityService, '_serviceBrand' | 'showViewTitleBadge'>,
	) {
		super();
		this._register(locations.onDidChangeLocation(() => this.update()));
		this._register(locations.onDidChangeCanSetLocation(() => this.update()));
		this._register(context.onDidChangeWorkspace(() => this.update()));
		this._register(labels.onDidChangeFormatters(() => this.update()));
		this.update();
	}

	private update(): void {
		const workspace = this.context.getWorkspace();
		const folder = this.context.getWorkbenchState() === WorkbenchState.FOLDER ? workspace.folders[0] : undefined;
		const location = folder && this.locations.getLocation(folder);
		if (!folder || !location) {
			this.badge.clear();
			return;
		}
		const primary = getWorkspacePrimaryFolderUri(workspace);
		const name = primary ? this.labels.getUriBasenameLabel(primary) : folder.name;
		this.badge.value = this.activity.showViewTitleBadge(VIEW_ID, {
			icon: location.icon ?? (location.providerId === 'git-worktrees' ? Lxicon.gitBranch : Lxicon.folder),
			label: location.label,
			tooltip: localize('workspace.folderLocation.titleBadgeTooltip', "{0} (alternate location of '{1}')", location.label, name),
			ariaLabel: localize('workspace.folderLocation.titleBadgeAria', 'Folder Location, {0}', location.label),
		});
	}
}
