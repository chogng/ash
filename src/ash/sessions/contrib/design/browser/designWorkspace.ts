import { logicalKey, physicalKey } from '../../../../base/common/keybindings.js';
import { ContextKeyExpr, RawContextKey, type IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { canvasCanModify, canvasHasContent, canvasObjectSelection, canvasObjectWorkspace } from '../../canvasEditor/browser/widget/canvasObjectContext.js';
import { MenusRegistry } from '../../../../platform/actions/common/actions.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import './designWorkspace.css';
import { h } from '../../../../base/browser/dom.js';
import { localize, localize2 } from '../../../../nls.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { registerCanvasAction, registerCanvasLayoutAction } from '../../canvasEditor/browser/controller/canvasActions.js';
import { registerCanvasObjectAction } from '../../canvasEditor/browser/controller/canvasObjectActions.js';
import { DesignStartPicker } from './designStartPicker.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import type { CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import { NativeBoard } from '../../canvasEditor/common/model/canvasNativeBoard.js';
import { flattenCanvasShapes } from '../../canvasEditor/common/model/canvasShapes.js';
import { ActiveArtifactWorkspace, ArtifactWorkspaceCanEdit, CanvasWorkspace, registerCanvasWorkspaceAction } from '../../canvasEditor/browser/canvasWorkspace.js';
import { CanvasWorkspaceId, CanvasEditorMode } from '../../canvasEditor/common/canvasKinds.js';
import { generateDesignCode } from './designCodeGenerator.js';
import { askCanvas } from '../../canvasEditor/browser/controller/canvasAskActions.js';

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

/** Visual editing, generated source and HTML preview share the same Design document. */
export class DesignWorkspace extends CanvasWorkspace {
	private previewDomNode!: HTMLIFrameElement;
	private visible = false;
	private previewVisible = false;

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
		const when = ActiveArtifactWorkspace.isEqualTo(CanvasWorkspaceId.Design);
		const menu = { id: Menus.ArtifactFloatingToolbar, group: 'navigation', when };
		const editable = ArtifactWorkspaceCanEdit.isEqualTo(true);
		registerCanvasWorkspaceAction(DesignWorkspace, {
			id: 'sessions.artifacts.design.agent', title: localize2('sessions.design.buildWithAgent', 'Build with Agent'),
			precondition: editable, menu: { ...menu, order: 0 },
		}, (workspace, accessor) => workspace.buildWithAgent(accessor));
		registerCanvasWorkspaceAction(DesignWorkspace, {
			id: 'sessions.artifacts.design.previewHtml', title: localize2('sessions.design.previewHtml', 'Preview HTML'),
			precondition: editable, menu: { ...menu, order: 1 },
		}, workspace => workspace.togglePreview());
	}

	protected override bindToolbarContext(scope: IContextKeyService): () => void {
		const variants = canCreateSizeVariants.bindTo(scope);
		const component = canCreateComponent.bindTo(scope);
		const layout = canAddLayout.bindTo(scope);
		const detach = canDetachInstance.bindTo(scope);
		const commands = this.editor.commands;
		let previous: readonly CanvasShape[] | undefined;
		return () => {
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
		this.domNode.classList.add('ash-design-workspace');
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
		this.previewDomNode = h(this.ownerDocument, 'iframe', {
			className: 'ash-design-html-preview',
			attributes: { title: localize('sessions.design.runningPreview', 'Running preview'), sandbox: 'allow-scripts' },
		});
		this.previewDomNode.hidden = true;
		this.contentDomNode.append(this.previewDomNode);
		this._register(this.document.model.onDidChange(() => this.refreshPreview()));
	}

	protected override revealInitialShape(id: string): void {
		super.revealInitialShape(id);
		if (NativeBoard.get(this.document.model.value.shapes)) return;
		const animatedShape = flattenCanvasShapes(this.document.model.value.shapes).find(shape => shape.motion);
		if (animatedShape) { this.editor.selectShape(animatedShape.id); }
	}

	private togglePreview(): void {
		this.previewVisible = !this.previewVisible;
		this.previewDomNode.hidden = !this.previewVisible;
		this.editor.setMode(this.previewVisible ? CanvasEditorMode.Code : CanvasEditorMode.Design);
		this.refreshPreview();
	}

	private refreshPreview(): void {
		// Hidden previews release scripts; the document remains with its existing owner.
		this.previewDomNode.srcdoc = this.visible && this.previewVisible
			? generateDesignCode(this.document.model.value, this.document.getEmbeddedImageSources()) : '';
	}

	private buildWithAgent(accessor: ServicesAccessor): Promise<unknown> | undefined {
		if (this.document.artifactKind === 'design') {
			return askCanvas(this.editor, accessor, {}, localize('sessions.design.agentEdit', 'Update this design using its enabled design systems. Keep the layers editable.'));
		}
		// The HTML handoff needs the resolved artwork, not library paths, source notes or disabled definitions.
		const { resources: _resources, ...artwork } = this.document.model.value;
		return accessor.get(ICommandService).executeCommand('sessions.design.buildWithAgent', {
			content: generateDesignCode(artwork, this.document.getEmbeddedImageSources()),
		});
	}

	public override setVisible(visible: boolean): void {
		this.visible = visible;
		super.setVisible(visible);
		this.refreshPreview();
	}
}
