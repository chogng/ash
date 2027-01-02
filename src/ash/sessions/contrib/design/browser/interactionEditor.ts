import { isCanvasColor } from '../../canvas/common/model/canvasPaint.js';
import { interactionScrollTargets, interactionScrollRange } from '../common/interactionScroll.js';
import { interactionVariants, defaultInteractionTransition, flattenInteractionActions, isInteractionUrl, interactionFrames, interactionOverlayRoots, interactionOwner, isCanvasLinkFrame, type CanvasInteraction, type InteractionStep, type InteractionSpring, interactionExpressionType, type InteractionExpression } from '../../canvas/common/model/canvasInteractions.js';
import { flattenCanvasShapes } from '../../canvas/common/model/canvasShapes.js';
import { CanvasEditorMode } from '../../canvasEditor/common/canvasEditorModes.js';
import { InteractionCommands } from '../common/interactionCommands.js';
import { defaultButtonStyles, defaultCheckboxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import './interactions.css';
import { addDisposableListener, h, svg } from '../../../../base/browser/dom.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { SelectBox } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { Checkbox } from '../../../../base/browser/ui/toggle/toggle.js';
import { propertyFieldGroup, propertySelectStyles } from '../../canvasEditor/browser/properties/canvasPropertyFields.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { URI } from '../../../../base/common/uri.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { localize } from '../../../../nls.js';
import type { CanvasRenderContext, ICanvasEditor, ICanvasEditorContribution } from '../../canvasEditor/browser/canvasEditorBrowser.js';
import type { CanvasShape } from '../../canvas/common/model/canvasDocument.js';
import { getCanvasLibraryShapes, getCanvasResourceCatalog } from '../../canvas/common/model/canvasResources.js';
import { parseInteractionExpression, formatInteractionExpression } from '../common/interactionExpression.js';
import { springProgress, interactionTransitionDuration } from '../common/interactionPlayback.js';
import { InteractionConnections } from './interactionConnections.js';
import { ArtboardPlayButtons } from './artboardPlayButton.js';
import { InteractionPreview, type InteractionPreviewOptions } from './interactionPreview.js';
import { actionLabels, transitionLabels, triggerLabels } from './interactionLabels.js';

interface ActionChoices {
	readonly frames: ReturnType<typeof interactionFrames>;
	readonly variants: ReturnType<typeof interactionVariants>;
	readonly catalog: ReturnType<typeof getCanvasResourceCatalog>;
	readonly scrollTargets: ReturnType<typeof interactionScrollTargets>;
	readonly canAdd: boolean;
}

const defaultInteractionSpring: InteractionSpring = Object.freeze({ mass: 1, stiffness: 100, damping: 15, initialVelocity: 0 });

/** Authoring UI stores only choices and focus. Settings are written through InteractionCommands. */
export class InteractionEditor extends Disposable implements ICanvasEditorContribution {
	public readonly domNode: HTMLDetailsElement;
	public get layer(): HTMLElement { return this.playButtons.domNode; }
	public get overlay(): HTMLElement { return this.previewDomNode; }
	public get propertySection(): HTMLElement { return this.domNode; }
	public afterRender({ scale, shapes }: CanvasRenderContext): void {
		const active = this.context.currentMode === CanvasEditorMode.Design;
		this.update(scale, active);
		this.playButtons.update(active && !this.context.workingCopy.isBusy ? interactionOverlayRoots(shapes) : []);
	}
	public readonly previewDomNode: HTMLElement;
	private readonly fields: HTMLElement;
	private parent: HTMLElement | undefined;
	private readonly controls = this._register(new DisposableStore());
	private readonly commands: InteractionCommands;
	private readonly connections: InteractionConnections;
	private readonly playButtons: ArtboardPlayButtons;
	private readonly preview: InteractionPreview;
	private revision = '';
	private selectedIds?: ReadonlySet<string>;
	private interactionId = '';
	private showConnections = false;
	private scale = 1;
	private active = true;
	constructor(private readonly context: ICanvasEditor, @IOpenerService opener: IOpenerService, @IInstantiationService instantiation: IInstantiationService) {
		super();
		this.commands = new InteractionCommands(context.workingCopy.model);
		this.fields = h(context.ownerDocument, 'div', { className: 'ash-interaction-fields' });
		this.domNode = h(context.ownerDocument, 'details', { className: 'ash-design-property-section ash-interaction-properties' }, h(context.ownerDocument, 'summary', {}, localize('sessions.design.interactions.title', 'Interactions'), h(context.ownerDocument, 'span', { className: 'ash-design-property-disclosure', attributes: { 'aria-hidden': 'true' } })), this.fields);
		this.connections = this._register(new InteractionConnections(context, this.commands, interactionId => { if (interactionId) { this.interactionId = interactionId; } this.domNode.open = true; this.update(this.scale, this.active, true); this.fields.querySelector<HTMLElement>('[role="combobox"]')?.focus(); }));
		this.preview = this._register(instantiation.createInstance(InteractionPreview, context, url => { void opener.open(URI.parse(url), { openExternal: true, allowCommands: false }).catch(error => status(String(error))); }));
		this.previewDomNode = this.preview.domNode;
		this.playButtons = this._register(new ArtboardPlayButtons(context, frameId => this.showPreview({ frameId, onCanvas: true })));
		this._register(addDisposableListener(this.domNode, 'toggle', () => { if (this.domNode.open) { this.showConnections = true; this.update(this.scale, this.active, true); } }));
	}
	public update(scale: number, active: boolean, force = false): void {
		this.scale = scale; this.active = active;
		if (!active && this.preview.isOpen) { this.preview.close(); }
		this.connections.update(scale, active && this.showConnections && !this.context.workingCopy.isBusy);
		const { selection, workingCopy } = this.context;
		const revision = `${workingCopy.model.version}:${workingCopy.isBusy}`;
		if (!force && this.revision === revision && this.selectedIds === selection.ids) return;
		this.revision = revision;
		this.selectedIds = selection.ids;
		const focused = this.context.ownerDocument.activeElement as HTMLElement | null;
		const focusKey = this.domNode.contains(focused) ? focused?.dataset.interactionControl : undefined;
		this.controls.clear(); this.parent = undefined; this.fields.replaceChildren();
		const doc = this.context.workingCopy.model.value;
		const frames = interactionFrames(doc.shapes);
		const shape = this.context.selection.singleShape;
		this.button('preview', localize('sessions.design.interactions.preview', 'Play preview'), () => this.showPreview(), frames.some(isCanvasLinkFrame));
		this.check('connections', localize('sessions.design.interactions.connections', 'Show connections'), this.showConnections, value => { this.showConnections = value; this.connections.update(this.scale, this.active && value); });
		if (shape && frames.some(frame => frame.id === shape.id)) {
			this.check('startingPoint', localize('sessions.design.interactions.startingPoint', 'Flow starting point'), !!shape.flowStart, value => this.commands.setFlow(shape.id, value ? localize('sessions.design.interactions.defaultFlow', 'Flow 1') : undefined));
			if (shape.flowStart) { this.input('flowName', localize('sessions.design.interactions.flowName', 'Flow name'), shape.flowStart, value => this.commands.setFlow(shape.id, value)); }
		}
		if (!shape) { this.fields.append(h(this.context.ownerDocument, 'p', {}, localize('sessions.design.interactions.selectHotspot', 'Select a layer to add an interaction. Drag its connection handle to a destination screen, or use the fields below.'))); return; }
		this.renderScroll(shape);
		const variants = interactionVariants(doc.shapes, shape.id, getCanvasLibraryShapes(doc.resources));
		this.button('add', localize('sessions.design.interactions.add', 'Add interaction'), () => {
			const owner = interactionOwner(doc.shapes, shape.id);
			const destination = (owner ? frames.find(frame => frame.id !== owner.id) : undefined) ?? variants[0];
			if (destination) { this.commands.connect(new Set([shape.id]), destination.id); }
			else { this.commands.setInteractions(shape.id, [...shape.interactions ?? [], { id: generateUuid(), trigger: 'click', actions: [{ action: 'back', transition: defaultInteractionTransition }] }]); }
			this.interactionId = this.context.workingCopy.model.getShapeEntry(shape.id)?.shape?.interactions?.at(-1)?.id ?? ''; this.update(this.scale, this.active, true);
		}, (shape.interactions?.length ?? 0) < 100);
		const interactions = shape.interactions ?? [];
		const interaction = interactions.find(item => item.id === this.interactionId) ?? interactions[0];
		if (interaction) {
			this.interactionId = interaction.id;
			const edit = (changes: Partial<CanvasInteraction>): void => this.commands.setInteractions(shape.id, interactions.map(item => item.id === interaction.id ? { ...item, ...changes } : item));
			this.select('interaction', localize('sessions.design.interactions.interaction', 'Interaction'), interaction.id, interactions.map((item, index) => [item.id, `${index + 1}. ${triggerLabels()[item.trigger]} · ${item.actions.map(action => actionLabels()[action.action]).join(' → ')}`]), value => { this.interactionId = value; this.update(this.scale, this.active, true); });
			this.select('trigger', localize('sessions.design.interactions.trigger', 'Trigger'), interaction.trigger, Object.entries(triggerLabels()), value => edit({ trigger: value as CanvasInteraction['trigger'], ...(value === 'delay' ? { delay: interaction.delay ?? 800 } : {}), ...(value === 'key' ? { key: interaction.key ?? 'Enter' } : {}) }));
			if (interaction.trigger === 'delay') { this.number('delay', localize('sessions.design.interactions.delayMs', 'Delay (ms)'), interaction.delay ?? 800, 1, 60000, value => edit({ delay: value })); }
			if (interaction.trigger === 'key') { this.input('key', localize('sessions.design.interactions.keyName', 'Key'), interaction.key ?? 'Enter', value => { if (value && value.length <= 64) { edit({ key: value }); } }); }
			const scrollTargets = interactionScrollTargets(doc.shapes, shape.id);
			this.renderActions(interaction.actions, actions => edit({ actions }), {
				frames, variants, scrollTargets, catalog: getCanvasResourceCatalog(doc.resources),
				canAdd: flattenInteractionActions(interaction.actions).length < 1000,
			}, 'actions', 0);
			this.button('remove', localize('sessions.design.interactions.remove', 'Remove interaction'), () => this.commands.setInteractions(shape.id, interactions.filter(item => item.id !== interaction.id)));
		}
		if (focusKey) { this.fields.querySelector<HTMLElement>(`[data-interaction-control="${focusKey}"]`)?.focus(); }
	}
	private createAction(type: InteractionStep['action'], { catalog, frames, variants, scrollTargets }: ActionChoices): InteractionStep {
		const variable = catalog.variables[0];
		return {
			action: type, transition: defaultInteractionTransition,
			...(['navigate', 'overlay', 'swap'].includes(type) ? { destination: frames[0]?.id } : {}),
			...(type === 'scrollTo' ? { destination: scrollTargets?.first?.id } : {}),
			...(type === 'changeTo' ? { destination: variants[0]?.id } : {}),
			...(type === 'url' ? { url: '' } : {}),
			...(type === 'setVariable' ? { variableId: variable.id, value: { kind: 'literal', value: variable.type === 'number' ? 0 : variable.type === 'boolean' ? false : variable.type === 'color' ? '#000000' : '' } as const } : {}),
			...(type === 'setMode' ? { collectionId: catalog.collections[0].id, modeId: catalog.collections[0].defaultMode } : {}),
			...(type === 'conditional' ? { branches: [{ condition: { kind: 'literal', value: true } as const, actions: [] }, { actions: [] }] } : {}),
		};
	}
	private renderActions(actions: readonly InteractionStep[], change: (actions: readonly InteractionStep[]) => void, choices: ActionChoices, prefix: string, depth: number): void {
		const parent = this.parent;
		const { frames, variants, scrollTargets, catalog: { variables, collections } } = choices;
		for (const [index, action] of actions.entries()) {
			const path = `${prefix}.${index}`;
			const group = h(this.context.ownerDocument, 'fieldset', { className: 'ash-interaction-action', attributes: { 'data-interaction-action': path } }, h(this.context.ownerDocument, 'legend', {}, localize('sessions.design.interactions.actionNumber', '{0}. {1}', index + 1, actionLabels()[action.action])));
			(parent ?? this.fields).append(group); this.parent = group;
			const replace = (next: InteractionStep): void => change(actions.map((item, i) => i === index ? next : item));
			const editStep = (changes: Partial<InteractionStep>): void => replace({ ...action, ...changes });
			this.select(`${path}.action`, localize('sessions.design.interactions.action', 'Action'), action.action, Object.entries(actionLabels()).filter(([key]) => key === 'scrollTo' ? !!scrollTargets?.first || action.action === key : key === 'changeTo' ? variants.length > 0 || action.action === 'changeTo' : key === 'setVariable' ? variables.length > 0 || action.action === key : key === 'setMode' ? collections.length > 0 || action.action === key : key === 'conditional' ? depth < 16 : frames.length || !['navigate', 'overlay', 'swap'].includes(key)), value => { const next = this.createAction(value as InteractionStep['action'], choices); replace({ ...next, ...(!['conditional', 'setVariable', 'setMode', 'url', 'scrollTo'].includes(value) && action.action !== 'scrollTo' ? { transition: action.transition } : {}), ...(['navigate', 'overlay', 'swap'].includes(value) && frames.some(frame => frame.id === action.destination) ? { destination: action.destination } : {}) }); });

			const destinations = action.action === 'scrollTo' ? scrollTargets?.choices(action.destination) ?? [] : action.action === 'changeTo' ? variants : frames;
			if (['navigate', 'overlay', 'swap', 'changeTo', 'scrollTo'].includes(action.action)) { this.select(`${path}.destination`, localize('sessions.design.interactions.destination', 'Destination'), action.destination ?? '', [...destinations.map((frame, index) => [frame.id, frame.name || localize('sessions.design.interactions.screenNumber', 'Screen {0}', index + 1)] as const), ...(!destinations.some(frame => frame.id === action.destination) ? [[action.destination ?? '', localize('sessions.design.interactions.missingDestination', 'Missing destination')] as const] : [])], value => editStep({ destination: value })); }
			if (['navigate', 'overlay', 'swap'].includes(action.action)) { this.check(`${path}.resetScroll`, localize('sessions.design.interactions.resetScroll', 'Reset scroll position'), !!action.resetScroll, resetScroll => editStep({ resetScroll })); }
			if (action.action === 'url') { this.input(`${path}.url`, localize('sessions.design.interactions.link', 'Link URL'), action.url ?? '', value => { if (!value || isInteractionUrl(value)) { editStep({ url: value }); } else { status(localize('sessions.design.interactions.invalidUrl', 'Enter an http, https or mailto link.')); this.update(this.scale, this.active, true); } }); }
			if (action.action === 'overlay' || action.action === 'swap') {
				const overlay = action.overlay ?? { position: 'center', closeOutside: true, background: true };
				this.select(`${path}.overlayPosition`, localize('sessions.design.interactions.overlayPosition', 'Overlay position'), overlay.position, [['center', localize('sessions.design.interactions.center', 'Center')], ['topLeft', localize('sessions.design.interactions.topLeft', 'Top left')], ['topRight', localize('sessions.design.interactions.topRight', 'Top right')], ['bottomLeft', localize('sessions.design.interactions.bottomLeft', 'Bottom left')], ['bottomRight', localize('sessions.design.interactions.bottomRight', 'Bottom right')]], value => editStep({ overlay: { ...overlay, position: value as typeof overlay.position } }));
				this.check(`${path}.closeOutside`, localize('sessions.design.interactions.closeOutside', 'Close when clicking outside'), overlay.closeOutside, value => editStep({ overlay: { ...overlay, closeOutside: value } }));
				this.check(`${path}.background`, localize('sessions.design.interactions.background', 'Add background behind overlay'), overlay.background, value => editStep({ overlay: { ...overlay, background: value } }));
			}
			if (!['conditional', 'setVariable', 'setMode', 'url'].includes(action.action)) {
				const transition = action.transition;
				this.select(`${path}.transition`, localize('sessions.design.interactions.transition', 'Transition'), transition.type, Object.entries(transitionLabels()).filter(([key]) => action.action === 'scrollTo' ? key === 'instant' || key === 'scroll' : key !== 'scroll'), value => editStep({ transition: { ...transition, type: value as typeof transition.type } }));
				if (transition.type !== 'instant') {
					if (transition.easing !== 'spring') { this.number(`${path}.duration`, localize('sessions.design.interactions.duration', 'Duration (ms)'), transition.duration, 1, 10000, value => editStep({ transition: { ...transition, duration: value } })); }
					this.select(`${path}.easing`, localize('sessions.design.interactions.easing', 'Easing'), transition.easing, [['linear', localize('sessions.design.interactions.linear', 'Linear')], ['easeIn', localize('sessions.design.interactions.easeIn', 'Ease in')], ['easeOut', localize('sessions.design.interactions.easeOut', 'Ease out')], ['easeInOut', localize('sessions.design.interactions.easeInOut', 'Ease in and out')], ['spring', localize('sessions.design.interactions.spring', 'Custom spring')]], value => editStep({ transition: { ...transition, easing: value as typeof transition.easing, ...(value === 'spring' ? { spring: transition.spring ?? defaultInteractionSpring } : { duration: Math.min(10000, transition.duration) }) } }));
					if (transition.easing === 'spring') { this.renderSpring(action, editStep); }
					if (!['smart', 'dissolve', 'scroll'].includes(transition.type)) { this.select(`${path}.direction`, localize('sessions.design.interactions.direction', 'Direction'), transition.direction, [['left', localize('sessions.design.interactions.left', 'Left')], ['right', localize('sessions.design.interactions.right', 'Right')], ['top', localize('sessions.design.interactions.top', 'Top')], ['bottom', localize('sessions.design.interactions.bottom', 'Bottom')]], value => editStep({ transition: { ...transition, direction: value as typeof transition.direction } })); }
				}

			}
			if (action.action === 'setVariable') {
				const variable = variables.find(item => item.id === action.variableId);
				this.select(`${path}.variable`, localize('sessions.design.interactions.variable', 'Variable'), action.variableId ?? '', [...variables.map(item => [item.id, item.name] as const), ...(!variable ? [[action.variableId ?? '', localize('sessions.design.interactions.missingVariable', 'Missing variable')] as const] : [])], id => { const selected = variables.find(item => item.id === id)!; editStep({ variableId: id, value: { kind: 'literal', value: selected.type === 'number' ? 0 : selected.type === 'boolean' ? false : selected.type === 'color' ? '#000000' : '' } }); });
				this.expression(`${path}.value`, localize('sessions.design.interactions.valueExpression', 'Value or expression'), action.value!, variable?.type, value => editStep({ value }));
			}
			if (action.action === 'setMode') {
				const collection = collections.find(item => item.id === action.collectionId);
				this.select(`${path}.collection`, localize('sessions.design.interactions.collection', 'Variable collection'), action.collectionId ?? '', [...collections.map(item => [item.id, item.name] as const), ...(!collection ? [[action.collectionId ?? '', localize('sessions.design.interactions.missingCollection', 'Missing collection')] as const] : [])], id => editStep({ collectionId: id, modeId: collections.find(item => item.id === id)!.defaultMode }));
				this.select(`${path}.mode`, localize('sessions.design.interactions.mode', 'Variable mode'), action.modeId ?? '', [...collection?.modes.map(mode => [mode.id, mode.name] as const) ?? [], ...(!collection?.modes.some(mode => mode.id === action.modeId) ? [[action.modeId ?? '', localize('sessions.design.interactions.missingMode', 'Missing mode')] as const] : [])], modeId => editStep({ modeId }));
			}
			if (action.action === 'conditional') {
				const branches = action.branches!;
				for (const [branchIndex, branch] of branches.entries()) {
					const branchPath = `${path}.branch.${branchIndex}`;
					const branchGroup = h(this.context.ownerDocument, 'fieldset', { className: 'ash-interaction-branch' }, h(this.context.ownerDocument, 'legend', {}, branch.condition ? branchIndex === 0 ? localize('sessions.design.interactions.if', 'If') : localize('sessions.design.interactions.elseIf', 'Else if') : localize('sessions.design.interactions.else', 'Else')));
					group.append(branchGroup); this.parent = branchGroup;
					const editBranch = (changes: Partial<typeof branch>): void => editStep({ branches: branches.map((item, i) => i === branchIndex ? { ...item, ...changes } : item) });
					if (branch.condition) { this.expression(`${branchPath}.condition`, localize('sessions.design.interactions.condition', 'Condition'), branch.condition, 'boolean', condition => editBranch({ condition })); }
					this.renderActions(branch.actions, actions => editBranch({ actions }), choices, branchPath, depth + 1);
					if (branchIndex > 0) { this.button(`${branchPath}.remove`, localize('sessions.design.interactions.removeBranch', 'Remove branch'), () => editStep({ branches: branches.filter((_, i) => i !== branchIndex) })); }
				}
				this.parent = group;
				this.button(`${path}.elseIf`, localize('sessions.design.interactions.addElseIf', 'Add else if'), () => { const next = [...branches]; next.splice(next.at(-1)?.condition ? next.length : next.length - 1, 0, { condition: { kind: 'literal', value: true }, actions: [] }); editStep({ branches: next }); }, branches.length < 100);
				if (branches.at(-1)?.condition) { this.button(`${path}.else`, localize('sessions.design.interactions.addElse', 'Add else'), () => editStep({ branches: [...branches, { actions: [] }] }), branches.length < 100); }
			}
			const buttons = h(this.context.ownerDocument, 'div', { className: 'ash-interaction-action-buttons' }); group.append(buttons); this.parent = buttons;
			const move = (offset: number): void => { const next = [...actions]; next.splice(index, 1); next.splice(index + offset, 0, action); change(next); };
			this.button(`${path}.up`, localize('sessions.design.interactions.moveUp', 'Move action up'), () => move(-1), index > 0);
			this.button(`${path}.down`, localize('sessions.design.interactions.moveDown', 'Move action down'), () => move(1), index < actions.length - 1);
			this.button(`${path}.remove`, localize('sessions.design.interactions.removeAction', 'Remove action'), () => change(actions.filter((_, i) => i !== index)), depth > 0 || actions.length > 1);
			this.parent = parent;
		}
		this.parent = parent;
		this.button(`${prefix}.add`, localize('sessions.design.interactions.addAction', 'Add action'), () => change([...actions, this.createAction('back', choices)]), choices.canAdd);
	}
	private renderScroll(shape: CanvasShape): void {
		const parent = this.context.selection.singleEntry?.parent;
		const edit = (settings: Pick<Partial<CanvasShape>, 'overflowDirection' | 'scrollPosition' | 'layoutPositioning'>): void => this.commands.setScroll(shape.id, settings);
		if (shape.kind === 'frame') {
			this.select('overflow', localize('sessions.design.interactions.overflow', 'Overflow scrolling'), shape.overflowDirection ?? 'none', [['none', localize('sessions.design.interactions.noScrolling', 'No scrolling')], ['horizontal', localize('sessions.design.interactions.horizontalScroll', 'Horizontal')], ['vertical', localize('sessions.design.interactions.verticalScroll', 'Vertical')], ['both', localize('sessions.design.interactions.bothScroll', 'Horizontal and vertical')]], value => edit({ overflowDirection: value as CanvasShape['overflowDirection'] }));
			const range = shape.overflowDirection && shape.overflowDirection !== 'none' && interactionScrollRange(shape);
			if (range && !range.x && !range.y) { this.fields.append(h(this.context.ownerDocument, 'p', {}, localize('sessions.design.interactions.noOverflow', 'Content must extend beyond the frame to scroll.'))); }
		}
		if (parent?.kind === 'frame' && parent.autoLayout) { this.check('absolute', localize('sessions.design.interactions.ignoreLayout', 'Ignore auto layout'), shape.layoutPositioning === 'absolute', value => edit({ layoutPositioning: value ? 'absolute' : 'auto' })); }
		const owner = this.context.workingCopy.model.findAncestor(shape.id, item => item.kind === 'frame' && !!item.overflowDirection && item.overflowDirection !== 'none');
		if (owner || shape.scrollPosition && shape.scrollPosition !== 'scroll') {
			const options: [string, string][] = [['scroll', localize('sessions.design.interactions.scrollWithParent', 'Scroll with parent')]];
			if (!(parent?.kind === 'frame' && parent.autoLayout) || shape.layoutPositioning === 'absolute') { options.push(['fixed', localize('sessions.design.interactions.fixed', 'Fixed')]); }
			if (owner?.overflowDirection !== 'horizontal') { options.push(['sticky', localize('sessions.design.interactions.sticky', 'Sticky')]); }
			this.select('scrollPosition', localize('sessions.design.interactions.scrollPosition', 'Scroll position'), shape.scrollPosition ?? 'scroll', options, value => edit({ scrollPosition: value as CanvasShape['scrollPosition'] }));
			if (parent?.kind === 'frame' && parent.autoLayout && shape.layoutPositioning !== 'absolute') { this.fields.append(h(this.context.ownerDocument, 'p', {}, localize('sessions.design.interactions.fixedRequiresAbsolute', 'Enable Ignore auto layout to use fixed positioning.'))); }
		}
	}
	private expression(key: string, label: string, value: InteractionExpression, expected: string | undefined, change: (value: InteractionExpression) => void): void {
		const variables = getCanvasResourceCatalog(this.context.workingCopy.model.value.resources).variables;
		const { field } = propertyFieldGroup(this.parent ?? this.fields, label);
		const box = this.controls.add(new InputBox(field, {
			presentation: 'compact', ariaLabel: label, enabled: !this.context.workingCopy.isBusy,
		}));
		const input = box.inputElement;
		input.dataset.interactionControl = key;
		input.maxLength = 8192;
		box.value = formatInteractionExpression(value, variables);
		const commit = (): void => {
			if (this.context.workingCopy.isBusy) return;
			try {
				const expression = parseInteractionExpression(input.value, variables), type = interactionExpressionType(expression, variables);
				if (expected && type && expected !== type && !(expected === 'color' && expression.kind === 'literal' && isCanvasColor(expression.value))) { throw new TypeError(localize('sessions.design.interactions.expressionType', 'This expression must produce a {0} value.', ({ number: localize('sessions.design.interactions.numberType', 'number'), string: localize('sessions.design.interactions.stringType', 'string'), boolean: localize('sessions.design.interactions.booleanType', 'boolean'), color: localize('sessions.design.interactions.colorType', 'color') } as Record<string, string>)[expected])); }
				box.showValidation(''); change(expression);
			} catch (cause) { box.showValidation(cause instanceof Error ? cause.message : String(cause)); }
		};
		this.controls.add(addDisposableListener(input, 'input', () => box.showValidation('')));
		this.controls.add(addDisposableListener(input, 'change', commit));
		this.controls.add(addDisposableListener(input, 'keydown', event => { if (event.key === 'Enter') { event.preventDefault(); commit(); } }));
		if (variables.length) { this.select(`${key}.insert`, localize('sessions.design.interactions.insertVariable', 'Insert variable'), '', [['', localize('sessions.design.interactions.chooseVariable', 'Choose a variable…')], ...variables.map(variable => [variable.id, variable.name] as const)], id => { if (id) { const reference = formatInteractionExpression({ kind: 'variable', id }, variables); input.setRangeText(reference, input.selectionStart ?? input.value.length, input.selectionEnd ?? input.value.length, 'end'); input.focus(); } }); }
	}
	private renderSpring(action: InteractionStep, edit: (changes: Partial<InteractionStep>) => void): void {
		const transition = action.transition, spring = transition.spring ?? defaultInteractionSpring;
		const fields = [
			['mass', localize('sessions.design.interactions.mass', 'Mass'), 0.1, 100], ['stiffness', localize('sessions.design.interactions.stiffness', 'Stiffness'), 1, 10000],
			['damping', localize('sessions.design.interactions.damping', 'Damping'), 0.1, 1000], ['initialVelocity', localize('sessions.design.interactions.initialVelocity', 'Initial velocity'), -100, 100],
		] as const;
		for (const [key, label, min, max] of fields) { this.number(`${this.parent?.dataset.interactionAction}.${key}`, label, spring[key], min, max, value => { const next = { ...transition, spring: { ...spring, [key]: value } }; edit({ transition: { ...next, duration: interactionTransitionDuration(next) } }); }); }
		const duration = interactionTransitionDuration(transition);
		const values = Array.from({ length: 101 }, (_, index) => springProgress(index / 100 * duration / 1000, spring));
		const min = Math.min(0, ...values), max = Math.max(1, ...values), y = (value: number): number => 60 - (value - min) / (max - min) * 52;
		const graph = svg(this.context.ownerDocument, 'svg', { className: 'ash-interaction-spring', attributes: { viewBox: '0 0 100 68', role: 'img', 'aria-label': localize('sessions.design.interactions.springDescription', 'Spring curve: mass {0}, stiffness {1}, damping {2}, initial velocity {3}. Settling duration {4} ms.', spring.mass, spring.stiffness, spring.damping, spring.initialVelocity, duration) } });
		graph.append(svg(this.context.ownerDocument, 'path', { className: 'ash-interaction-spring-target', attributes: { d: `M 0 ${y(1)} H 100` } }), svg(this.context.ownerDocument, 'path', { attributes: { d: values.map((value, index) => `${index ? 'L' : 'M'} ${index} ${y(value)}`).join(' ') } }));
		(this.parent ?? this.fields).append(graph, h(this.context.ownerDocument, 'span', {}, localize('sessions.design.interactions.settlingDuration', 'Settling duration: {0} ms', duration)));
	}
	public showPreview(options?: InteractionPreviewOptions): void {
		if (!this.active || this.context.workingCopy.isBusy) return;
		this.context.finishEditing();
		this.connections.cancel();
		this.preview.show(options);
	}
	public setVisible(visible: boolean): void { if (!visible) { this.connections.cancel(); if (this.preview.isOpen) { this.preview.close(false); } } }
	public focus(): boolean { if (this.preview.isOpen) { this.preview.focus(); return true; } return false; }
	public get sectionHelp(): string {
		return localize('sessions.design.interactions.scrollHelp', 'Overflow scrolling supports horizontal, vertical and nested frames. Preview scrolls with the wheel or a drag; explicit On drag interactions take priority. Focus a scrolling region and use arrow keys, Page Up, Page Down, Home or End. Scroll to targets layers in the same screen with an instant or animated transition. Fixed layers stay above scrolling content; in Auto Layout, first enable Ignore auto layout. Sticky layers stop at the top and remain within their direct parent. Scroll positions are remembered when navigating; Reset scroll position clears the destination and its nested frames. Restart flow clears all scroll positions.') + '\n\n' + localize('sessions.design.interactions.help', 'Interactions define how layers respond to triggers. Choose a trigger, action, destination, transition, easing and duration. Drag a connection handle to a top-level screen, or use Destination with the keyboard. Flow starting points define named journeys. Playback follows the interactions on each hotspot. Tab focuses hotspots; Enter or Space activates them. Back follows navigation history. Change to switches the triggered instance to a variant in the same component set, preserving its overrides. Escape closes the top overlay, then returns to editing. While hovering and While pressing revert when released. Smart animate matches layer names and hierarchy; unmatched layers dissolve. Reduced motion uses instant transitions. Playback never changes the saved document. Add action creates an ordered chain; Move action up and Move action down reorder it. Set variable accepts arithmetic, comparisons, and, or, not, quoted text, and parentheses. Insert variable adds a stable variable reference; press Enter to apply an expression. Conditional runs the first matching If or Else if branch, otherwise Else. Later actions read earlier writes, and animations run in sequence. Custom spring exposes mass, stiffness, damping and initial velocity with a curve preview and automatic settling duration. Restart flow resets runtime variables and modes.');
	}
	public getAccessibleContent(): string {
		if (this.preview.isOpen) { return this.preview.getAccessibleContent(); }
		const doc = this.context.workingCopy.model.value;
		const variables = getCanvasResourceCatalog(doc.resources).variables;
		const destinations = new Map(interactionFrames(doc.shapes).map(frame => [frame.id, frame.name]));
		const triggers = triggerLabels(), actions = actionLabels(), transitions = transitionLabels();
		const describe = (action: InteractionStep) => {
			if (action.value) return formatInteractionExpression(action.value, variables);
			if (action.branches) return action.branches.map(branch => branch.condition ? formatInteractionExpression(branch.condition, variables) : localize('sessions.design.interactions.else', 'Else')).join(', ');
			return action.destination && destinations.get(action.destination) || transitions[action.transition.type];
		};
		const lines: string[] = [];
		for (const shape of flattenCanvasShapes(doc.shapes)) {
			if (shape.flowStart) lines.push(localize('sessions.design.interactions.flowDescription', 'Flow: {0}', shape.flowStart));
			for (const item of shape.interactions ?? []) {
				const steps = flattenInteractionActions(item.actions);
				lines.push(localize('sessions.design.interactions.connectionDescription', '{0}: {1}, {2}, {3}',
					shape.name || localize('sessions.design.interactions.hotspot', 'Hotspot'), triggers[item.trigger],
					steps.map(action => actions[action.action]).join(' → '), steps.map(describe).join(', ')));
			}
		}
		return lines.join('\n');
	}
	private button(key: string, label: string, run: () => void, enabled = true): void {
		const button = this.controls.add(new Button(this.parent ?? this.fields, {
			...defaultButtonStyles,
			presentation: 'secondary',
			label,
			onClick: () => { if (!this.context.workingCopy.isBusy) { run(); } },
		})); button.enabled = enabled && !this.context.workingCopy.isBusy; button.element.dataset.interactionControl = key;
	}
	private select(key: string, label: string, value: string, options: readonly (readonly [string, string])[], change: (value: string) => void): void {
		const { field } = propertyFieldGroup(this.parent ?? this.fields, label);
		const items = options.map(([id, text]) => ({ value: id, label: text }));
		const selectedValue = items.some(item => item.value === value) ? value : items[0]?.value;
		const control = this.controls.add(new SelectBox(field, {
			ariaLabel: label, presentation: 'field', compactIndicator: true, options: items, selectedValue,
			enabled: !this.context.workingCopy.isBusy,
		}, propertySelectStyles));
		control.element.querySelector<HTMLElement>('[role="combobox"]')?.setAttribute('data-interaction-control', key);
		this.controls.add(control.onDidSelect(({ value: next }) => { if (!this.context.workingCopy.isBusy) change(next); }));
	}
	private input(key: string, label: string, value: string, change: (value: string) => void): void {
		const { field } = propertyFieldGroup(this.parent ?? this.fields, label);
		const box = this.controls.add(new InputBox(field, {
			presentation: 'compact', ariaLabel: label, enabled: !this.context.workingCopy.isBusy,
		}));
		const input = box.inputElement;
		input.dataset.interactionControl = key;
		input.maxLength = 2048;
		box.value = value;
		this.controls.add(addDisposableListener(input, 'change', () => { if (!this.context.workingCopy.isBusy) change(input.value.trim()); }));
	}
	private number(key: string, label: string, value: number, min: number, max: number, change: (value: number) => void): void {
		const { field } = propertyFieldGroup(this.parent ?? this.fields, label);
		const box = this.controls.add(new InputBox(field, {
			presentation: 'compact', type: 'number', ariaLabel: label, selectOnFocus: true, enabled: !this.context.workingCopy.isBusy,
		}));
		box.step = 'any';
		const input = box.inputElement;
		input.dataset.interactionControl = key;
		input.min = String(min);
		input.max = String(max);
		box.value = `${value}`;
		this.controls.add(addDisposableListener(input, 'change', () => {
			if (this.context.workingCopy.isBusy) return;
			if (input.checkValidity() && Number.isFinite(input.valueAsNumber)) { change(input.valueAsNumber); }
			else { this.update(this.scale, this.active, true); }
		}));
	}
	private check(key: string, label: string, value: boolean, change: (value: boolean) => void): void {
		const checkbox = this.controls.add(new Checkbox(this.parent ?? this.fields, {
			...defaultCheckboxStyles, label, ariaLabel: label, contentPlacement: 'before-control',
			checked: value, enabled: !this.context.workingCopy.isBusy,
			onChange: checked => { if (!this.context.workingCopy.isBusy) change(checked); },
		}));
		checkbox.input.dataset.interactionControl = key;
	}
}
