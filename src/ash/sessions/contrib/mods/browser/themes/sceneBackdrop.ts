import './media/sceneBackdrop.css';
import './media/themePalette.css';
import { addDisposableListener, h } from '../../../../../base/browser/dom.js';
import { Color, RGBA } from '../../../../../base/common/color.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import type { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { darkColorTheme, lightColorTheme } from '../../../../../platform/theme/common/colorTheme.js';
import { colorCssVariable } from '../../../../../platform/theme/common/colorUtils.js';
import { foreground } from '../../../../../platform/theme/common/colors/baseColors.js';
import { ColorScheme } from '../../../../../platform/theme/common/theme.js';
import type { IColorTheme, IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { deriveSessionsPalette, sessionsConversationBackground, sessionsRaisedBackground } from '../../../../../workbench/contrib/sessions/common/theme.js';
import type { ExtensionScene } from '../../../../../workbench/services/extensions/common/extensionManifest.js';
import type { ModSceneColors } from '../../../../../workbench/services/extensions/common/modArtwork.js';
import { getCustomizedColorIds } from '../../../../../workbench/services/themes/common/themeConfiguration.js';
import { paintTheme, type ThemeArtwork } from './themeRecipe.js';

/** Snapshot just the changing surface so the old scene stays visible outside the reveal. */
export function revealScene(
	surface: HTMLElement & { startViewTransition?: Document['startViewTransition']; },
	thumbnail: HTMLElement, update: () => void,
): ViewTransition | undefined {
	if (!surface.startViewTransition) return;
	const thumbnailCenter = () => {
		const tile = thumbnail.getBoundingClientRect();
		if (!tile.width || !tile.height) return;
		const bounds = surface.getBoundingClientRect();
		return `${tile.left + tile.width / 2 - bounds.left}px ${tile.top + tile.height / 2 - bounds.top}px`;
	};
	const initial = thumbnailCenter();
	if (!initial) return;
	const transition = surface.startViewTransition({ types: ['ash-scene'], update });
	void transition.ready.then(() => {
		// The anchored strip can move before capture, or close on immediate confirmation.
		const origin = thumbnailCenter() ?? initial;
		surface.animate({
			'--ash-scene-origin': [origin, origin],
			'--ash-scene-radius': ['0%', '100%'],
		}, {
			pseudoElement: '::view-transition-new(root)',
			// Leave the thumbnail promptly, then slow down as the wave reaches the corners.
			duration: 460, easing: 'cubic-bezier(0.25, 0.3, 0.35, 1)',
		});
	}, () => { /* A newer preview can skip this capture. */ });
	return transition;
}

/** Decode only static PNGs. Bound the decoded allocation before handing bytes to the browser. */
export function sceneImageSize(bytes: Uint8Array): number {
	const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (bytes.length < 45 || bytes.length > 4 * 1024 * 1024 || data.getUint32(0) !== 0x89504e47 || data.getUint32(4) !== 0x0d0a1a0a
		|| data.getUint32(8) !== 13 || data.getUint32(12) !== 0x49484452) throw new TypeError('Invalid scene PNG');
	const width = data.getUint32(16);
	const height = data.getUint32(20);
	if (!width || !height || width > 4096 || height > 4096) throw new RangeError('Invalid scene dimensions');
	for (let offset = 8; offset + 12 <= bytes.length;) {
		const kind = data.getUint32(offset + 4);
		offset += data.getUint32(offset) + 12;
		if (kind === 0x6163544c || offset > bytes.length) throw new TypeError('Invalid or animated scene PNG');
		if (kind === 0x49454e44 && offset === bytes.length) return width * height;
	}
	throw new TypeError('Incomplete scene PNG');
}

const pixelBudget = 8 * 1024 * 1024;

interface SceneImage {
	readonly blob: Blob;
	readonly pixels: number;
	readonly width: number;
	readonly height: number;
	readonly tint?: Color;
}

/** Downsample the decoded still once. Sprites and animation frames never change the input color. */
function stillTint(image: HTMLImageElement): Color | undefined {
	const canvas = image.ownerDocument.createElement('canvas');
	canvas.width = canvas.height = 1;
	const context = canvas.getContext('2d');
	if (!context) return;
	context.imageSmoothingQuality = 'high';
	context.drawImage(image, 0, 0, 1, 1);
	const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
	return new Color(new RGBA(r, g, b, a / 255));
}

function imageUrl(blob: Blob, lifetime: DisposableStore): string {
	const url = URL.createObjectURL(blob);
	lifetime.add(toDisposable(() => URL.revokeObjectURL(url)));
	return url;
}

async function decodeSceneImage(doc: Document, bytes: Uint8Array, available: number, lifetime: DisposableStore, sample: boolean) {
	const pixels = sceneImageSize(bytes);
	if (pixels > available) throw new RangeError('Scene exceeds pixel budget');
	const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
	const url = imageUrl(blob, lifetime);
	const image = doc.createElement('img');
	image.src = url;
	await image.decode();
	return { url, image: { blob, pixels, width: image.naturalWidth, height: image.naturalHeight, tint: sample ? stillTint(image) : undefined } };
}

/** Shares a validated still for one selection. Cancellation releases even a pending decode. */
export class SceneStill extends Disposable {
	readonly image: Promise<SceneImage>;

	constructor(readonly scene: ExtensionScene, doc: Document, bytes: Promise<Uint8Array>) {
		super();
		this.image = bytes.then(async data => {
			this.assertNotDisposed();
			return (await decodeSceneImage(doc, data, pixelBudget, this._store, !scene.colors)).image;
		}).finally(() => this._store.clear());
	}
}

// Scoped CSS variables need their aliases resolved here, inside the scene's palette boundary.
function resolveScenePalette(
	theme: IColorTheme, custom: ReadonlySet<string> | undefined, colors: ModSceneColors | undefined, tint: Color, legacy?: readonly string[],
) {
	const preference = (id: string) => custom?.has(id) ? theme.getColor(id) : undefined;
	const darkWindow = theme.colorScheme === ColorScheme.Dark;
	const base = theme.getColor(sessionsConversationBackground)!.makeOpaque(darkWindow ? Color.black : Color.white);
	const surface = custom?.has(sessionsConversationBackground) || custom?.has('editor.background') ? base
		: colors ? Color.fromHex(colors.background) : tint.transparent(darkWindow ? 0.06 : 0.12).blend(base);
	const requested = colors && !custom?.has(foreground) ? Color.fromHex(colors.foreground) : theme.getColor(foreground)!;
	const ink = surface.ensureConstrast(requested, 4.5);
	const dark = ink.isLighterThan(surface);
	const palette = deriveSessionsPalette(surface, ink, {
		sidebar: preference('sideBar.background') ?? (legacy && Color.fromHex(legacy[1])),
		raised: preference('input.background'),
		selection: preference('sessions.selectionBackground'),
	});
	const sidebar = palette['sideBar.background'];
	const raised = preference(sessionsRaisedBackground) ?? palette[sessionsRaisedBackground];
	const accentTheme = colors ? (dark ? darkColorTheme : lightColorTheme) : theme;
	const accent = preference('accent.foreground') ?? surface.ensureConstrast(legacy ? Color.fromHex(legacy[3]) : accentTheme.getColor('accent.foreground')!, 3);
	const description = preference('description.foreground') ?? surface.ensureConstrast(palette['description.foreground'], 4.5);
	const divider = preference('sessions.divider') ?? preference('sideBar.border') ?? palette['sessions.divider'];
	Object.assign(palette, {
		'editor.foreground': ink, 'editorCursor.foreground': ink,
		'editor.widgetBackground': raised,
		'workbench.background': surface, 'titleBar.background': surface,
		'titleBar.foreground': ink, 'titleBar.actionForeground': description,
		'activityBar.background': sidebar, 'panel.background': sidebar,
		'button.foreground': ink, 'toolbar.iconForeground': ink,
		'button.hoverBackground': preference('list.hoverBackground') ?? palette['list.hoverBackground'],
		'sessions.page.foreground': ink, 'sessions.page.descriptionForeground': description,
		'settings.headerForeground': preference('sessions.page.foreground') ?? ink,
		'settings.itemSeparator': preference('sessions.page.separator') ?? palette['sessions.page.separator'],
		'description.foreground': description,
		'input.foreground': raised.ensureConstrast(ink, 4.5),
		'input.placeholderForeground': raised.ensureConstrast(palette['muted.foreground'], 4.5),
		'accent.foreground': accent, 'focusBorder': accent, 'textLink.foreground': accent,
		'sessions.divider': divider, 'editorGroup.border': divider,
		'sessions.raisedHighlight': dark ? ink.transparent(0.1) : Color.transparent,
		'palette.sidebar-text': sidebar.ensureConstrast(ink, 4.5),
	});
	return { palette, dark };
}

/** Owns one slot's decorative layers. No per-frame work or callbacks into the extension host. */
export class SceneBackdrop extends Disposable {
	private readonly element: HTMLElement;
	private readonly animations: Animation[] = [];
	private visible = true;
	private reduced = false;

	constructor(private readonly slot: HTMLElement, private readonly themes?: IThemeService, private readonly configuration?: IConfigurationService) {
		super();
		const doc = slot.ownerDocument;
		this.element = h(doc, 'div', { className: 'ash-scene-backdrop' });
		this.element.setAttribute('aria-hidden', 'true');
		this._register(toDisposable(() => {
			this.slot.classList.remove('ash-has-scene');
			this.element.remove();
			for (const animation of this.animations) animation.cancel();
		}));
		this._register(addDisposableListener(doc, 'visibilitychange', () => this.updateMotion()));
		const Observer = doc.defaultView?.IntersectionObserver;
		if (Observer) {
			const observer = new Observer(entries => {
				this.visible = entries.some(entry => entry.isIntersecting);
				this.updateMotion();
			});
			observer.observe(slot);
			this._register(toDisposable(() => observer.disconnect()));
		}
	}

	setReducedMotion(reduced: boolean): void {
		this.reduced = reduced;
		this.updateMotion();
	}

	private updateMotion(): void {
		for (const animation of this.animations) {
			if (this.reduced || !this.visible || this.element.ownerDocument.hidden) animation.pause();
			else animation.play();
		}
	}

	/** Only the layout or the individual pane owns the variables. Popups are siblings of the layout. */
	private applyPalette(colors?: ModSceneColors, tint = Color.transparent, legacy?: readonly string[]): void {
		if (!this.themes) return;
		const host = this.slot.querySelector<HTMLElement>(':scope > .ash-sessions-workbench-layout') ?? this.slot;
		const previous = new Map<string, string>();
		const restore = () => {
			for (const [key, value] of previous) {
				if (value) host.style.setProperty(key, value);
				else host.style.removeProperty(key);
			}
			previous.clear();
			this.slot.classList.remove('ash-has-palette', 'ash-scene-dark');
		};
		const update = (theme: IColorTheme) => {
			restore();
			if (theme.colorScheme !== ColorScheme.Light && theme.colorScheme !== ColorScheme.Dark) return;
			const custom = this.configuration && getCustomizedColorIds(theme, this.configuration);
			const { palette, dark } = resolveScenePalette(theme, custom, colors, tint, legacy);
			for (const [id, value] of Object.entries(palette)) {
				if (custom?.has(id)) continue;
				const key = colorCssVariable(id);
				previous.set(key, host.style.getPropertyValue(key));
				host.style.setProperty(key, value.toString());
			}
			this.slot.classList.add('ash-has-palette');
			this.slot.classList.toggle('ash-scene-dark', dark);
		};
		update(this.themes.getColorTheme());
		this._register(this.themes.onDidColorThemeChange(update));
		this._register(toDisposable(restore));
	}

	private mount(tint?: Color, colors?: ModSceneColors): void {
		this.applyPalette(colors, tint);
		this.updateMotion();
		this.slot.prepend(this.element);
		this.slot.classList.add('ash-has-scene');
	}

	showTheme(theme: ThemeArtwork, thumbnail = false): void {
		if (theme.effect === 'interface') {
			const colors = theme.colors ?? { background: theme.palette[0], foreground: theme.palette[2] };
			if (thumbnail) this.showSample(colors, theme.palette);
			else this.applyPalette(colors, undefined, theme.palette);
			return;
		}
		const deep = theme.palette.slice(0, 2).some(color => {
			const rgb = Number.parseInt(color.slice(1), 16);
			return (rgb >> 16) * 0.299 + (rgb >> 8 & 255) * 0.587 + (rgb & 255) * 0.114 < 90;
		});
		this.element.classList.toggle('ash-theme-deep', deep);
		paintTheme(this.element, theme, this.animations, thumbnail);
		// The first two gradient stops cover most of the sky.
		this.mount(Color.fromHex(theme.palette[0]).transparent(0.4).blend(Color.fromHex(theme.palette[1])), theme.colors);
	}

	private showSample(colors: ModSceneColors, legacy?: readonly string[]): void {
		const surface = Color.fromHex(colors.background);
		const text = surface.ensureConstrast(Color.fromHex(colors.foreground), 4.5);
		const sidebar = legacy ? Color.fromHex(legacy[1]) : deriveSessionsPalette(surface, text)['sideBar.background'];
		const accent = legacy ? surface.ensureConstrast(Color.fromHex(legacy[3]), 3) : text;
		const host = this.element;
		for (const [name, color] of Object.entries({ surface, sidebar, text, 'sidebar-text': sidebar.ensureConstrast(text, 4.5), accent })) {
			host.style.setProperty('--ash-palette-' + name, color.toString());
		}
		host.className = 'ash-theme-palette-sample';
		const doc = host.ownerDocument;
		host.append(h(doc, 'span'), h(doc, 'span'), h(doc, 'span'));
		this.slot.prepend(host);
	}

	async show(scene: ExtensionScene, read: (path: string) => Promise<Uint8Array>, prepared?: Promise<SceneImage>): Promise<void> {
		if (scene.art) return this.showTheme({ ...scene.art, colors: scene.colors });
		const doc = this.element.ownerDocument;
		const images = new Map<string, { url: string; width: number; height: number; }>();
		let available = pixelBudget;
		const load = async (path: string, ready?: Promise<SceneImage>) => {
			const source = await (ready ?? read(path));
			if (this.isDisposed) return;
			const { url, image } = 'blob' in source ? { url: imageUrl(source.blob, this._store), image: source }
				: await decodeSceneImage(doc, source, available, this._store, path === scene.still && !!this.themes && !scene.colors);
			if (this.isDisposed) return;
			available -= image.pixels;
			images.set(path, { url, width: image.width, height: image.height });
			return image.tint;
		};

		const tint = await load(scene.still, prepared);
		if (this.isDisposed) return;
		const still = h(doc, 'div', { className: 'ash-scene-still' });
		still.style.backgroundImage = 'url(' + images.get(scene.still)!.url + ')';
		this.element.append(still);
		this.mount(tint, scene.colors);

		// Only the still is required. Count shared files once and check frame geometry per sprite.
		const paths = new Set(scene.sprites.map(sprite => sprite.layer));
		if (scene.motion) paths.add(scene.motion.layer);
		for (const path of paths) {
			if (images.has(path)) continue;
			try { await load(path); } catch { /* Leave unavailable decorations out. */ }
			if (this.isDisposed) return;
		}
		if (scene.motion && images.has(scene.motion.layer)) {
			const layer = h(doc, 'div', { className: 'ash-scene-drift' });
			layer.style.backgroundImage = 'url(' + images.get(scene.motion.layer)!.url + ')';
			this.element.append(layer);
			this.animations.push(layer.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-50%)' }], {
				duration: scene.motion.periodMs, iterations: Infinity,
			}));
		}
		for (const sprite of scene.sprites) {
			const image = images.get(sprite.layer);
			if (!image || image.width !== image.height * sprite.frames) continue;
			const layer = h(doc, 'div', { className: 'ash-scene-sprite' });
			layer.style.left = sprite.x + '%';
			layer.style.top = sprite.y + '%';
			layer.style.width = sprite.width + '%';
			const strip = doc.createElement('img');
			strip.alt = '';
			strip.src = image.url;
			strip.style.width = sprite.frames * 100 + '%';
			layer.append(strip);
			this.element.append(layer);
			if (sprite.frames > 1) {
				this.animations.push(strip.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-100%)' }], {
					easing: 'steps(' + sprite.frames + ')', duration: sprite.frames * 550, iterations: Infinity,
				}));
			}
			this.animations.push(layer.animate([
				{ transform: 'translate(-50%, -50%) rotate(-12deg)' },
				{ transform: 'translate(-42%, ' + (-50 + sprite.travel / sprite.width * 100) + '%) rotate(10deg)' },
			], { duration: sprite.periodMs, iterations: Infinity, direction: 'alternate', easing: 'ease-in-out' }));
		}
		this.updateMotion();
	}
}
