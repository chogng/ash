import { Disposable } from '../../../../base/common/lifecycle.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../common/contributions.js';
import { IArtifactAutoSaveService } from '../../../services/sessions/common/artifactAutoSaveService.js';
import { ArtifactAutoSaveService } from '../../../services/sessions/browser/artifactAutoSaveService.js';

registerSingleton(IArtifactAutoSaveService, ArtifactAutoSaveService, InstantiationType.Delayed);
registerWorkbenchContribution('sessions.artifactAutoSave', WorkbenchPhase.BlockRestore, accessor => {
	accessor.get(IArtifactAutoSaveService);
	return Disposable.None;
});
