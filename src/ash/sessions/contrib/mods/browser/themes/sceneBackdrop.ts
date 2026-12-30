import './media/sceneBackdrop.css';
import './media/themePalette.css';
import { addDisposableListener, h } from '../../../../../base/browser/dom.js';
import { Color, RGBA } from '../../../../../base/common/color.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { inputForeground, inputPlaceholderForeground } from '../../../../../platform/theme/common/colors/inputColors.js';
import { ColorScheme } from '../../../../../platform/theme/common/theme.js';
import type { IColorTheme, IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { sessionsRaisedBackground } from '../../../../../workbench/contrib/sessions/common/theme.js';
import type { ExtensionScene } from '../../../../../workbench/services/extensions/common/extensionManifest.js';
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
			return (await decodeSceneImage(doc, data, pixelBudget, this._store, true)).image;
		}).finally(() => this._store.clear());
	}
}

/** Owns one slot's decorative layers. No per-frame work or callbacks into the extension host. */
export class SceneBackdrop extends Disposable {
	private readonly element: HTMLElement;
	private readonly animations: Animation[] = [];
	private visible = true;
	private reduced = false;

	constructor(private readonly slot: HTMLElement, private readonly themes?: IThemeService) {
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

	private mount(tint = Color.transparent): void {
		if (this.themes) {
			const style = this.slot.style;
			const update = (theme: IColorTheme) => {
				const dark = theme.colorScheme === ColorScheme.Dark;
				const base = theme.getColor(sessionsRaisedBackground)!.makeOpaque(dark ? Color.black : Color.white);
				const raised = tint.transparent(dark ? 0.06 : 0.12).blend(base);
				const text = theme.getColor(inputForeground)!;
				const background = raised.getContrastRatio(text) >= 4.5 ? raised : base;
				style.setProperty('--ash-scene-raised-background', background.toString());
				style.setProperty('--ash-scene-placeholder', background.ensureConstrast(theme.getColor(inputPlaceholderForeground)!, 4.5).toString());
			};
			update(this.themes.getColorTheme());
			this._register(this.themes.onDidColorThemeChange(update));
			this._register(toDisposable(() => {
				style.removeProperty('--ash-scene-raised-background');
				style.removeProperty('--ash-scene-placeholder');
			}));
		}
		this.updateMotion();
		this.slot.prepend(this.element);
		this.slot.classList.add('ash-has-scene');
	}

	showTheme(theme: ThemeArtwork, thumbnail = false): void {
		if (theme.effect === 'interface') {
			this.showPalette(theme.palette, thumbnail);
			return;
		}
		const deep = theme.palette.slice(0, 2).some(color => {
			const rgb = Number.parseInt(color.slice(1), 16);
			return (rgb >> 16) * 0.299 + (rgb >> 8 & 255) * 0.587 + (rgb & 255) * 0.114 < 90;
		});
		this.element.classList.toggle('ash-theme-deep', deep);
		paintTheme(this.element, theme, this.animations, thumbnail);
		// The first two gradient stops cover most of the sky.
		this.mount(Color.fromHex(theme.palette[0]).transparent(0.4).blend(Color.fromHex(theme.palette[1])));
	}

	private showPalette(palette: ThemeArtwork['palette'], thumbnail: boolean): void {
		const [surface, sidebar, text, accent] = palette.map(hex => Color.fromHex(hex));
		const host = thumbnail ? this.element : this.slot;
		// Only private variables are written inline. Removing the class reveals the live base theme.
		const colors = {
			surface, sidebar, text: surface.ensureConstrast(text, 4.5),
			'sidebar-text': sidebar.ensureConstrast(text, 4.5),
			accent: surface.ensureConstrast(accent, 3),
		};
		for (const [name, color] of Object.entries(colors)) host.style.setProperty('--ash-palette-' + name, color.toString());
		if (thumbnail) {
			host.className = 'ash-theme-palette-sample';
			const doc = host.ownerDocument;
			host.append(h(doc, 'span'), h(doc, 'span'), h(doc, 'span'));
			this.slot.prepend(host);
			return;
		}
		host.classList.add('ash-has-palette');
		this._register(toDisposable(() => {
			host.classList.remove('ash-has-palette');
			for (const name of Object.keys(colors)) host.style.removeProperty('--ash-palette-' + name);
		}));
	}

	async show(scene: ExtensionScene, read: (path: string) => Promise<Uint8Array>, prepared?: Promise<SceneImage>): Promise<void> {
		if (scene.art) return this.showTheme(scene.art);
		const doc = this.element.ownerDocument;
		const images = new Map<string, { url: string; width: number; height: number; }>();
		let available = pixelBudget;
		const load = async (path: string, ready?: Promise<SceneImage>) => {
			const source = await (ready ?? read(path));
			if (this.isDisposed) return;
			const { url, image } = 'blob' in source ? { url: imageUrl(source.blob, this._store), image: source }
				: await decodeSceneImage(doc, source, available, this._store, path === scene.still && !!this.themes);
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
		this.mount(tint);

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
