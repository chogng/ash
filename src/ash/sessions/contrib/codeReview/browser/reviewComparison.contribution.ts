import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import type { IChatWidgetRequest } from '../../../../workbench/contrib/sessions/browser/chat/chatWidgetModel.js';
import type { Thread } from '../../../../workbench/services/chat/common/chatService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { isHTMLElement } from '../../../../base/browser/dom.js';
import { localize, localize2 } from '../../../../nls.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IsSessionsWindowContext } from '../../../../workbench/common/contextkeys.js';
import { ChatResponseActionContext } from '../../../../workbench/contrib/chat/browser/chat.js';
import { ChatContextKeys } from '../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { codeReviewRequestPrefix, ICodeReviewService } from './codeReviewService.js';
import { ReviewComparisonEditor, reviewComparisonFocusedContext } from './reviewComparisonEditor.js';
import { reviewComparisonResource, reviewComparisonScheme } from './reviewComparisonInput.js';

const canReviewChanges = ContextKeyExpr.and(IsSessionsWindowContext.isEqualTo(true), AgentWindowModeContext.isEqualTo('code'));
const title = localize2('sessions.codeReview.reviewChanges', 'Review Changes');

registerEditorPane({
	id: ReviewComparisonEditor.ID,
	name: 'Code Review',
	canOpen: input => input.resource.scheme === reviewComparisonScheme ? EditorPaneMatch.Default : EditorPaneMatch.None,
	createInput: source => ({ ...source, label: localize('sessions.codeReview.title', 'Code Review'), readOnly: true, getIcon: () => Lxicon.codeReview }),
	create: options => options.instantiationService!.createInstance(ReviewComparisonEditor, undefined),
});

for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
	AccessibleViewRegistry.register({
		type, name: `sessionsCodeReview.${type}`, priority: 125, when: ContextKeyExpr.has(reviewComparisonFocusedContext),
		getProvider: accessor => {
			const pane = accessor.get(IEditorPart).activePane;
			if (!(pane instanceof ReviewComparisonEditor)) return undefined;
			const focused = pane.getContainer()?.ownerDocument.activeElement;
			return new AccessibleContentProvider(AccessibleViewProviderId.DiffEditor, { type }, () => type === AccessibleViewType.View
				? pane.getAccessibleContent()
				: localize('sessions.codeReview.help', 'On a comparison line, press Control+Alt+M (Command+Option+M on macOS) to open a comment. You can also select code and start typing a comment. Use the comparison and file pickers to change scope or jump to a file. When available, symbol changes for the focused file appear above the comments and in Accessible View. Mark a file Seen to fold it. Save each draft, then choose Send to Code Review to send the comments in a new thread. The comments list jumps to the original code. View Latest returns from a saved comparison.'),
				() => { if (isHTMLElement(focused) && focused.isConnected) focused.focus(); else pane.focus(); },
				AccessibilityVerbositySettingId.DiffEditor);
		},
	});
}

registerAction2(class OpenReviewComparisonAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.openCodeReview', title, icon: Lxicon.codeReview, f1: true,
			precondition: canReviewChanges,
		});
	}

	public override async run(accessor: ServicesAccessor): Promise<void> {
		if (!accessor.get(IContextKeyService).contextMatchesRules(canReviewChanges)) return;
		const selection = accessor.get(ISessionsService).codeHost.selection.get();
		const target = selection?.kind === 'session'
			? { sessionId: selection.active.session.sessionId, threadId: selection.active.threadId }
			: undefined;
		await accessor.get(IEditorService).openEditor({
			resource: reviewComparisonResource(target),
		}, { pinned: true, revealIfOpened: true, forceReload: true });
	}
});

registerAction2(class OpenResponseReviewComparisonAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.openResponseCodeReview',
			title: localize2('sessions.codeReview.comments', 'Review comments'),
			icon: Lxicon.comment,
			menu: {
				id: MenuId.ChatMessageFooter, group: 'navigation', order: 15,
				when: ContextKeyExpr.and(ChatContextKeys.messageActionSurface.isEqualTo('code'), ContextKeyExpr.regex(ChatContextKeys.responseRequestClientId.key, new RegExp(`^${codeReviewRequestPrefix}`))),
			},
		});
	}

	public override async run(accessor: ServicesAccessor, context?: unknown): Promise<void> {
		if (!(context instanceof ChatResponseActionContext) || !context.visible || context.surface !== 'code') return;
		const { feedbackSource: target, requestClientId: id } = context.item;
		if (!target || !id?.startsWith(codeReviewRequestPrefix)) return;
		const snapshot = accessor.get(ICodeReviewService).snapshotForMessage(target, id);
		if (!snapshot) throw new Error(localize('sessions.codeReview.missing', 'This review snapshot is unavailable.'));
		await accessor.get(IEditorService).openEditor({
			resource: reviewComparisonResource(snapshot.source, snapshot.batch.id),
		}, { pinned: true, revealIfOpened: true });
	}
});

function validateReviewerRequest({ contexts, skills }: Pick<IChatWidgetRequest, 'contexts' | 'skills'>, thread?: Thread): void {
	if (contexts?.length || skills?.length) {
		throw new Error(localize('sessions.bots.reviewerTextOnly', 'Send a text message to Reviewer without attachments or skills.'));
	}
	if (thread?.turns.some(turn => turn.status !== 'completed' && turn.status !== 'failed' && turn.status !== 'interrupted')) {
		throw new Error(localize('sessions.bots.reviewerBusy', 'Wait for Reviewer to finish before sending another message.'));
	}
}

registerWorkbenchContribution('sessions.contrib.codeReview.replies', WorkbenchPhase.BlockRestore, accessor => {
	const reviews = accessor.get(ICodeReviewService);
	return accessor.get(ISessionsManagementService).registerThreadRequestHandler({
		ownsThread: thread => reviews.isReviewerThread(thread),
		validate: validateReviewerRequest,
		submit: (thread, { text, commandId }) => reviews.continueReview(thread, text, commandId),
	});
});
