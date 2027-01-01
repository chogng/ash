import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { ColorPicker } from '../../../../base/browser/ui/colorPicker/colorPicker.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { SegmentedControl } from '../../../../base/browser/ui/segmentedControl/segmentedControl.js';
import { Color } from '../../../../base/common/color.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { defaultButtonStyles, defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import type { DocumentCommands } from '../../canvas/common/commands/documentCommands.js';
import type { CanvasWorkingCopy } from '../../canvasEditor/browser/workingCopy/canvasWorkingCopy.js';
import { createCanvasColorPicker } from '../../canvasEditor/browser/properties/canvasPropertyFields.js';
import type { CanvasShape } from '../../canvas/common/model/canvasDocument.js';
import { flattenCanvasShapes } from '../../canvas/common/model/canvasShapes.js';
import { withCanvasPaintColor } from '../../canvas/common/model/canvasPaint.js';
import { editableMotionLayers as editableLayers, maxSceneDuration, minSceneDuration, motionSizes, type MotionFrame, type MotionRatio, type MotionShot, type MotionTimeline } from '../common/motion.js';
import { sceneLabel, type MotionCommands } from '../common/motionCommands.js';
import { filmPalettes } from '../common/motionPalette.js';

type Tab = 'tweaks' | 'style';

interface MotionInspectorHost {
	readonly ownerDocument: Document;
	readonly workingCopy: CanvasWorkingCopy;
	readonly commands: DocumentCommands;
}

interface InspectorActions {
	close(): void;
	navigate(index: number): void;
	addText(): void;
	pause(): void;
}

export class MotionInspector extends Disposable {
	readonly element: HTMLElement;
	private readonly content: HTMLElement;
	private readonly counter: HTMLElement;
	private readonly previous: Button;
	private readonly next: Button;
	private readonly controls = this._register(new DisposableStore());
	private readonly inputs = new Map<string, InputBox | InputBox<true>>();
	private readonly tabs: SegmentedControl<Tab>;
	private tab: Tab = 'tweaks';
	private frame: MotionFrame | undefined;
	private signature = '';
	private refresh: (() => void)[] = [];

	constructor(
		private readonly context: MotionInspectorHost,
		private readonly services: IInstantiationService,
		private readonly commands: MotionCommands,
		private readonly actions: InspectorActions,
	) {
		super();
		const doc = context.ownerDocument;
		const label = localize('sessions.motion.tweaks', 'Tweaks');
		const header = h(doc, 'div', { className: 'ash-motion-inspector-head' });
		this.tabs = this._register(new SegmentedControl<Tab>(header, {
			ariaLabel: localize('sessions.motion.panel', 'Motion settings'),
			items: [{ id: 'tweaks', label }, { id: 'style', label: localize('sessions.motion.style', 'Style') }],
			sizing: 'content', selectedId: this.tab,
			onActivate: tab => { this.showTab(tab); },
		}));
		this._register(new Button(header, {
			...defaultButtonStyles, label: localize('sessions.motion.closePanel', 'Close settings'), icon: Lxicon.close,
			size: 'small', iconOnly: true, presentation: 'quiet', onClick: () => actions.close(),
		}));
		this.counter = h(doc, 'span');
		const navigation = h(doc, 'div', { className: 'ash-motion-scene-nav' }, this.counter);
		this.previous = this._register(new Button(navigation, {
			...defaultButtonStyles, presentation: 'quiet', iconOnly: true, size: 'small', icon: Lxicon.chevronLeft,
			label: localize('sessions.motion.previous', 'Previous scene'), onClick: () => actions.navigate(-1),
		}));
		this.next = this._register(new Button(navigation, {
			...defaultButtonStyles, presentation: 'quiet', iconOnly: true, size: 'small', icon: Lxicon.chevronRight,
			label: localize('sessions.motion.next', 'Next scene'), onClick: () => actions.navigate(1),
		}));
		this.content = h(doc, 'div', { className: 'ash-motion-fields' });
		this.element = h(doc, 'aside', { className: 'ash-motion-inspector', attributes: { 'aria-label': label } }, header, navigation, this.content);
		this.element.hidden = true;
		this._register(addDisposableListener(this.element, 'pointerdown', () => actions.pause()));
		this._register(addDisposableListener(this.element, 'focusin', () => actions.pause()));
	}

	showTab(tab: Tab): void {
		this.element.hidden = false;
		this.tab = tab;
		this.tabs.setSelection(tab);
		if (this.frame) this.render(this.frame);
	}

	focusField(key: string): void {
		const field = this.inputs.get(key);
		field?.focus();
		field?.select();
	}

	hide(): void {
		ColorPicker.cancelPickers(this.element);
		this.element.hidden = true;
	}

	update(shot: MotionShot, timeline: MotionTimeline): void {
		this.frame = shot.frame;
		if (this.element.hidden) return;
		this.counter.textContent = localize('sessions.motion.counter', 'Scene {0} of {1}', shot.index + 1, timeline.shots.length);
		this.previous.enabled = shot.index > 0;
		this.next.enabled = shot.index < timeline.shots.length - 1;
		this.content.inert = !!shot.frame.locked;
		this.render(shot.frame);
		this.inputs.get('name')?.inputElement.setAttribute('placeholder', sceneLabel(shot.index));
	}

	private render(frame: MotionFrame): void {
		const layers = editableLayers(frame);
		const signature = [this.tab, frame.id, ...layers.map(layer => layer.id)].join('/');
		if (signature !== this.signature) {
			this.signature = signature;
			this.controls.clear();
			this.inputs.clear();
			this.refresh = [];
			this.content.replaceChildren();
			this.content.scrollTop = 0;
			if (this.tab === 'tweaks') this.renderTweaks(layers);
			else this.renderStyle(layers);
		}
		for (const refresh of this.refresh) refresh();
	}

	private get editable(): boolean {
		return !this.element.hidden && !this.context.workingCopy.isBusy && !!this.frame && !this.frame.locked
			&& this.context.workingCopy.model.value.shapes.includes(this.frame);
	}

	private row(label: string): HTMLElement {
		const doc = this.context.ownerDocument;
		const row = h(doc, 'div', { className: 'ash-motion-field' }, h(doc, 'span', {}, label));
		this.content.append(row);
		return row;
	}

	private text(key: string, label: string, read: (frame: MotionFrame) => CanvasShape | undefined, parent: HTMLElement): void {
		const options = { ariaLabel: label, inputBoxStyles: defaultInputBoxStyles, presentation: 'form' } as const;
		const box = this.controls.add(key === 'name' || key === 'caption'
			? new InputBox(parent, options)
			: new InputBox<true>(parent, { ...options, flexibleHeight: true, multiline: { sizing: 'auto' } }));
		this.inputs.set(key, box);
		const input = box.inputElement;
		if (key === 'name') input.maxLength = 1024;
		let group = {};
		this.controls.add(box.onDidFocus(() => { group = {}; }));
		this.controls.add(addDisposableListener(input, 'input', () => {
			if (!this.editable) return;
			const shape = read(this.frame!);
			const value = input.value;
			if (!shape) return;
			const updated = key === 'name' ? { ...shape, name: value }
				: key === 'caption' ? { ...this.frame!, scene: { ...this.frame!.scene, caption: value || undefined } }
					: { ...shape, text: value };
			this.context.commands.updateShapes([updated], undefined, group);
		}));
		this.refresh.push(() => {
			const shape = read(this.frame!);
			const value = key === 'name' ? shape?.name : key === 'caption' ? this.frame?.scene.caption : shape?.kind === 'text' ? shape.text : '';
			if (box.value !== (value ?? '')) box.value = value ?? '';
		});
	}

	private renderTweaks(layers: readonly CanvasShape[]): void {
		const doc = this.context.ownerDocument;
		const name = localize('sessions.motion.name', 'Name');
		this.text('name', name, frame => frame, this.row(name));
		const length = localize('sessions.motion.length', 'Length');
		const box = this.controls.add(new InputBox(this.row(length), {
			ariaLabel: localize('sessions.motion.lengthSeconds', 'Length in seconds'), inputBoxStyles: defaultInputBoxStyles,
			type: 'number', presentation: 'form',
		}));
		this.inputs.set('length', box);
		const input = box.inputElement;
		input.min = String(minSceneDuration / 1000);
		input.max = String(maxSceneDuration / 1000);
		input.step = '0.001';
		const apply = () => {
			const duration = Math.round(input.valueAsNumber * 1000);
			if (this.editable && input.checkValidity() && Number.isFinite(duration)) this.commands.retime(this.frame!, duration);
			if (this.frame) box.value = String(this.frame.scene.duration / 1000);
		};
		this.controls.add(addDisposableListener(input, 'change', apply));
		this.controls.add(addDisposableListener(input, 'keydown', event => {
			if (event.key === 'Enter') { event.preventDefault(); apply(); }
			if (event.key === 'Escape') { event.stopPropagation(); box.value = String(this.frame!.scene.duration / 1000); input.blur(); }
		}));
		this.refresh.push(() => { if (doc.activeElement !== input) box.value = String(this.frame!.scene.duration / 1000); });
		const speed = this.row(localize('sessions.motion.speed', 'Speed'));
		const choices = h(doc, 'div', { className: 'ash-motion-options' });
		speed.append(choices);
		for (const rate of [0.5, 2]) {
			const button = this.controls.add(new Button(choices, {
				...defaultButtonStyles, presentation: 'secondary', size: 'small', label: `${rate}×`,
				onClick: () => { if (this.editable) this.commands.retime(this.frame!, Math.round(this.frame!.scene.duration / rate)); },
			}));
			this.refresh.push(() => {
				const duration = this.frame!.scene.duration / rate;
				button.enabled = duration >= minSceneDuration && duration <= maxSceneDuration;
			});
		}
		const heading = h(doc, 'div', { className: 'ash-motion-words' }, localize('sessions.motion.words', 'Words on screen'));
		this.content.append(heading);
		this.controls.add(new Button(heading, {
			...defaultButtonStyles, presentation: 'quiet', size: 'small', icon: Lxicon.add, iconOnly: true,
			label: localize('sessions.motion.addText', 'Add text'), onClick: () => this.actions.addText(),
		}));
		for (const [index, layer] of layers.filter(layer => layer.kind === 'text').entries()) {
			this.text(layer.id, localize('sessions.motion.textNumber', 'Text {0}', index + 1),
				frame => flattenCanvasShapes(frame.children).find(shape => shape.id === layer.id), this.content);
		}
		const caption = localize('sessions.motion.caption', 'Caption');
		this.text('caption', caption, frame => frame, this.row(caption));
	}

	private renderStyle(layers: readonly CanvasShape[]): void {
		const doc = this.context.ownerDocument;
		const heading = (text: string) => this.content.append(h(doc, 'div', { className: 'ash-motion-words' }, text));
		const ratio = localize('sessions.motion.aspect', 'Aspect ratio');
		heading(ratio);
		const ratios = Object.keys(motionSizes) as MotionRatio[];
		const format = this.controls.add(new SegmentedControl(this.content, {
			ariaLabel: ratio, items: ratios.map(id => ({ id, label: id })), selectedId: undefined,
			onActivate: id => { if (this.editable) this.commands.reframe(id); },
		}));
		this.refresh.push(() => {
			const frame = this.frame!;
			format.enabled = this.commands.canReframe;
			format.setSelection(frame.scene.ratio ?? ratios.find(id => motionSizes[id].width / motionSizes[id].height === frame.width / frame.height));
		});
		const texts = layers.filter(layer => layer.kind === 'text');
		if (texts.length) {
			const typography = localize('sessions.motion.typeface', 'Typeface');
			heading(typography);
			const family = this.controls.add(new SegmentedControl(this.content, {
				ariaLabel: typography, selectedId: undefined,
				items: [
					{ id: 'sans-serif', label: localize('sessions.motion.sans', 'Sans') },
					{ id: 'serif', label: localize('sessions.motion.serif', 'Serif') },
					{ id: 'monospace', label: localize('sessions.motion.mono', 'Mono') },
				],
				onActivate: fontFamily => {
					if (this.editable) this.context.commands.updateShapes(editableLayers(this.frame!).filter(shape => shape.kind === 'text').map(shape => ({ ...shape, fontFamily })));
				},
			}));
			this.refresh.push(() => {
				const font = editableLayers(this.frame!).find(shape => shape.kind === 'text')?.fontFamily ?? 'sans-serif';
				family.setSelection(font === 'Arial' || font === 'sans-serif' ? 'sans-serif' : font === 'serif' || font === 'monospace' ? font : undefined);
			});
		}
		heading(localize('sessions.motion.filmPalette', 'Film palette'));
		const palettes = h(doc, 'div', { className: 'ash-motion-palettes' });
		this.content.append(palettes);
		for (const { name, colors } of filmPalettes()) {
			const button = this.controls.add(new Button(palettes, {
				...defaultButtonStyles, presentation: 'quiet', label: name, size: 'small',
				onClick: () => { if (this.editable) this.commands.applyPalette(colors); },
			}));
			const swatch = h(doc, 'span', { className: 'ash-motion-palette', attributes: { 'aria-hidden': 'true' } });
			for (const color of colors) {
				const chip = h(doc, 'span');
				chip.style.backgroundColor = color;
				swatch.append(chip);
			}
			button.element.prepend(swatch);
			this.refresh.push(() => { button.checked = colors.includes(this.frame!.fill.toLowerCase()); });
		}
		heading(localize('sessions.motion.palette', 'Scene colors'));
		const targets = layers.filter(shape => shape.kind !== 'image' && shape.kind !== 'group' && !shape.fills?.length && Color.Format.CSS.parseHex(shape.fill)?.rgba.a);
		const colors = new Set<string>();
		for (const shape of targets) {
			if (colors.has(shape.fill) || colors.size >= 8) continue;
			colors.add(shape.fill);
			const ids = new Set(targets.filter(other => other.fill === shape.fill).map(other => other.id));
			const label = shape.id === this.frame?.id ? localize('sessions.motion.background', 'Background')
				: localize('sessions.motion.colorNumber', 'Color {0}', colors.size);
			const picker = this.controls.add(createCanvasColorPicker(this.services, doc, {
				color: label, value: label, opacity: localize('sessions.design.colorOpacity', '{0}: opacity (%)', label),
				getDocumentColors: () => [...new Set(editableLayers(this.frame!).map(item => item.fill))].map(value => Color.Format.CSS.parseHex(value)!),
			}));
			this.content.append(picker.domNode);
			this.controls.add(picker.onDidCommitColor(color => {
				if (!this.editable) return;
				const fill = Color.Format.CSS.formatHexA(color, true);
				this.context.commands.updateShapes(editableLayers(this.frame!).filter(item => ids.has(item.id)).map(item => withCanvasPaintColor(item, undefined, undefined, fill)));
			}));
			this.refresh.push(() => {
				const current = editableLayers(this.frame!).find(item => item.id === shape.id);
				if (current) picker.setColor(Color.Format.CSS.parseHex(current.fill)!);
			});
		}
	}
}
