import { logicalKey, physicalKey } from '../../../../base/common/keybindings.js';
import { ContextKeyExpr, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import type { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { canvasCanModify, canvasHasContent, canvasObjectSelection, canvasObjectWorkspace } from '../../canvasEditor/browser/widget/canvasObjectContext.js';
import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { DropdownWithPrimaryActionViewItem } from '../../../../platform/actions/browser/dropdownWithPrimaryActionViewItem.js';
import { MenusRegistry } from '../../../../platform/actions/common/actions.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { ArtifactKindContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import './designWorkspace.css';
import { localize, localize2 } from '../../../../nls.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { registerCanvasAction, registerCanvasLayoutAction } from '../../canvasEditor/browser/controller/canvasActions.js';
import { registerCanvasObjectAction } from '../../canvasEditor/browser/controller/canvasObjectActions.js';
import { DesignStartPicker } from './designStartPicker.js';
import type { CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import { NativeBoard } from '../../canvasEditor/common/model/canvasNativeBoard.js';
import { flattenCanvasShapes } from '../../canvasEditor/common/model/canvasShapes.js';
import { ActiveArtifactWorkspace, ArtifactWorkspaceCanEdit, CanvasWorkspace, registerCanvasWorkspaceAction } from '../../canvasEditor/browser/canvasWorkspace.js';
import { CanvasWorkspaceId, CanvasEditorMode } from '../../canvasEditor/common/canvasKinds.js';
import { artifactMenuPresentation, ArtifactMenuSection } from '../../artifact/browser/artifactContextMenu.js';
import { canvasBoardShortcut } from '../../canvasEditor/browser/canvasEditorActions.js';
import { canvasLinkFrames, isCanvasLinkFrame } from '../../canvasEditor/common/model/canvasInteractions.js';
import { isInteractive, playbackStart } from './artboardPlayButton.js';
import { InteractionEditor } from './interactionEditor.js';

const playId = 'sessions.artifacts.design.play';
const canPlay = new RawContextKey<boolean>('sessions.design.canPlay', false);

const canCreateComponent = new RawContextKey<boolean>('sessions.design.canCreateComponent', false);
const canDetachInstance = new RawContextKey<boolean>('sessions.design.canDetachInstance', false);
const canCreateSizeVariants = new RawContextKey<boolean>('sessions.design.canCreateSizeVariants', false);
const canAddLayout = new RawContextKey<boolean>('sessions.design.canAddLayout', false);

const variantPresets = [
	{ id: 'square', label: localize2('sessions.design.preset.square', 'Square'), width: 1080, height: 1080 },
	{ id: 'portrait', label: localize2('sessions.design.preset.portrait', 'Portrait'), width: 1080, height: 1920 },
	{ id: 'landscape', label: localize2('sessions.design.preset.landscape', 'Landscape'), width: 1200, height: 628 },
];

const framePresets = [
	{ id: 'desktop', label: localize2('sessions.design.preset.desktop', 'Desktop'), width: 1440, height: 1024 },
	{ id: 'phone', label: localize2('sessions.design.preset.phone', 'Phone'), width: 390, height: 844 },
	{ id: 'letter', label: localize2('sessions.design.preset.letter', 'Letter'), width: 816, height: 1056 },
	...variantPresets,
];

export class DesignWorkspace extends CanvasWorkspace {
	public static registerToolbarActions(): void {
		const design = canvasObjectWorkspace.isEqualTo(CanvasWorkspaceId.Design);
		MenusRegistry.appendMenuItem(Menus.CanvasContext, {
			command: { id: 'sessions.design.addFrame', title: localize('sessions.design.addFrame', 'Add frame (F)') },
			group: 'navigation', order: 0, when: design,
		});
		MenusRegistry.appendMenuItem(Menus.CanvasContext, {
			submenu: Menus.DesignFramePresets, title: localize2('sessions.design.framePresets', 'Frame presets'),
			group: 'navigation', order: 1, when: ContextKeyExpr.and(design, canvasHasContent.isEqualTo(true)),
		});
		for (const [order, preset] of framePresets.entries()) {
			registerCanvasAction({
				id: 'sessions.design.addFrame.' + preset.id, title: preset.label, precondition: design,
				menu: { id: Menus.DesignFramePresets, group: 'navigation', order },
			}, editor => CanvasWorkspace.resolveActionTarget(DesignWorkspace, editor, ArtifactWorkspaceCanEdit.isEqualTo(true))?.addFrame(preset.width, preset.height));
		}
		const editableDesign = ContextKeyExpr.and(design, canvasCanModify.isEqualTo(true));
		for (const [order, [id, title, capability, shortcut]] of ([
			['createComponent', localize2('sessions.design.createComponent', 'Create component'), canCreateComponent, physicalKey('KeyK', { primaryKey: true, altKey: true })],
			['addAutoLayout', localize2('sessions.design.addAutoLayout', 'Add auto layout'), canAddLayout, logicalKey('a', { shiftKey: true })],
			['detachInstance', localize2('sessions.design.detachInstance', 'Detach instance'), canDetachInstance, physicalKey('KeyB', { primaryKey: true, altKey: true })],
		] as const).entries()) {
			const enabled = ContextKeyExpr.and(editableDesign, capability.isEqualTo(true));
			registerCanvasLayoutAction({
				id: 'sessions.design.' + id, title, precondition: editableDesign,
				menu: [
					{ id: Menus.CanvasObjectToolbar, group: '2_design', order, when: ContextKeyExpr.and(enabled, canvasObjectSelection.isEqualTo(true)) },
					{ id: Menus.CanvasObjectContext, group: 'navigation', order: 5 + order, when: enabled },
				],
			}, shortcut, editor => editor[id]());
		}
		registerCanvasObjectAction({
			id: 'sessions.design.createSizeVariants', title: localize2('sessions.design.createSizeVariants', 'Create size variants'),
			icon: Lxicon.layoutGrid, group: 'navigation_1', order: 4,
			contextMenu: { group: 'navigation', order: 8 },
			when: ContextKeyExpr.and(design, canCreateSizeVariants.isEqualTo(true)),
		}, (editor) => {
			const [first] = editor.commands.createSizeVariants(editor.selection.ids, variantPresets);
			if (first) editor.revealShape(first);
		});
		registerCanvasWorkspaceAction(DesignWorkspace, {
			id: playId, title: localize2('sessions.design.play', 'Play'), icon: Lxicon.play,
			precondition: canPlay.isEqualTo(true),
			keybinding: canvasBoardShortcut(physicalKey('Enter', { primaryKey: true })),
			menu: {
				id: Menus.ArtifactEditorToolbar, group: 'navigation', order: 2,
				when: ContextKeyExpr.and(ActiveArtifactWorkspace.isEqualTo(CanvasWorkspaceId.Design), ArtifactKindContext.isEqualTo('design')),
			},
		}, workspace => workspace.play());
	}

	protected override bindToolbarContext(scope: IContextKeyService): () => void {
		const playable = canPlay.bindTo(scope);
		const menus = this.instantiation.get(IContextMenuService);
		const dropdown = (enabled: boolean) => new SubmenuAction(playId + '.artboards',
			localize('sessions.design.chooseArtboard', 'Choose artboard to play'), [], Lxicon.play, async () => this.playActions(), enabled);
		this.editorToolbarOptions = {
			contextKeyService: scope,
			responsiveBehavior: { enabled: true, getOverflowAction: action => action.id === playId ? dropdown(action.enabled) : action },
			actionViewItemProvider: (action, options) => {
				if (action.id !== playId) return;
				return new DropdownWithPrimaryActionViewItem(action, dropdown(action.enabled), () => this.playActions(), {
					showContextMenu: delegate => menus.showContextMenu({ ...delegate, gap: 4, ...artifactMenuPresentation({}, delegate) }),
				}, { ...options, openMenuOnVerticalArrows: true });
			},
		};
		const variants = canCreateSizeVariants.bindTo(scope);
		const component = canCreateComponent.bindTo(scope);
		const layout = canAddLayout.bindTo(scope);
		const detach = canDetachInstance.bindTo(scope);
		const commands = this.editor.commands;
		let previous: readonly CanvasShape[] | undefined;
		return () => {
			playable.set(this.artifactKind === CanvasWorkspaceId.Design && !this.document.isBusy
				&& this.editor.currentMode === CanvasEditorMode.Design && this.document.model.value.shapes.some(isCanvasLinkFrame));
			const current = this.editor.objectContext.current;
			if (previous === current) return;
			previous = current;
			const ids = this.editor.selection.ids;
			variants.set(!!current && !!commands.sizeVariantFrame(ids));
			component.set(!!current && commands.components.canCreate(ids));
			layout.set(!!current && commands.canAddAutoLayout(ids));
			detach.set(current?.length === 1 && current[0].kind === 'frame' && !!current[0].instance);
		};
	}

	protected override createModeContent(): void {
		if (this.artifactKind === CanvasWorkspaceId.Design) {
			this._register(new DesignStartPicker(this.editor, this.instantiation, framePresets, preset => {
				if (!this.canRun(ArtifactWorkspaceCanEdit.isEqualTo(true))) return;
				if ('frame' in preset) {
					if (preset.install) this.editor.commands.resources.installDesignSystems([preset.install], preset.frame);
					else this.editor.commands.insertShape(preset.frame);
					this.editor.revealShape(preset.frame.id);
				} else {
					this.addFrame(preset.width, preset.height);
				}
				this.editor.focus();
			}));
		}
	}

	protected override revealInitialShape(id: string): void {
		if (this.artifactKind === CanvasWorkspaceId.Design) {
			const start = canvasLinkFrames(this.document.model.value.shapes).find(frame => frame.flowStart);
			if (start) return super.revealInitialShape(start.id);
		}
		super.revealInitialShape(id);
		if (NativeBoard.get(this.document.model.value.shapes)) return;
		const animatedShape = flattenCanvasShapes(this.document.model.value.shapes).find(shape => shape.motion);
		if (animatedShape) { this.editor.selectShape(animatedShape.id); }
	}

	private play(frameId?: string): void {
		if (!this.canRun(canPlay.isEqualTo(true)) || this.editor.isGesturing) return;
		this.editor.getContribution(InteractionEditor)?.showPreview(frameId ? { frameId } : undefined);
	}

	private playActions(): IAction[] {
		const frames = canvasLinkFrames(this.document.model.value.shapes);
		const start = playbackStart(this.editor, frames);
		const shortcut = this.instantiation.getOptional(IKeybindingService)?.lookupKeybinding(playId);
		const prototypes: IAction[] = [], others: IAction[] = [];
		const names = new Map<string, number>();
		for (const [index, frame] of frames.entries()) {
			const preset = framePresets.find(size => size.width === frame.width && size.height === frame.height);
			const name = frame.name || frame.flowStart || preset?.label.value || localize('sessions.artifacts.links.artboard', 'Artboard {0}', index + 1);
			const count = (names.get(name) ?? 0) + 1;
			names.set(name, count);
			const group = isInteractive(frame) ? prototypes : others;
			group.push({
				id: playId + '.' + frame.id, label: count === 1 ? name : name + ' ' + count, enabled: true, tooltip: '',
				keybinding: frame === start ? shortcut : undefined, run: () => this.play(frame.id),
			});
		}
		const section = (id: string, label: string, items: IAction[]): IAction[] => items.length
			? [new ArtifactMenuSection(playId + '.section.' + id, label), ...items] : [];
		return Separator.join(
			section('prototypes', localize('sessions.design.prototypes', 'Prototypes'), prototypes),
			section('static', localize('sessions.design.staticArtboards', 'Static artboards'), others),
		);
	}
}
