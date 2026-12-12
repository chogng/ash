import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { DiskFileSystemProviderClient } from '../../../../platform/files/common/diskFileSystemProviderClient.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { projectMaterialFilesChannel, projectMaterialFilesScheme } from '../../../../platform/projects/common/projectMaterialFiles.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';

registerWorkbenchContribution('sessions.projectMaterialFiles', WorkbenchPhase.BlockStartup, accessor => {
	const files = accessor.get(IFileService);
	const channel = accessor.get(IMainProcessService).getChannel(projectMaterialFilesChannel);
	const lifetime = new DisposableStore();
	lifetime.add(files.registerProvider(projectMaterialFilesScheme, lifetime.add(new DiskFileSystemProviderClient(channel, projectMaterialFilesScheme))));
	return lifetime;
});
