import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IEditorPart } from '../../../../browser/parts/editor/editorPart.js';
import { ActiveEditorContext } from '../../../../common/contextkeys.js';
import { CHAT_DEBUG_HAS_ACTIVE_SESSION } from '../../common/chatDebugService.js';
import type { ChatDebugEditor } from '../chatDebug/chatDebugEditor.js';
import type { URI } from '../../../../../base/common/uri.js';
import { ExportChatDebugLogCommandId, ImportChatDebugLogCommandId, OpenChatDebugCommandId, OpenChatDebugForSessionCommandId } from '../../common/chatDebug.js';
import { chatDebugEditorId, createChatDebugInput, createChatDebugResource, createChatDebugSessionResource, type ChatDebugSessionTarget } from '../chatDebug/chatDebugEditorInput.js';
import { localize2 } from '../../../../../nls.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { type ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IChatSessionNavigationService } from '../../../../services/chat/common/chatSessionNavigationService.js';

/** Registers the home and session actions for Agent Debug Logs. */
export function registerChatOpenAgentDebugPanelAction(): void {
	registerAction2(class OpenAgentDebugPanelForSessionAction extends Action2 {
		constructor() {
			super({ id: OpenChatDebugForSessionCommandId, title: localize2('chatDebug.showForSession', 'Show Agent Debug Logs'), f1: true });
		}
		override async run(accessor: ServicesAccessor, target?: ChatDebugSessionTarget, filter?: string): Promise<void> {
			const location = target ?? accessor.get(IChatSessionNavigationService).getActiveConversation();
			await openChatDebug(accessor, createChatDebugSessionResource(location, filter));
		}
	});

	registerAction2(class OpenAgentDebugPanelAction extends Action2 {
		constructor() {
			super({
				id: OpenChatDebugCommandId,
				title: localize2('chatDebug.openViewer', 'Open Agent Debug Logs'),
				category: localize2('debugLogs.developer', 'Developer'),
				f1: true,
			});
		}

		public override async run(accessor: ServicesAccessor): Promise<void> {
			await openChatDebug(accessor, createChatDebugResource());
		}
	});

	async function openChatDebug(accessor: ServicesAccessor, resource: URI): Promise<void> {
		await accessor.get(IEditorService).openEditor(createChatDebugInput(resource), { pinned: true });
	}
}

function activeChatDebugEditor(editors: IEditorPart): ChatDebugEditor | undefined {
	const pane = editors.activePane;
	return pane?.id === chatDebugEditorId ? pane as ChatDebugEditor : undefined;
}

/** The two windows share file actions and open the viewer through their own navigation. */
export function registerChatDebugFileActions(): void {
	registerAction2(class ImportAgentDebugLogAction extends Action2 {
		constructor() {
			super({
				id: ImportChatDebugLogCommandId,
				title: localize2('chat.importAgentDebugLog.label', 'Import Agent Debug Log...'),
				category: localize2('debugLogs.developer', 'Developer'),
				f1: true,
			});
		}

		public override async run(accessor: ServicesAccessor): Promise<void> {
			const editors = accessor.get(IEditorPart);
			if (!activeChatDebugEditor(editors)) {
				await accessor.get(ICommandService).executeCommand(OpenChatDebugCommandId);
			}
			activeChatDebugEditor(editors)?.importAgentDebugLog();
		}
	});

	registerAction2(class ExportAgentDebugLogAction extends Action2 {
		constructor() {
			super({
				id: ExportChatDebugLogCommandId,
				title: localize2('chat.exportAgentDebugLog.label', 'Export Agent Debug Log...'),
				category: localize2('debugLogs.developer', 'Developer'),
				precondition: ContextKeyExpr.and(ActiveEditorContext.isEqualTo(chatDebugEditorId), CHAT_DEBUG_HAS_ACTIVE_SESSION.isEqualTo(true)),
				f1: true,
			});
		}

		public override async run(accessor: ServicesAccessor): Promise<void> {
			await activeChatDebugEditor(accessor.get(IEditorPart))?.exportAgentDebugLog();
		}
	});
}
