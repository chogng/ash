import { Emitter } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import type { IWorkbenchContribution } from '../../../../workbench/common/contributions.js';
import { BrowserEditorInput } from '../../../../workbench/contrib/browserView/common/browserEditorInput.js';
import { IBrowserViewWorkbenchService } from '../../../../workbench/contrib/browserView/common/browserView.js';
import type { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { AgentWindowModeContext, SessionBrowserTabsAvailableContext } from '../../../common/contextkeys.js';
import { IAgentWindowService } from '../../../services/agentWindow/common/agentWindowService.js';

/** Chat browser editors use the same retained group as the rest of the conversation UI. */
export class ChatBrowserView extends Disposable implements IWorkbenchContribution {
	public static readonly ID = 'sessions.contrib.browserTabs';

	constructor(
		@IAgentWindowService entries: IAgentWindowService,
		@IBrowserViewWorkbenchService browsers: IBrowserViewWorkbenchService,
		@IContextKeyService contexts: IContextKeyService,
	) {
		super();
		const changed = this._register(new Emitter<void>());
		this._register(browsers.registerContextualFilter({
			include: (input, context) => context.activeSessionId === undefined && contexts.getValue(AgentWindowModeContext.key) === 'chat'
				? entries.isConversationEditor(input.resource, true) : !entries.isConversationEditor(input.resource),
			onDidChange: changed.event,
		}));
		this._register(browsers.registerOpenHandler({
			resolveOpenTarget: (owner, target) => owner.type === 'user' && typeof target !== 'object'
				? entries.resolveConversationBrowserTarget() : undefined,
			resolveEditorOpenOptions: (_input, owner, options, target) => {
				if (owner.type === 'agent' && contexts.getValue(AgentWindowModeContext.key) === 'chat') return false;
				if (typeof target === 'object' && entries.isConversationBrowserGroup(target.groupId)
					&& !entries.isConversationBrowserGroup(target.groupId, true)) {
					// A popup or external link can finish after its conversation has gone into the background.
					return { ...options, inactive: true, preserveFocus: true };
				}
				return undefined;
			},
		}));
		const available = SessionBrowserTabsAvailableContext.bindTo(contexts);
		this._register(toDisposable(() => available.reset()));
		this._register(autorun(reader => {
			available.set(entries.conversationBrowserContext.read(reader) !== undefined);
			changed.fire();
		}));
	}
}

export async function openChatBrowserTab(
	initialUrl: string,
	entries: IAgentWindowService,
	browsers: IBrowserViewWorkbenchService,
	editors: IEditorService,
	reuseExisting = false,
): Promise<boolean> {
	let opened = false;
	await entries.openConversationBrowser(async target => {
		const existing = reuseExisting ? entries.conversationEditors.find((input): input is BrowserEditorInput =>
			input instanceof BrowserEditorInput && input.model?.state.url === initialUrl) : undefined;
		if (existing) await editors.openEditor(existing, { pinned: true }, target);
		else await browsers.createBrowserView({ initialUrl, owner: { type: 'user' } }, undefined, { target });
		opened = true;
	});
	return opened;
}
