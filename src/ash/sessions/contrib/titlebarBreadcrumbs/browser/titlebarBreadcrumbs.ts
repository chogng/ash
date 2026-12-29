import './titlebarBreadcrumbs.css';
import { textMenuProvider } from '../../../../base/browser/contextmenu.js';
import { addDisposableListener, h, stopEvent } from '../../../../base/browser/dom.js';
import { focusFirst, focusLast, FocusNavigationBoundary, FocusNavigationDirection, moveFocus } from '../../../../base/browser/focus.js';
import { ActionViewItem, type ActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { DropdownMenu } from '../../../../base/browser/ui/dropdown/dropdown.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import type { IAction } from '../../../../base/common/actions.js';
import { DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, autorunWithStore } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { ActionWidgetDropdown } from '../../../../platform/actionWidget/browser/actionWidgetDropdown.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { InlineEditInputBox, inlineRenameOptions, renameData } from '../../../../workbench/browser/parts/views/inlineEditInputBox.js';
import { renderSessionWorkspaceTitle } from '../../../../workbench/services/sessions/browser/sessionWorkspaceTitle.js';
import { ITitlebarBreadcrumbsService, type TitlebarBreadcrumbsProvider } from './titlebarBreadcrumbsService.js';

/** The title bar owns the trail and its interaction. Providers supply the active page's path. */
export class TitlebarBreadcrumbsControl extends ActionViewItem {
	private root?: Button;
	private tabbable = true;

	constructor(
		action: IAction, options: ActionViewItemOptions,
		@ITitlebarBreadcrumbsService private readonly breadcrumbs: ITitlebarBreadcrumbsService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IContextMenuService private readonly menus: IContextMenuService,
	) {
		super(action, options);
	}

	override render(container: HTMLElement): void {
		this._register(autorunWithStore((reader, store) => {
			const provider = this.breadcrumbs.activeProvider.read(reader);
			if (provider) this.renderTrail(container, provider, store);
		}));
	}

	override focus(): void { this.root?.focus(); }

	override setTabbable(tabbable: boolean): void {
		this.tabbable = tabbable;
		if (this.root) this.root.element.tabIndex = tabbable ? 0 : -1;
	}

	private renderTrail(container: HTMLElement, provider: TitlebarBreadcrumbsProvider, store: DisposableStore): void {
		const document = container.ownerDocument;
		const trail = h(document, 'nav', {
			className: 'ash-titlebar-breadcrumbs ash-titlebar-interactive-region',
			attributes: { 'aria-label': provider.navigationLabel ?? provider.root.label },
		});
		container.append(trail);
		store.add(toDisposable(() => { this.root = undefined; trail.remove(); }));
		this.root = store.add(new Button(trail, { label: provider.root.label, onClick: provider.root.run }));
		this.setTabbable(this.tabbable);

		const picker = provider.picker;
		const switcher = picker && store.add(this.instantiation.createInstance(ActionWidgetDropdown, trail, {
			label: '', ariaLabel: picker.label,
			buttonOptions: { icon: Lxicon.chevronRightCompact, iconOnly: true, presentation: 'quiet', size: 'standard', title: picker.label },
			actionProvider: picker,
			listOptions: {
				className: 'ash-titlebar-breadcrumb-picker', presentation: 'details', menuIconPlacement: 'leading-with-trailing-check',
				showFilter: true, focusFilterOnOpen: true, ariaLabel: picker.searchLabel, filterPlaceholder: picker.searchLabel,
				minWidth: 256, maxWidth: 360, filterStatus: picker.filterStatus,
			},
		}));
		const separator = switcher?.element ?? appendIcon(Lxicon.chevronRightCompact, trail);
		const current = renderSessionWorkspaceTitle(trail, store, () => provider.path.get()?.tooltip);
		current.setAttribute('aria-current', 'page');
		if (provider.heading) {
			current.setAttribute('role', 'heading');
			current.setAttribute('aria-level', '1');
			current.setAttribute('aria-live', 'polite');
		}

		const edit = store.add(new MutableDisposable<DisposableStore>());
		const label = provider.menuLabel ?? localize('toolbar.moreActions', 'More Actions');
		const more = store.add(new Button(trail, {
			...defaultButtonStyles, label, title: label, icon: Lxicon.ellipsisLarge, iconOnly: true,
		}));
		const menu = store.add(new DropdownMenu(more.element, () => {
			const path = provider.path.get();
			return path?.getActions?.(beginRename, () => {
				if (!trail.isConnected || provider.path.get()?.id !== path.id) return false;
				more.focus();
				return true;
			}) ?? [];
		}, textMenuProvider(this.menus)));

		const beginRename = () => {
			const path = provider.path.get();
			const rename = path?.rename;
			if (!rename || path.busy || edit.value) return;
			menu.hide();
			const session = edit.value = new DisposableStore();
			const controller = new AbortController();
			current.hidden = more.element.hidden = true;
			session.add(toDisposable(() => {
				controller.abort();
				current.hidden = false;
				more.element.hidden = !provider.path.get()?.getActions;
			}));
			session.add(this.instantiation.createInstance(InlineEditInputBox, trail, renameData({
				name: path.current, validate: rename.validate,
				rename: value => rename.run(value, controller.signal),
				finish: restoreFocus => {
					if (edit.value !== session) return;
					edit.clear();
					if (restoreFocus) more.focus();
				},
			}), { ...inlineRenameOptions, ariaLabel: rename.label }));
		};
		store.add(addDisposableListener(current, 'dblclick', beginRename));

		const parents: { button: Button; separator: HTMLElement; }[] = [];
		let currentId: string | undefined;
		store.add(autorun(reader => {
			const path = provider.path.read(reader);
			if (!path) return;
			if (path.id !== currentId || path.busy) {
				switcher?.hide();
				menu.hide();
				edit.clear();
			}
			currentId = path.id;
			const links = path.parents ?? [];
			while (parents.length > links.length) {
				const last = parents.pop()!;
				last.separator.remove();
				store.delete(last.button);
				last.button.dispose();
			}
			for (const [index, link] of links.entries()) {
				const existing = parents[index];
				if (existing) {
					if (existing.button.label !== link.label) existing.button.label = link.label;
				} else {
					const icon = appendIcon(Lxicon.chevronRightCompact, trail);
					const button = store.add(new Button(trail, { label: link.label, onClick: () => provider.path.get()?.parents?.[index]?.run() }));
					separator.before(icon, button.element);
					parents.push({ button, separator: icon });
				}
			}
			switcher?.setEnabled(!path.busy);
			more.enabled = !!path.getActions && !path.busy;
			more.element.hidden = !path.getActions || !!edit.value;
			if (current.textContent !== path.current) current.textContent = path.current;
			current.classList.toggle('editable', !!path.rename && !path.busy);
		}));

		store.add(addDisposableListener(trail, 'keydown', event => {
			if (current.hidden || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
			switch (event.key) {
				case 'Home': focusFirst(trail); break;
				case 'End': focusLast(trail); break;
				case 'ArrowRight': moveFocus(trail, FocusNavigationDirection.Forward, FocusNavigationBoundary.Wrap); break;
				case 'ArrowLeft': moveFocus(trail, FocusNavigationDirection.Backward, FocusNavigationBoundary.Wrap); break;
				default: return;
			}
			stopEvent(event);
		}));
	}
}
