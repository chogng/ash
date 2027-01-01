import './searchPicker.css';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { observeResize } from '../../../../base/browser/observer.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { KeybindingLabel } from '../../../../base/browser/ui/keybindinglabel/keybindinglabel.js';
import { TabList, type TabListItem } from '../../../../base/browser/ui/tablist/tabList.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { autorun, observableValue, type IObservable } from '../../../../base/common/observable.js';
import { Keybinding, logicalKey, resolveKeybinding, ResolvedKeybinding } from '../../../../base/common/keybindings.js';
import { getKeybindingLabel, KeybindingLabelStyle } from '../../../../base/common/keybindingLabels.js';
import { formatTimeAgo } from '../../../../base/common/date.js';
import { getNLSLanguage, localize } from '../../../../nls.js';
import {
	defaultListStyles,
	defaultKeybindingLabelStyles,
} from '../../../../platform/theme/browser/defaultStyles.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { WorkbenchList } from '../../../../platform/list/browser/listService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IHoverService } from '../../../../platform/hover/browser/hoverService.js';
import {
	IAccessibleViewService,
	AccessibilityVerbositySettingId,
} from '../../../../platform/accessibility/browser/accessibleView.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import type { SessionId } from '../../../../workbench/services/sessions/common/session.js';
import { renderSearchHeader, searchDialogPresentation } from './searchHeader.js';
import { SessionsSearchModel, type SearchCategory, type SearchResult, type SearchTarget } from './searchModel.js';

interface SearchPickerState {
	readonly query: string;
	readonly category: SearchCategory;
	readonly selectedId: string | undefined;
}

/** Product search owns its DOM and presentation; shared controls supply interaction primitives. */
export class SessionsSearchPicker extends Disposable {
	private readonly dialog: Dialog;
	private readonly input: HTMLInputElement;
	private readonly model: SessionsSearchModel;
	private readonly results: WorkbenchList<SearchResult>;
	private accepted: SearchTarget | undefined;
	private readonly restoring = observableValue(this, false);
	private readonly openError = observableValue<string | undefined>(this, undefined);
	private acceptGeneration = 0;

	constructor(
		container: HTMLElement,
		sourceResults: IObservable<readonly SearchResult[]>,
		private readonly restore: (sessionId: SessionId, isCurrent: () => boolean) => Promise<Extract<SearchTarget, { kind: 'session'; }> | undefined>,
		@IInstantiationService instantiation: IInstantiationService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IAccessibleViewService accessibleView: IAccessibleViewService,
		@IHoverService hoverService: IHoverService,
	) {
		super();
		const document = container.ownerDocument;
		const archived = localize('chatSession.archived', 'Archived');
		const relativeTime = new Intl.RelativeTimeFormat(getNLSLanguage(), { numeric: 'auto' });
		const fullTime = new Intl.DateTimeFormat(getNLSLanguage(), { dateStyle: 'long', timeStyle: 'short' });
		const timeLabel = (result: SearchResult) => result.updatedAt !== undefined && Number.isFinite(new Date(result.updatedAt).getTime())
			? formatTimeAgo(result.updatedAt, Date.now(), relativeTime) ?? relativeTime.format(0, 'second')
			: undefined;
		this.model = this._register(instantiation.createInstance(SessionsSearchModel, sourceResults));
		const content = h(document, 'div', { className: 'ash-sessions-search' });
		const title = localize('sessions.search.title', 'Search');
		const hint = accessibleView.getOpenAriaHint(AccessibilityVerbositySettingId.SessionsSearch);
		this.dialog = this._register(new Dialog(container, title, [], createWorkbenchDialogOptions({
			extraClasses: ['ash-sessions-search-shell', 'ash-sessions-search-dialog'],
			...searchDialogPresentation,
			renderBody: body => body.append(content),
		}, instantiation.getOptional(IHostService))));
		const scope = this._register(contextKeys.createScoped(content));
		scope.createKey('sessionsSearchFocused', true);
		this.input = renderSearchHeader(content, this._store,
			hint ? localize('sessions.search.ariaLabel', 'Search. {0}', hint) : title, title, () => this.dialog.requestClose());
		this.input.setAttribute('role', 'combobox');
		this.input.setAttribute('aria-autocomplete', 'list');
		this.input.setAttribute('aria-expanded', 'true');
		const navigation = h(document, 'div', { className: 'ash-sessions-search-categories' });
		const categories = this._register(
			new TabList<SearchCategory>(navigation, {
				ariaLabel: localize('sessions.search.categories', 'Search categories'),
				presentation: 'navigation',
				onActivate: category => this.model.setCategory(category),
			}),
		);
		const body = h(document, 'section', { className: 'ash-sessions-search-body' });
		const resultsHost = h(document, 'div', { className: 'ash-sessions-search-results' });
		this.results = this._register(
			new WorkbenchList<SearchResult>('SessionsSearch', resultsHost, {
				getHeight: result => result.category === 'actions' || result.startsArchivedSection ? 68 : 36,
				getTemplateId: () => 'result',
			}, [{
				templateId: 'result',
				renderTemplate: listRow => ({ listRow, hovers: new DisposableStore() }),
				renderElement: (result, _index, { listRow, hovers }: { listRow: HTMLElement; hovers: DisposableStore; }) => {
					const heading = result.startsArchivedSection ? archived : result.category === 'actions' ? localize('sessions.search.actions', 'Actions') : undefined;
					listRow.classList.toggle('ash-sessions-search-section', !!heading);
					const row = h(document, 'div', { className: 'ash-sessions-search-result' });
					if (heading) {
						row.append(
							h(
								document,
								'div',
								{ className: 'ash-sessions-search-heading', attributes: { 'aria-hidden': 'true' } },
								heading,
							),
						);
					}
					const line = h(document, 'div', { className: 'ash-sessions-search-result-line' });
					const conversation = result.category === 'chats' || result.category === 'sessions';
					line.classList.toggle('ash-sessions-search-conversation', conversation);
					appendIcon(result.icon, line);
					const title = h(document, 'span', { className: 'ash-sessions-search-result-title' }, result.title);
					hovers.add(hoverService.setupDelayedHover(title, { content: result.title }));
					line.append(title);
					if (result.description) {
						const description = h(
							document,
							'span',
							{ className: 'ash-sessions-search-result-description' },
							conversation ? `· ${result.description}` : result.description,
						);
						hovers.add(hoverService.setupDelayedHover(description, { content: result.description }));
						line.append(description);
					}
					const label = timeLabel(result);
					if (label && result.updatedAt !== undefined) {
						const date = new Date(result.updatedAt);
						const time = h(document, 'time', { className: 'ash-sessions-search-result-time', attributes: { datetime: date.toISOString() } }, label);
						hovers.add(hoverService.setupDelayedHover(time, { content: fullTime.format(date) }));
						line.append(time);
					} else {
						line.append(h(document, 'span', { className: 'ash-sessions-search-result-open', attributes: { 'aria-hidden': 'true' } }, '↵'));
					}
					row.append(line);
					listRow.replaceChildren(row);
				},
				disposeElement: (_result, _index, { hovers }) => hovers.clear(),
				disposeTemplate: ({ hovers }) => hovers.dispose(),
			}], {
				configurationService,
				selectionNavigation: false,
				openOnSingleClick: true,
				keyboardNavigation: false,
				loopNavigation: true,
				styles: {
					...defaultListStyles,
					listActiveSelectionBackground: 'var(--ash-toolbar-hoverBackground)',
					listActiveSelectionForeground: 'var(--ash-foreground)',
				},
				ariaLabel: localize('sessions.search.results', 'Search results'),
				domFocusable: false,
				getId: result => result.id,
				accessibilityProvider: {
					getAriaLabel: result => [result.title, result.description, timeLabel(result), result.target.kind === 'archivedSession' ? archived : undefined].filter(Boolean).join(', '),
				},
			}),
		);
		this.input.setAttribute('aria-controls', this.results.element.id);
		body.id = `${this.results.element.id}-panel`;
		body.setAttribute('role', 'tabpanel');
		const categoryTabs: readonly TabListItem<SearchCategory>[] = [
			{ id: 'all', label: localize('sessions.search.all', 'All') },
			{ id: 'chats', label: localize('sessions.list.chats', 'Chats') },
			{ id: 'sessions', label: localize('sessions.search.sessions', 'Sessions') },
			{ id: 'projects', label: localize('sessions.search.projects', 'Projects') },
			{ id: 'scheduled', label: localize('sessions.search.scheduled', 'Tasks') },
			{ id: 'meetings', label: localize('sessions.search.meetings', 'Meetings') },
			{ id: 'bots', label: localize('sessions.search.bots', 'Bots') },
		].map(item => ({
			...item,
			value: item.id as SearchCategory,
			tabId: `${body.id}-${item.id}`,
			panelId: body.id,
		}));
		const message = h(document, 'div', { className: 'ash-sessions-search-empty', attributes: { role: 'status' } });
		body.append(resultsHost, message);
		const footer = h(document, 'footer', { className: 'ash-sessions-search-footer' });
		const hints = [
			{ label: localize('sessions.search.close', 'Close'), keys: [{ key: 'Escape', label: 'Esc' }] },
			{
				label: localize('sessions.search.navigate', 'Navigate'),
				keys: [
					{ key: 'ArrowUp', label: '↑' },
					{ key: 'ArrowDown', label: '↓' },
				],
			},
			{ label: localize('sessions.search.open', 'Open'), keys: [{ key: 'Enter', label: '↵' }] },
		];
		for (const { label, keys } of hints) {
			const item = h(document, 'span');
			const shortcuts = h(document, 'span', { className: 'ash-sessions-search-shortcuts' });
			for (const { key, label: symbol } of keys) {
				const keybinding = resolveKeybinding(Keybinding.single(logicalKey(key)));
				const shortcut = this._register(
					new KeybindingLabel(shortcuts, {
						...defaultKeybindingLabelStyles,
						presentation: 'keycap',
						keybinding: new ResolvedKeybinding(
							keybinding.chords.map(chord => ({ ...chord, label: symbol })),
							keybinding.operatingSystem,
						),
					}),
				);
				// Keep the spoken key name independent of the compact visual symbol.
				shortcut.element.setAttribute('aria-label', getKeybindingLabel(keybinding, KeybindingLabelStyle.Aria));
			}
			item.append(label, shortcuts);
			footer.append(item);
		}
		content.append(navigation, body, footer);
		const updateActive = (): void => {
			const row = this.results.row(this.results.activeIndex);
			if (row) {
				this.input.setAttribute('aria-activedescendant', row.id);
			} else {
				this.input.removeAttribute('aria-activedescendant');
			}
		};
		this._register(this.results.onDidChangeActive(updateActive));
		this._register(this.results.onDidRenderRows(updateActive));
		this._register(
			this.results.onDidOpen(({ element }) => void this.accept(element.target)),
		);
		this._register(addDisposableListener(this.input, 'input', () => this.model.setQuery(this.input.value)));
		this._register(
			addDisposableListener(this.input, 'keydown', event => {
				if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
					event.preventDefault();
					event.stopPropagation();
					if (event.key === 'ArrowDown') {
						this.results.focusNext(event);
					} else {
						this.results.focusPrevious(event);
					}
				} else if (event.key === 'Enter' && !event.isComposing) {
					event.preventDefault();
					event.stopPropagation();
					this.results.acceptActive(event);
				}
			}),
		);
		this._register(
			addDisposableListener(navigation, 'keydown', event => {
				if (event.key === 'ArrowDown') {
					event.preventDefault();
					event.stopPropagation();
					this.focus();
				}
			}),
		);
		this._register(observeResize(resultsHost, () => this.results.layout(resultsHost.clientHeight)));
		this._register(
			autorun(reader => {
				const state = this.model.state.read(reader);
				const restoring = this.restoring.read(reader);
				const error = this.openError.read(reader) ?? state.error;
				categories.setTabs(categoryTabs.filter(tab => tab.id !== (state.scope === 'chat' ? 'sessions' : 'chats')), state.category);
				body.setAttribute('aria-labelledby', `${body.id}-${state.category}`);
				this.results.items = state.results;
				if (this.results.activeIndex < 0 && state.results.length) {
					this.results.setActiveIndex(0);
				}
				message.textContent =
					error ?? (restoring
						? localize('sessions.search.restoring', 'Restoring session…')
						: state.loading
							? localize('sessions.search.loading', 'Searching…')
							: localize('sessions.search.empty', 'No matching results'));
				message.hidden = !error && !restoring && state.results.length > 0;
				body.setAttribute('aria-busy', String(state.loading));
			}),
		);
	}

	private async accept(target: SearchTarget): Promise<void> {
		if (target.kind === 'archivedSession' && this.restoring.get()) return;
		const generation = ++this.acceptGeneration;
		const isCurrent = () => !this.isDisposed && generation === this.acceptGeneration;
		this.openError.set(undefined);
		if (target.kind === 'archivedSession') {
			this.restoring.set(true);
			try {
				const restored = await this.restore(target.sessionId, isCurrent);
				if (!restored || !isCurrent()) return;
				target = restored;
			} catch {
				if (isCurrent()) this.openError.set(localize('sessions.search.restoreFailed', 'Could not restore the session.'));
				return;
			} finally {
				if (isCurrent()) this.restoring.set(false);
			}
		}
		this.accepted = target;
		await this.dialog.requestClose();
	}

	get state(): SearchPickerState {
		const { query, category } = this.model.state.get();
		return { query, category, selectedId: this.results.activeItem?.id };
	}

	async show(refreshSources: () => Promise<unknown>, retry?: SearchPickerState): Promise<SearchTarget | undefined> {
		if (retry) {
			this.input.value = retry.query;
			this.model.setQuery(retry.query);
			this.model.setCategory(retry.category);
			const index = this.results.items.findIndex(result => result.id === retry.selectedId);
			if (index !== -1) this.results.setActiveIndex(index);
			this.openError.set(localize('sessions.search.openFailed', 'Could not open the session.'));
		}
		const closed = this.dialog.show();
		this.focus();
		void this.model.refresh(refreshSources);
		await closed;
		this.acceptGeneration++;
		this.restoring.set(false);
		return this.accepted;
	}

	focus(): void {
		this.input.focus();
	}
}
