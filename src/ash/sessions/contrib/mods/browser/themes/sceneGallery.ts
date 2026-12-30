import './media/sceneGallery.css';
import type { ThemeScope } from './themeRecipe.js';
import { selectScene, type CoverageChoice, type SceneSelection, type ThemeChoice } from './themeCatalog.js';
import { ComposerBand } from '../composerBand.js';
import { addDisposableListener, getWindow, h } from '../../../../../base/browser/dom.js';
import { setButtonPressed } from '../../../../../base/browser/ui/button/button.js';
import { ScrollPager } from '../../../../../base/browser/ui/scrollbar/scrollPager.js';
import { SelectBox } from '../../../../../base/browser/ui/selectbox/selectbox.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { GridColumnLayout, GridVirtualizer } from '../../../../../base/common/virtualizer.js';
import { localize } from '../../../../../nls.js';
import type { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import type { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { isSceneCoverage, type SceneCoverage } from '../../../../../workbench/services/extensions/common/modArtwork.js';

export type ThemeChange = { name: string; } | { deleted: true; } | undefined;

export interface GalleryScene extends ThemeChoice {
	readonly shortLabel?: string;
	readonly personal?: boolean;
	readonly coverage?: SceneCoverage;
	readonly thumbnail: (host: HTMLElement, lifetime: DisposableStore) => void;
}

interface GalleryOptions {
	readonly title: string;
	readonly query?: string;
	readonly command?: string;
	readonly scenes: readonly GalleryScene[];
	readonly scopes: readonly { id: ThemeScope; label: string; }[];
	readonly initialScope: ThemeScope;
	readonly contextMenus: IContextMenuService;
	readonly themes: IThemeService;
	readonly manage: (item: GalleryScene, action: 'rename' | 'delete') => Promise<ThemeChange>;
	readonly current: (scope: ThemeScope) => SceneSelection | undefined;
	readonly preview: (selection: SceneSelection | undefined, scope: ThemeScope, thumbnail: HTMLElement) => void;
	readonly apply: (selection: SceneSelection | undefined, scope: ThemeScope, original: SceneSelection | undefined, thumbnail: HTMLElement) => void;
	readonly close: () => void;
}

/** The composer anchors one temporary strip. Its preview never writes to the profile. */
export class SceneGallery extends ComposerBand {
	constructor(parent: HTMLElement, options: GalleryOptions) {
		super(parent, { ...options, className: 'ash-scene-gallery' });
		const doc = parent.ownerDocument;
		const { toolbar, content } = this;
		const row = h(doc, 'div', { className: 'ash-scene-gallery-row', attributes: { role: 'group', 'aria-label': options.title } });
		content.append(row);
		const pager = this._register(new ScrollPager(row, { wheel: { scrollYToX: true } }));
		const { scrollableElement: viewport, contentElement: grid } = pager;
		viewport.classList.add('ash-scene-gallery-grid');
		const scopes = this._register(new SelectBox(toolbar, {
			ariaLabel: localize('sessions.scene.scope', 'Apply to'),
			options: options.scopes.map(item => ({ value: item.id, label: item.label })),
			selectedValue: options.initialScope, presentation: 'quiet', compactIndicator: true,
		}));
		const labels = {
			content: localize('sessions.scene.content', 'Content only'),
			window: localize('sessions.scene.window', 'Full window'),
		};
		const coverageOptions = (item?: GalleryScene) => [
			{
				value: 'default', label: localize('sessions.scene.defaultCoverage', 'Default'),
				description: item?.coverage && labels[item.coverage],
			},
			{ value: 'content', label: labels.content },
			{ value: 'window', label: labels.window },
		];
		const coverage = this._register(new SelectBox(toolbar, {
			ariaLabel: localize('sessions.scene.coverage', 'Background coverage'),
			options: coverageOptions(), presentation: 'quiet', compactIndicator: true,
		}));

		let scope = options.initialScope;
		let original = options.current(scope);
		const reset: GalleryScene = {
			id: '', key: 'off',
			get label() { return options.themes.getColorTheme().label; },
			thumbnail: host => host.classList.add('ash-scene-gallery-default'),
		};
		const inherit: GalleryScene = {
			...reset, id: 'inherit', key: 'inherit', label: localize('sessions.scene.inherit', 'Inherit'),
		};
		const items = [inherit, reset, ...options.scenes];
		const indexes = new Map(items.map((item, index) => [item, index]));
		const first = () => scope === 'global' ? 1 : 0;
		const column = (item: GalleryScene) => indexes.get(item)! - first();
		let override: CoverageChoice | undefined;
		const value = (item: GalleryScene) => selectScene(item === inherit ? undefined : item.id, original, override);
		const buttons = new Map<GalleryScene, { button: HTMLButtonElement; image: HTMLElement; lifetime: DisposableStore; }>();
		const renamed = new Map<GalleryScene, string>();
		const columns = new GridColumnLayout();
		const virtualizer = new GridVirtualizer(columns);
		const virtual = items.length > 32;
		const tileWidth = 84;
		if (!virtual) grid.style.gridAutoColumns = `minmax(${tileWidth}px, 148px)`;
		let current: GalleryScene | undefined;
		const query = options.query?.toLowerCase();
		const match = query ? items.slice(1).find(item => item.key === query || item.label.toLowerCase() === query) : undefined;
		let active: GalleryScene | undefined;
		const activate = (item: GalleryScene, focus: boolean) => {
			const { button, image } = buttons.get(item) ?? createTile(item);
			const previous = active;
			if (active !== item) {
				active = item;
				for (const { button: tile } of buttons.values()) {
					tile.tabIndex = tile === button ? 0 : -1;
					tile.classList.toggle('is-preview', tile === button);
				}
				const selection = value(item);
				coverage.setOptions(coverageOptions(selection?.id ? item : undefined));
				coverage.enabled = !!selection?.id;
				coverage.value = selection?.coverage ?? 'default';
				options.preview(selection, scope, image);
			}
			if (focus || grid.contains(doc.activeElement) && doc.activeElement !== button) {
				button.focus({ preventScroll: true });
				if (focus) button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
			}
			if (virtual && previous !== active) renderWindow();
		};
		this._register(coverage.onDidSelect(event => {
			if (!active || event.value !== 'default' && !isSceneCoverage(event.value)) return;
			override = event.value;
			options.preview(value(active), scope, buttons.get(active)!.image);
			activate(active, true);
		}));
		// A keyboard selection can move while the composer is still shrinking.
		const resize = new ResizeObserver(() => {
			if (this.isDisposed) return;
			if (virtual) renderWindow();
			if (active && grid.contains(doc.activeElement)) {
				buttons.get(active)?.button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
			}
		});
		resize.observe(viewport);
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
		}, { root: viewport });
		this._register(toDisposable(() => {
			observer?.disconnect();
			for (const value of mounted.values()) value.dispose();
		}));
		const menus = new CancellationTokenSource();
		this._register(toDisposable(() => menus.dispose(true)));
		const createTile = (item: GalleryScene) => {
			const lifetime = new DisposableStore();
			const button = h(doc, 'button', { className: 'ash-scene-tile', attributes: { type: 'button' } });
			const image = h(doc, 'span', { className: 'ash-theme-thumbnail' });
			const caption = h(doc, 'span', { className: 'ash-scene-tile-label' });
			const updateLabel = () => {
				const name = renamed.get(item);
				button.title = name ?? item.label;
				button.setAttribute('aria-label', button.title);
				caption.textContent = name ?? item.shortLabel ?? item.label;
			};
			updateLabel();
			if (item === reset) lifetime.add(options.themes.onDidColorThemeChange(updateLabel));
			button.append(image, caption);
			button.tabIndex = -1;
			setButtonPressed(button, current === item);
			if (virtual) {
				// The pager walks the mounted tiles in DOM order, including after a jump backwards.
				const position = column(item) + 1;
				button.style.gridColumnStart = String(position);
				const next = Array.from(grid.children).find(child => Number((child as HTMLElement).style.gridColumnStart) > position);
				grid.insertBefore(button, next ?? null);
			} else if (item === inherit) grid.prepend(button);
			else grid.append(button);
			const tile = { button, image, lifetime };
			buttons.set(item, tile);
			lifetime.add(toDisposable(() => {
				observer?.unobserve(image);
				mounted.get(image)?.dispose();
				mounted.delete(image);
				hosts.delete(image);
				buttons.delete(item);
				button.remove();
			}));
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
						const index = indexes.get(item);
						if (index === undefined) return;
						buttons.get(item)?.lifetime.dispose();
						renamed.delete(item);
						items.splice(index, 1);
						indexes.delete(item);
						for (let i = index; i < items.length; i++) indexes.set(items[i], i);
						if (original?.id === item.id) original = options.current(scope);
						activate(refresh() ?? reset, true);
					} else {
						if (change) {
							renamed.set(item, change.name);
							updateLabel();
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
				lifetime.add(addDisposableListener(button, 'contextmenu', showMenu));
				lifetime.add(addDisposableListener(button, 'keydown', event => {
					if (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10') showMenu(event);
				}));
			}
			// Opening the strip underneath a stationary pointer must keep the keyboard selection.
			lifetime.add(addDisposableListener(button, 'pointermove', event => {
				if (event.pointerType === 'mouse') activate(item, false);
			}));
			lifetime.add(addDisposableListener(button, 'focus', () => activate(item, false)));
			lifetime.add(addDisposableListener(button, 'click', () => options.apply(value(item), scope, original, image)));
			return tile;
		};
		// Preserve the current tab stop across scrolling. Large strips use the
		// same minimum width as the normal grid, with two extra columns on each side.
		const renderWindow = () => {
			const offset = first();
			const count = items.length - offset;
			let start = 0, end = count;
			if (virtual) {
				const gap = parseFloat(getWindow(grid).getComputedStyle(grid).columnGap) || 0;
				columns.setColumns(count, tileWidth, gap);
				({ start, end } = virtualizer.visibleColumns(Math.abs(viewport.scrollLeft), viewport.clientWidth, 2));
			}
			const visible = new Set(items.slice(start + offset, end + offset));
			if (active && (active !== inherit || !offset) && buttons.has(active)) visible.add(active);
			for (const [item, tile] of buttons) if (!visible.has(item)) tile.lifetime.dispose();
			for (const item of visible) if (!buttons.has(item)) createTile(item);
		};
		if (virtual) this._register(pager.onDidScroll(renderWindow));
		this._register(toDisposable(() => {
			for (const tile of buttons.values()) tile.lifetime.dispose();
		}));
		const refresh = () => {
			current = original === undefined ? (scope === 'global' ? reset : inherit) : items.find(item => item.id === original?.id);
			const offset = first();
			if (virtual) grid.style.gridTemplateColumns = `repeat(${items.length - offset}, ${tileWidth}px)`;
			renderWindow();
			for (const [item, { button }] of buttons) {
				if (virtual) button.style.gridColumnStart = String(column(item) + 1);
				setButtonPressed(button, item === current);
			}
			pager.layout();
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
		this._register(addDisposableListener(viewport, 'keydown', event => {
			if (event.isComposing || event.defaultPrevented || !active) return;
			const count = items.length - first();
			const index = column(active);
			if (event.key === 'Enter' || event.key === ' ') {
				event.preventDefault();
				options.apply(value(active), scope, original, buttons.get(active)!.image);
			} else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft' || event.key === 'Home' || event.key === 'End') {
				event.preventDefault();
				const next = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1
					: (index + (event.key === 'ArrowRight' ? 1 : -1) + count) % count;
				activate(items[next + first()], true);
			}
		}));
		this.show();
		refresh();
		activate(match ?? current ?? options.scenes[0] ?? reset, true);
	}
}
