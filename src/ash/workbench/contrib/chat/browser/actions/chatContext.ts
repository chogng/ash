import { IImageResizeService } from '../../../../../platform/imageResize/common/imageResizeService.js';
import { IChatContextPickService, picksWithPromiseFn, type IChatContextValueItem, type IChatContextPickerItem, type IChatContextPicker, type IChatContextPickerPickItem } from '../attachments/chatContextPickService.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { derived, observableSignalFromEvent } from '../../../../../base/common/observable.js';
import { ATTACH_SCREENSHOT_COMMAND_ID } from '../../common/constants.js';
import type { IChatWidget } from '../chat.js';
import { IScreenshotToolService } from '../../../screenshotTool/browser/screenshotTool.js';
import { captureTerminalAttachment } from '../../../terminal/browser/chatTerminalCommandMirror.js';
import { ILanguageModelToolsService, isToolSet, type ILanguageModelToolCatalog } from '../../common/tools/languageModelToolsService.js';
import { ISessionProviderScopeService } from '../../../sessions/browser/sessionProviderScope.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { ITerminalService, type ITerminalView } from '../../../terminal/browser/terminal.js';
import { TERMINAL_VIEW_ID } from '../../../terminal/common/terminal.js';
import { addDisposableListener } from '../../../../../base/browser/dom.js';
import { CancellationTokenSource, type CancellationToken } from '../../../../../base/common/cancellation.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { Schemas } from '../../../../../base/common/network.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { IChatAttachmentResolveService } from '../attachments/chatAttachmentResolveService.js';
import type { Icon } from '../../../../../base/common/icon.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { localize } from '../../../../../nls.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { GitHubIssueState, IGitHubService, type GitHubRepository } from '../../../../../platform/github/common/githubService.js';
import { parseGitHubLinkPath } from '../../../../../platform/github/common/githubUrls.js';
import { filterQuickPickItems } from '../../../../../platform/quickinput/browser/quickInputList.js';
import { IQuickInputService, type IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { showToolsPicker } from './chatToolPicker.js';
import { toolSetLabel } from '../tools/chatToolGroups.js';
import { createToolSelectionAttachment, readChatSelectedTools } from '../widget/input/chatSelectedTools.js';
import type { ChatContextAttachment } from '../../../../services/chat/common/chatContextService.js';
import { IChatSessionNavigationService } from '../../../../services/chat/common/chatSessionNavigationService.js';
import { convertBufferToScreenshotVariable } from '../attachments/chatScreenshotContext.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { readLocalRepositories } from '../../../../services/github/common/localRepository.js';
import { getGitHubRepositoryFromRemoteUrl } from '../../../git/common/utils.js';
import { createChatReferenceVariableEntry } from '../../common/attachments/chatVariableEntries.js';

/** Registers stateless sources once; each invocation borrows its composer's state. */
export class ChatContextContributions extends Disposable {
	public static readonly ID = 'chat.contextContributions';

	constructor(
		@IInstantiationService instantiation: IInstantiationService,
		@IChatContextPickService contexts: IChatContextPickService,
	) {
		super();
		try {
			const sources = [
				instantiation.createInstance(ClipboardImageContextValuePick),
				instantiation.createInstance(ScreenshotContextValuePick),
				instantiation.createInstance(ToolsContextPickerPick),
			];
			for (const source of sources) {
				this._register(contexts.registerChatContextItem(source));
			}
		} catch (error) {
			this.dispose();
			throw error;
		}
	}
}

class ToolsContextPickerPick implements IChatContextPickerItem {
	public readonly type = 'pickerPick' as const;
	public readonly presentation = 'inline' as const;
	public readonly ordinal = -500;
	public readonly icon = Lxicon.settings;
	public get label(): string { return localize('chat.context.tools', 'Tools…'); }

	constructor(
		@ILanguageModelToolsService private readonly toolsService: ILanguageModelToolsService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@ISessionProviderScopeService private readonly providerScopes: ISessionProviderScopeService,
	) { }

	public isEnabled(widget?: IChatWidget): boolean {
		return !widget?.input.replyOnly && (widget?.input.languageModelTools ?? this.toolsService).isAvailable;
	}

	public asPicker(widget?: IChatWidget): IChatContextPicker {
		const lifetime = new DisposableStore();
		let toolsService: ILanguageModelToolCatalog = widget?.input.languageModelTools ?? this.toolsService;
		if (widget) {
			const sessionId = widget.sessionId;
			const backendId = sessionId ? this.providerScopes.getScope(sessionId).backendIdentity(sessionId) : undefined;
			toolsService = lifetime.add(widget.input.languageModelTools.createSessionCatalog(backendId, widget.model?.toolScope));
		}
		const controller = new AbortController();
		lifetime.add(toDisposable(() => controller.abort()));
		const changed = observableSignalFromEvent(lifetime, toolsService.onDidChangeTools);
		let disabled: readonly string[] = [];
		const load = async (): Promise<IChatContextPickerPickItem[]> => {
			await toolsService.refresh();
			if (controller.signal.aborted) return [];
			disabled = await readChatSelectedTools(widget?.input.attachmentModel.attachments ?? []);
			return [];
		};
		// Discovery and the captured draft selection belong to this picker, never the registration.
		const initial = load();
		const getPicks = (query: string): IChatContextPickerPickItem[] => {
			const tools = [...toolsService.getAllToolsIncludingDisabled()].filter(tool => tool.canBeReferencedInPrompt && !disabled.includes(tool.id));
			const sets = [...toolsService.toolSets.get()].filter(set => [...set.getTools()].some(tool => tool.canBeReferencedInPrompt && !disabled.includes(tool.id)));
			const references: IChatContextPickerPickItem[] = [
				...tools.map(tool => {
					const reference = toolsService.getFullReferenceName(tool);
					return {
						label: tool.displayName, description: tool.sourceDetails.join(' › '),
						detail: `${tool.modelDescription}\n${reference}`,
						asAttachment: () => this.captureReference(toolsService, reference, disabled) ?? [],
					};
				}),
				...sets.map(set => {
					const reference = toolsService.getFullReferenceName(set);
					const members = [...set.getTools()].filter(tool => tool.canBeReferencedInPrompt && !disabled.includes(tool.id)).map(tool => tool.id);
					return {
						label: toolSetLabel(set), description: localize('chat.tools.set', 'Tool set'),
						detail: `${members.join(', ')}\n${reference}`,
						asAttachment: () => this.captureReference(toolsService, reference, disabled) ?? [],
					};
				}),
			];
			return [...filterQuickPickItems(references, query), {
				label: localize('chat.tools.configure', 'Configure tools…'), alwaysShow: true,
				asAttachment: async () => {
					const selection = await showToolsPicker(this.quickInput, toolsService, disabled, controller.signal);
					return selection && !controller.signal.aborted ? createToolSelectionAttachment(selection) : [];
				},
			}];
		};
		return {
			placeholder: localize('chat.context.selectTool', 'Search available tools by name, description or source'),
			picks: (query, token) => {
				const loaded = picksWithPromiseFn(() => initial)(query, token);
				return derived(reader => {
					const state = loaded.read(reader);
					changed.read(reader);
					return state.busy || state.error ? state : { busy: false, picks: getPicks(query.read(reader)) };
				});
			},
			dispose: () => lifetime.dispose(),
		};
	}

	private captureReference(toolsService: ILanguageModelToolCatalog, name: string, disabled: readonly string[]): ChatContextAttachment | undefined {
		const reference = toolsService.getToolByFullReferenceName(name);
		const set = isToolSet(reference) ? reference : undefined;
		const tool = reference && !isToolSet(reference) ? reference : undefined;
		if (!tool && !set) { return undefined; }
		const label = tool ? localize('chat.context.toolName', 'Tool: {0}', tool.displayName) : localize('chat.tools.setName', 'Tool set: {0}', toolSetLabel(set!));
		// References describe enabled tools; only the separate typed selection narrows execution.
		const content = JSON.stringify(tool ? {
			name: tool.id, description: tool.modelDescription, source: tool.source,
			sourceDetails: tool.sourceDetails, exposure: tool.exposure, authority: tool.authority,
		} : {
			id: set!.id, source: set!.source, sourceId: set!.sourceId,
			tools: [...set!.getTools()].filter(tool => tool.canBeReferencedInPrompt && !disabled.includes(tool.id)).map(tool => tool.id),
		}, null, 2);
		return {
			id: tool ? `tool:${tool.id}` : `tool-set:${set!.id}`, kind: tool ? 'tool' : 'toolSet', name: label,
			resource: URI.from({ scheme: Schemas.internal, authority: 'agent-tools', query: new URLSearchParams({ name: tool?.id ?? set!.id }).toString() }),
			resolve: async () => ({ name: label, content }),
		};
	}
}

export class TerminalContext implements IChatContextValueItem {
	public readonly type = 'valuePick' as const;
	public readonly icon = Lxicon.terminal;
	public get label(): string { return localize('chat.context.terminal', 'Terminal…'); }
	constructor(
		@ITerminalService private readonly terminals: ITerminalService,
		@IViewsService private readonly views: IViewsService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
	) { }
	public isEnabled(): boolean {
		return this.terminals.instances.length > 0 && this.views.getViewWithId(TERMINAL_VIEW_ID) !== null;
	}
	public async asAttachment(_widget: IChatWidget | undefined, signal: AbortSignal = new AbortController().signal): Promise<ChatContextAttachment | undefined> {
		const selected = await pickChatContextItem(this.quickInput, localize('chat.context.selectTerminal', 'Select a terminal to attach its selection or recent output'),
			async query => filterQuickPickItems(this.terminals.instances.map(instance => ({ label: instance.title, description: instance.cwd ?? instance.initialCwd, instance })), query), signal);
		if (!selected || selected.kind === 'back' || signal.aborted) { return undefined; }
		const instance = selected.item.instance;
		const view = this.views.getViewWithId<ITerminalView>(TERMINAL_VIEW_ID);
		if (!this.terminals.instances.includes(instance)) return undefined;
		const attachment = await captureTerminalAttachment(instance, view, signal);
		return attachment ? attachment : undefined;
	}
}

class ClipboardImageContextValuePick implements IChatContextValueItem {
	public readonly type = 'valuePick' as const;
	public readonly presentation = 'inline' as const;
	public readonly ordinal = -100;
	public readonly icon = Lxicon.image;
	public get label(): string { return localize('chat.context.clipboardImage', 'Image from Clipboard'); }
	constructor(
		@IClipboardService private readonly clipboard: IClipboardService,
		@IChatAttachmentResolveService private readonly attachments: IChatAttachmentResolveService,
	) { }
	public isEnabled(widget?: IChatWidget): boolean { return widget?.input.supportsImages() ?? true; }
	public async asAttachment(_widget: IChatWidget | undefined, signal: AbortSignal = new AbortController().signal): Promise<ChatContextAttachment | undefined> {
		const image = await this.clipboard.readImage();
		if (signal.aborted) return undefined;
		if (!image.length) throw new Error(localize('chat.context.noClipboardImage', 'The clipboard does not contain an image'));
		const [attachment] = await this.attachments.resolveImageAttachContext([{ name: localize('chat.context.pastedImage', 'Pasted Image'), data: image, mimeType: 'image/png' }], signal);
		return signal.aborted || !attachment ? undefined : attachment;
	}
}

class ScreenshotContextValuePick implements IChatContextValueItem {
	public readonly type = 'valuePick' as const;
	public readonly presentation = 'inline' as const;
	public readonly ordinal = -200;
	public readonly commandId = ATTACH_SCREENSHOT_COMMAND_ID;
	public readonly icon = Lxicon.openPreview;
	public get label(): string { return localize('chat.context.screenshotWeb', 'Screenshot…'); }
	constructor(@IScreenshotToolService private readonly imageEditors: IScreenshotToolService,
		@IImageResizeService private readonly imageResize: IImageResizeService) { }
	public isEnabled(widget?: IChatWidget): boolean { return widget?.input.supportsImages() ?? true; }
	public async asAttachment(_widget: IChatWidget | undefined, signal: AbortSignal = new AbortController().signal): Promise<ChatContextAttachment | undefined> {
		const image = await this.imageEditors.capture(signal);
		if (!image || signal.aborted) return undefined;
		const attachment = await convertBufferToScreenshotVariable(image, this.imageResize);
		return signal.aborted ? undefined : attachment;
	}
}

class SessionReferenceContextPickerPick implements IChatContextPickerItem {
	public readonly type = 'pickerPick' as const;
	public readonly presentation = 'inline' as const;
	public readonly ordinal = -400;
	public readonly icon = Lxicon.chat;
	public get label(): string { return localize('chat.context.sessions', 'Sessions…'); }
	constructor(
		@IChatSessionNavigationService private readonly navigation: IChatSessionNavigationService,
	) { }
	public asPicker(widget?: IChatWidget): IChatContextPicker {
		const current = widget ?? this.navigation.getActiveConversation();
		const references = this.navigation.getConversationsForReference?.();
		const destination = current && references?.find(item => item.sessionId === current.sessionId && item.threadId === current.threadId);
		const conversations = (references ?? this.navigation.getConversations()).filter(item =>
			(!destination || item.providerId === destination.providerId) &&
			(!current || item.sessionId !== current.sessionId || item.threadId !== current.threadId));
		const controller = new AbortController();
		return {
			placeholder: localize('chat.context.selectSession', 'Select a session'),
			picks: picksWithPromiseFn(async query => [...filterQuickPickItems(conversations.map(conversation => ({
				label: conversation.title,
				description: conversation.providerLabel,
				asAttachment: () => controller.signal.aborted ? []
					: createChatReferenceVariableEntry(conversation.sessionId, conversation.threadId, conversation.title),
			})), query)]),
			dispose: () => controller.abort(),
		};
	}
}

export class ChatReferenceContextContribution extends Disposable {
	static readonly ID = 'chat.sessionReferenceContext';

	constructor(
		@IInstantiationService instantiation: IInstantiationService,
		@IChatContextPickService contexts: IChatContextPickService,
	) {
		super();
		this._register(contexts.registerChatContextItem(instantiation.createInstance(SessionReferenceContextPickerPick)));
	}
}

interface RepositoryPick extends IQuickPickItem {
	readonly repository: GitHubRepository;
	readonly number?: number;
}
interface GitHubPick extends IQuickPickItem {
	readonly number?: number;
	readonly nextPage?: number;
}

export class GitHubContextValuePick implements IChatContextValueItem {
	public readonly type = 'valuePick' as const;
	public get icon(): Icon { return this.kind === 'issue' ? Lxicon.issues : Lxicon.gitPullRequest; }
	public get label(): string { return this.kind === 'issue' ? localize('chat.context.issue', 'Issue…') : localize('chat.context.pullRequest', 'Pull Request…'); }
	constructor(
		public readonly kind: 'issue' | 'pullRequest',
		@IGitHubService private readonly github: IGitHubService,
		@ICommandService private readonly commands: ICommandService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
	) { }

	public async asAttachment(_widget: IChatWidget | undefined, signal: AbortSignal = new AbortController().signal): Promise<ChatContextAttachment | undefined> {
		using resources = new DisposableStore();
		const cancellation = new CancellationTokenSource();
		resources.add(toDisposable(() => cancellation.dispose(true)));
		resources.add(addDisposableListener(signal, 'abort', () => cancellation.cancel()));
		if (signal.aborted) return undefined;
		const accounts = (await this.github.listAccounts(cancellation.token)).filter(account => account.status === 'ready');
		if (signal.aborted) return undefined;
		if (!accounts.length) throw new Error(localize('chat.context.githubSignIn', 'Connect a GitHub account in Settings to attach an issue or pull request'));
		let repository: GitHubRepository | undefined;
		let number: number | undefined;
		while (!repository) {
			const selectedAccount = accounts.length === 1 ? undefined : await pickChatContextItem(this.quickInput, localize('chat.context.githubAccount', 'Select a GitHub account'),
				async query => filterQuickPickItems(accounts.map(account => ({ label: account.login, description: account.host, account })), query), signal);
			if (signal.aborted || accounts.length > 1 && (!selectedAccount || selectedAccount.kind === 'back')) return undefined;
			const account = selectedAccount?.kind === 'item' ? selectedAccount.item.account : accounts[0];
			const repositories: RepositoryPick[] = [];
			const seen = new Set<string>();
			for (const checkout of await readLocalRepositories(this.commands)) {
				if (signal.aborted) return undefined;
				const graph = checkout;
				for (const remote of graph.remotes) {
					const identity = remote.identity;
					if (!identity || identity.provider !== 'github' || identity.host.toLowerCase() !== account.host.toLowerCase()) continue;
					const key = `${identity.owner}/${identity.repository}`;
					if (seen.has(key.toLowerCase())) continue;
					seen.add(key.toLowerCase());
					repositories.push({ label: key, description: `${checkout.label} · ${remote.name}`, repository: { accountId: account.id, host: account.host, owner: identity.owner, name: identity.repository } });
				}
			}
			while (true) {
				const selected = await pickChatContextItem(this.quickInput, localize('chat.context.githubRepository', 'Select a repository, enter owner/repository, or paste a GitHub link'), async query => {
					const picks = [...filterQuickPickItems(repositories, query)];
					const typed = this.repositoryPick(query, account.host, account.id);
					if (typed && !picks.some(pick => pick.label === typed.label && pick.number === typed.number)) picks.unshift(typed);
					return picks;
				}, signal);
				if (!selected || signal.aborted) return undefined;
				if (selected.kind === 'back') break;
				const candidate = selected.item.repository;
				number = selected.item.number;
				if (number === undefined) {
					let queryValue: string | undefined;
					let page = 1;
					let nextPage: number | null = null;
					let items: GitHubPick[] = [];
					const picked = await pickChatContextItem<GitHubPick>(this.quickInput, this.kind === 'issue' ? localize('chat.context.selectIssue', 'Search issues or enter #number') : localize('chat.context.selectPullRequest', 'Search pull requests or enter #number'), async (query, token) => {
						if (queryValue !== query) { queryValue = query; page = 1; items = []; }
						if (/^#?[1-9]\d*$/.test(query.trim())) {
							const number = Number(query.trim().replace(/^#/, ''));
							if (!Number.isSafeInteger(number)) return [];
							const item = this.kind === 'issue' ? await this.github.readIssue(candidate, number, token) : await this.github.readPullRequest(candidate, number, token);
							return [{ label: `#${item.number} ${item.title}`, description: item.state, number: item.number }];
						}
						const result = this.kind === 'issue' ? await this.github.listIssues(candidate, GitHubIssueState.Open, query, page, token) : await this.github.listPullRequests(candidate, GitHubIssueState.Open, page, token);
						if (token.isCancellationRequested) return [];
						nextPage = result.nextPage;
						items.push(...result.items.map(item => ({ label: `#${item.number} ${item.title}`, description: item.state, number: item.number })));
						// Issue search also matches body text on GitHub; filtering those results by title loses valid matches.
						return [...(this.kind === 'issue' ? items : filterQuickPickItems(items, query)), ...(nextPage ? [{ label: localize('chat.context.loadMore', 'Load more'), nextPage, alwaysShow: true }] : [])];
					}, signal, item => {
						if (!item.nextPage) return true;
						page = item.nextPage;
						return false;
					});
					if (!picked || signal.aborted) return undefined;
					if (picked.kind === 'back') continue;
					number = picked.item.number;
				}
				if (number === undefined || signal.aborted) return undefined;
				repository = candidate;
				break;
			}
			if (!repository && accounts.length === 1) return undefined;
		}
		if (number === undefined || signal.aborted) return undefined;
		let name: string;
		let content: string;
		let url: string;
		if (this.kind === 'issue') {
			const issue = await this.github.readIssue(repository, number, cancellation.token);
			name = `${repository.owner}/${repository.name} #${number}: ${issue.title}`;
			url = issue.url;
			content = `Issue: ${name}\nURL: ${url}\nState: ${issue.state}\n\n${issue.body}\n\n${issue.comments.map(comment => `Comment: ${comment.body}`).join('\n\n')}`;
		} else {
			const pr = await this.github.readPullRequest(repository, number, cancellation.token);
			const files = await this.github.listPullRequestFiles(repository, number, 1, cancellation.token);
			name = `${repository.owner}/${repository.name} #${number}: ${pr.title}`;
			url = pr.url;
			content = `Pull request: ${name}\nURL: ${url}\nState: ${pr.state}\nBranches: ${pr.headBranch} → ${pr.baseBranch}\nCommit: ${pr.headCommit}\n\n${pr.body}\n\n${files.items.map(file => `${file.status}: ${file.filename}\n${file.patch ?? ''}`).join('\n\n')}`;
			if (files.nextPage || files.limitReached) content += '\n[Additional changed files omitted]';
		}
		if (signal.aborted) return undefined;
		if (content.length > 100_000) content = `${content.slice(0, 100_000)}\n[Additional content omitted]`;
		return { id: `github:${url}`, kind: this.kind, name, resource: URI.parse(url), resolve: async () => ({ name, content }) };
	}

	private repositoryPick(query: string, host: string, accountId: string): RepositoryPick | undefined {
		const input = query.trim();
		let path = `/${input}`;
		if (input.startsWith('https://')) {
			try {
				const url = new URL(input);
				if (url.host.toLowerCase() !== host.toLowerCase() || url.username || url.password) return undefined;
				path = url.pathname;
			} catch { return undefined; }
		}
		const target = parseGitHubLinkPath(path);
		if (!target || target.kind !== 'repository' && target.kind !== this.kind) return undefined;
		// Repository picks also accept clone URLs. Issue and PR paths already name the repository.
		const name = target.kind === 'repository'
			? getGitHubRepositoryFromRemoteUrl(`https://${host}${path}`, [host])?.repo
			: target.repo;
		if (!name) return undefined;
		return {
			label: path.slice(1).replace(/\/$/, ''),
			repository: { host, accountId, owner: target.owner, name },
			number: target.kind === 'repository' ? undefined : target.number,
		};
	}
}

type ContextPickSelection<T> = { readonly kind: 'item'; readonly item: T; readonly background: boolean; } | { readonly kind: 'back'; };
interface BackPick extends IQuickPickItem { readonly back: true; }

export function pickChatContextItem<T extends IQuickPickItem>(quickInput: IQuickInputService, placeholder: string, provide: (query: string, token: CancellationToken) => Promise<readonly T[]>, signal: AbortSignal, accept: (item: T) => boolean = () => true, onDidChangeItems: Event<void> = Event.None): Promise<ContextPickSelection<T> | undefined> {
	const resources = new DisposableStore();
	const picker = resources.add(quickInput.createQuickPick<T | BackPick>());
	const request = resources.add(new MutableDisposable());
	picker.placeholder = placeholder;
	picker.ariaLabel = placeholder;
	picker.filterValue = () => '';
	picker.canAcceptInBackground = true;
	const back: BackPick = { label: localize('chat.context.goBack', 'Go back ↩'), back: true, alwaysShow: true, iconClass: ThemeIcon.asClassName(Lxicon.arrowLeft) };
	return new Promise((resolve, reject) => {
		let settled = false;
		const finish = (item?: ContextPickSelection<T>, error?: unknown): void => {
			if (settled) return;
			settled = true;
			if (error) reject(error); else resolve(item);
			resources.dispose();
		};
		const load = async (query: string, retainActive = false): Promise<void> => {
			if (settled) return;
			const cancellation = new CancellationTokenSource();
			request.value = toDisposable(() => cancellation.dispose(true));
			const token = cancellation.token;
			// Quick Input preserves the active item by identity when results change.
			// Start empty so the completed catalog selects its first actual source.
			const active = retainActive ? picker.activeItems[0] : undefined;
			if (!retainActive) {
				// Removing a focused pagination row would blur-close an anchored picker.
				picker.focus();
				picker.items = [];
			}
			picker.busy = true;
			try {
				const items = await provide(query, token);
				if (!settled && !token.isCancellationRequested) {
					picker.items = [...items, back];
					const retained = active && (active === back ? back : items.find(item => item.label === active.label && item.description === active.description));
					if (retained) picker.activeItems = [retained];
				}
			} catch (error) {
				if (!settled && !token.isCancellationRequested) finish(undefined, error);
			} finally {
				if (!settled && !token.isCancellationRequested) picker.busy = false;
			}
		};
		resources.add(picker.onDidChangeValue(query => { void load(query); }));
		resources.add(onDidChangeItems(() => { void load(picker.value, true); }));
		resources.add(picker.onDidAccept(() => {
			const item = picker.selectedItems[0];
			if (!item) return;

			if ('back' in item) finish({ kind: 'back' });
			else if (accept(item)) finish({ kind: 'item', item, background: picker.keyMods?.ctrlCmd === true });
			else void load(picker.value);

		}));
		resources.add(picker.onDidHide(() => finish()));
		resources.add(addDisposableListener(signal, 'abort', () => finish()));
		if (signal.aborted) { finish(); return; }
		picker.show();
		void load('');
	});
}
