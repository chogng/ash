import { addDisposableListener, getWindow, h } from '../../../../base/browser/dom.js';
import { FocusNavigationBoundary, FocusNavigationDirection, moveFocus } from '../../../../base/browser/focus.js';
import { ActionBar } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { AnchorAlignment, ContextView, ContextViewFocusRestore } from '../../../../base/browser/ui/contextview/contextview.js';
import { SelectBox } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { Switch } from '../../../../base/browser/ui/toggle/toggle.js';
import { Action } from '../../../../base/common/actions.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import type { SymphonyDisplayOptions, SymphonyDisplayProperty, SymphonyGrouping, SymphonyOrdering } from '../../../../platform/symphony/common/symphonyService.js';
import { defaultButtonStyles, defaultSelectBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { defaultDisplay, displayPropertyLabels, groupingLabels, orderingLabels } from './symphonyDisplay.js';
import './symphonyDisplayMenu.css';

const displayLabel = localize2('symphony.display.options', 'Display options');
const propertyKeys = Object.keys(displayPropertyLabels) as SymphonyDisplayProperty[];
const groupingKeys = Object.keys(groupingLabels) as SymphonyGrouping[];
const orderingKeys = Object.keys(orderingLabels) as SymphonyOrdering[];

interface DisplayActions {
	readonly change: (display: SymphonyDisplayOptions) => void;
	readonly reset: () => void;
	readonly setDefault: () => Promise<void>;
}

export class SymphonyDisplayMenu extends Disposable {
	private readonly trigger: Button;
	private projectId: string | undefined;
	private display = defaultDisplay;
	private modified = false;
	private saving = false;
	private render: (() => void) | undefined;

	constructor(
		parent: HTMLElement,
		private readonly actions: DisplayActions,
		@IContextViewService private readonly views: IContextViewService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
	) {
		super();
		this.trigger = this._register(new Button(parent, {
			...defaultButtonStyles, icon: Lxicon.settings, iconOnly: true, presentation: 'secondary',
			label: displayLabel.value, title: displayLabel.value, onClick: () => this.render ? this.hide() : this.show(),
		}));
		this.element.classList.add('ash-symphony-display-trigger');
		this.element.setAttribute('aria-haspopup', 'dialog');
		this.element.setAttribute('aria-expanded', 'false');
		this.trigger.hidden = true;
		this._register(toDisposable(() => this.hide()));
	}

	/** Stable toolbar anchor for placement by the editor. */
	public get element(): HTMLButtonElement { return this.trigger.element; }

	public update(projectId: string | undefined, display: SymphonyDisplayOptions, modified: boolean): void {
		if (this.projectId !== projectId) {
			this.hide();
			this.projectId = projectId;
			this.trigger.hidden = !projectId;
		}
		if (this.display === display && this.modified === modified) {
			return;
		}
		this.display = display;
		this.modified = modified;
		this.trigger.toggleClassName('modified', modified);
		if (modified) {
			this.element.setAttribute('aria-description', localize('symphony.display.modified', 'Personal display settings are active.'));
		} else {
			this.element.removeAttribute('aria-description');
		}
		this.render?.();
	}

	public hide(): void {
		if (this.render) {
			this.views.hide();
		}
	}

	private async saveDefault(): Promise<void> {
		if (!this.modified || this.saving) {
			return;
		}
		this.saving = true;
		this.render?.();
		try {
			await this.actions.setDefault();
		} finally {
			this.saving = false;
			this.render?.();
		}
	}

	private show(): void {
		const store = new DisposableStore();
		const document = this.element.ownerDocument;
		const panel = h(document, 'div', {
			className: 'ash-symphony-display',
			attributes: { role: 'dialog', 'aria-label': displayLabel.value },
		});
		store.add(this.contextKeys.createScoped(panel)).createKey('sessionsSymphonyFocused', true);
		const body = h(document, 'div', { className: 'ash-symphony-display-body' });
		const settings = h(document, 'div', { className: 'ash-symphony-display-section' });
		const layoutAction = (id: SymphonyDisplayOptions['layout'], label: string): Action => {
			const action = store.add(new Action(id, label, '', true, () => this.actions.change({ ...this.display, layout: id })));
			action.icon = id === 'list' ? Lxicon.listUnordered : Lxicon.kanbanFilled;
			return action;
		};
		const layouts = [
			layoutAction('list', localize('symphony.display.list', 'List')),
			layoutAction('board', localize('symphony.display.board', 'Board')),
		];
		const layout = store.add(new ActionBar(settings, {
			ariaLabel: localize('symphony.display.layout', 'Layout'),
			actions: layouts,
			actionViewItemOptions: {
				iconOnly: false, buttonStyles: defaultButtonStyles, buttonPresentation: 'secondary',
				buttonClassName: 'ash-symphony-display-layout-button',
			},
		}));
		layout.domNode.classList.add('ash-symphony-display-layout');
		// Keep option lists inside the dialog's pointer scope. The window's single
		// shared ContextView already hosts the dialog itself.
		const options = store.add(new ContextView(panel));
		const fields = h(document, 'div', { className: 'ash-symphony-display-fields' });
		settings.append(fields);
		const field = (name: 'columns' | 'rows' | 'ordering', label: string, reverse?: 'reverseColumns' | 'reverseOrdering'): (label: string) => void => {
			const caption = h(document, 'span', {}, label);
			fields.append(caption);
			let direction: Button | undefined;
			if (reverse) {
				const title = reverse === 'reverseColumns'
					? localize('symphony.display.reverseColumns', 'Reverse group order')
					: localize('symphony.display.reverseOrdering', 'Reverse issue order');
				direction = store.add(new Button(fields, {
					...defaultButtonStyles, presentation: 'secondary', label: title, title, iconOnly: true, icon: reverse === 'reverseColumns' ? Lxicon.sort : Lxicon.sortPrecedence,
					onClick: () => this.actions.change({ ...this.display, [reverse]: !this.display[reverse] }),
				}));
			}
			const select = store.add(new SelectBox(fields, {
				ariaLabel: label, presentation: 'field', compactIndicator: true, contextViewProvider: options,
				options: name === 'ordering' ? orderingKeys.map(value => ({ value, label: orderingLabels[value].value })) : [],
			}, defaultSelectBoxStyles));
			store.add(select.onDidSelect(({ value }) => this.actions.change({ ...this.display, [name]: value })));
			let excluded: SymphonyGrouping | undefined;
			return (label: string): void => {
				if (caption.textContent !== label) {
					caption.textContent = label;
					select.setAriaLabel(label);
				}
				if (direction && reverse) {
					direction.checked = this.display[reverse];
					direction.hidden = name === 'columns' && this.display.columns === 'none';
				}
				if (name !== 'ordering') {
					const other = name === 'columns' ? this.display.rows : this.display.columns;
					if (excluded !== other) {
						excluded = other;
						select.setOptions(groupingKeys.map(value => ({ value, label: groupingLabels[value].value, disabled: value !== 'none' && value === other })));
					}
				}
				if (select.value !== this.display[name]) {
					select.value = this.display[name];
				}
			};
		};
		const columnsLabel = localize('symphony.display.columns', 'Columns');
		const rowsLabel = localize('symphony.display.rows', 'Rows');
		const orderingLabel = localize('symphony.display.ordering', 'Ordering');
		const columns = field('columns', columnsLabel, 'reverseColumns');
		const rows = field('rows', rowsLabel);
		const ordering = field('ordering', orderingLabel, 'reverseOrdering');

		const toggle = (parent: HTMLElement, key: 'completedByRecency' | 'showSubIssues' | 'showEmptyColumns', label: string): Switch =>
			store.add(new Switch(parent, {
				label, contentPlacement: 'before-control', onChange: value => this.actions.change({ ...this.display, [key]: value }),
			}));
		const recency = toggle(settings, 'completedByRecency', localize('symphony.display.recency', 'Order completed by recency'));
		const issues = h(document, 'div', { className: 'ash-symphony-display-section' });
		const subIssues = toggle(issues, 'showSubIssues', localize('symphony.display.subIssues', 'Show sub-issues'));
		const details = h(document, 'div', { className: 'ash-symphony-display-section' });
		const board = h(document, 'div', { className: 'ash-symphony-display-board' },
			h(document, 'h3', {}, localize('symphony.display.boardOptions', 'Board options')));
		const empty = toggle(board, 'showEmptyColumns', localize('symphony.display.emptyColumns', 'Show empty columns'));
		const propertiesLabel = localize('symphony.display.properties', 'Display properties');
		const properties = h(document, 'div', {
			className: 'ash-symphony-display-properties', attributes: { role: 'group', 'aria-label': propertiesLabel },
		});
		details.append(board, h(document, 'span', {}, propertiesLabel), properties);
		const chips = propertyKeys.map(key => store.add(new Button(properties, {
			...defaultButtonStyles, presentation: 'secondary', label: displayPropertyLabels[key].value,
			onClick: () => {
				const current = this.display.properties;
				const properties = current.includes(key) ? current.filter(value => value !== key) : [...current, key];
				this.actions.change({ ...this.display, properties });
			},
		})));

		const footer = h(document, 'div', { className: 'ash-symphony-display-footer' });
		const reset = store.add(new Button(footer, {
			...defaultButtonStyles, presentation: 'secondary', label: localize('symphony.display.reset', 'Reset'),
			onClick: () => { if (this.modified) { this.actions.reset(); } },
		}));
		const save = store.add(new Button(footer, {
			...defaultButtonStyles, presentation: 'secondary', label: localize('symphony.display.setDefault', 'Set default for everyone'),
			onClick: () => this.saveDefault(),
		}));
		body.append(settings, issues, details);
		panel.append(body, footer);
		// Wait for a nested SelectBox to close and return focus to its trigger
		// before advancing Tab. The shared focus trap runs in the capture phase.
		store.add(addDisposableListener(panel, 'keydown', event => {
			if (event.key !== 'Tab' || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) {
				return;
			}
			event.preventDefault();
			const direction = event.shiftKey ? FocusNavigationDirection.Backward : FocusNavigationDirection.Forward;
			const next = moveFocus(panel, direction, FocusNavigationBoundary.Wrap);
			(next?.closest('label') ?? next)?.scrollIntoView({ block: 'nearest' });
		}));

		this.render = () => {
			const display = this.display;
			const isBoard = display.layout === 'board';
			for (const action of layouts) {
				action.checked = action.id === display.layout;
			}
			layout.setTabStop(display.layout);
			columns(isBoard ? columnsLabel : localize('symphony.display.grouping', 'Grouping'));
			rows(isBoard ? rowsLabel : localize('symphony.display.subGrouping', 'Sub-grouping'));
			ordering(orderingLabel);
			recency.checked = display.completedByRecency;
			subIssues.checked = display.showSubIssues;
			board.hidden = !isBoard;
			empty.checked = display.showEmptyColumns;
			chips.forEach((chip, index) => { chip.checked = display.properties.includes(propertyKeys[index]!); });
			// Keep the active footer button focused after a successful reset or save.
			reset.element.setAttribute('aria-disabled', String(!this.modified));
			save.element.setAttribute('aria-disabled', String(!this.modified || this.saving));
			save.element.setAttribute('aria-busy', String(this.saving));
			footer.classList.toggle('unchanged', !this.modified);
			save.toggleClassName('saving', this.saving);
		};
		this.render();
		const anchor = this.element;
		anchor.focus();
		if (this.views.show({
			anchor, content: panel, presentation: 'menu', anchorAlignment: AnchorAlignment.Right, gap: 4,
			focusRestore: ContextViewFocusRestore.Previous,
			isTargetWithin: target => anchor.contains(target),
			getAnchor: () => {
				const bounds = anchor.getBoundingClientRect();
				const space = Math.max(bounds.top, getWindow(anchor).innerHeight - bounds.bottom);
				panel.style.maxBlockSize = `${Math.max(0, space - 12)}px`;
				return bounds;
			},
			onHide: () => {
				this.render = undefined;
				this.trigger.toggleClassName('open', false);
				anchor.setAttribute('aria-expanded', 'false');
				store.dispose();
			},
		})) {
			this.trigger.toggleClassName('open', true);
			anchor.setAttribute('aria-expanded', 'true');
			layout.focus();
		}
	}
}
