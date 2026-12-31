import { CancellationToken } from '../../../../base/common/cancellation.js';
import { extUri } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { ICodeEditorService } from '../../../../editor/browser/services/codeEditorService.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IsSessionsWindowContext, WorkspaceFolderCountContext } from '../../../common/contextkeys.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IShareService } from '../common/share.js';
import { ShareProviderCountContext, ShareService } from './shareService.js';

registerSingleton(IShareService, ShareService, InstantiationType.Delayed);

registerAction2(class ShareAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.share',
			title: localize2('share.action', 'Share…'),
			f1: true,
			precondition: ContextKeyExpr.and(
				ContextKeyExpr.has(ShareProviderCountContext.key),
				ContextKeyExpr.has(WorkspaceFolderCountContext.key),
				ContextKeyExpr.not(IsSessionsWindowContext.key),
			),
		});
	}

	override async run(accessor: ServicesAccessor, resource?: unknown): Promise<void> {
		const resourceUri = URI.isUri(resource) ? resource : accessor.get(IEditorService).activeEditor?.resource
			?? accessor.get(IWorkspaceContextService).getWorkspace().folders[0]?.uri;
		if (!resourceUri) return;
		const editor = accessor.get(ICodeEditorService).getActiveCodeEditor();
		const selection = editor && extUri.isEqual(editor.getModel()?.uri, resourceUri) ? editor.getSelection() ?? undefined : undefined;
		const clipboard = accessor.get(IClipboardService);
		const notifications = accessor.get(INotificationService);
		const result = await accessor.get(IShareService).provideShare({ resourceUri, selection }, CancellationToken.None);
		if (!result) return;
		await clipboard.writeText(result.toString());
		notifications.info(typeof result === 'string' ? localize('share.textCopied', 'Text copied to clipboard.') : localize('share.linkCopied', 'Link copied to clipboard.'));
	}
});
