import { URI } from '../../../../base/common/uri.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { IUserDataProfileService } from '../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import { getArtifactDraftHome } from './artifactStorage.js';
import { ArtifactVersionDialog } from './artifactVersionDialog.js';
import { ArtifactVersionHistory, type ArtifactVersion, type ArtifactVersionTarget } from './artifactVersionHistory.js';

export class ArtifactVersionController {
	private readonly home: URI;
	constructor(
		@IFileService private readonly files: IFileService,
		@ILayoutService private readonly layout: ILayoutService,
		@IDialogService private readonly dialogs: IDialogService,
		@IUserDataProfileService profiles: IUserDataProfileService,
		@IHostService private readonly hostService: IHostService,
	) {
		this.home = getArtifactDraftHome(profiles.currentProfile.location);
	}

	async show(title: string, target: ArtifactVersionTarget, related: readonly ArtifactVersion[] = []): Promise<void> {
		const history = new ArtifactVersionHistory(this.files, this.home, target.resource);
		using dialog = new ArtifactVersionDialog(this.layout.activeContainer, title, history, target, related, this.dialogs, this.hostService);
		await dialog.show();
	}
}
