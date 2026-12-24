import { addDisposableListener, getActiveDocument } from '../../../../base/browser/dom.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { IBrowserViewWorkbenchService } from '../../../../workbench/contrib/browserView/common/browserView.js';
import { ChatContextKeys } from '../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import type { IChatSessionItemController } from '../../../../workbench/contrib/chat/common/chatSessionsService.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { SHOW_ASH_CHAT_COMMAND } from '../../../../workbench/services/sessions/common/chatWorkspace.js';
import { ActivityBarItemContext, AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { IAgentWindowService } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { openChatBrowserTab } from '../../../../workbench/contrib/sessions/browser/chat/chatBrowserTab.js';

const enabled = ContextKeyExpr.and(AgentWindowModeContext.isEqualTo('chat'), ChatContextKeys.enabled.isEqualTo(true));
const menu = {
	id: Menus.ActivityBarContext, group: 'navigation',
	when: ContextKeyExpr.and(ActivityBarItemContext.isEqualTo('sessions.newSession'), enabled),
};

type ArchiveProvider = Pick<IChatSessionItemController, 'title' | 'icon'> & { readonly archive: NonNullable<IChatSessionItemController['archive']>; };

/** Native controls choose the file, display the destination and perform navigation.
 * The local reader receives only the selected bytes, never a path or browser access. */
export class ChatArchiveActions extends Disposable {
	private readonly controller = new AbortController();
	private busy = false;

	constructor(
		private readonly provider: ArchiveProvider,
		command: string,
		@IAgentWindowService private readonly entries: IAgentWindowService,
		@IBrowserViewWorkbenchService private readonly browsers: IBrowserViewWorkbenchService,
		@IEditorService private readonly editors: IEditorService,
		@IOpenerService private readonly opener: IOpenerService,
		@IDialogService private readonly dialogs: IDialogService,
		@INotificationService private readonly notifications: INotificationService,
		@IProgressService private readonly progress: IProgressService,
		@IContextKeyService private readonly contexts: IContextKeyService,
		@ICommandService private readonly commands: ICommandService,
	) {
		super();
		this._register(toDisposable(() => this.controller.abort()));
		const actions = [
			{ id: command, title: localize2('sessions.archive.open', 'Open {0}', provider.title), menu, run: () => this.open() },
			{ id: command + '.import', title: localize2('sessions.archive.import', 'Import {0} history…', provider.title), menu, run: () => this.importHistory() },
			{ id: command + '.clear', title: localize2('sessions.archive.clear', 'Clear imported {0} history…', provider.title), run: () => this.clear() },
		];
		for (const action of actions) {
			this._register(registerAction2(class ArchiveAction extends Action2 {
				constructor() { super({ id: action.id, title: action.title, icon: provider.icon, precondition: enabled, menu: action.menu, f1: true }); }
				run() { return action.run(); }
			}));
		}
	}

	private get active(): boolean {
		return !this.isDisposed && this.contexts.contextMatchesRules(enabled);
	}

	async open(sessionId?: string, current: () => boolean = () => true): Promise<void> {
		if (!this.active || this.busy || !current()) return;
		this.busy = true;
		try {
			const target = await this.provider.archive.location(sessionId, this.controller.signal);
			if (!this.active || !current()) return;
			const choice = await this.dialogs.prompt({
				custom: true,
				message: localize('sessions.archive.openSite', 'Open {0} in a browser?', this.provider.title),
				detail: target.href, detailPresentation: 'resource',
				buttons: [
					{ label: localize('sessions.archive.internal', 'Open in Ash'), run: () => 'ash' },
					{ label: localize('sessions.archive.external', 'Open in Default Browser'), run: () => 'external' },
				],
				cancelButton: localize('sessions.archive.cancel', 'Cancel'),
			});
			if (!this.active || !current()) return;
			if (choice.result === 'external') {
				await this.opener.open(URI.parse(target.href), { openExternal: true, allowCommands: false, allowContributedOpeners: false });
			} else if (choice.result === 'ash') {
				if (!this.entries.conversationBrowserContext.get()) await this.commands.executeCommand(SHOW_ASH_CHAT_COMMAND);
				if (!this.active || !current()) return;
				if (!await openChatBrowserTab(target.href, this.entries, this.browsers, this.editors, true)) throw new Error();
			}
		} catch {
			if (this.active && current()) this.notifications.error(localize('sessions.archive.openFailed', 'Could not open {0}. Check that the plugin is running.', this.provider.title));
		} finally {
			this.busy = false;
		}
	}

	private pickFiles(): Promise<readonly File[]> {
		const document = getActiveDocument();
		return new Promise((resolve, reject) => {
			const input = document.createElement('input');
			input.type = 'file';
			input.accept = '.json';
			input.multiple = true;
			input.hidden = true;
			document.body.append(input);
			const lifetime = new DisposableStore();
			const finish = (files: readonly File[]) => { lifetime.dispose(); resolve(files); };
			const abort = () => finish([]);
			this.controller.signal.addEventListener('abort', abort, { once: true });
			lifetime.add(toDisposable(() => {
				input.remove();
				this.controller.signal.removeEventListener('abort', abort);
			}));
			lifetime.add(addDisposableListener(input, 'change', () => finish([...input.files ?? []])));
			lifetime.add(addDisposableListener(input, 'cancel', abort));
			try { input.click(); }
			catch (error) { lifetime.dispose(); reject(error); }
		});
	}

	private async importHistory(): Promise<void> {
		if (!this.active || this.busy) return;
		this.busy = true;
		const cancel = new AbortController();
		const signal = AbortSignal.any([this.controller.signal, cancel.signal]);
		try {
			const files = await this.pickFiles();
			if (!files.length || !this.active) return;
			if (files.some(file => !/\.json$/iu.test(file.name) || !file.size)
				|| files.length > 64 || files.reduce((total, file) => total + file.size, 0) > 64 * 1024 * 1024) {
				this.notifications.warn(localize('sessions.archive.fileSize', 'Choose up to 64 nonempty JSON files totaling at most 64 MiB.'));
				return;
			}
			const result = await this.dialogs.confirm({
				custom: true, message: localize('sessions.archive.confirm', 'Import history with {0}?', this.provider.title),
				detail: localize('sessions.archive.details', 'The local plugin will read the contents of the selected JSON files ({0}). This replaces the previous import in this profile. It does not change online chats.', files.length),
				primaryButton: localize('sessions.archive.confirmButton', 'Import'),
			});
			if (!result.confirmed || !this.active) return;
			const count = await this.progress.withProgress({
				title: localize('sessions.archive.progress', 'Importing {0} history…', this.provider.title),
				location: ProgressLocation.Notification, delay: 300, cancellable: true,
			}, () => this.provider.archive.replace(files, signal), () => cancel.abort());
			if (!this.isDisposed) this.notifications.status(localize('sessions.archive.done', 'The Chat sidebar now shows {0} history ({1} imported).', this.provider.title, count), { hideAfter: 5000 });
		} catch {
			if (!signal.aborted) this.notifications.error(localize('sessions.archive.invalid', 'Could not import history. Select the exported chat JSON files and check that the plugin is running. The previous import was kept.'));
		} finally {
			this.busy = false;
		}
	}

	private async clear(): Promise<void> {
		if (!this.active || this.busy) return;
		this.busy = true;
		try {
			const result = await this.dialogs.confirm({
				custom: true, destructive: true,
				message: localize('sessions.archive.remove', 'Clear imported history from {0}?', this.provider.title),
				detail: localize('sessions.archive.removeDetails', 'This removes local copies in this profile. The original files and online chats stay unchanged.'),
				primaryButton: localize('sessions.archive.removeButton', 'Clear'),
			});
			if (this.active && result.confirmed) await this.provider.archive.clear(this.controller.signal);
		} catch {
			if (!this.isDisposed) this.notifications.error(localize('sessions.archive.removeFailed', 'Could not clear the imported history.'));
		} finally {
			this.busy = false;
		}
	}
}
