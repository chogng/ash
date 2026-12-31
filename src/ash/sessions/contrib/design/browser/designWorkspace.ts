import './designWorkspace.css';
import { Separator, type IAction } from '../../../../base/common/actions.js';
import { localize, localize2 } from '../../../../nls.js';
import type { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { ArtifactMenuSection } from '../../artifact/browser/artifactActionViewItems.js';
import { ArtifactWorkspaceCanEdit, CanvasWorkspace } from '../../canvasEditor/browser/canvasWorkspace.js';
import { CanvasWorkspaceId, CanvasEditorMode } from '../../canvasEditor/common/canvasKinds.js';
import type { CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import { canvasLinkFrames, isCanvasLinkFrame } from '../../canvasEditor/common/model/canvasInteractions.js';
import { NativeBoard } from '../../canvasEditor/common/model/canvasNativeBoard.js';
import { flattenCanvasShapes } from '../../canvasEditor/common/model/canvasShapes.js';
import { isInteractive, playbackStart } from './artboardPlayButton.js';
import { DesignStartPicker, type DesignPreset } from './designStartPicker.js';
import { InteractionEditor } from './interactionEditor.js';

export const designPlayId = 'sessions.artifacts.design.play';
export const DesignContext = {
	canPlay: new RawContextKey<boolean>('sessions.design.canPlay', false),
	canCreateComponent: new RawContextKey<boolean>('sessions.design.canCreateComponent', false),
	canDetachInstance: new RawContextKey<boolean>('sessions.design.canDetachInstance', false),
	canCreateSizeVariants: new RawContextKey<boolean>('sessions.design.canCreateSizeVariants', false),
	canAddLayout: new RawContextKey<boolean>('sessions.design.canAddLayout', false),
};

export const variantPresets = [
	{ id: 'square', label: localize2('sessions.design.preset.square', 'Square'), width: 1080, height: 1080 },
	{ id: 'portrait', label: localize2('sessions.design.preset.portrait', 'Portrait'), width: 1080, height: 1920 },
	{ id: 'landscape', label: localize2('sessions.design.preset.landscape', 'Landscape'), width: 1200, height: 628 },
];

export const framePresets = [
	{ id: 'desktop', label: localize2('sessions.design.preset.desktop', 'Desktop'), width: 1440, height: 1024 },
	{ id: 'phone', label: localize2('sessions.design.preset.phone', 'Phone'), width: 390, height: 844 },
	{ id: 'letter', label: localize2('sessions.design.preset.letter', 'Letter'), width: 816, height: 1056 },
	...variantPresets,
];

export class DesignWorkspace extends CanvasWorkspace {
	protected override bindToolbarContext(scope: IContextKeyService): () => void {
		const playable = DesignContext.canPlay.bindTo(scope);
		this.editorToolbarOptions = {
			contextKeyService: scope,
			responsiveBehavior: { enabled: true },
			presentationMenu: {
				commandId: designPlayId, id: designPlayId + '.artboards',
				label: localize('sessions.design.chooseArtboard', 'Choose artboard to play'),
				getActions: () => this.playActions(),
			},
		};
		const variants = DesignContext.canCreateSizeVariants.bindTo(scope);
		const component = DesignContext.canCreateComponent.bindTo(scope);
		const layout = DesignContext.canAddLayout.bindTo(scope);
		const detach = DesignContext.canDetachInstance.bindTo(scope);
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
				this.insertPreset(preset);
				this.editor.focus();
			}));
		}
	}

	public insertPreset(preset: DesignPreset): void {
		if ('frame' in preset) {
			if (preset.install) this.editor.commands.resources.installDesignSystems([preset.install], preset.frame);
			else this.editor.commands.insertShape(preset.frame);
			this.editor.revealShape(preset.frame.id);
		} else {
			this.addFrame(preset.width, preset.height);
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

	public play(frameId?: string): void {
		if (!this.canRun(DesignContext.canPlay.isEqualTo(true)) || this.editor.isGesturing) return;
		this.editor.getContribution(InteractionEditor)?.showPreview(frameId ? { frameId } : undefined);
	}

	private playActions(): IAction[] {
		const frames = canvasLinkFrames(this.document.model.value.shapes);
		const start = playbackStart(this.editor, frames);
		const shortcut = this.instantiation.getOptional(IKeybindingService)?.lookupKeybinding(designPlayId);
		const prototypes: IAction[] = [], others: IAction[] = [];
		const names = new Map<string, number>();
		for (const [index, frame] of frames.entries()) {
			const preset = framePresets.find(size => size.width === frame.width && size.height === frame.height);
			const name = frame.name || frame.flowStart || preset?.label.value || localize('sessions.artifacts.links.artboard', 'Artboard {0}', index + 1);
			const count = (names.get(name) ?? 0) + 1;
			names.set(name, count);
			const group = isInteractive(frame) ? prototypes : others;
			group.push({
				id: designPlayId + '.' + frame.id, label: count === 1 ? name : name + ' ' + count, enabled: true, tooltip: '',
				keybinding: frame === start ? shortcut : undefined, run: () => this.play(frame.id),
			});
		}
		const section = (id: string, label: string, items: IAction[]): IAction[] => items.length
			? [new ArtifactMenuSection(designPlayId + '.section.' + id, label), ...items] : [];
		return Separator.join(
			section('prototypes', localize('sessions.design.prototypes', 'Prototypes'), prototypes),
			section('static', localize('sessions.design.staticArtboards', 'Static artboards'), others),
		);
	}
}
