import { createUuid } from '../../../../../base/common/uuid.js';
import {
	AccessibleContentProvider,
	AccessibleViewProviderId,
	AccessibleViewType,
	AccessibilityVerbositySettingId,
} from '../../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { addDisposableListener, h } from '../../../../../base/browser/dom.js';
import { ActionBar } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { getHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegate.js';
import { appendIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import { ProgressBar } from '../../../../../base/browser/ui/progressbar/progressbar.js';
import { Disposable, DisposableStore, toDisposable, type IDisposable } from '../../../../../base/common/lifecycle.js';
import { Emitter } from '../../../../../base/common/event.js';
import { autorun } from '../../../../../base/common/observable.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { basename, extUriBiasedIgnorePathCase } from '../../../../../base/common/resources.js';
import { localize } from '../../../../../nls.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { ISCMService } from '../../../scm/common/scm.js';
import { getContextInputBudget } from '../../../../services/chat/common/chatService.js';
import { sessionWorkspaceUri } from '../../../../services/sessions/common/session.js';
import { buildAgentHostSessionWorkspace } from '../../common/agentHostSessionWorkspace.js';
import type { ChatWidgetModel } from '../chat/chatWidgetModel.js';
import './media/sessionInfoRail.css';

const pinnedKey = 'sessions.code.infoPinned';

interface ISessionInfoRailActions extends IDisposable {
	readonly hasOpenPopup: boolean;
	setVisible(visible: boolean): void;
	getAccessibleContent(): string;
	getAccessibleHelp(): string;
}

/** Reads the retained chat model. Only presentation preferences belong to this rail. */
export class SessionInfoRail extends Disposable {
	readonly element: HTMLElement;
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly repositories = this._register(new DisposableStore());
	private readonly interaction = this._register(new DisposableStore());
	private readonly body: HTMLElement;
	private readonly environment: HTMLElement;
	private readonly environmentHovers = this._register(new DisposableStore());
	private readonly environmentActions: ISessionInfoRailActions;
	private readonly summary: HTMLElement;
	private readonly contextValue: HTMLElement;
	private readonly usage: ProgressBar;
	private fits = false;
	private popup = false;
	private conversationVisible = false;
	private returnFocus: HTMLElement | undefined;
	private returnActionId: string | undefined;
	private readonly toolbar: ActionBar;

	constructor(
		private readonly host: HTMLElement,
		private readonly model: ChatWidgetModel,
		private readonly focusChat: () => void,
		createEnvironmentActions: (container: HTMLElement) => ISessionInfoRailActions,
		@IStorageService private readonly storage: IStorageService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@ISCMService private readonly scm: ISCMService,
	) {
		super();
		const document = host.ownerDocument;
		this.element = h(document, 'aside');
		this.element.className = 'ash-session-info';
		const header = h(document, 'header', { className: 'ash-session-info-header' });
		const titleLabel = localize('sessions.info.title', 'Session information');
		const title = h(document, 'h2', { className: 'ash-session-info-title' });
		title.id = `session-info-${createUuid()}`;
		title.textContent = titleLabel;
		this._register(getHoverDelegate().setupHover({
			target: title,
			appearance: { compact: true },
			content: () => title.scrollWidth > title.clientWidth ? titleLabel : undefined,
		}));
		this.element.setAttribute('aria-labelledby', title.id);
		header.append(title);
		const closeLabel = localize('sessions.info.close', 'Close session information');
		this.toolbar = this._register(new ActionBar(header, {
			ariaLabel: titleLabel,
			actionViewItemOptions: { buttonPresentation: 'secondary', iconOnly: true },
			actions: [{ id: 'sessions.info.close', label: closeLabel, tooltip: closeLabel, enabled: true, icon: Lxicon.close, run: () => this.close(true) }],
		}));
		this.body = h(document, 'div', { className: 'ash-session-info-body' });
		this.element.append(header, this.body);
		const { body: environment } = this.section('environment', localize('sessions.info.environment', 'Environment'));
		this.environment = h(document, 'div');
		environment.append(this.environment);
		const actions = h(document, 'div', { className: 'ash-session-info-environment-actions' });
		environment.append(actions);
		this.environmentActions = this._register(createEnvironmentActions(actions));
		const contextLabel = localize('sessions.info.context', 'Context');
		const { body: context, summary } = this.section('context', contextLabel);
		context.title = localize(
			'sessions.info.contextHelp',
			'Estimated input compared with the automatic compaction budget. The unsent draft is excluded.',
		);
		this.contextValue = h(document, 'span', { className: 'ash-session-info-value' });
		summary.append(this.contextValue);
		this.summary = h(document, 'p', { className: 'ash-session-info-usage-label' });
		context.append(this.summary);
		this.usage = this._register(new ProgressBar(context));
		this.usage.element.classList.add('ash-session-info-usage');
		this.usage.element.setAttribute('aria-label', contextLabel);
		host.append(this.element);
		this._register(toDisposable(() => this.element.remove()));

		const resize = new document.defaultView!.ResizeObserver(entries => {
			this.fits = entries[0]!.contentRect.width >= 820;
			if (this.fits) this.popup = false;
			this.renderVisibility();
		});
		resize.observe(host);
		this._register(toDisposable(() => resize.disconnect()));
		this._register(
			storage.onDidChangeValue(event => {
				if (event.scope === StorageScope.PROFILE && event.key === pinnedKey) this.renderVisibility();
			}),
		);
		this._register(model.onDidChange(() => this.render()));
		this._register(workspace.onDidChangeWorkspaceFolders(() => this.render()));
		const observeRepositories = () => {
			this.repositories.clear();
			for (const repository of scm.repositories) {
				this.repositories.add(repository.provider.onDidChangeResources(() => this.render()));
				const history = repository.provider.historyProvider;
				if (history)
					this.repositories.add(
						autorun(reader => {
							history.historyItemRef.read(reader);
							this.render();
						}),
					);
			}
			this.render();
		};
		this._register(scm.onDidAddRepository(observeRepositories));
		this._register(scm.onDidRemoveRepository(observeRepositories));
		observeRepositories();
		this.renderVisibility();
		for (const type of [AccessibleViewType.Help, AccessibleViewType.View])
			this._register(
				AccessibleViewRegistry.register({
					name: 'sessionInfo-' + createUuid(),
					type,
					priority: 95,
					getProvider: () => {
						const focused = this.element.ownerDocument.activeElement as HTMLElement;
						if (!this.element.contains(focused)) return undefined;
						return new AccessibleContentProvider(
							AccessibleViewProviderId.SessionsChat,
							{ type },
							() =>
								type === AccessibleViewType.Help
									? localize(
										'sessions.info.help',
										'Toggle session information beside the session title opens or closes this rail. Press Enter or Space to expand Environment and Context. In Environment, Git branch actions includes Sync changes and Publish branch. Create pull request opens the form for this session. Escape closes floating information and returns focus. Context shows estimated input against the automatic compaction budget, excluding the unsent draft.',
									) + '\n' + this.environmentActions.getAccessibleHelp()
									: [this.environment.textContent, this.environmentActions.getAccessibleContent(), this.summary.textContent].filter(Boolean).join('\n'),
							() => (focused.isConnected ? focused.focus() : this.focusChat()),
							AccessibilityVerbositySettingId.Chat,
						);
					},
				}),
			);
	}

	get visible(): boolean {
		return this.fits ? this.storage.getBoolean(pinnedKey, StorageScope.PROFILE, false) : this.popup;
	}

	setVisible(visible: boolean): void {
		this.conversationVisible = visible;
		if (!visible && this.popup) {
			this.popup = false;
			this.renderVisibility();
		} else { this.environmentActions.setVisible(visible && this.visible); }
	}

	toggle(): void {
		if (this.visible) {
			this.close(true);
			return;
		}
		this.returnFocus = this.host.ownerDocument.activeElement as HTMLElement;
		this.returnActionId = this.returnFocus.closest<HTMLElement>('[data-action-id]')?.dataset.actionId;
		this.bindInteraction();
		if (this.fits) this.storage.store(pinnedKey, true, StorageScope.PROFILE, StorageTarget.USER);
		else this.popup = true;
		this.renderVisibility();
		this.toolbar.focus();
	}

	/** Resolve the current menu item after its toggled state rebuilds the toolbar. */
	private focusTarget(): HTMLElement | undefined {
		if (this.returnFocus?.isConnected) return this.returnFocus;
		return this.returnActionId
			? (this.host.ownerDocument.querySelector<HTMLElement>(
				`[data-action-id="${CSS.escape(this.returnActionId)}"] button`,
			) ?? undefined)
			: undefined;
	}

	private bindInteraction(): void {
		this.interaction.clear();
		// Retained conversations can move to another window; bind to their current document.
		const document = this.host.ownerDocument;
		this.interaction.add(
			addDisposableListener(
				document,
				'pointerdown',
				event => {
					if (
						this.popup &&
						!this.environmentActions.hasOpenPopup &&
						event.target instanceof document.defaultView!.Node &&
						!this.element.contains(event.target) &&
						!this.focusTarget()?.contains(event.target)
					)
						this.close(false);
				},
				true,
			),
		);
		this.interaction.add(
			addDisposableListener(
				document,
				'keydown',
				event => {
					if (event.key === 'Escape' && this.popup && !this.environmentActions.hasOpenPopup) {
						event.preventDefault();
						event.stopPropagation();
						this.close(true);
					}
				},
				true,
			),
		);
	}

	private close(restoreFocus: boolean): void {
		this.popup = false;
		if (this.fits) this.storage.store(pinnedKey, false, StorageScope.PROFILE, StorageTarget.USER);
		this.renderVisibility(false);
		if (restoreFocus) {
			const target = this.focusTarget();
			if (target) target.focus();
			else this.focusChat();
		}
	}

	private renderVisibility(restoreFocus = true): void {
		const hadFocus = this.element.contains(this.host.ownerDocument.activeElement);
		this.element.hidden = !this.visible;
		this.environmentActions.setVisible(this.visible && this.conversationVisible);
		if (!this.visible) this.interaction.clear();
		this.element.classList.toggle('floating', !this.fits);
		this.host.classList.toggle('info-docked', this.visible && this.fits);
		if (!this.visible && hadFocus && restoreFocus) this.focusChat();
		this.changed.fire();
	}

	private section(id: string, label: string): { body: HTMLElement; summary: HTMLElement; } {
		const document = this.host.ownerDocument;
		const details = h(document, 'details', { className: 'ash-session-info-section' });
		const key = `sessions.code.info.${id}.expanded`;
		details.open = this.storage.getBoolean(key, StorageScope.PROFILE, true);
		const summary = h(document, 'summary', { className: 'ash-session-info-section-toggle' });
		summary.textContent = label;
		appendIcon(Lxicon.chevronRightCompact, summary).classList.add('ash-session-info-chevron');
		const body = h(document, 'div', { className: 'ash-session-info-section-body' });
		details.append(summary, body);
		this.body.append(details);
		this._register(
			addDisposableListener(details, 'toggle', () =>
				this.storage.store(key, details.open, StorageScope.PROFILE, StorageTarget.USER),
			),
		);
		return { body, summary };
	}

	private render(): void {
		const selection = this.model.selectedSession;
		const execution =
			selection.kind === 'session'
				? selection.active.session.chats.find(chat => chat.threadId === selection.active.threadId)?.workspace
				: selection.session.workspace.type === 'local' ||
					selection.session.workspace.type === 'ssh' ||
					selection.session.workspace.type === 'provider'
					? buildAgentHostSessionWorkspace(selection.session.workspace)
					: undefined;
		const folder = execution
			? sessionWorkspaceUri(execution)
			: selection.kind === 'untitled' && selection.session.workspace.type === 'current'
				? this.workspace.getWorkspace().folders[0]?.uri
				: undefined;
		const provider = [...this.scm.repositories].find(
			repository =>
				folder &&
				repository.provider.rootUri &&
				extUriBiasedIgnorePathCase.isEqualOrParent(folder, repository.provider.rootUri),
		)?.provider;
		const branch = provider?.historyProvider?.historyItemRef.get()?.name;
		const rows = [
			[Lxicon.remote, folder?.authority || localize('sessions.info.local', 'This computer')],
			[Lxicon.folder, folder ? basename(folder) : localize('sessions.info.noWorkspace', 'No project folder selected')],
			...(branch ? ([[Lxicon.gitBranch, branch]] as const) : []),
		] as const;
		this.environmentHovers.clear();
		this.environment.replaceChildren(
			...rows.map(([icon, text]) => {
				const row = h(this.host.ownerDocument, 'div');
				row.className = 'ash-session-info-row';
				appendIcon(icon, row);
				const label = h(this.host.ownerDocument, 'span');
				label.textContent = text;
				const content = icon === Lxicon.folder && folder ? folder.scheme === 'file' ? folder.fsPath : folder.toString() : text;
				row.append(label);
				this.environmentHovers.add(getHoverDelegate().setupDelayedHover(row, { content }));
				return row;
			}),
		);
		const usage = this.model.inputState.contextUsage;
		const budget = usage && getContextInputBudget(usage);
		const fraction = usage && budget ? usage.estimatedTokens / budget : undefined;
		const percent = fraction === undefined ? undefined : Math.round(fraction * 100);
		this.contextValue.textContent = percent === undefined ? '' : `${percent}%`;
		this.usage.element.hidden = fraction === undefined;
		this.usage.value = fraction;
		this.summary.textContent = usage
			? budget
				? localize(
					'sessions.info.usage',
					'{0}% · {1} / {2} tokens',
					percent,
					usage.estimatedTokens.toLocaleString(),
					budget.toLocaleString(),
				)
				: localize('sessions.info.tokens', '{0} estimated tokens', usage.estimatedTokens.toLocaleString())
			: localize('sessions.info.noUsage', 'Context usage is available after the first response.');
	}
}
