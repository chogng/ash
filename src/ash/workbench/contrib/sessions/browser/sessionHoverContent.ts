import { h } from '../../../../base/browser/dom.js';
import { getHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { observeIntersection } from '../../../../base/browser/observer.js';
import { AnchorAlignment, AnchorAxisAlignment, AnchorPosition } from '../../../../base/browser/ui/contextview/contextview.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import type { CancellationToken } from '../../../../base/common/cancellation.js';
import { formatTimeAgo } from '../../../../base/common/date.js';
import { combinedDisposable, Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import type { URI } from '../../../../base/common/uri.js';
import { getNLSLanguage, localize } from '../../../../nls.js';
import type { IHoverService, IManagedHover } from '../../../../platform/hover/browser/hoverService.js';
import type { ThreadChangesSummary } from '../../../../platform/agentHost/common/agentTurnChanges.js';
import type { ISessionProviderScopeService } from './sessionProviderScope.js';
import { agentHostSessionWorkspaceKey } from '../common/agentHostSessionWorkspace.js';
import { chatExecutionWorkspace, type IChat, type ISession, type ISessionGitBranch, type SessionId, type ThreadId } from '../../../services/sessions/common/session.js';
import { getSessionById, type ISessionsManagementService } from '../common/sessionsManagement.js';

interface ConversationPreview {
	readonly title: string;
	readonly projectName?: string;
	readonly timestamp?: number;
}

export interface SessionPreviewSource<T> {
	readonly key: string;
	load(token: CancellationToken): Promise<T>;
}

export interface SessionProjectPreview {
	readonly description?: string;
	readonly descriptionSource?: SessionPreviewSource<string | undefined>;
	readonly conversationCount: number;
	readonly updatedAt?: number;
	readonly createdAt?: number;
}

interface PreviewPathLabel {
	readonly label: string;
	readonly basename: string;
}

export type SessionListPreviewContent =
	| (ConversationPreview & { readonly kind: 'chatConversation'; readonly timestampSource?: SessionPreviewSource<void>; readonly statusLabel?: string; })
	| (ConversationPreview & { readonly kind: 'codeConversation'; readonly branch?: ISessionGitBranch; })
	| {
		readonly kind: 'project';
		readonly mode: 'chat' | 'code';
		readonly title: string;
		readonly details?: SessionProjectPreview;
		readonly paths?: {
			readonly folders: readonly URI[];
			readonly formatPath: (folder: URI) => PreviewPathLabel;
		};
	};

const previewDetailIcons = {
	project: Lxicon.folder,
	path: Lxicon.folder,
	branch: Lxicon.gitBranch,
	count: Lxicon.chatSession,
};

export class SessionListPreview extends Disposable {
	private readonly hover = this._register(new MutableDisposable<IManagedHover>());
	private readonly branchLifetime = this._register(new MutableDisposable());
	private key: string | undefined;
	private branch: ISessionGitBranch | undefined;

	constructor(private readonly button: HTMLButtonElement, private readonly anchor: HTMLElement) {
		super();
	}

	setFallback(text: string): void {
		if (this.key !== undefined) return;
		if (this.hover.value) this.hover.value.update(text);
		else this.hover.value = getHoverDelegate().setupHover({ target: this.button, content: text });
	}

	update(hoverService: IHoverService | undefined, preview: SessionListPreviewContent): void {
		if (!hoverService) return;
		const branch = preview.kind === 'codeConversation' ? preview.branch : undefined;
		const key = JSON.stringify(branch ? { ...preview, branch: undefined } : preview);
		if (this.key === key && this.branch === branch) return;
		if (this.key === undefined) this.hover.clear();
		this.key = key;
		this.branch = branch;
		const content = createSessionPreviewHover(this.button.ownerDocument, preview);
		this.branchLifetime.value = branch && combinedDisposable(
			observeIntersection(this.anchor, entry => { if (entry.isIntersecting) branch.resolve(); }),
			branch.value.onDidChange(() => this.hover.value?.update(content)),
		);
		if (this.hover.value) {
			this.hover.value.update(content);
			return;
		}
		this.hover.value = hoverService.setupHover({
			target: this.button,
			anchor: this.anchor,
			content,
			anchorAlignment: AnchorAlignment.Left,
			anchorAxisAlignment: AnchorAxisAlignment.Horizontal,
			anchorPosition: AnchorPosition.Below,
		});
	}

	reset(): void {
		this.branchLifetime.clear();
		this.hover.clear();
		this.key = undefined;
		this.branch = undefined;
		this.button.removeAttribute('title');
	}

	hide(): void { this.hover.value?.hide(); }
}

/** Builds each preview and uses its token for reads owned by that preview. */
export function createSessionPreviewHover(document: Document, preview: SessionListPreviewContent): (token: CancellationToken) => HTMLElement {
	return token => {
		const heading = h(document, 'div', { className: 'ash-sessions-list-preview-heading' }, h(document, 'strong', preview.title));
		const timestamp = preview.kind === 'project'
			? preview.details?.updatedAt ?? preview.details?.createdAt
			: preview.timestamp;
		const time = createPreviewTime(document, timestamp);
		if (time) heading.append(' ', time);
		const card = h(document, 'div', { className: 'ash-sessions-list-preview' }, heading);
		const detail = (content: string | HTMLElement, kind: keyof typeof previewDetailIcons): HTMLElement => {
			const row = h(document, 'div', { className: `ash-sessions-list-preview-${kind}` });
			appendIcon(previewDetailIcons[kind], row);
			row.append(typeof content === 'string' ? h(document, 'span', content) : content);
			return row;
		};
		const insertDetail = (element: HTMLElement, before: HTMLElement | null = null) => {
			if (before) before.before(element, '\n');
			else card.append('\n', element);
		};
		const insertLoadedDetail = (source: SessionPreviewSource<string | undefined>, render: (value: string) => HTMLElement, before: HTMLElement | null = null) => {
			void source.load(token).then(value => {
				if (value?.trim() && !token.isCancellationRequested && card.isConnected) insertDetail(render(value), before);
			}, () => { /* Metadata can be unavailable independently of the row. */ });
		};

		switch (preview.kind) {
			case 'chatConversation':
			case 'codeConversation': {
				if (preview.kind === 'chatConversation' && preview.statusLabel) insertDetail(h(document, 'div', preview.statusLabel));
				if (preview.projectName) insertDetail(detail(preview.projectName, 'project'));
				if (preview.kind === 'codeConversation') {
					if (!token.isCancellationRequested) preview.branch?.resolve({ allowHistoryRead: true });
					const branch = preview.branch?.value.get();
					if (branch) insertDetail(detail(branch.kind === 'target'
						? localize('sessions.hover.targetBranch', 'Target branch: {0}', branch.name)
						: localize('sessions.hover.branch', 'Branch: {0}', branch.name), 'branch'));
				} else if (preview.timestamp === undefined && preview.timestampSource && !token.isCancellationRequested) {
					void preview.timestampSource.load(token).catch(() => { /* History can be unavailable independently of the row. */ });
				}
				break;
			}
			case 'project': {
				const { details, paths } = preview;
				if (!details) break;
				if (details.description?.trim()) insertDetail(h(document, 'div', details.description));
				if (paths) {
					for (const folder of paths.folders) insertDetail(detail(createPreviewPath(document, paths.formatPath(folder)), 'path'));
				}
				const count = detail(formatProjectCount(preview.mode, details.conversationCount), 'count');
				insertDetail(count);
				if (details.description === undefined && details.descriptionSource) {
					insertLoadedDetail(details.descriptionSource, description => h(document, 'div', description), count);
				}
				break;
			}
		}
		return card;
	};
}

function createPreviewPath(document: Document, { label, basename }: PreviewPathLabel): HTMLElement {
	const home = label.startsWith('~/') ? label.slice(0, 2) : '';
	const path = label.slice(home.length);
	// Keep the final directory and its separator together when the parent path shrinks.
	const nameStart = path.lastIndexOf(basename);
	const separator = path[nameStart - 1];
	const split = separator === '/' || separator === '\\' ? nameStart - 1 : 0;
	const components = h(document, 'span', { className: 'ash-sessions-list-preview-path-components' },
		h(document, 'span', { className: 'ash-sessions-list-preview-path-prefix' }, path.slice(0, split)),
		h(document, 'span', { className: 'ash-sessions-list-preview-path-suffix' }, path.slice(split)),
	);
	const row = h(document, 'span', { className: 'ash-sessions-list-preview-path-text', attributes: { dir: 'ltr' } });
	if (home) row.append(h(document, 'span', { className: 'ash-sessions-list-preview-path-home' }, home));
	row.append(components);
	return row;
}

function formatProjectCount(mode: 'chat' | 'code', count: number): string {
	const formattedCount = new Intl.NumberFormat(getNLSLanguage()).format(count);
	if (mode === 'code') {
		return count === 1
			? localize('sessions.hover.sessionCountOne', '{0} session', formattedCount)
			: localize('sessions.hover.sessionCount', '{0} sessions', formattedCount);
	}
	return count === 1
		? localize('sessions.hover.chatCountOne', '{0} chat', formattedCount)
		: localize('sessions.hover.chatCount', '{0} chats', formattedCount);
}

function createPreviewTime(document: Document, timestamp: number | undefined): HTMLElement | undefined {
	const updatedAt = new Date(timestamp ?? NaN);
	const updatedAtMs = updatedAt.getTime();
	if (!Number.isFinite(updatedAtMs)) return undefined;
	const formatter = new Intl.RelativeTimeFormat(getNLSLanguage(), { numeric: 'auto' });
	const label = formatTimeAgo(updatedAtMs, Date.now(), formatter) ?? formatter.format(0, 'second');
	return h(document, 'time', { attributes: { datetime: updatedAt.toISOString() } }, label);
}

export function getSessionSummaryHoverData(session: ISession, chat?: IChat): readonly string[] {
	// Hydrating a thread can replace its execution directory with the managed checkout.
	const projectFolder = session.workspace.get()?.root;
	const provider = session.providerLabel.get() ?? session.application?.label;
	const updatedAt = chat?.updatedAt.get();
	const details: string[] = [];
	if (projectFolder) {
		details.push(localize('sessions.hover.workspace', 'Project folder: {0}', projectFolder));
	}
	if (provider) {
		details.push(localize('sessions.hover.provider', 'Provider: {0}', provider));
	}
	if (updatedAt && Number.isFinite(updatedAt.getTime())) {
		details.push(localize('sessions.hover.updated', 'Updated: {0}', updatedAt.toLocaleString(getNLSLanguage())));
	}
	return details;
}

/** Reads metadata only while the card is shown, on the conversation's owning host. */
export async function loadSessionSummaryHoverDetails(
	management: ISessionsManagementService,
	scopes: ISessionProviderScopeService,
	sessionId: SessionId,
	threadId: ThreadId,
	token: CancellationToken,
): Promise<readonly string[]> {
	const metadata = await loadSessionHoverMetadata(management, scopes, sessionId, threadId, token);
	if (!metadata) return [];
	const { branch, changes } = metadata;
	const details: string[] = [];
	if (changes?.worktreePath) {
		details.push(localize('sessions.hover.worktree', 'Worktree: {0}', changes.worktreePath));
	}
	if (branch) details.push(branch);
	if (changes && changes.statistics.files > 0) {
		const { files, additions, deletions } = changes.statistics;
		details.push(localize('sessions.hover.changes', 'Changed files: {0} (+{1} / −{2})', files, additions, deletions));
	}
	return details;
}

async function loadSessionHoverMetadata(
	management: ISessionsManagementService,
	scopes: ISessionProviderScopeService,
	sessionId: SessionId,
	threadId: ThreadId,
	token: CancellationToken,
): Promise<{ branch?: string; changes?: ThreadChangesSummary; } | undefined> {
	const findSession = (): ISession | undefined => getSessionById(management, sessionId);
	const session = findSession();
	const chat = session?.getChat(threadId);
	if (!session || !chat || token.isCancellationRequested) {
		return undefined;
	}
	const scope = scopes.getScope(sessionId);
	scope.assertCurrent();
	const backendSessionId = scope.backendIdentity(sessionId);
	const workspace = chatExecutionWorkspace(session, chat);
	const [repositories, changes] = await Promise.allSettled([
		workspace ? scope.services.host.localGit.readRepositoryContexts({ sessionId: backendSessionId, path: workspace.root }, token) : undefined,
		scope.services.chat.readThreadChanges(backendSessionId, scope.backendIdentity(threadId)),
	]);
	if (token.isCancellationRequested) {
		return undefined;
	}
	scope.assertCurrent();
	const current = findSession();
	const currentChat = current?.getChat(threadId);
	if (!current || !currentChat || current.providerId !== session.providerId) {
		return undefined;
	}
	if (agentHostSessionWorkspaceKey(chatExecutionWorkspace(current, currentChat)) !== agentHostSessionWorkspaceKey(workspace)) {
		return undefined;
	}
	const repository = repositories.status === 'fulfilled' && repositories.value?.length === 1 ? repositories.value[0] : undefined;
	const head = repository?.head;
	const branch = (head?.type === 'branch' || head?.type === 'unborn') && head.name
		? localize('sessions.hover.branch', 'Branch: {0}', head.name)
		: head?.type === 'detached' && repository?.targetBranch
			? localize('sessions.hover.targetBranch', 'Target branch: {0}', repository.targetBranch)
			: undefined;
	return {
		branch,
		changes: changes.status === 'fulfilled' ? changes.value : undefined,
	};
}
