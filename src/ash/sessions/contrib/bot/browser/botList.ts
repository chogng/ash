import { h } from '../../../../base/browser/dom.js';
import { ContextViewHideReason } from '../../../../base/browser/ui/contextview/contextview.js';
import { equals } from '../../../../base/common/arrays.js';
import { cancelOnDispose } from '../../../../base/common/cancellation.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { autorunWithStore, type IObservable } from '../../../../base/common/observable.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchObjectTree } from '../../../../platform/list/browser/listService.js';
import { defaultListStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { contactsTitle } from './bot.js';
import { showBotItemMenu, type IBotItemAction } from './botActions.js';
import { renderBotAvatar } from './botAvatar.js';
import { IBotsViewState, type BotsViewState } from './botsViewState.js';

export interface DiscussionItem {
	readonly id: string;
	readonly label: string;
	readonly icon: Icon;
	readonly avatar?: string;
	readonly member?: string;
}

export class DiscussionTree extends Disposable {
	private readonly tree: WorkbenchObjectTree<DiscussionItem>;
	private active = '';
	private rows: readonly DiscussionItem[] = [];
	private readonly section: HTMLElement;
	private readonly heading: HTMLElement;
	constructor(
		container: HTMLElement, visible: IObservable<boolean>, open: (row: DiscussionItem) => void,
		runItemAction: (id: string, action: IBotItemAction, restoreFocus: () => void) => Promise<void>,
		@IBotsViewState bots: BotsViewState,
		@IConfigurationService configuration: IConfigurationService,
		@IContextKeyService contexts: IContextKeyService,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const document = container.ownerDocument;
		this.section = h(document, 'div', { className: 'ash-discussion-section' });
		this.heading = h(document, 'h3', { className: 'ash-discussion-heading' });
		this.section.append(this.heading);
		container.append(this.section);
		const tree = this.tree = this._register(new WorkbenchObjectTree<DiscussionItem>(this.section, {
			configurationService: configuration,
			ariaLabel: contactsTitle.value,
			styles: {
				...defaultListStyles,
				listHoverBackground: 'var(--ash-sessions-sidebar-hover-background)',
				listActiveSelectionBackground: 'var(--ash-sessions-selectionBackground)',
				listInactiveSelectionBackground: 'var(--ash-sessions-selectionBackground)',
				listActiveSelectionForeground: 'var(--ash-foreground)',
			},
			scrolling: 'external',
			indent: 24,
			multipleSelectionSupport: false,
			expandOnlyOnTwistieClick: false,
			expandOnDoubleClick: false,
			modelOptions: { identityProvider: { getId: item => item.id } },
			keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: item => item.label },
			accessibilityProvider: {
				getAriaLabel: item => item.label,
			},
			getHeight: () => 64,
			renderElement: item => {
				const leading = h(document, 'span', { attributes: { 'aria-hidden': 'true' } });
				renderBotAvatar(leading, item.avatar, item.icon);
				const labels = h(document, 'div', { className: 'ash-bots-tree-labels' },
					h(document, 'span', { className: 'ash-bots-tree-label' }, item.label));
				const row = h(document, 'div', { className: 'ash-bots-tree-group' }, leading, labels);
				return row;
			},
		}));
		tree.domNode.classList.add('ash-bots-tree');

		const menuContext = this._register(contexts.createScoped(tree.element));
		this._register(autorunWithStore((reader, store) => {
			if (!visible.read(reader)) return;
			const token = cancelOnDispose(store);
			store.add(tree.onContextMenu(({ element, anchor, browserEvent }) => {
				if (!element) return;
				const bot = bots.entries.get().find(entry => entry.id === element.id);
				if (!bot) return;
				browserEvent.preventDefault();
				browserEvent.stopPropagation();
				const row = document.getElementById(tree.element.getAttribute('aria-activedescendant') ?? '');
				const group = row?.querySelector<HTMLElement>('.ash-bots-tree-group');
				const restoreFocus = () => {
					if (token.isCancellationRequested) return;
					const target = tree.isCollapsed(bot.id) === undefined ? bots.activeBot.get() : bot.id;
					if (tree.isCollapsed(target) !== undefined) tree.setFocus(target);
					tree.domFocus();
				};
				instantiation.invokeFunction(services => showBotItemMenu(services, menuContext, bot, async action => {
					if (!token.isCancellationRequested) await runItemAction(bot.id, action, restoreFocus);
				}, {
					getAnchor: () => anchor, autoSelectFirstItem: browserEvent.type === 'keydown', menuTarget: group ? { element: group } : undefined, cancellationToken: token,
					onHide: (cancelled, reason) => { if (cancelled && (reason === undefined || reason === ContextViewHideReason.Escape)) restoreFocus(); },
				}));
			}));
		}));

		const syncSelection = (): void => {
			// Focus can move through the tree before the user opens a conversation.
			const active = this.active;
			tree.setSelection(tree.isCollapsed(active) === undefined ? [] : [active]);
		};
		this._register(tree.onDidAccept(({ element }) => open(element)));
		this._register(tree.onPointer(({ element, browserEvent }) => {
			if (browserEvent.button === 0) open(element);
		}));
		this._register(tree.onDidChangeSelection(({ browserEvent }) => {
			if (browserEvent) syncSelection();
		}));
	}

	setItems(title: string, rows: readonly DiscussionItem[], active: string): void {
		const tree = this.tree;
		this.active = active;
		this.section.hidden = !rows.length;
		this.heading.textContent = title;
		tree.element.setAttribute('aria-label', title);
		if (!equals(this.rows, rows, (a, b) => a.id === b.id && a.label === b.label && a.avatar === b.avatar
			&& a.icon === b.icon)) {
			this.rows = rows;
			tree.setChildren(rows.map(element => ({ element })));
		}
		const selected = rows.some(row => row.id === active);
		if (rows.length && !tree.focus) tree.setFocus(selected ? active : rows[0].id);
		tree.setSelection(selected ? [active] : []);
	}

	focus(): void { this.tree.domFocus(); }
}
