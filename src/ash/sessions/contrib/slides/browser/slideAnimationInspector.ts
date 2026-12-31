import { menuButtonTarget } from '../../../../base/browser/contextmenu.js';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { SegmentedControl } from '../../../../base/browser/ui/segmentedControl/segmentedControl.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { clamp } from '../../../../base/common/numbers.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { artifactMenuPresentation } from '../../artifact/browser/artifactContextMenu.js';
import { propertyInput, propertyRow, propertySelect, setPropertySelection } from '../../canvasEditor/browser/properties/canvasPropertyFields.js';
import type { CanvasEditorWidget } from '../../canvasEditor/browser/widget/canvasEditorWidget.js';
import { canvasMotionEffects, isCanvasTransitionEffect, type CanvasMotion, type CanvasShape } from '../../canvas/common/model/canvasDocument.js';
import { adjacentStep, animationPreview, animationRows, changeDirection, changeEffect, changeStart, motionCue, moveAnimations, scrollDistance, slideSteps, type AnimatedShape, type SlideAnimationRow, type SlideDrop, type SlideEffect, type SlideStart, type SlideStep } from '../common/slideAnimation.js';
import { maxTime, minDuration, SlideAnimationOrder, stepLabel } from './slideAnimationOrder.js';
import { previewSlideAnimations } from './slideAnimationPlayback.js';
import { SlidesTools } from './slidesTools.js';

function effectOptions(exit: boolean, scroll: boolean) {
	const labels: Record<SlideEffect, string> = {
		fade: localize('sessions.artifacts.slides.fade', 'Fade'),
		rise: exit ? localize('sessions.artifacts.slides.sink', 'Sink') : localize('sessions.artifacts.slides.rise', 'Rise'),
		drop: exit ? localize('sessions.artifacts.slides.lift', 'Lift') : localize('sessions.artifacts.slides.drop', 'Drop'),
		left: exit ? localize('sessions.artifacts.slides.toLeft', 'To left') : localize('sessions.artifacts.slides.fromLeft', 'From left'),
		right: exit ? localize('sessions.artifacts.slides.toRight', 'To right') : localize('sessions.artifacts.slides.fromRight', 'From right'),
		grow: exit ? localize('sessions.artifacts.slides.shrink', 'Shrink') : localize('sessions.artifacts.slides.grow', 'Grow'),
		pop: localize('sessions.artifacts.slides.pop', 'Pop'),
		move: localize('sessions.artifacts.slides.move', 'Move'),
		scroll: localize('sessions.artifacts.slides.scroll', 'Scroll'),
	};
	return canvasMotionEffects.filter(effect => scroll || effect !== 'scroll').map(value => ({ value, label: labels[value] }));
}

function common<T>(rows: readonly SlideAnimationRow[], read: (row: SlideAnimationRow) => T): T | undefined {
	if (!rows.length) return;
	const first = read(rows[0]);
	return rows.every(row => read(row) === first) ? first : undefined;
}

/** A view of the active page. The document owns all timings, including edits made by dragging a track. */
export class SlideAnimationInspector extends Disposable {
	private readonly tools: SlidesTools;
	private readonly preview = this._register(new MutableDisposable<DisposableStore>());
	private source?: readonly CanvasShape[];
	private steps: readonly SlideStep[] = [];
	private rows: readonly SlideAnimationRow[] = [];
	private selected: readonly SlideAnimationRow[] = [];
	private shapes: readonly CanvasShape[] = [];
	private readonly inputs: (() => void)[] = [];

	constructor(panel: HTMLElement, private readonly editor: CanvasEditorWidget,
		@IConfigurationService configuration: IConfigurationService,
		@IContextMenuService menus: IContextMenuService,
	) {
		super();
		this.tools = editor.getContribution(SlidesTools)!;
		this._register(toDisposable(() => panel.replaceChildren()));
		const doc = panel.ownerDocument;
		const section = (title: string) => {
			const actions = h(doc, 'div', { className: 'ash-slide-animation-actions' });
			const heading = h(doc, 'div', { className: 'ash-slide-animation-heading' }, h(doc, 'h3', {}, title), actions);
			const body = h(doc, 'section', { className: 'ash-slide-animation-section' }, heading);
			panel.append(body);
			return { actions, body };
		};
		const order = section(localize('sessions.artifacts.slides.order', 'Order'));
		const earlier = this.button(order.actions, Lxicon.arrowUp, localize('sessions.artifacts.slides.moveEarlier', 'Move earlier'), () => this.move(this.selected[0], -1));
		const later = this.button(order.actions, Lxicon.arrowDown, localize('sessions.artifacts.slides.moveLater', 'Move later'), () => this.move(this.selected[0], 1));
		const previewAll = this.previewButton(order.actions, localize('sessions.artifacts.slides.previewAll', 'Preview all'), true);
		const list = this._register(new SlideAnimationOrder(order.body, configuration, {
			canEdit: row => this.tools.enabled && !row.shape.locked,
			select: rows => editor.selectShapes(rows.map(row => row.shape.id)),
			move: (row, direction) => this.move(row, direction),
			drop: (row, target) => this.drop(row, target),
			time: ({ shape }, key, value) => this.commit([{ ...shape, motion: this.timing(shape, key, value) }]),
		}));
		const message = h(doc, 'p', { className: 'ash-design-panel-message' }, localize('sessions.artifacts.slides.animateSelection', 'Select an object to animate it.'));
		panel.append(message);
		const fields = section(localize('sessions.design.animation', 'Animation'));
		const add = this.button(fields.actions, Lxicon.add, localize('sessions.artifacts.slides.addAnimation', 'Add animation'), () => {
			const selection = this.selected;
			const source = this.source;
			menus.showContextMenu({
				...menuButtonTarget(add.element), ...artifactMenuPresentation({}),
				getActions: () => effectOptions(false, this.canScroll).map(({ value, label }) => ({
					id: 'slides.animation.' + value, label, tooltip: '', enabled: true, run: () => {
						if (this.selected !== selection || this.source !== source || !add.element.isConnected) return;
						this.setEffect(value);
					},
				})),
				dropdownTrigger: add.element, autoSelectFirstItem: true, gap: 4,
			});
		});
		const preview = this.previewButton(fields.actions, localize('sessions.artifacts.slides.previewAnimation', 'Preview animation'), false);
		const controls = h(doc, 'div', { className: 'ash-slide-animation-fields' });
		fields.body.append(controls);
		const mixed = localize('sessions.design.textMixed', 'Mixed');
		const effect = propertySelect(this._store, controls, localize('sessions.artifacts.slides.effect', 'Effect'), []);
		const remove = this.button(effect.element.parentElement!, Lxicon.remove, localize('sessions.artifacts.slides.removeAnimation', 'Remove animation'), () => this.edit(() => undefined));
		this._register(effect.onDidSelect(({ value }) => {
			const next = canvasMotionEffects.find(item => item === value);
			if (next) this.setEffect(next);
		}));
		const typeLabel = localize('sessions.artifacts.slides.type', 'Type');
		const typeRow = propertyRow(controls, typeLabel);
		const type = this._register(new SegmentedControl(typeRow, {
			ariaLabel: typeLabel, selectedId: 'in', items: [
				{ id: 'in', label: localize('sessions.artifacts.slides.entrance', 'Entrance') },
				{ id: 'out', label: localize('sessions.artifacts.slides.exit', 'Exit') },
			], onActivate: value => this.setExit(value === 'out'),
		}));
		const starts = propertySelect(this._store, controls, localize('sessions.artifacts.slides.starts', 'Starts'), []);
		this._register(starts.onDidSelect(({ value }) => {
			if (value === 'open' || value === 'click' || value === 'after' || value === 'with') this.commit(changeStart(this.steps, this.selected, value));
		}));
		const move = h(doc, 'div'), scroll = h(doc, 'div');
		controls.append(move, scroll);
		for (const axis of ['x', 'y'] as const) {
			this.number(move, axis === 'x' ? localize('sessions.artifacts.slides.moveX', 'Move X') : localize('sessions.artifacts.slides.moveY', 'Move Y'), 'px',
				shape => shape.motion.keyframes.at(-1)![axis] - shape[axis], (shape, value) => ({
					...shape.motion, keyframes: shape.motion.keyframes.map(frame => frame.offset === 1 ? { ...frame, [axis]: shape[axis] + value } : frame),
				}));
		}
		this.number(scroll, localize('sessions.artifacts.slides.scrollTo', 'Scroll to'), '%', shape => motionCue(shape).scroll ?? 100,
			(shape, value) => ({ ...shape.motion, cue: { ...motionCue(shape), scroll: value } }), 0, 100);
		for (const key of ['duration', 'delay'] as const) {
			this.number(controls, key === 'duration' ? localize('sessions.artifacts.slides.duration', 'Duration') : localize('sessions.artifacts.slides.delay', 'Delay'), 's',
				shape => (key === 'duration' ? shape.motion.duration : motionCue(shape).delay) / 1000,
				(shape, value) => this.timing(shape, key, Math.round(value * 1000)), key === 'duration' ? minDuration / 1000 : 0, maxTime / 1000);
		}
		const easings = [
			{ value: 'default', label: localize('sessions.artifacts.slides.defaultEasing', 'Default') },
			{ value: 'linear', label: localize('sessions.artifacts.slides.linear', 'Linear') },
			{ value: 'ease', label: localize('sessions.artifacts.slides.ease', 'Ease') },
			{ value: 'ease-in', label: localize('sessions.artifacts.slides.easeIn', 'Ease in') },
			{ value: 'ease-out', label: localize('sessions.artifacts.slides.easeOut', 'Ease out') },
			{ value: 'ease-in-out', label: localize('sessions.artifacts.slides.easeInOut', 'Ease in and out') },
		] as const;
		const easing = propertySelect(this._store, controls, localize('sessions.artifacts.slides.easing', 'Easing'), easings);
		this._register(easing.onDidSelect(({ index }) => {
			const value = easings[index]?.value;
			if (value) this.edit(shape => ({ ...shape.motion, cue: { ...motionCue(shape), easing: value === 'default' ? undefined : value } }));
		}));

		let previousOptions = '';
		let previousSelection: ReadonlySet<string> = new Set();
		let wasEnabled: boolean | undefined;
		const refresh = () => {
			const source = editor.editableShapes;
			const ids = editor.selection.ids;
			// Canvas view events also fire during panning and pointer movement.
			if (source === this.source && wasEnabled === this.tools.enabled && ids.size === previousSelection.size
				&& [...ids].every(id => previousSelection.has(id))) return;
			previousSelection = new Set(ids);
			wasEnabled = this.tools.enabled;
			if (source !== this.source) {
				this.source = source;
				this.steps = slideSteps(source);
				this.rows = animationRows(this.steps);
				this.preview.clear();
			}
			if (!this.tools.enabled) this.preview.clear();
			this.shapes = editor.selectedShapes;
			const selected = this.selected = this.rows.filter(row => ids.has(row.shape.id));
			const [first] = selected;
			const enabled = this.tools.enabled && !this.shapes.some(shape => shape.locked);
			order.body.hidden = !this.rows.length;
			list.update(this.rows, ids);
			earlier.enabled = enabled && selected.length === 1 && !!adjacentStep(this.steps, first, -1);
			later.enabled = enabled && selected.length === 1 && !!adjacentStep(this.steps, first, 1);
			previewAll.enabled = preview.enabled = this.tools.enabled;
			message.hidden = !!this.shapes.length;
			fields.body.hidden = !message.hidden;
			add.enabled = enabled;
			add.hidden = !!first;
			preview.hidden = controls.hidden = !first;
			if (!first) return;
			const exit = common(selected, row => !!motionCue(row.shape).exit);
			const selectedEffect = common(selected, row => motionCue(row.shape).effect ?? 'custom');
			const scrollable = this.canScroll || selectedEffect === 'scroll';
			const options = effectOptions(!!exit, scrollable);
			const trigger = common(selected, row => row.step) === undefined ? undefined : first.start;
			const triggers: { value: SlideStart; label: string; disabled?: boolean; }[] = [
				{ value: 'open', label: localize('sessions.artifacts.slides.opens', 'When the slide opens') },
				{ value: 'click', label: trigger === 'click' ? localize('sessions.artifacts.slides.onClickNumber', 'On click {0}', first.click) : localize('sessions.artifacts.slides.onClick', 'On click') },
				{ value: 'with', label: localize('sessions.artifacts.slides.with', 'With previous'), disabled: !first.step },
				{ value: 'after', label: localize('sessions.artifacts.slides.after', 'After previous') },
			];
			const signature = [exit, scrollable, trigger, first.click, first.step].join('/');
			if (previousOptions !== signature) {
				previousOptions = signature;
				effect.setOptions(options);
				starts.setOptions(triggers);
			}
			setPropertySelection(effect, options, this.shapes.every(shape => shape.motion) ? selectedEffect ?? '' : '', selectedEffect === 'custom' ? localize('sessions.artifacts.slides.custom', 'Custom') : mixed);
			setPropertySelection(starts, triggers, trigger ?? '', mixed);
			typeRow.parentElement!.hidden = selected.some(row => !isCanvasTransitionEffect(motionCue(row.shape).effect));
			type.setSelection(exit === undefined ? undefined : exit ? 'out' : 'in');
			move.hidden = selectedEffect !== 'move';
			scroll.hidden = selectedEffect !== 'scroll';
			setPropertySelection(easing, easings, common(selected, row => motionCue(row.shape).easing ?? 'default') ?? '', mixed);
			type.enabled = effect.enabled = remove.enabled = starts.enabled = easing.enabled = enabled;
			for (const update of this.inputs) update();
		};
		this._register(editor.onDidChangeView(refresh));
		refresh();
	}

	private get canScroll(): boolean { return this.shapes.every(shape => scrollDistance(shape) > 0); }

	private button(parent: HTMLElement, icon: Icon, label: string, onClick: () => void): Button {
		return this._register(new Button(parent, { ...defaultButtonStyles, icon, label, title: label, iconOnly: true, presentation: 'quiet', size: 'small', onClick }));
	}

	private previewButton(parent: HTMLElement, label: string, all: boolean): Button {
		const button = this.button(parent, Lxicon.play, label, () => {
			const stopping = button.icon === Lxicon.stop;
			this.preview.clear();
			if (stopping) return;
			const step = this.selected.at(-1)?.step ?? 0;
			const steps = all ? this.steps : animationPreview(this.steps, step);
			const store = this.preview.value = new DisposableStore();
			button.icon = Lxicon.stop;
			button.label = localize('sessions.artifacts.slides.stopPreview', 'Stop preview');
			button.setTitle(button.label);
			store.add(toDisposable(() => { button.icon = Lxicon.play; button.label = label; button.setTitle(label); }));
			store.add(this.tools.context.previewLayers());
			previewSlideAnimations(this.tools.context.canvasDomNode, steps, store, () => this.preview.clear());
		});
		return button;
	}

	private number(parent: HTMLElement, label: string, unit: string, read: (shape: AnimatedShape) => number, change: (shape: AnimatedShape, value: number) => CanvasMotion, min?: number, max?: number): void {
		const input = propertyInput(this._store, propertyRow(parent, label), label, unit);
		if (min !== undefined) input.min = String(min);
		if (max !== undefined) input.max = String(max);
		const update = () => {
			const value = common(this.selected, row => read(row.shape));
			input.disabled = !this.tools.enabled || this.shapes.some(shape => shape.locked);
			input.value = value === undefined ? '' : String(value);
			input.placeholder = value === undefined ? localize('sessions.design.textMixed', 'Mixed') : '';
		};
		this.inputs.push(() => { if (input.ownerDocument.activeElement !== input) update(); });
		this._register(addDisposableListener(input, 'change', () => {
			const value = input.valueAsNumber;
			if (Number.isFinite(value)) this.edit(shape => change(shape, clamp(value, min ?? -Infinity, max ?? Infinity)));
			update();
		}));
	}

	private timing(shape: AnimatedShape, key: 'duration' | 'delay', value: number): CanvasMotion {
		return key === 'duration' ? { ...shape.motion, duration: value } : { ...shape.motion, cue: { ...motionCue(shape), delay: value } };
	}

	private commit(shapes: readonly CanvasShape[]): void {
		if (this.tools.enabled && shapes.length && !shapes.some(shape => shape.locked)) this.tools.context.commands.updateShapes(shapes);
	}

	private edit(change: (shape: AnimatedShape) => CanvasMotion | undefined): void {
		this.commit(this.selected.map(({ shape }) => ({ ...shape, motion: change(shape) })));
	}

	private get nextStep(): number {
		const last = this.steps.at(-1);
		return ((last?.shapes[0] ?? last?.exits?.[0])?.motion.cue?.step ?? 0) + 1;
	}

	private setEffect(effect: SlideEffect): void {
		const step = this.nextStep;
		this.commit(this.shapes.map((shape, index) => ({ ...shape, motion: changeEffect(shape, effect, step, index) })));
	}

	private setExit(exit: boolean): void {
		const step = this.nextStep;
		this.edit(shape => changeDirection(shape, exit, step));
	}

	private move(row: SlideAnimationRow, direction: -1 | 1): void {
		const target = adjacentStep(this.steps, row, direction);
		if (target) this.drop(row, target);
	}

	private drop(row: SlideAnimationRow, target: SlideDrop): void {
		const ids = this.editor.selection.ids.has(row.shape.id) ? this.editor.selection.ids : new Set([row.shape.id]);
		this.commit(moveAnimations(this.steps, ids, target));
		const updated = this.rows.find(item => item.shape.id === row.shape.id);
		if (updated) status(stepLabel(updated));
	}
}
