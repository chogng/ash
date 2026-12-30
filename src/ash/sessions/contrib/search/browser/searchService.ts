import { ISessionDraftsService } from '../../../../workbench/contrib/sessions/browser/sessionDraftsService.js';
import { Disposable, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { derived, observableValue, type IObservable } from '../../../../base/common/observable.js';
import { createServiceIdentifier, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IAutomationService } from '../../../../workbench/services/automation/common/automationService.js';
import { IAutomationDialogService } from '../../../../workbench/contrib/chat/common/automations/automationDialogService.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { getSessionWindowMode, type SessionId } from '../../../../workbench/services/sessions/common/session.js';
import { SHOW_ASH_CHAT_COMMAND } from '../../../../workbench/services/sessions/common/chatWorkspace.js';
import { SessionsSearchPicker } from './searchPicker.js';
import type { SearchResult, SearchTarget } from './searchModel.js';

export interface ISessionsSearchService {
	readonly _serviceBrand: undefined;
	registerSource(results: IObservable<readonly SearchResult[]>, refresh?: () => Promise<void>): IDisposable;
	show(): Promise<void>;
	focus(): void;
}

export const ISessionsSearchService = createServiceIdentifier<ISessionsSearchService>('sessionsSearchService');

/** One independent search surface per Sessions window, disposed with that window's service scope. */
export class SessionsSearchService extends Disposable implements ISessionsSearchService {
	declare readonly _serviceBrand: undefined;
	private readonly active = this._register(new MutableDisposable<SessionsSearchPicker>());
	private readonly sources = observableValue<readonly { results: IObservable<readonly SearchResult[]>; refresh?: () => Promise<void>; }[]>(this, []);
	private readonly sourceResults = derived(reader => this.sources.read(reader).flatMap(source => source.results.read(reader)));

	constructor(
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@ILayoutService private readonly layout: ILayoutService,
		@ISessionDraftsService private readonly drafts: ISessionDraftsService,
		@ISessionsService private readonly sessions: ISessionsService,
		@ISessionsManagementService private readonly sessionCatalog: ISessionsManagementService,
		@IAutomationService private readonly automations: IAutomationService,
		@IAutomationDialogService private readonly automationDialogs: IAutomationDialogService,
		@ICommandService private readonly commands: ICommandService,
	) { super(); }

	/** Contributions retain their own catalogues; Search reads them only while its model is alive. */
	registerSource(results: IObservable<readonly SearchResult[]>, refresh?: () => Promise<void>): IDisposable {
		const source = { results, refresh };
		this.sources.set([...this.sources.get(), source]);
		return toDisposable(() => this.sources.set(this.sources.get().filter(candidate => candidate !== source)));
	}

	async show(): Promise<void> {
		if (this.active.value) { this.focus(); return; }
		const createPicker = () => this.instantiation.createInstance(SessionsSearchPicker, this.layout.activeContainer, this.sourceResults,
			(sessionId: SessionId, isCurrent: () => boolean) => this.restore(sessionId, isCurrent));
		const refresh = () => Promise.allSettled(this.sources.get().map(source => source.refresh?.()));
		let picker = this.active.value = createPicker();
		let target;
		try {
			target = await picker.show(refresh);
			while (target?.kind === 'session') {
				const navigation = this.sessionCatalog.navigationRevision;
				try {
					await this.sessionCatalog.resolveSessions?.([target.sessionId]);
					if (this.sessionCatalog.navigationRevision !== navigation || picker.isDisposed) return;
					if (target.chat && CommandsRegistry.hasCommand(SHOW_ASH_CHAT_COMMAND)) {
						if (await this.commands.executeCommand(SHOW_ASH_CHAT_COMMAND) !== false) this.sessions.selectChatThread(target.sessionId, target.threadId);
						return;
					}
					await this.sessions.openSession(target.sessionId, target.threadId, target.chat ? undefined : { reveal: 'code' });
					// A catalog change can remove the target before navigation reaches selection.
					if (this.sessionCatalog.navigationRevision !== navigation) return;
				} catch (error) {
					if (isCancellationError(error)) return;
				}
				if (picker.isDisposed) return;
				const retry = picker.state;
				picker = this.active.value = createPicker();
				target = await picker.show(refresh, retry);
			}
		} finally { this.active.clear(); }
		// Close the modal and release its model before handing focus to a domain page.
		switch (target?.kind) {
			case 'contributed': await target.open(); break;
			case 'draft': await this.drafts.open(target.id); break;
			case 'project': await this.commands.executeCommand('sessions.open.projects', target.id); break;
			case 'automation': {
				const plan = this.automations.getAutomation(target.id);
				if (plan) { await this.automationDialogs.showAutomationDialog({ existing: plan }); }
				break;
			}
			case 'newSession': await this.commands.executeCommand('sessions.newSession'); break;
			case 'projects': await this.commands.executeCommand('sessions.open.projects', undefined, 'search'); break;
		}
	}

	private async restore(sessionId: SessionId, isCurrent: () => boolean): Promise<Extract<SearchTarget, { kind: 'session'; }> | undefined> {
		const navigation = this.sessionCatalog.navigationRevision;
		await this.sessionCatalog.unarchiveSession(sessionId);
		if (!isCurrent() || this.sessionCatalog.navigationRevision !== navigation) return undefined;
		const session = this.sessionCatalog.getSession(sessionId);
		const root = session?.chats.get().find(thread => thread.origin.get().type === 'root' && thread.isArchived.get() === false);
		if (!session || !root) throw new Error('The restored session has no active root conversation');
		return { kind: 'session', sessionId, threadId: root.threadId, ...(getSessionWindowMode(session) === 'chat' && { chat: true }) };
	}

	focus(): void { this.active.value?.focus(); }
}
