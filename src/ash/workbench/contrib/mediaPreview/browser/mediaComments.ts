import './media/mediaComments.css';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { observeResize } from '../../../../base/browser/observer.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { Checkbox } from '../../../../base/browser/ui/toggle/toggle.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { isRecord } from '../../../../base/common/types.js';
import { generateUuid, isUUID } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { defaultCheckboxStyles, defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IChatSessionNavigationService } from '../../../services/chat/common/chatSessionNavigationService.js';
import { ResourceComments } from '../../comments/browser/resourceComments.js';
import { isCommentThread, type ResourceCommentThread } from '../../../../platform/comments/common/comments.js';
import type { CommentTarget } from '../../comments/common/resourceComments.js';
import type { ImageViewer } from './imageViewer.js';
import { captureTimedComments, timestamp, type Area, type MediaAnchor } from './mediaCommentCapture.js';

interface Anchor extends MediaAnchor {
	readonly id: string;
	end?: number;
}
interface MediaThread extends Anchor { readonly thread: ResourceCommentThread; }

function isArea(value: unknown): value is Area {
	if (!isRecord(value)) return false;
	const { x, y, width, height } = value;
	return typeof x === 'number' && typeof y === 'number' && typeof width === 'number' && typeof height === 'number'
		&& x >= 0 && y >= 0 && width >= 0 && height >= 0 && x + width <= 1 && y + height <= 1;
}

export function readMediaComments(raw: string, timed: boolean): MediaThread[] | undefined {
	try {
		const entries: unknown = JSON.parse(raw);
		const ids = new Set<string>();
		if (!Array.isArray(entries) || !entries.every((entry: unknown) => {
			if (!isRecord(entry) || typeof entry.id !== 'string' || !isUUID(entry.id) || ids.has(entry.id) || !isCommentThread(entry.thread)) return false;
			ids.add(entry.id);
			if (!timed) return isArea(entry.area) && entry.time === undefined && entry.end === undefined;
			return typeof entry.time === 'number' && Number.isFinite(entry.time) && entry.time >= 0
				&& (entry.end === undefined || typeof entry.end === 'number' && Number.isFinite(entry.end) && entry.end > entry.time)
				&& (entry.area === undefined || isArea(entry.area));
		})) return undefined;
		return entries;
	} catch { return undefined; }
}

function describe(anchor: Anchor): string {
	const { area, time, end } = anchor;
	const percent = (n: number) => Math.round(n * 1000) / 10 + '%';
	const location = area && [percent(area.x), percent(area.y)].join(', ') +
		(area.width || area.height ? ' · ' + percent(area.width) + ' × ' + percent(area.height) : '');
	return [time !== undefined ? timestamp(time) + (end ? ' – ' + timestamp(end) : '') : '', location].filter(Boolean).join(' · ');
}

function position(element: HTMLElement, area: Area): void {
	element.style.left = area.x * 100 + '%';
	element.style.top = area.y * 100 + '%';
	element.style.width = area.width * 100 + '%';
	element.style.height = area.height * 100 + '%';
}

function followPlayer(overlay: HTMLElement, player: HTMLMediaElement, lifetime: DisposableStore): void {
	const parent = player.parentElement!;
	const layout = () => {
		const bounds = player.getBoundingClientRect();
		const origin = parent.getBoundingClientRect();
		overlay.style.left = bounds.left - origin.left + parent.scrollLeft + 'px';
		overlay.style.top = bounds.top - origin.top + parent.scrollTop + 'px';
		overlay.style.width = bounds.width + 'px';
		overlay.style.height = bounds.height + 'px';
	};
	layout();
	lifetime.add(observeResize([parent, player], layout));
}

type Source = { viewer: ImageViewer; player?: never; } | { player: HTMLMediaElement; blob: Blob; viewer?: never; };

/** Coordinates live on the original media. Zoom, scroll and playback belong to the preview. */
export class MediaComments extends Disposable {
	private readonly view: ResourceComments;
	private readonly layer: HTMLElement;
	private readonly regions?: HTMLElement;
	private readonly pins = this._register(new DisposableStore());
	private readonly placement = this._register(new DisposableStore());
	private readonly storage: IStorageService | undefined;
	private readonly key: string;
	private saved: MediaThread[] = [];
	private pending?: Anchor;
	private readonly markers = new Map<string, HTMLElement>();

	constructor(
		container: HTMLElement, private readonly source: Source, identity: string, title: string,
		services: IInstantiationService, append?: (text: string) => void,
	) {
		super();
		const { viewer, player } = source;
		this.key = 'mediaPreview.comments.v1.' + identity;
		this.storage = services.getOptional(IStorageService);
		const document = container.ownerDocument;
		this.layer = h(document, 'div', { className: 'ash-comment-pins' });
		(viewer?.media ?? container).append(this.layer);
		if (player) this.layer.classList.add('ash-time-pins');
		if (player?.tagName === 'VIDEO') {
			const regions = this.regions = h(document, 'div', { className: 'ash-comment-pins' });
			player.after(regions);
			followPlayer(regions, player, this._store);
			this._register(toDisposable(() => regions.remove()));
			for (const event of ['play', 'pause', 'seeked'] as const) {
				this._register(addDisposableListener(player, event, () => this.showRegions()));
			}
		}
		this._register(toDisposable(() => this.layer.remove()));
		for (const type of ['pointerdown', 'mousedown', 'click', 'keydown'] as const) {
			this._register(addDisposableListener(this.layer, type, event => event.stopPropagation()));
		}
		const focus = () => (viewer?.domNode ?? player)?.focus({ preventScroll: true });
		this.view = this._register(new ResourceComments(container, {
			title: () => title,
			list: () => this.saved.map(entry => this.target(entry)),
			add: () => {
				player?.pause();
				if (viewer || player?.tagName === 'VIDEO') this.place();
				else this.start();
			},
			renderAnchor: (panel, lifetime) => {
				const anchor = this.pending;
				if (!player || !anchor || anchor.time === undefined) return;
				const label = localize('comments.endTime', 'End time in seconds (optional)');
				const field = lifetime.add(new InputBox(panel, { ariaLabel: label, placeholder: label, inputBoxStyles: defaultInputBoxStyles, presentation: 'form' }));
				field.inputElement.type = 'number';
				field.inputElement.min = String(anchor.time);
				field.inputElement.step = 'any';
				if (anchor.end !== undefined) field.value = String(anchor.end);
				lifetime.add(field.onDidChange(() => { anchor.end = field.value ? Number(field.value) : undefined; }));
			},
			reveal: target => this.reveal(target.id),
			togglePins: visible => { this.layer.hidden = !visible; this.showRegions(); },
			write: (target, thread) => this.write(target, thread),
			focus,
			createChatAction: (options, lifetime) => {
				if (append) return append;
				const video = player?.tagName === 'VIDEO';
				const soundtrack = video && lifetime.add(new Checkbox(options, {
					...defaultCheckboxStyles, label: localize('comments.soundtrack', 'Include video audio'),
				}));
				return (text, targets) => {
					const chat = services.get(IChatSessionNavigationService);
					if (source.player) {
						const anchors = targets.map(target => {
							const entry = this.saved.find(item => item.id === target.id);
							if (!entry) throw new Error(localize('comments.unavailable', 'The comment target is no longer available.'));
							return entry;
						});
						return chat.appendToActiveDraft(text, captureTimedComments(document, source.blob, source.player.duration, anchors, video, !!soundtrack && soundtrack.checked));
					}
					const image = source.viewer.imageDomNode;
					// Snapshot before navigation can switch the preview to another resource.
					const canvas = document.createElement('canvas');
					const scale = Math.min(1, 2048 / Math.max(image.naturalWidth, image.naturalHeight));
					canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
					canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
					canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
					return chat.appendToActiveDraft(text, {
						kinds: ['image'],
						async capture(signal) {
							const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve));
							signal.throwIfAborted();
							return blob ? [{ kind: 'image', name: title, mimeType: 'image/png', bytes: new Uint8Array(await blob.arrayBuffer()) }] : [];
						},
					});
				};
			},
		}, services));
		if (this.storage) this._register(this.storage.onDidChangeValue(event => {
			if (event.scope === StorageScope.WORKSPACE && event.key === this.key) this.refresh();
		}));
		if (player) this._register(addDisposableListener(player, 'durationchange', () => this.render()));
		this.refresh();
	}

	get element(): HTMLElement { return this.view.element; }
	contains(node: Node): boolean { return this.view.contains(node); }

	private target(entry: Anchor & { thread?: ResourceCommentThread; }): CommentTarget {
		return { id: entry.id, label: describe(entry), thread: entry.thread, resume: entry.thread ? undefined : () => { this.pending = entry; } };
	}

	private refresh(): void {
		this.view.hide();
		const entries = readMediaComments(this.storage?.get(this.key, StorageScope.WORKSPACE) ?? '[]', !!this.source.player);
		this.saved = entries ?? [];
		this.element.hidden = !entries;
		this.render();
	}

	private write(target: CommentTarget, thread?: ResourceCommentThread): void {
		const anchor = this.saved.find(item => item.id === target.id) ?? this.pending;
		if (!anchor || anchor.id !== target.id) throw new Error(localize('comments.unavailable', 'The comment target is no longer available.'));
		if (anchor.end !== undefined && (!Number.isFinite(anchor.end) || anchor.time === undefined || anchor.end <= anchor.time || anchor.end > (this.source.player?.duration ?? Infinity))) {
			throw new Error(localize('comments.invalidTime', 'Choose an end time after the start and within the media duration.'));
		}
		const next = this.saved.filter(item => item.id !== target.id);
		if (thread) next.push({ ...anchor, thread });
		if (this.storage) {
			if (next.length) this.storage.store(this.key, JSON.stringify(next), StorageScope.WORKSPACE, StorageTarget.MACHINE);
			else this.storage.remove(this.key, StorageScope.WORKSPACE);
		} else {
			this.saved = next;
			this.render();
		}
		this.pending = undefined;
	}

	/** Keep playback unobstructed. A paused frame shows the points and ranges that cover it. */
	private showRegions(): void {
		const player = this.source.player;
		if (!player || !this.regions) return;
		this.regions.replaceChildren();
		if (this.layer.hidden || !player.paused) return;
		for (const { area, time, end, thread } of this.saved) {
			if (!area || time === undefined || thread.resolved || player.currentTime < time - .001 || player.currentTime > (end ?? time) + .001) continue;
			const box = h(player.ownerDocument, 'div', { className: 'ash-comment-area' });
			position(box, area);
			box.classList.toggle('point', !area.width && !area.height);
			this.regions.append(box);
		}
	}

	private render(): void {
		this.view.refreshComments();
		this.showRegions();
		this.markers.clear();
		this.pins.clear();
		this.layer.replaceChildren();
		for (const entry of this.saved) {
			if (entry.thread.resolved) continue;
			if (entry.area && this.source.viewer && (entry.area.width || entry.area.height)) {
				const box = h(this.layer.ownerDocument, 'div', { className: 'ash-comment-area' });
				position(box, entry.area);
				this.layer.append(box);
			}
			const button = this.pins.add(new Button(this.layer, {
				label: localize('comments.at', 'Comments at {0}', describe(entry)), icon: Lxicon.shapeComment, iconOnly: true,
				presentation: 'secondary', onClick: () => this.view.open(this.target(entry), this.reveal(entry.id)),
			}));
			const duration = this.source.player?.duration;
			const x = this.source.viewer ? entry.area!.x : duration && Number.isFinite(duration) ? Math.min(1, entry.time! / duration) : 0;
			const y = this.source.viewer ? entry.area!.y : 0.5;
			button.element.style.left = 'clamp(0px, calc(' + x * 100 + '% - 12px), 100% - 24px)';
			button.element.style.top = 'clamp(0px, calc(' + y * 100 + '% - 12px), 100% - 24px)';
			this.markers.set(entry.id, button.element);
		}
	}

	private reveal(id: string): HTMLElement | undefined {
		const anchor = this.saved.find(item => item.id === id);
		const player = this.source.player;
		if (player && anchor?.time !== undefined) {
			player.pause();
			player.currentTime = anchor.time;
			this.showRegions();
		}
		const marker = this.markers.get(id);
		if (this.layer.hidden || !marker) return;
		marker.scrollIntoView({ block: 'nearest', inline: 'nearest' });
		return marker;
	}

	private start(area?: Area): void {
		this.placement.clear();
		const time = this.source.player?.currentTime;
		this.pending = { id: generateUuid(), area, time };
		this.view.open(this.target(this.pending));
	}

	private place(): void {
		this.placement.clear();
		const parent = this.source.viewer?.media ?? this.source.player!.parentElement!;
		const document = parent.ownerDocument;
		const hint = localize('comments.place', 'Click or drag to comment. Enter selects the center. Escape cancels.');
		const overlay = h(document, 'div', { className: 'ash-comment-placement', attributes: { tabindex: '0', 'aria-label': hint } });
		const rect = h(document, 'div', { className: 'ash-comment-area', properties: { hidden: true } });
		const help = h(document, 'div', { className: 'ash-comment-placement-help' }, hint);
		overlay.append(rect);
		parent.append(overlay);
		this.element.parentElement!.append(help);
		this.placement.add(toDisposable(() => { overlay.remove(); help.remove(); }));
		if (this.source.player) followPlayer(overlay, this.source.player, this.placement);
		const point = (event: PointerEvent) => {
			const bounds = overlay.getBoundingClientRect();
			return {
				x: Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width)),
				y: Math.min(1, Math.max(0, (event.clientY - bounds.top) / bounds.height)),
			};
		};
		let drag: { id: number; x: number; y: number; } | undefined;
		const area = (event: PointerEvent): Area => {
			const end = point(event);
			return { x: Math.min(end.x, drag!.x), y: Math.min(end.y, drag!.y), width: Math.abs(end.x - drag!.x), height: Math.abs(end.y - drag!.y) };
		};
		this.placement.add(addDisposableListener(overlay, 'pointerdown', event => {
			if (event.button !== 0 || drag) return;
			event.preventDefault();
			overlay.setPointerCapture(event.pointerId);
			drag = { id: event.pointerId, ...point(event) };
		}));
		this.placement.add(addDisposableListener(overlay, 'pointermove', event => {
			if (event.pointerId !== drag?.id) return;
			rect.hidden = false;
			position(rect, area(event));
		}));
		this.placement.add(addDisposableListener(overlay, 'pointerup', event => {
			if (event.pointerId === drag?.id) this.start(area(event));
		}));
		this.placement.add(addDisposableListener(overlay, 'lostpointercapture', () => { drag = undefined; rect.hidden = true; }));
		this.placement.add(addDisposableListener(overlay, 'blur', () => this.placement.clear()));
		this.placement.add(addDisposableListener(overlay, 'keydown', event => {
			if (event.key === 'Escape' || event.key === 'Enter') {
				event.preventDefault();
				event.stopPropagation();
				if (event.key === 'Enter') this.start({ x: .5, y: .5, width: 0, height: 0 });
				else { this.placement.clear(); this.element.focus(); }
			}
		}));
		overlay.focus({ preventScroll: true });
		status(hint);
	}
}
