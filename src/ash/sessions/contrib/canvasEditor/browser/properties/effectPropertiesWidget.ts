import type { ICanvasEditor } from '../canvasEditorBrowser.js';
import { bindPropertyFields } from './canvasPropertyFields.js';
import { canvasEffectTypeLabel, canvasBlendLabel } from '../canvasLabels.js';
import { h } from '../../../../../base/browser/dom.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { createCanvasColorPicker } from '../widget/canvasColorPicker.js';
import { Color } from '../../../../../base/common/color.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import {
	canAddCanvasEffect,
	createCanvasEffect,
	canvasEffects,
	supportsCanvasShadowSpread,
	type CanvasEffect
} from '../../common/model/canvasEffects.js';
import { canvasBlendModes, type CanvasBlendMode } from '../../common/model/canvasPaint.js';
const types: readonly CanvasEffect['type'][] = ['drop-shadow', 'inner-shadow', 'layer-blur', 'background-blur'];

export class EffectPropertiesWidget extends Disposable {
	public readonly domNode: HTMLElement;
	private readonly updates: (() => void)[] = [];
	constructor(
		private readonly editor: ICanvasEditor,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const { ownerDocument: document, selection } = editor;
		this.domNode = h(document, 'div', { className: 'ash-design-property-fields ash-design-property-wide' });
		const { action, checkbox, number, select } = bindPropertyFields(this._store, this.domNode, this.updates, () => this.editable, () => editor.renderShapes());
		const hasEffect = () => !!this.effect;
		select(localize('sessions.design.effectLayer', 'Effect'),
			() => this.effects.map((effect, index) => [effect.id, localize('sessions.design.effectListEntry', '{0}: {1}', index + 1, canvasEffectTypeLabel(effect.type))]),
			() => this.effect?.id ?? '', value => {
				selection.effectId = value;
				selection.editingBlur = false;
			}, undefined, hasEffect);
		action(localize('sessions.design.effectAdd', 'Add effect'), () => {
			const type = types.find(type => canAddCanvasEffect(this.effects, type))!;
			const effect = createCanvasEffect(type);
			selection.effectId = effect.id;
			this.setEffects([effect, ...this.effects]);
		}, () => types.some(type => canAddCanvasEffect(this.effects, type)));
		action(localize('sessions.design.effectDuplicate', 'Duplicate effect'), () => {
			const effect = this.effect!, copy = { ...effect, id: generateUuid() };
			const effects = [...this.effects];
			effects.splice(effects.indexOf(effect), 0, copy);
			selection.effectId = copy.id;
			this.setEffects(effects);
		}, () => !!this.effect && canAddCanvasEffect(this.effects, this.effect.type));
		action(localize('sessions.design.effectRemove', 'Remove effect'), () => {
			selection.editingBlur = false;
			this.setEffects(this.effects.filter(effect => effect.id !== this.effect?.id));
			selection.effectId = undefined;
		}, () => !!this.effect);
		for (const [direction, label] of [[-1, localize('sessions.design.effectUp', 'Move effect up')], [1, localize('sessions.design.effectDown', 'Move effect down')]] as const) {
			action(label, () => {
				const effects = [...this.effects], index = effects.indexOf(this.effect!);
				[effects[index], effects[index + direction]] = [effects[index + direction], effects[index]];
				this.setEffects(effects);
			}, () => !!this.effect && this.effects.indexOf(this.effect) + direction >= 0 && this.effects.indexOf(this.effect) + direction < this.effects.length);
		}
		const type = select(localize('sessions.design.effectType', 'Effect type'), types.map(type => [type, canvasEffectTypeLabel(type)]), () => this.effect?.type ?? 'drop-shadow', value => {
			const effect = this.effect!, next = value as CanvasEffect['type'];
			if (next === effect.type || !canAddCanvasEffect(this.effects, next)) {
				return;
			}
			const replacement = createCanvasEffect(next);
			const shadow = this.shadow;
			this.edit({
				...replacement,
				id: effect.id,
				...(effect.visible === undefined ? {} : { visible: effect.visible }),
				blur: effect.blur,
				...(this.blur?.progressive && (next === 'layer-blur' || next === 'background-blur') ? { progressive: this.blur.progressive } : {}),
				...(shadow && (next === 'drop-shadow' || next === 'inner-shadow') ? {
					x: shadow.x,
					y: shadow.y,
					color: shadow.color,
					spread: shadow.spread ?? 0,
					...(shadow.blendMode ? { blendMode: shadow.blendMode } : {})
				} : {}),
			});
		}, undefined, hasEffect);
		this.updates.push(() => {
			for (const option of type.options) {
				option.disabled = option.value !== this.effect?.type && !canAddCanvasEffect(this.effects, option.value as CanvasEffect['type']);
			}
		});
		checkbox(
			localize('sessions.design.effectVisible', 'Effect visible'),
			() => this.effect?.visible !== false,
			value => this.effect && this.edit({
				...this.effect,
				visible: value
			}), undefined, hasEffect
		);
		number(
			localize('sessions.design.effectBlur', 'Effect blur'),
			() => this.effect?.blur,
			value => this.effect && this.edit({
				...this.effect,
				blur: value
			}),
			() => !!this.effect && !this.blur?.progressive,
			{ min: 0 }
		);
		select(
			localize('sessions.design.blurMode', 'Blur mode'),
			[['uniform', localize('sessions.design.blurUniform', 'Uniform')], ['progressive', localize('sessions.design.blurProgressive', 'Progressive')]],
			() => this.blur?.progressive ? 'progressive' : 'uniform',
			value => {
				if (!this.blur) { return; }
				const { progressive, ...effect } = this.blur;
				this.edit(value === 'progressive' ? {
					...effect,
					progressive: progressive ?? { startBlur: 0, start: { x: .5, y: 0 }, end: { x: .5, y: 1 } }
				} : effect);
			},
			() => !!this.blur
		);
		number(localize('sessions.design.blurStart', 'Start blur'), () => this.blur?.progressive?.startBlur, value => {
			if (this.blur?.progressive) { this.edit({ ...this.blur, progressive: { ...this.blur.progressive, startBlur: value } }); }
		}, () => !!this.blur?.progressive, { min: 0 });
		number(localize('sessions.design.blurEnd', 'End blur'), () => this.blur?.blur, value => {
			if (this.blur) { this.edit({ ...this.blur, blur: value }); }
		}, () => !!this.blur?.progressive, { min: 0 });
		const positions = [
			['start', 'x', localize('sessions.design.blurStartX', 'Blur start X (%)')],
			['start', 'y', localize('sessions.design.blurStartY', 'Blur start Y (%)')],
			['end', 'x', localize('sessions.design.blurEndX', 'Blur end X (%)')],
			['end', 'y', localize('sessions.design.blurEndY', 'Blur end Y (%)')]
		] as const;
		for (const [point, axis, label] of positions) {
			number(label, () => (this.blur?.progressive?.[point][axis] ?? 0) * 100, value => {
				const blur = this.blur;
				if (!blur?.progressive) { return; }
				this.edit({
					...blur, progressive: {
						...blur.progressive,
						[point]: { ...blur.progressive[point], [axis]: value / 100 }
					}
				});
			}, () => !!this.blur?.progressive);
		}
		action(localize('sessions.design.blurEdit', 'Edit blur on canvas'), () => {
			selection.effectId = this.blur!.id;
			selection.editingBlur = !selection.editingBlur;
			selection.editingGradient = false;
			selection.editingVector = false;
			selection.editingWidth = false;
			editor.focus();
		}, () => !!this.blur?.progressive && this.blur.visible !== false, () => !!this.blur?.progressive, () => selection.editingBlur);
		number(localize('sessions.design.shadowX', 'Shadow X'), () => this.shadow?.x, value => this.shadow && this.edit({
			...this.shadow,
			x: value
		}), () => !!this.shadow);
		number(localize('sessions.design.shadowY', 'Shadow Y'), () => this.shadow?.y, value => this.shadow && this.edit({
			...this.shadow,
			y: value
		}), () => !!this.shadow);
		number(
			localize('sessions.design.effectSpread', 'Shadow spread'),
			() => this.shadow?.spread ?? 0,
			value => this.shadow && this.edit({
				...this.shadow,
				spread: value
			}),
			() => !!this.shadow && !!this.shape && supportsCanvasShadowSpread(this.shape)
		);
		const spreadHint = h(
			document,
			'p',
			{ className: 'ash-design-property-wide' },
			localize('sessions.design.effectSpreadHint', 'Spread is available on rectangles, ellipses, and clipped frames with a visible fill.')
		);
		this.domNode.append(spreadHint);
		this.updates.push(() => {
			spreadHint.hidden = !this.shadow || !this.shape || supportsCanvasShadowSpread(this.shape);
		});
		checkbox(
			localize('sessions.design.effectShowBehind', 'Show shadow behind transparent areas'),
			() => this.shadow?.showBehind ?? false,
			value => this.shadow?.type === 'drop-shadow' && this.edit({
				...this.shadow,
				showBehind: value
			}),
			() => this.shadow?.type === 'drop-shadow'
		);
		select(
			localize('sessions.design.effectBlend', 'Shadow blend mode'),
			canvasBlendModes.map(mode => [mode, canvasBlendLabel(mode)]),
			() => this.shadow?.blendMode ?? 'normal',
			value => this.shadow && this.edit({
				...this.shadow,
				blendMode: value as CanvasBlendMode
			}),
			() => !!this.shadow
		);
		const color = this._register(createCanvasColorPicker(instantiation, document, { color: localize('sessions.design.effectChooseColor', 'Choose shadow color'), value: localize('sessions.design.shadowColor', 'Shadow color'), opacity: localize('sessions.design.shadowOpacity', 'Shadow opacity (%)') }));
		color.domNode.classList.add('ash-design-property-wide');
		this.domNode.append(color.domNode);
		this._register(color.onDidCommitColor(value => { if (this.editable && this.shadow) { this.edit({ ...this.shadow, color: Color.Format.CSS.formatHexA(value, true) }); } }));
		this.updates.push(() => {
			color.domNode.hidden = !this.shadow;
			color.enabled = this.editable && !!this.shadow;
			color.setColor(Color.Format.CSS.parseHex(this.shadow?.color ?? '#000000')!, `${this.shape?.id}:${this.effect?.id}`);
		});
	}

	private get shape() {
		return this.editor.selection.singleShape;
	}

	private get editable(): boolean {
		return !!this.shape && !this.editor.workingCopy.isBusy && !this.editor.commands.components.isInstanceChild(this.shape.id);
	}

	private get effects(): readonly CanvasEffect[] {
		return this.shape ? canvasEffects(this.shape) : [];
	}

	private get effect() {
		return this.effects.find(effect => effect.id === this.editor.selection.effectId) ?? this.effects[0];
	}

	private get blur() {
		const effect = this.effect;
		return effect?.type === 'layer-blur' || effect?.type === 'background-blur' ? effect : undefined;
	}

	private get shadow() {
		const effect = this.effect;
		return effect?.type === 'drop-shadow' || effect?.type === 'inner-shadow' ? effect : undefined;
	}

	private setEffects(effects: readonly CanvasEffect[]): void {
		if (this.shape && this.editable) {
			this.editor.commands.updateShape({
				...this.shape,
				effects
			});
		}
	}

	private edit(effect: CanvasEffect): void {
		this.setEffects(this.effects.map(value => value.id === effect.id ? effect : value));
	}

	public update(): void {
		if (!this.blur?.progressive || !this.editable || this.blur.visible === false || this.blur.id !== this.editor.selection.effectId) {
			this.editor.selection.editingBlur = false;
		}
		for (const update of this.updates) {
			update();
		}
	}

}
