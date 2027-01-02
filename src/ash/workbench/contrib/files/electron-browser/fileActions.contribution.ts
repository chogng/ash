import { isMacintosh, isWindows } from '../../../../base/common/platform.js';
import { Schemas } from '../../../../base/common/network.js';
import { localize2, type ILocalizedString } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import type { URI } from '../../../../base/common/uri.js';
import { IDesktopFileDownloadService, LOCAL_FILE_SYSTEM_CHANNEL_NAME, saveFileDownload, type IDesktopFileDownloadOptions, type ILocalFileDownload } from '../../../../platform/files/common/diskFileSystemProviderClient.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { INativeHostService } from '../../../common/services.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { MultipleEditorsSelectedInGroupContext, ResourceSchemeContext } from '../../../common/contextkeys.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { Keybinding, logicalKey } from '../../../../base/common/keybindings.js';
import { ExplorerFolderContext } from '../common/files.js';
import { ExplorerFocusedContext, IExplorerService } from '../browser/files.js';
import { revealResourcesInOS } from './fileCommands.js';
import { resolveFileResource } from '../browser/fileCommands.js';

export const REVEAL_IN_OS_COMMAND_ID = 'revealFileInOS';
export const REVEAL_ACTIVE_FILE_IN_OS_COMMAND_ID = 'workbench.action.files.revealActiveFileInWindows';

class DesktopFileDownloadService implements IDesktopFileDownloadService {
	declare readonly _serviceBrand: undefined;
	constructor(@IMainProcessService private readonly main: IMainProcessService) { }

	save(name: string, transfer: (target: ILocalFileDownload) => Promise<void>, options?: IDesktopFileDownloadOptions): Promise<URI | undefined> {
		return saveFileDownload(this.main.getChannel(LOCAL_FILE_SYSTEM_CHANNEL_NAME), name, transfer, options);
	}
}

registerSingleton(IDesktopFileDownloadService, DesktopFileDownloadService, InstantiationType.Delayed);

if (isMacintosh) {
	const localFile = ContextKeyExpr.and(ContextKeyExpr.has('ashExplorerHasResource'), ExplorerFolderContext.isEqualTo(false), ResourceSchemeContext.isEqualTo(Schemas.file));
	registerAction2(class QuickLookAction extends Action2 {
		constructor() {
			super({
				id: 'explorer.quickLook', title: localize2('files.quickLook', 'Quick Look'),
				keybinding: { primary: Keybinding.single(logicalKey('y', { primaryKey: true })), when: ContextKeyExpr.and(ExplorerFocusedContext.isEqualTo(true), localFile) },
				menu: [{ id: MenuId.ExplorerContext, when: localFile, group: 'navigation', order: 21 }],
			});
		}

		override async run(accessor: ServicesAccessor, arg?: unknown): Promise<void> {
			const resource = arg === undefined ? accessor.get(IExplorerService).getContext()[0]?.resource : resolveFileResource(accessor, arg);
			if (resource?.scheme === Schemas.file && !resource.authority) await accessor.get(INativeHostService).previewFile(resource.fsPath);
		}
	});
}

function revealLabel(): ILocalizedString {
	return isWindows
		? localize2({ bundle: 'ash', key: 'files.revealInWindows' }, 'Reveal in File Explorer')
		: isMacintosh
			? localize2({ bundle: 'ash', key: 'files.revealInMac' }, 'Reveal in Finder')
			: localize2({ bundle: 'ash', key: 'files.revealInLinux' }, 'Open Containing Folder');
}

registerAction2(class RevealFileInOSAction extends Action2 {
	constructor() {
		super({
			id: REVEAL_IN_OS_COMMAND_ID,
			title: revealLabel(),
			precondition: ContextKeyExpr.not(MultipleEditorsSelectedInGroupContext.key),
			f1: true,
			menu: [
				{ id: MenuId.ExplorerContext, when: ContextKeyExpr.and(ContextKeyExpr.has('ashExplorerHasResource'), ResourceSchemeContext.isEqualTo(Schemas.file)), group: 'navigation', order: 20 },
				{ id: MenuId.EditorTitleContext, when: ResourceSchemeContext.isEqualTo(Schemas.file), group: '2_files', order: 40 },
			],
		});
	}

	override run(accessor: ServicesAccessor, resource?: unknown): Promise<void> {
		if (resource !== undefined) {
			return revealResourcesInOS([resolveFileResource(accessor, resource)], accessor.get(INativeHostService), accessor.get(IWorkspaceContextService));
		}
		const selected = accessor.get(IExplorerService).getContext().map(item => item.resource);
		const active = accessor.get(IEditorService).activeEditor?.resource;
		const resources = selected.length > 0 ? selected : active ? [active] : [];
		return revealResourcesInOS(resources, accessor.get(INativeHostService), accessor.get(IWorkspaceContextService));
	}
});

registerAction2(class RevealActiveFileInOSAction extends Action2 {
	constructor() {
		super({
			id: REVEAL_ACTIVE_FILE_IN_OS_COMMAND_ID,
			title: revealLabel(),
			f1: true,
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		const active = accessor.get(IEditorService).activeEditor?.resource;
		return revealResourcesInOS(active ? [active] : [], accessor.get(INativeHostService), accessor.get(IWorkspaceContextService));
	}
});
