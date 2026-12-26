import type { ThemeScope } from './themeRecipe.js';
import { ComposerBand } from './composerBand.js';
import { addDisposableListener, getWindow, h } from '../../../../base/browser/dom.js';
import { SelectBox } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import type { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';

export type ThemeChange = { name: string; } | { deleted: true; } | undefined;

export interface GalleryScene {
	readonly personal?: boolean;
	readonly id: string;
	readonly key: string;
	readonly label: string;
	readonly thumbnail: (host: HTMLElement, lifetime: DisposableStore) => void;
}

interface GalleryOptions {
	readonly title: string;
	readonly query?: string;
	readonly preferredId?: string;
	readonly command: string;
	readonly scenes: readonly GalleryScene[];
	readonly anchor?: HTMLElement;
	readonly scopes: readonly { id: ThemeScope; label: string; }[];
	readonly initialScope: ThemeScope;
	readonly contextMenus: IContextMenuService;
	readonly manage: (item: GalleryScene, action: 'rename' | 'delete') => Promise<ThemeChange>;
	readonly current: (scope: ThemeScope) => string | undefined;
	readonly preview: (id: string | undefined, scope: ThemeScope) => void;
	readonly apply: (id: string | undefined, scope: ThemeScope, original: string | undefined) => void;
	readonly close: () => void;
}

/** The composer anchors one temporary strip. Its preview never writes to the profile. */
export class SceneGallery extends ComposerBand {
	constructor(parent: HTMLElement, options: GalleryOptions) {
		super(parent, options);
		const doc = parent.ownerDocument;
		const { toolbar, content } = this;
		const hint = h(doc, 'span', { className: 'ash-scene-gallery-hint' });
		hint.textContent = localize('sessions.scene.hint', '↵ Apply · Esc Close');
		const grid = h(doc, 'div', { className: 'ash-scene-gallery-grid', attributes: { role: 'group', 'aria-label': options.title } });
		content.append(grid);
		const scopes = this._register(new SelectBox(toolbar, {
			ariaLabel: localize('sessions.scene.scope', 'Apply to'),
			options: options.scopes.map(item => ({ value: item.id, label: item.label })),
			selectedValue: options.initialScope, compactIndicator: true,
		}));
		toolbar.append(hint);

		let scope = options.initialScope;
		let original = options.current(scope);
		const reset: GalleryScene = {
			id: '', key: 'off', label: localize('sessions.scene.off', 'No background'),
			thumbnail: host => host.classList.add('ash-scene-gallery-default'),
		};
		const inherit: GalleryScene = {
			...reset, id: 'inherit', key: 'inherit', label: localize('sessions.scene.inherit', 'Inherit background'),
		};
		const items = [inherit, reset, ...options.scenes];
		const value = (item: GalleryScene) => item === inherit ? undefined : item.id;
		const buttons: HTMLButtonElement[] = [];
		const query = options.query?.toLowerCase();
		const match = options.preferredId ? items.find(item => item.id === options.preferredId)
			: query ? items.slice(1).find(item => item.key === query || item.label.toLowerCase() === query) : undefined;
		let active: GalleryScene | undefined;
		const activate = (item: GalleryScene, focus: boolean) => {
			const button = buttons[items.indexOf(item)];
			if (active !== item) {
				active = item;
				for (const tile of buttons) {
					tile.tabIndex = tile === button ? 0 : -1;
					tile.classList.toggle('is-preview', tile === button);
				}
				options.preview(value(item), scope);
			}
			if (focus || grid.contains(doc.activeElement) && doc.activeElement !== button) {
				button.focus({ preventScroll: true });
				if (focus) button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
			}
		};
		// A keyboard selection can move while the composer is still shrinking.
		const resize = new ResizeObserver(() => {
			if (!this.isDisposed && active && grid.contains(doc.activeElement)) {
				buttons[items.indexOf(active)]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
			}
		});
		resize.observe(grid);
		this._register(toDisposable(() => resize.disconnect()));
		// A large installed catalog should not decode every package resource at once.
		const mounted = new Map<HTMLElement, DisposableStore>();
		const hosts = new Map<HTMLElement, GalleryScene>();
		const mount = (host: HTMLElement, item: GalleryScene) => {
			if (mounted.has(host)) return;
			const lifetime = new DisposableStore();
			mounted.set(host, lifetime);
			item.thumbnail(host, lifetime);
		};
		const Observer = doc.defaultView?.IntersectionObserver;
		const observer = Observer && new Observer(entries => {
			if (this.isDisposed) return;
			for (const entry of entries) {
				const host = entry.target as HTMLElement;
				const item = hosts.get(host);
				if (!item) continue;
				if (entry.isIntersecting) mount(host, item);
				else {
					mounted.get(host)?.dispose();
					mounted.delete(host);
				}
			}
		}, { root: grid });
		this._register(toDisposable(() => {
			observer?.disconnect();
			for (const value of mounted.values()) value.dispose();
		}));
		const menus = new CancellationTokenSource();
		this._register(toDisposable(() => menus.dispose(true)));
		for (const item of items) {
			const button = h(doc, 'button', { className: 'ash-scene-tile', attributes: { type: 'button', title: item.label, 'aria-label': item.label } });
			const image = h(doc, 'span', { className: 'ash-theme-thumbnail' });
			const caption = h(doc, 'span', { className: 'ash-scene-tile-label' });
			caption.textContent = item.label;
			button.append(image, caption);
			grid.append(button);
			buttons.push(button);
			hosts.set(image, item);
			if (observer) observer.observe(image);
			else mount(image, item);
			if (item.personal) {
				button.setAttribute('aria-haspopup', 'menu');
				button.setAttribute('aria-keyshortcuts', 'Shift+F10');
				const manage = async (action: 'rename' | 'delete') => {
					const change = await options.manage(item, action);
					if (this.isDisposed) return;
					if (change && 'deleted' in change) {
						const index = items.indexOf(item);
						observer?.unobserve(image);
						mounted.get(image)?.dispose();
						mounted.delete(image);
						hosts.delete(image);
						items.splice(index, 1);
						buttons.splice(index, 1);
						button.remove();
						if (original === item.id) original = options.current(scope);
						activate(refresh() ?? reset, true);
					} else {
						if (change) {
							button.title = caption.textContent = change.name;
							button.setAttribute('aria-label', change.name);
						}
						activate(item, true);
					}
				};
				const showMenu = (event: MouseEvent | KeyboardEvent) => {
					event.preventDefault();
					event.stopPropagation();
					const keyboard = event.type === 'keydown';
					options.contextMenus.showContextMenu({
						getAnchor: () => 'clientX' in event ? { x: event.clientX, y: event.clientY, targetWindow: getWindow(button) } : button,
						autoSelectFirstItem: keyboard, menuTarget: { element: button }, focusRestore: button,
						cancellationToken: menus.token, iconPlacement: 'none',
						getActions: () => [
							{ id: 'theme.rename', label: localize('sessions.scene.rename', 'Rename'), tooltip: '', enabled: true, run: () => manage('rename') },
							{ id: 'theme.delete', label: localize('sessions.scene.delete', 'Delete'), tooltip: '', enabled: true, destructive: true, run: () => manage('delete') },
						],
					});
				};
				this._register(addDisposableListener(button, 'contextmenu', showMenu));
				this._register(addDisposableListener(button, 'keydown', event => {
					if (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10') showMenu(event);
				}));
			}
			// Opening the strip underneath a stationary pointer must keep the keyboard selection.
			this._register(addDisposableListener(button, 'pointermove', event => {
				if (event.pointerType === 'mouse') activate(item, false);
			}));
			this._register(addDisposableListener(button, 'focus', () => activate(item, false)));
			this._register(addDisposableListener(button, 'click', () => options.apply(value(item), scope, original)));
		}
		const refresh = () => {
			if (scope === 'global') buttons[0].remove();
			else grid.prepend(buttons[0]);
			const current = original === undefined ? (scope === 'global' ? reset : inherit) : items.find(item => item.id === original);
			items.forEach((item, i) => buttons[i].setAttribute('aria-pressed', String(item === current)));
			return current;
		};
		this._register(scopes.onDidSelect(event => {
			const selected = options.scopes.find(item => item.id === event.value);
			if (!selected) return;
			scope = selected.id;
			original = options.current(scope);
			const next = active;
			active = undefined;
			const current = refresh();
			activate(next && next !== inherit && next !== reset ? next : current ?? reset, true);
		}));
		this._register(addDisposableListener(grid, 'keydown', event => {
			if (event.isComposing || event.defaultPrevented || !active) return;
			const visible = scope === 'global' ? items.slice(1) : items;
			const index = visible.indexOf(active);
			if (event.key === 'Enter' || event.key === ' ') {
				event.preventDefault();
				options.apply(value(active), scope, original);
			} else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft' || event.key === 'Home' || event.key === 'End') {
				event.preventDefault();
				const next = event.key === 'Home' ? 0 : event.key === 'End' ? visible.length - 1
					: (index + (event.key === 'ArrowRight' ? 1 : -1) + visible.length) % visible.length;
				activate(visible[next], true);
			}
		}));
		this.show();
		const current = refresh();
		activate(match ?? current ?? options.scenes[0] ?? reset, true);
	}
}
