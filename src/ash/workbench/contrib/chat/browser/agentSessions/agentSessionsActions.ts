import { ISessionsListModelService } from '../../../sessions/browser/sessionsListModelService.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { IProgressService, ProgressLocation } from '../../../../../platform/progress/common/progress.js';
import { isRecord } from '../../../../../base/common/types.js';
import { IDialogService, type IConfirmationDialogOptions, type IConfirmationDialogResult } from '../../../../../platform/dialogs/common/dialogs.js';
import { IProfileStorageService, type RetainedDirectory } from '../../../../../platform/storage/common/profileStorageService.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../sessions/common/agentHostSessionsProvider.js';
import { parseSessionIdentity } from '../../../../services/sessions/common/session.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputService, type IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { IChatSessionNavigationService } from '../../../../services/chat/common/chatSessionNavigationService.js';
import { IAgentSessionActionsService, getAgentSessionId, ISessionArtifactLifecycle, type ISessionArtifactPlan } from './agentSessionsService.js';
import {
	ChatSessionArchiveActionWording,
	ChatSessionArchiveActionWordingSettingId,
	getChatSessionArchiveActionPresentation,
	getChatSessionArchiveActionWording,
	getChatSessionArchivedSectionLabel,
} from '../../../../../platform/chat/common/sessionArchiveActions.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { Action2, MenuId, MenusRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { Dimension } from '../../../../../base/browser/dom.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { IViewDescriptorService, ViewContainerLocation } from '../../../../common/views.js';
import { IPaneCompositePartService } from '../../../../services/panecomposite/browser/panecomposite.js';
import { IWorkbenchLayoutService, isHorizontal } from '../../../../services/layout/browser/layoutService.js';
import { CHAT_VIEW_ID, TOGGLE_AGENT_SESSIONS_SIDEBAR_COMMAND_ID } from '../../common/chat.js';
import { ChatConfiguration } from '../../common/constants.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import type { IChatViewPane } from '../chat.js';
import { AgentSessionsViewerOrientation } from './agentSessions.js';

export function registerAgentSessionsLayoutActions(): void {
	registerAction2(FocusAgentSessionsAction);
	for (const [orientation, id, title] of [
		['stacked', 'agentSessions.hideAgentSessionsSidebar', localize2('chat.sessions.orientation.stackCommand', 'Stack Agent Sessions Above Chat')],
		['sideBySide', 'agentSessions.showAgentSessionsSidebar', localize2('chat.sessions.orientation.sidebarCommand', 'Show Agent Sessions Sidebar')],
	] as const) {
		registerAction2(class extends Action2 {
			constructor() {
				super({ id, title, precondition: ChatContextKeys.enabled.isEqualTo(true), f1: true });
			}
			override async run(accessor: ServicesAccessor): Promise<void> {
				const configuration = accessor.get(IConfigurationService);
				const resize = prepareChatResize(accessor);
				const view = await accessor.get(IViewsService).openView<IChatViewPane>(CHAT_VIEW_ID, false);
				if (!view) {
					return;
				}
				const target = orientation === 'sideBySide' ? AgentSessionsViewerOrientation.SideBySide : AgentSessionsViewerOrientation.Stacked;
				const previousDimensions = view.getLastDimensions(target);
				await configuration.updateValue(ChatConfiguration.ChatViewSessionsOrientation, orientation, ConfigurationTarget.USER_LOCAL);
				if (target === AgentSessionsViewerOrientation.SideBySide && view.getSessionsViewerOrientation() !== target) {
					view.toggleSessionsSidebar();
				}
				resize(view, target, previousDimensions?.width);
			}
		});
	}


	registerAction2(class ToggleAgentSessionsSidebarAction extends Action2 {
		constructor() {
			super({
				id: TOGGLE_AGENT_SESSIONS_SIDEBAR_COMMAND_ID,
				title: localize2('chat.sessions.showSidebar', 'Show Agent Sessions'),
				tooltip: localize2('chat.sessions.showSidebar', 'Show Agent Sessions'),
				icon: Lxicon.layoutSidebarRightOff,
				toggled: {
					condition: ChatContextKeys.agentSessionsViewerOrientation.isEqualTo(AgentSessionsViewerOrientation.SideBySide),
					title: localize2('chat.sessions.hideSidebar', 'Hide Agent Sessions'),
					tooltip: localize2('chat.sessions.hideSidebar', 'Hide Agent Sessions'),
					icon: Lxicon.layoutSidebarRight,
				},
				menu: [
					{
						id: MenuId.ChatTitleLayout,
						group: 'navigation',
						order: 1,
					},
				],
				f1: true,
			});
		}

		override async run(accessor: ServicesAccessor): Promise<void> {
			const configuration = accessor.get(IConfigurationService);
			const resize = prepareChatResize(accessor);
			const view = await accessor.get(IViewsService).openView<IChatViewPane>(CHAT_VIEW_ID, false);
			if (!view) {
				return;
			}
			const target = view.getSessionsViewerOrientation() === AgentSessionsViewerOrientation.SideBySide
				? AgentSessionsViewerOrientation.Stacked : AgentSessionsViewerOrientation.SideBySide;
			// Capture the target's last geometry before visibility or configuration can relayout it.
			const previousDimensions = view.getLastDimensions(target);
			if (target === AgentSessionsViewerOrientation.SideBySide) {
				await configuration.updateValue(ChatConfiguration.ChatViewSessionsOrientation, 'sideBySide', ConfigurationTarget.USER_LOCAL);
			}
			// Reveal and resize together so a settings write cannot expose the stacked layout.
			view.toggleSessionsSidebar({ visible: target === AgentSessionsViewerOrientation.SideBySide });
			resize(view, target, previousDimensions?.width);
		}
	});

}

export class FocusAgentSessionsAction extends Action2 {
	public static readonly id = 'workbench.action.chat.focusAgentSessionsViewer';

	constructor() {
		super({
			id: FocusAgentSessionsAction.id,
			title: localize2('chat.focusAgentSessionsViewer.label', 'Focus Agent Sessions'),
			precondition: ChatContextKeys.enabled.isEqualTo(true),
			f1: true,
		});
	}

	public override async run(accessor: ServicesAccessor): Promise<void> {
		const view = await accessor.get(IViewsService).openView<IChatViewPane>(CHAT_VIEW_ID, true);
		if (!view || view.focusSessions()) {
			return;
		}
		view.toggleSessionsSidebar({ visible: true });
		view.focusSessions();
	}
}

/** Capture invocation-scoped services before opening the view or saving configuration. */
function prepareChatResize(accessor: ServicesAccessor): (view: IChatViewPane, orientation: AgentSessionsViewerOrientation, previousContentWidth: number | undefined) => void {
	const contextKeys = accessor.get(IContextKeyService);
	const descriptors = accessor.get(IViewDescriptorService);
	const layout = accessor.get(IWorkbenchLayoutService);
	const paneComposites = accessor.get(IPaneCompositePartService);
	return (view, orientation, previousContentWidth): void => {
		if (contextKeys.getValue<boolean>('chatInEditor')) {
			return;
		}
		const container = descriptors.getViewContainerForView(CHAT_VIEW_ID);
		const location = container ? descriptors.getViewContainerLocation(container) : null;
		if (location === null) {
			return;
		}
		// A horizontal Panel shares its width with the editor and cannot be widened independently.
		if (location === ViewContainerLocation.Panel && isHorizontal(layout.getPanelPosition())) {
			return;
		}
		const part = paneComposites.getPartId(location);
		let size = layout.getPartSize(part);
		const paneWidth = view.element.getBoundingClientRect().width;
		const frameWidth = paneWidth > 0 ? Math.max(0, size.width - paneWidth) : 0;
		// The view owns its preferred content width; the Part adds its frame insets.
		const sideBySide = orientation === AgentSessionsViewerOrientation.SideBySide;
		const minimumWidth = view.getOptimalWidth() + frameWidth + 1;
		if (sideBySide && size.width >= minimumWidth) {
			return;
		}
		// Maximization belongs to the Workbench; closing the inner sidebar keeps that state.
		if (!sideBySide && ((part === 'auxiliarybar' && layout.isAuxiliaryBarMaximized()) || (part === 'chat' && layout.isEditorHiddenByChat()))) {
			return;
		}
		if (part === 'auxiliarybar' && layout.isAuxiliaryBarMaximized()) {
			layout.setAuxiliaryBarMaximized(false);
			size = layout.getPartSize(part);
		}
		const previousWidth = previousContentWidth === undefined ? undefined : previousContentWidth + frameWidth;
		const width = sideBySide
			? Math.max(minimumWidth, previousWidth ?? layout.mainContainerDimension.width / 2)
			: previousWidth ?? Math.max(view.getOptimalWidth() + frameWidth, size.width - view.getOptimalWidth());
		layout.setPartSize(part, new Dimension(width, size.height));
		if (sideBySide && layout.getPartSize(part).width < minimumWidth) {
			if (part === 'auxiliarybar') layout.setAuxiliaryBarMaximized(true);
			if (part === 'chat') layout.setEditorHiddenByChat(true);
		}
	};
}

/** Shared command and prompt ownership for the IDE and Agents hosts. */
export const RestoreAgentSessionActionId = 'agentSession.restore';

function notifyArchived(list: ISessionsListModelService | undefined, notifications: INotificationService, undos: (() => Promise<void>)[], wording: ChatSessionArchiveActionWording): void {
	if (!undos.length) return;
	const message = (count: number) => wording === ChatSessionArchiveActionWording.MarkAsDone
		? localize('chatSession.doneCount', 'Marked done: {0}', count)
		: localize('chatSession.archivedCount', 'Archived: {0}', count);
	if (list?.undoService.show(wording, undos, message)) return;
	let restoring = false;
	const notice = notifications.notify({
		severity: Severity.Info,
		message: message(undos.length),
		actions: {
			primary: [{
				id: 'agentSession.undoArchive', label: localize('chatSession.undoArchive', 'Undo'), tooltip: '', enabled: true, keepOpen: true,
				run: async () => {
					if (restoring) return;
					restoring = true;
					try {
						while (undos.length) {
							await undos[undos.length - 1]!();
							undos.pop();
						}
						notice.close();
					} finally {
						restoring = false;
					}
				},
			}]
		},
	});
}

export function sessionArtifactConfirmation(plan: ISessionArtifactPlan | undefined, detail: string | undefined) {
	return {
		detail: plan?.detail ? [detail, plan.detail].filter(Boolean).join('\n\n') : detail,
		...(plan?.checkbox && { checkbox: plan.checkbox, custom: true }),
	};
}

export function runSessionAction<T>(plan: ISessionArtifactPlan | undefined, id: string, checked: boolean | undefined, action: () => Promise<T>): Promise<T> {
	return plan ? plan.run(id, checked === true, action) : action();
}

export function registerAgentSessionActions(): void {
	const archiveId = 'agentSession.archive';
	const archiveAllId = 'workbench.action.chat.archiveAllAgentSessions';
	registerAction2(class PinAgentSessionAction extends Action2 {
		constructor() { super({ id: 'sessions.list.togglePin', title: localize2('sessions.list.pin', 'Pin') }); }
		override run(accessor: ServicesAccessor, argument?: unknown): Promise<string> {
			return accessor.get(IAgentSessionActionsService).togglePin(argument);
		}
	});
	registerAction2(class ArchiveAgentSessionAction extends Action2 {
		constructor() { super({ id: archiveId, title: localize2('chatSession.archive', 'Archive') }); }

		override async run(accessor: ServicesAccessor, argument?: unknown): Promise<boolean> {
			const artifacts = accessor.getOptional(ISessionArtifactLifecycle);
			const sessions = accessor.get(IAgentSessionActionsService);
			const configuration = accessor.get(IConfigurationService);
			const dialogs = accessor.get(IDialogService);
			const progressService = accessor.get(IProgressService);
			const notifications = accessor.get(INotificationService);
			const list = accessor.getOptional(ISessionsListModelService);
			const undos: (() => Promise<void>)[] = [];
			let target: { readonly title: string; archive(checked?: boolean): Promise<boolean>; };
			let plan: ISessionArtifactPlan | undefined;
			let detail: string | undefined;
			if (isRecord(argument) && 'catalogId' in argument) {
				if (Object.keys(argument).length !== 1 || typeof argument.catalogId !== 'string' || !argument.catalogId) {
					throw new TypeError(localize('chatSession.target.invalid', 'Choose a valid session.'));
				}
				target = sessions.resolveCatalogArchiveTarget(argument.catalogId);
			} else {
				await sessions.initialize();
				const session = sessions.resolveTarget(argument, true);
				if (session.sessionId) plan = await artifacts?.prepare([session.sessionId], 'archive');
				target = {
					title: session.title,
					archive: async checked => {
						const id = (await session.resolve()).sessionId;
						undos.push(await runSessionAction(plan, id, checked, () => sessions.archiveSession(id)));
						return true;
					},
				};
				detail = localize('chatSession.archive.detail', 'Running work in this session will be interrupted. You can restore its main chat later.');
			}
			const wording = getChatSessionArchiveActionWording(configuration);
			const action = getChatSessionArchiveActionPresentation(wording).archive;
			const result = await dialogs.confirm({
				message: localize('chatSession.archive.confirm', '{0}: {1}?', action.title.value, target.title),
				...sessionArtifactConfirmation(plan, detail),
				primaryButton: action.title.value,
			});
			if (!result.confirmed) return false;
			const archived = await progressService.withProgress({
				location: ProgressLocation.Notification,
				title: wording === ChatSessionArchiveActionWording.MarkAsDone
					? localize('chatSession.markAsDone.progress', 'Marking {0} as done…', target.title)
					: localize('chatSession.archive.progress', 'Archiving {0}…', target.title),
				delay: 300,
			}, () => target.archive(result.checkboxChecked));
			notifyArchived(list, notifications, undos, wording);
			return archived;
		}
	});

	registerAction2(class ArchiveAllAgentSessionsAction extends Action2 {
		constructor() { super({ id: archiveAllId, title: localize2('chatSession.archiveAll', 'Archive All') }); }

		override async run(accessor: ServicesAccessor): Promise<void> {
			const artifacts = accessor.getOptional(ISessionArtifactLifecycle);
			const sessions = accessor.get(IAgentSessionActionsService);
			const configuration = accessor.get(IConfigurationService);
			const dialogs = accessor.get(IDialogService);
			const progressService = accessor.get(IProgressService);
			const notifications = accessor.get(INotificationService);
			const list = accessor.getOptional(ISessionsListModelService);
			await sessions.initialize();
			const targets = sessions.sessions.filter(session => session.status === 'active').map(session => session.sessionId);
			if (!targets.length) throw new Error(localize('chatSession.active.none', 'No active sessions are available.'));
			const wording = getChatSessionArchiveActionWording(configuration);
			const action = getChatSessionArchiveActionPresentation(wording).archiveAll;
			const plan = await artifacts?.prepare(targets, 'archive');
			const result = await dialogs.confirm({
				message: localize('chatSession.archiveAll.confirm', '{0} ({1} sessions)?', action.title.value, targets.length),
				...sessionArtifactConfirmation(plan, localize('chatSession.archiveAll.detail', 'Running work in these sessions will be interrupted. Unsent drafts are kept.')),
				primaryButton: action.title.value,
			});
			if (result.confirmed) {
				const pending = targets.values();
				const failures: unknown[] = [];
				const undos: (() => Promise<void>)[] = [];
				await progressService.withProgress({
					location: ProgressLocation.Notification,
					title: localize('chatSession.archiveAll.progress', 'Archiving sessions…'),
					total: targets.length,
				}, async progress => {
					await Promise.all(Array.from({ length: Math.min(3, targets.length) }, async () => {
						for (const id of pending) {
							try {
								undos.push(await runSessionAction(plan, id, result.checkboxChecked, () => sessions.archiveSession(id)));
							} catch (error) {
								failures.push(error);
							} finally {
								progress.report({ increment: 1 });
							}
						}
					}));
				});
				notifyArchived(list, notifications, undos, wording);
				if (failures.length) {
					throw new AggregateError(failures, localize('chatSession.archiveAll.failed', 'Archived {0} of {1} sessions.', targets.length - failures.length, targets.length));
				}
			}
		}
	});

	type ArchivedSessionPick = IQuickPickItem & ({ readonly sessionId: string; } | { readonly all: true; });

	registerAction2(class RestoreAgentSessionAction extends Action2 {
		constructor() { super({ id: RestoreAgentSessionActionId, title: localize2('chatSession.restore', 'Restore') }); }

		override async run(accessor: ServicesAccessor, argument?: unknown): Promise<void> {
			getAgentSessionId(argument);
			const sessions = accessor.get(IAgentSessionActionsService);
			const navigation = accessor.get(IChatSessionNavigationService);
			const configuration = accessor.get(IConfigurationService);
			const quickInput = accessor.get(IQuickInputService);
			await sessions.initialize();
			const restore = async (id: string, shouldOpen = () => true) => {
				await sessions.restoreSession(id);
				if (!shouldOpen()) return;
				const root = sessions.sessions.find(session => session.sessionId === id)?.rootThreadId;
				if (!root) throw new Error(localize('chatSession.restore.rootMissing', 'The restored main chat is unavailable.'));
				await navigation.openConversation(id, root);
			};
			if (typeof argument === 'string') {
				const selection = sessions.captureSelection();
				try { await restore(argument, () => selection.isCurrent()); }
				finally { selection.dispose(); }
				return;
			}
			const archived = sessions.sessions.filter(session => session.status === 'archived');
			if (!archived.length) throw new Error(localize('chatSession.archived.none', 'No archived sessions are available.'));
			const wording = getChatSessionArchiveActionWording(configuration);
			const presentation = getChatSessionArchiveActionPresentation(wording);
			const resources = new DisposableStore();
			const picker = resources.add(quickInput.createQuickPick<ArchivedSessionPick>());
			picker.ariaLabel = localize('chatSession.restore.picker', '{0} — {1}', presentation.unarchive.title.value, getChatSessionArchivedSectionLabel(wording));
			picker.placeholder = picker.ariaLabel;
			picker.items = [
				{ label: presentation.unarchiveAll.title.value, all: true },
				{ type: 'separator', label: getChatSessionArchivedSectionLabel(wording) },
				...archived.map(session => ({ label: session.title, sessionId: session.sessionId, description: session.description })),
			];
			try {
				await new Promise<void>((resolve, reject) => {
					let pending = false;
					let closed = false;
					resources.add(picker.onDidHide(() => { closed = true; if (!pending) resolve(); }));
					resources.add(picker.onDidAccept(async () => {
						const item = picker.selectedItems[0];
						if (!item || pending) return;
						pending = true;
						picker.busy = true;
						try {
							if ('all' in item) {
								// Bulk restoration updates the catalog without taking focus from a draft.
								for (const session of archived) await sessions.restoreSession(session.sessionId);
							} else await restore(item.sessionId, () => !closed);
							resolve();
						} catch (error) { reject(error); }
						finally { picker.hide(); }
					}));
					picker.show();
				});
			} finally { resources.dispose(); }
		}
	});

	// The command IDs stay stable while each window resolves its configured wording.
	for (const wording of [ChatSessionArchiveActionWording.Archive, ChatSessionArchiveActionWording.MarkAsDone]) {
		const presentation = getChatSessionArchiveActionPresentation(wording);
		const done = ContextKeyExpr.equals(`config.${ChatSessionArchiveActionWordingSettingId}`, 'done');
		const when = wording === ChatSessionArchiveActionWording.MarkAsDone ? done : ContextKeyExpr.notEquals(`config.${ChatSessionArchiveActionWordingSettingId}`, 'done');
		for (const [id, action] of [[archiveId, presentation.archive], [RestoreAgentSessionActionId, presentation.unarchive], [archiveAllId, presentation.archiveAll]] as const) {
			MenusRegistry.appendMenuItem(MenuId.CommandPalette, { command: { id, title: localize2('chatSession.paletteAction', 'Chat: {0}', action.title), icon: action.icon }, when });
		}
	}


	registerAction2(class RenameAgentSessionAction extends Action2 {
		constructor() { super({ id: 'agentSession.rename', title: localize2('chatSession.rename', 'Chat: Rename Session'), f1: true }); }

		override async run(accessor: ServicesAccessor, argument?: unknown): Promise<void> {
			const sessions = accessor.get(IAgentSessionActionsService);
			await sessions.initialize();
			const target = sessions.resolveTarget(argument, true);
			const title = await accessor.get(IQuickInputService).input({
				title: localize('chatSession.rename.prompt', 'Session name'), value: target.title,
				validateInput: async value => !value.trim() || Array.from(value.trim()).length > 256 ? localize('chat.rename.invalid', 'Enter a name with 1 to 256 characters.') : undefined,
			});
			if (title !== undefined) await sessions.renameSession((await target.resolve()).sessionId, title.trim());
		}
	});

	registerAction2(class DeleteAgentSessionAction extends Action2 {
		constructor() { super({ id: 'agentSession.delete', title: localize2('chatSession.delete', 'Chat: Delete Archived Session'), f1: true }); }

		override async run(accessor: ServicesAccessor, argument?: unknown): Promise<void> {
			const artifacts = accessor.getOptional(ISessionArtifactLifecycle);
			const sessions = accessor.get(IAgentSessionActionsService);
			if (sessions.discardDraft(argument)) return;
			const dialogs = accessor.get(IDialogService);
			if (isRecord(argument) && 'catalogId' in argument) {
				const { catalogId, preferenceKey } = argument;
				if (typeof catalogId !== 'string' || !catalogId || (preferenceKey !== undefined && typeof preferenceKey !== 'string')
					|| Object.keys(argument).some(key => key !== 'catalogId' && key !== 'preferenceKey')) {
					throw new TypeError(localize('chatSession.target.invalid', 'Choose a valid session.'));
				}
				const target = sessions.resolveCatalogDeleteTarget(catalogId, preferenceKey);
				await confirmSessionDeletion(dialogs, target.title,
					localize('chatSession.delete.conversationDetail', 'This chat and its history will be permanently deleted.'), target.remove);
				return;
			}
			const requested = getAgentSessionId(argument);
			const storage = accessor.getOptional(IProfileStorageService);
			const input = accessor.get(IQuickInputService);
			await sessions.initialize();
			const archived = sessions.sessions.filter(session => session.status === 'archived');
			let id = requested;
			if (!id) {
				if (!archived.length) throw new Error(localize('chatSession.archived.none', 'No archived sessions are available.'));
				const selected = await input.pick(archived.map(session => ({ label: session.title, sessionId: session.sessionId })), {
					placeHolder: localize('chatSession.delete.pick', 'Choose an archived session to delete'),
				});
				id = selected?.sessionId;
			}
			if (!id) return;
			const session = sessions.sessions.find(candidate => candidate.sessionId === id);
			if (!session) throw new Error(localize('chatSession.archived.missing', 'Archived session is unavailable: {0}', id));
			const plan = await artifacts?.prepare([session.sessionId], 'delete');
			await confirmSessionDeletion(dialogs, session.title,
				localize('chatSession.delete.detail', 'This removes the session and its history and cannot be undone. Any resumed work in this session will be stopped. Other sessions and unsent drafts are kept.'),
				checked => runSessionAction(plan, session.sessionId, checked, () => sessions.deleteSession(session.sessionId)), { plan, storage, id: session.sessionId });
		}
	});
}

export async function confirmSessionDeletion(dialogs: IDialogService, title: string, detail: string, remove: (checked?: boolean) => Promise<void>,
	session?: { id: string; plan: ISessionArtifactPlan | undefined; storage: IProfileStorageService | undefined; }): Promise<void> {
	const confirmation = await reviewSessionDeletion(dialogs, {
		message: localize('chatSession.delete.confirm', 'Permanently delete {0}?', title),
		...sessionArtifactConfirmation(session?.plan, detail),
		primaryButton: localize('chatSession.delete.button', 'Delete permanently'),
		destructive: true,
	}, session?.storage, session ? [session.id] : []);
	if (confirmation.confirmed) await remove(confirmation.checkboxChecked);
}

export async function reviewSessionDeletion(dialogs: IDialogService, options: IConfirmationDialogOptions, storage: IProfileStorageService | undefined, sessionIds: readonly string[], signal?: AbortSignal): Promise<IConfirmationDialogResult> {
	const local = sessionIds.map(id => parseSessionIdentity(id, LOCAL_AGENT_HOST_PROVIDER_ID))
		.filter(id => id.providerId === LOCAL_AGENT_HOST_PROVIDER_ID).map(id => id.backendSessionId);
	if (!storage || !local.length) return dialogs.confirm(options);
	let retained: readonly RetainedDirectory[];
	try {
		retained = await storage.readRetainedDirectories(local, signal);
	} catch {
		if (signal?.aborted) return { confirmed: false };
		return dialogs.confirm({
			...options,
			detail: [options.detail, localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.previewFailed' }, 'Could not check the working directories. Check Settings → Worktrees for retained folders after deletion.')].join('\n\n'),
		});
	}
	if (signal?.aborted) return { confirmed: false };
	if (!retained.length) return dialogs.confirm(options);
	const first = retained[0];
	const warning = retained.some(item => item.reason === 'changes')
		? localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.warning' }, 'Files have changed. These folders will be kept after deletion. Manage them in Settings → Worktrees.')
		: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.protected' }, 'Shared or unverified directories will be kept. You can find them in Settings → Worktrees.');
	const paths = retained.slice(0, 5).map(item => item.path);
	if (retained.length > paths.length) paths.push(localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.others' }, 'And {0} more directories', retained.length - paths.length));
	const answer = await dialogs.prompt<boolean>({
		message: options.message, custom: true, checkbox: options.checkbox,
		detail: [options.detail, warning, paths.join('\n')].join('\n\n'),
		buttons: [
			{
				label: retained.length === 1 ? localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.open' }, 'Open folder') : localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.first' }, 'Open first folder'),
				run: async () => {
					try { await storage.openWorktreeDirectory(first.path); }
					catch { await dialogs.error(localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.openFailed' }, 'Could not open the folder.'), first.path); }
					return false;
				},
			},
			{
				label: sessionIds.length === 1
					? localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.deleteSession' }, 'Delete session')
					: localize({ bundle: 'ash.sessions', key: 'sessions.worktrees.retained.deleteSessions' }, 'Delete sessions'), run: () => true
			},
		],
	});
	return { confirmed: answer.result === true && !signal?.aborted, checkboxChecked: answer.checkboxChecked };
}
