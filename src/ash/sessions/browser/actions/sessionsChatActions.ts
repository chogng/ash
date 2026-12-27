import { applyAgentHostCompletionAction } from '../../../workbench/contrib/chat/browser/agentHostCompletionAction.js';
import { localize2, localize } from '../../../nls.js';
import { DisposableStore } from '../../../base/common/lifecycle.js';
import { isRecord } from '../../../base/common/types.js';
import { Action2, registerAction2 } from '../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService, type IQuickPickItem } from '../../../platform/quickinput/common/quickInput.js';
import { ICommandService } from '../../../platform/commands/common/commands.js';
import { approvalModeDefinitions } from '../../../platform/agentHost/common/approvalModes.js';
import type { IChatWidgetModel } from '../../../workbench/contrib/chat/browser/widget/chatWidget.js';
import { ForkConversationAction, registerCodeRequestForkMenu } from '../../../workbench/contrib/chat/browser/actions/chatForkActions.js';
import { registerChatFocusActions } from '../../../workbench/contrib/chat/browser/actions/chatActions.js';
import { ChatConversationPageContext, CodeConversationPageContext } from '../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { resolveSessionThreadSelection } from '../../../workbench/contrib/sessions/browser/sessionActionsService.js';
import { ISessionProviderScopeService } from '../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import { ISessionsManagementService } from '../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { buildAgentHostSessionWorkspace } from '../../../workbench/contrib/sessions/common/agentHostSessionWorkspace.js';
import { readSessionRepository } from '../../../workbench/contrib/sessions/browser/views/sessionRepositoryGroups.js';

import { IDialogService } from '../../../platform/dialogs/common/dialogs.js';
import { ILanguageModelsService } from '../../../workbench/contrib/chat/common/languageModels.js';
import type { ModelReasoningEffort } from '../../../workbench/services/chat/common/modelCatalog.js';
import { ChatContextKeys } from '../../../workbench/contrib/chat/common/actions/chatContextKeys.js';

registerChatFocusActions(ContextKeyExpr.or(ChatConversationPageContext.isEqualTo(true), CodeConversationPageContext.isEqualTo(true))!);

registerAction2(class extends ForkConversationAction {
	protected override readonly target = 'thread' as const;

	constructor() {
		super({
			primaryWhen: ChatContextKeys.messageActionSurface.isEqualTo('chat'),
			secondaryWhen: ContextKeyExpr.notEquals(ChatContextKeys.messageActionSurface.key, 'chat'),
		});
	}

	override async run(accessor: ServicesAccessor, context?: unknown): Promise<void> {
		if (!isRecord(context) || !('destination' in context)) return super.run(accessor, context);
		const selection = resolveSessionThreadSelection(accessor.get(ISessionsManagementService), context);
		if (!selection) return;
		const { session, threadId } = selection.active;
		if (!session.getChat(threadId)?.capabilities.get().supportsFork) return;
		const source = { sessionId: session.sessionId, threadId };
		if (context.destination === 'chat') return this.runFork(accessor, source, { target: 'thread' });
		if (context.destination !== 'worktree') return;

		// A session fork provisions a separate checkout for Git sources, but can
		// also copy a plain directory. Check the actual Thread directory first.
		const scope = accessor.get(ISessionProviderScopeService).getScope(session.sessionId);
		return this.runFork(accessor, source, {
			target: 'session',
			validate: async ({ directory }) => {
				const workspace = buildAgentHostSessionWorkspace(directory);
				if (!workspace || !await readSessionRepository(scope, session.sessionId, workspace)) {
					throw new Error(localize('sessions.fork.gitRequired', 'A Git repository is required to branch a chat in a new worktree.'));
				}
			},
		});
	}
});
registerCodeRequestForkMenu();

for (const definition of approvalModeDefinitions) {
	const mode = definition.id;
	registerAction2(class SelectSessionApprovalMode extends Action2 {
		constructor() {
			super({
				id: `sessions.chat.permission.${mode}`,
				title: localize2({ bundle: 'ash', key: definition.label.key }, definition.label.text),
			});
		}

		override async run(accessor: ServicesAccessor, model: IChatWidgetModel): Promise<void> {
			const generation = model.composerGeneration;
			// The menu carries its own composer model, including when another pane is active.
			await applyAgentHostCompletionAction(mode, confirmation => accessor.get(IDialogService).confirm(confirmation),
				() => generation === model.composerGeneration && !model.inputState.aiDisabled,
				selected => model.selectApprovalMode?.(selected));
		}
	});
}

registerAction2(class SelectApprovalReviewModel extends Action2 {
	constructor() {
		super({ id: 'sessions.chat.permission.reviewModel', title: localize2({ bundle: 'ash', key: 'sessions.chat.permission.reviewModel' }, 'Review model…') });
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		const models = accessor.get(ILanguageModelsService);
		const input = accessor.get(IQuickInputService);
		const [selection, entries] = await Promise.all([models.readApprovalReviewModel(), models.listModels()]);
		const catalog = entries.filter(entry => entry.source);
		const identity = (connection: string, model: string) => JSON.stringify([connection, model]);
		const choice = await selectReviewItem(input, localize('sessions.chat.permission.reviewModel', 'Review model…'), [
			{ label: localize('sessions.chat.permission.reviewDefault', 'Automatic (connection default)'), id: 'automatic', description: localize('sessions.chat.permission.reviewDefaults', 'ChatGPT subscription: codex-auto-review; OpenAI API: GPT-6 Luna, low') },
			...catalog.map(entry => ({ label: entry.displayName, id: identity(entry.source!.connectionId, entry.model.model), description: entry.source!.connectionId })),
		], selection.type === 'explicit' ? identity(selection.connection ?? selection.model.provider, selection.model.model) : 'automatic');
		if (!choice) return;
		if (choice.id === 'automatic') { await models.setApprovalReviewModel({ type: 'automatic' }); return; }
		const entry = catalog.find(entry => identity(entry.source!.connectionId, entry.model.model) === choice.id);
		if (!entry?.source) return;
		const efforts = entry.supportedReasoningEfforts ?? [];
		const effort = await selectReviewItem(input, localize('sessions.chat.permission.reviewEffort', 'Review thinking effort'), [
			{ label: localize('sessions.chat.permission.reviewEffortDefault', 'Automatic (review default)'), id: 'automatic' },
			...efforts.map(option => ({ label: option.effort, id: option.effort, description: option.description ?? undefined })),
		], selection.type === 'explicit' ? selection.reasoningEffort : 'automatic');
		if (!effort) { return; }
		await models.setApprovalReviewModel({
			type: 'explicit', connection: entry.source.connectionId, model: { provider: entry.source.providerId, model: entry.model.model },
			...(effort.id !== 'automatic' ? { reasoningEffort: effort.id as ModelReasoningEffort } : {}),
		});
	}
});

interface ReviewPickItem extends IQuickPickItem { readonly id: string; }

function selectReviewItem(input: IQuickInputService, title: string, items: readonly ReviewPickItem[], selectedId?: string): Promise<ReviewPickItem | undefined> {
	return new Promise(resolve => {
		const disposables = new DisposableStore();
		const picker = disposables.add(input.createQuickPick<ReviewPickItem>());
		picker.placeholder = title;
		picker.ariaLabel = title;
		picker.items = items.map(item => ({ ...item, picked: item.id === selectedId }));
		disposables.add(picker.onDidAccept(() => {
			const item = picker.selectedItems[0];
			if (!item) return;
			resolve(item); picker.hide();
		}));
		disposables.add(picker.onDidHide(() => { resolve(undefined); disposables.dispose(); }));
		picker.show();
	});
}
