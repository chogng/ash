import './media/sceneBackdrop.css';
import './media/themePalette.css';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Color } from '../../../../base/common/color.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import type { ExtensionScene } from '../../../../workbench/services/extensions/common/extensionManifest.js';
import { paintTheme, type ThemeArtwork } from './themeRecipe.js';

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

/** Owns one slot's decorative layers. No per-frame work or callbacks into the extension host. */
export class SceneBackdrop extends Disposable {
	private readonly element: HTMLElement;
	private readonly animations: Animation[] = [];
	private visible = true;
	private reduced = false;

	constructor(private readonly slot: HTMLElement) {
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

	private mount(): void {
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
		this.mount();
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

	async show(scene: ExtensionScene, read: (path: string) => Promise<Uint8Array>, thumbnail = false): Promise<void> {
		if (scene.art) return this.showTheme(scene.art, thumbnail);
		const doc = this.element.ownerDocument;
		const urls = new Map<string, string>();
		let pixels = 0;
		const paths = new Set([scene.still, ...scene.sprites.map(sprite => sprite.layer)]);
		if (scene.motion) paths.add(scene.motion.layer);
		for (const path of paths) {
			const bytes = await read(path);
			if (this.isDisposed) return;
			pixels += sceneImageSize(bytes);
			if (pixels > 8 * 1024 * 1024) throw new RangeError('Scene exceeds pixel budget');
			const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
			urls.set(path, url);
			this._register(toDisposable(() => URL.revokeObjectURL(url)));
			const image = doc.createElement('img');
			image.src = url;
			await image.decode();
			if (this.isDisposed) return;
			if (scene.sprites.some(sprite => sprite.layer === path && image.naturalWidth !== image.naturalHeight * sprite.frames)) {
				throw new TypeError('Scene sprites require square frames');
			}
		}

		const still = h(doc, 'div', { className: 'ash-scene-still' });
		still.style.backgroundImage = 'url(' + urls.get(scene.still) + ')';
		this.element.append(still);
		if (scene.motion) {
			const layer = h(doc, 'div', { className: 'ash-scene-drift' });
			layer.style.backgroundImage = 'url(' + urls.get(scene.motion.layer) + ')';
			this.element.append(layer);
			this.animations.push(layer.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-50%)' }], {
				duration: scene.motion.periodMs, iterations: Infinity,
			}));
		}
		for (const sprite of scene.sprites) {
			const layer = h(doc, 'div', { className: 'ash-scene-sprite' });
			layer.style.left = sprite.x + '%';
			layer.style.top = sprite.y + '%';
			layer.style.width = sprite.width + '%';
			const strip = doc.createElement('img');
			strip.alt = '';
			strip.src = urls.get(sprite.layer)!;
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
		this.mount();
	}
}
