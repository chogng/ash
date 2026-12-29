import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { ConfigurationScope, Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IsSessionsWindowContext } from '../../../../workbench/common/contextkeys.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { NEW_FILE_TAB_COMMAND_ID } from '../../../../workbench/contrib/sessions/common/sessionCommands.js';
import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { EditorParts } from '../../../browser/parts/editorParts.js';
import { IAgentWorkbenchLayoutService } from '../../../browser/workbench.js';
import { SESSIONS_FILES_CONTAINER_ID } from '../../files/browser/files.contribution.js';
import { registerEditorComments } from '../../../../workbench/contrib/comments/browser/commentsWorkbench.js';
import { commentLocation, CommentsPanel } from '../../../../workbench/contrib/comments/browser/commentsView.js';
import { COMMENTS_VIEW_ID, ICommentService, localOwner } from '../../../../workbench/contrib/comments/common/commentService.js';
import { IChatSessionNavigationService } from '../../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { SessionsViewRegistry } from '../../../common/views.js';
import { agentWindowCommentsSetting } from '../common/comments.js';

const description = localize('sessions.comments.editor.description', 'Show editor comments in the Agent Window. Changes, pull request and plan reviews keep their own review tools.');
Registry.as<IConfigurationRegistry>(Extensions.Configuration).deltaConfiguration({
	addedConfigurations: [{
		id: 'chat', title: localize('sessions.comments.title', 'Comments'),
		properties: {
			[agentWindowCommentsSetting]: {
				type: 'boolean', default: false, scope: ConfigurationScope.APPLICATION, tags: ['experimental'], description,
				ashSetting: { valueType: 'boolean', title: localize('sessions.comments.editor', 'Editor comments in the Agent Window'), description },
			},
		},
	}],
});

// The Agent Window docks the Files container inside the current file group.
SessionsViewRegistry.registerStaticViews(SESSIONS_FILES_CONTAINER_ID, [{
	id: COMMENTS_VIEW_ID, title: localize('sessions.comments.title', 'Comments'), order: 2, canMoveView: false,
	when: ContextKeyExpr.has('sessions.comments.visible'), ctorDescriptor: new SyncDescriptor(CommentsPanel),
}]);

registerWorkbenchContribution('sessions.contrib.comments', WorkbenchPhase.BlockStartup, accessor => {
	const views = accessor.get(IViewsService);
	const editors = accessor.get(IEditorPart);
	const layout = accessor.get(IAgentWorkbenchLayoutService);
	const commands = accessor.get(ICommandService);
	const context = accessor.get(IContextKeyService);
	return views.registerViewOpener(COMMENTS_VIEW_ID, async () => {
		context.setContext('sessions.comments.visible', true);
		if (editors instanceof EditorParts && editors.mainPart.fileGroups.length) {
			layout.showPart('editor');
			editors.mainPart.showDetails();
		} else {
			await commands.executeCommand(NEW_FILE_TAB_COMMAND_ID);
		}
		views.getActiveViewPaneContainerWithId(SESSIONS_FILES_CONTAINER_ID)?.openView(COMMENTS_VIEW_ID, false);
	});
});
registerEditorComments(agentWindowCommentsSetting);

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'sessions.comments.askAsh',
			title: localize2('sessions.comments.askAsh', 'Comments: Ask Ash About Open File Comments'),
			f1: true, precondition: ContextKeyExpr.and(IsSessionsWindowContext.isEqualTo(true), ContextKeyExpr.notEquals(`config.${ChatAIDisabledSettingId}`, true)),
		});
	}
	override async run(accessor: ServicesAccessor): Promise<void> {
		const resource = accessor.get(IEditorService).activeEditor?.resource;
		const comments = accessor.get(ICommentService);
		const threads = resource && comments.getDocumentComments(resource).filter(thread => thread.owner === localOwner && !thread.resolved);
		if (!threads?.length) {
			accessor.get(INotificationService).info(localize('sessions.comments.noOpen', 'The active file has no open local comments.'));
			return;
		}
		const text = threads.map(thread => [commentLocation(thread), ...thread.messages.map(message => message.body)].join('\n')).join('\n\n');
		await accessor.get(IChatSessionNavigationService).appendToActiveDraft(text + '\n');
	}
});
