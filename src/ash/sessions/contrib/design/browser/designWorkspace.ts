import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import './designWorkspace.css';
import { h } from '../../../../base/browser/dom.js';
import { localize, localize2 } from '../../../../nls.js';
import { CanvasStartPicker } from '../../canvasEditor/browser/canvasStartPicker.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { flattenCanvasShapes } from '../../canvasEditor/common/model/canvasDocument.js';
import { ActiveArtifactWorkspace, ArtifactWorkspaceCanEdit, CanvasWorkspace } from '../../canvasEditor/browser/canvasWorkspace.js';
import { ArtifactWorkspaceId } from '../../artifact/common/artifactWorkspace.js';
import { CanvasEditorMode, CanvasTool } from '../../canvasEditor/common/config/canvasEditorConfiguration.js';
import { generateDesignCode } from './code/designCodeGenerator.js';

const framePresets = [
	{ id: 'desktop', label: localize2('sessions.design.preset.desktop', 'Desktop'), width: 1440, height: 1024 },
	{ id: 'phone', label: localize2('sessions.design.preset.phone', 'Phone'), width: 390, height: 844 },
	{ id: 'square', label: localize2('sessions.design.preset.square', 'Square'), width: 1080, height: 1080 },
	{ id: 'letter', label: localize2('sessions.design.preset.letter', 'Letter'), width: 816, height: 1056 },
];

/** Visual editing, generated source and HTML preview share the same Design document. */
export class DesignWorkspace extends CanvasWorkspace {
	private previewDomNode!: HTMLIFrameElement;
	private visible = false;
	private previewVisible = false;

	public static registerToolbarActions(): void {
		const when = ActiveArtifactWorkspace.isEqualTo(ArtifactWorkspaceId.Design);
		const menu = { id: Menus.ArtifactFloatingToolbar, group: 'navigation', when };
		const editable = ArtifactWorkspaceCanEdit.isEqualTo(true);
		registerAction2(class extends Action2 {
			constructor() {
				super({
					id: 'sessions.artifacts.design.agent', title: localize2('sessions.design.buildWithAgent', 'Build with Agent'),
					precondition: editable, menu: { ...menu, order: 0 },
				});
			}
			override run(accessor: ServicesAccessor, workspace: unknown) {
				if (workspace instanceof DesignWorkspace && workspace.canRun(this.desc.precondition)) return workspace.buildWithAgent(accessor.get(ICommandService));
			}
		});
		registerAction2(class extends Action2 {
			constructor() {
				super({
					id: 'sessions.artifacts.design.previewHtml', title: localize2('sessions.design.previewHtml', 'Preview HTML'),
					precondition: editable, menu: { ...menu, order: 1 },
				});
			}
			override run(_accessor: ServicesAccessor, workspace: unknown) {
				if (workspace instanceof DesignWorkspace && workspace.canRun(this.desc.precondition)) return workspace.togglePreview();
			}
		});
	}

	protected override createModeContent(): void {
		this.domNode.classList.add('ash-design-workspace');
		if (this.artifactKind === ArtifactWorkspaceId.Design) { this.createFramePicker(); }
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
		const animatedShape = flattenCanvasShapes(this.document.model.value.shapes).find(shape => shape.motion);
		if (animatedShape) { this.editor.selectShape(animatedShape.id); }
	}

	private createFramePicker(): void {
		const doc = this.ownerDocument;
		const picker = this._register(new CanvasStartPicker(doc, localize2('sessions.design.chooseFrame', 'Choose a size for the first frame.'),
			framePresets.map(preset => ({ ...preset, description: `${preset.width} × ${preset.height} px` })),
			({ id, width, height }) => {
				const paper = h(doc, 'span', { className: `ash-design-frame-paper ${id}` },
					h(doc, 'span', { className: 'ash-design-frame-heading' }, localize('sessions.design.preset.heading', 'Heading')));
				paper.style.aspectRatio = `${width} / ${height}`;
				return paper;
			},
			({ width, height }) => {
				this.addFrame(width, height);
				this.editor.focus();
			}));
		picker.element.classList.add('ash-design-start');
		picker.choices.classList.add('ash-design-frame-choices');
		this.editor.addOverlay(picker.element);
		const updateVisibility = () => {
			const hidden = this.document.isBusy || this.editor.currentMode !== CanvasEditorMode.Design || this.editor.currentTool !== CanvasTool.Select
				|| this.document.model.value.shapes.length > 0 || !!this.document.model.value.commentPins?.length || this.editor.properties.background !== undefined;
			if (picker.element.hidden !== hidden) { picker.element.hidden = hidden; }
		};
		this._register(this.editor.onDidChangeView(updateVisibility));
		updateVisibility();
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

	private buildWithAgent(commands: ICommandService): Promise<unknown> {
		return commands.executeCommand('sessions.design.buildWithAgent', {
			content: generateDesignCode(this.document.model.value, this.document.getEmbeddedImageSources()),
		});
	}

	public override setVisible(visible: boolean): void {
		this.visible = visible;
		super.setVisible(visible);
		this.refreshPreview();
	}
}
