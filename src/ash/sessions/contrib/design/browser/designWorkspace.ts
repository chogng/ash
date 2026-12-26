import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import './designWorkspace.css';
import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2, onDidChangeLanguage } from '../../../../nls.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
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
		const title = h(doc, 'h2');
		const hint = h(doc, 'p');
		const choices = h(doc, 'div', { className: 'ash-design-frame-choices', attributes: { role: 'group' } });
		const picker = h(doc, 'div', { className: 'ash-design-start' },
			h(doc, 'div', { className: 'ash-design-start-content' }, title, hint, choices));
		const cards = framePresets.map(({ id, label, width, height }) => {
			const size = `${width} × ${height} px`;
			const button = this._register(new Button(choices, {
				...defaultButtonStyles, presentation: 'secondary', label: label.value, title: size,
				onClick: () => {
					if (picker.hidden) { return; }
					this.addFrame(width, height);
					this.editor.focus();
				},
			}));
			button.element.setAttribute('aria-description', size);
			const heading = h(doc, 'span', { className: 'ash-design-frame-heading' });
			const paper = h(doc, 'span', { className: 'ash-design-frame-paper' }, heading);
			paper.style.aspectRatio = `${width} / ${height}`;
			const preview = h(doc, 'span', {
				className: `ash-design-frame-preview ${id}`, attributes: { 'aria-hidden': 'true' },
			}, paper);
			appendIcon(Lxicon.add, preview);
			button.element.prepend(preview);
			return { button, label, heading };
		});
		const updateLabels = () => {
			title.textContent = localize('sessions.design.emptyTitle', 'Nothing here yet');
			hint.textContent = localize('sessions.design.chooseFrame', 'Choose a size for the first frame.');
			choices.setAttribute('aria-label', hint.textContent);
			for (const { button, label, heading } of cards) {
				button.label = label.value;
				heading.textContent = localize('sessions.design.preset.heading', 'Heading');
			}
		};
		this._register(onDidChangeLanguage(updateLabels));
		updateLabels();
		this.editor.addOverlay(picker);
		const updateVisibility = () => {
			const hidden = this.document.isBusy || this.editor.currentMode !== CanvasEditorMode.Design || this.editor.currentTool !== CanvasTool.Select
				|| this.document.model.value.shapes.length > 0 || this.editor.properties.background !== undefined;
			if (picker.hidden !== hidden) { picker.hidden = hidden; }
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
