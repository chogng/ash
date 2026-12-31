import { CanvasEditorMode } from '../../canvasEditor/common/canvasKinds.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { registerCanvasEditorContribution, type ICanvasEditor } from '../../canvasEditor/browser/canvasEditorBrowser.js';
import { localize, localize2 } from '../../../../nls.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import './designCode.css';
import { h } from '../../../../base/browser/dom.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { ArtifactPreview } from '../../artifact/browser/artifactPreview.js';
import type { CanvasDocument } from '../../canvasEditor/common/model/canvasDocument.js';
import { generateDesignCode } from './designCodeGenerator.js';

/** Shows source from the same document snapshot used by file export. */
class DesignCodeWidget extends Disposable {
	public readonly layer: HTMLElement;
	public readonly exportFormats = new Map([['html', () => this.exportCode()]]);
	private readonly source: InputBox<true>;
	private readonly preview: ArtifactPreview<string>;
	private readonly previewButton: Button;
	private readonly exportButton: Button;
	private document: CanvasDocument | undefined;
	private active = false;

	constructor(private readonly context: ICanvasEditor) {
		super();
		const { ownerDocument } = context;
		const ariaLabel = localize('sessions.design.generatedCode', 'Generated code');
		this.layer = h(ownerDocument, 'section', { className: 'ash-design-code-widget', attributes: { 'aria-label': ariaLabel } });
		const header = h(ownerDocument, 'div', { className: 'ash-design-code-header' });
		header.append(h(ownerDocument, 'span', {}, localize('sessions.design.codeHint', 'Runnable HTML/CSS/SVG with object IDs, keyframes and editable design JSON for agents.')));
		const actions = h(ownerDocument, 'div', { className: 'ash-design-code-actions' });
		header.append(actions);
		this.previewButton = this._register(new Button(actions, {
			...defaultButtonStyles, presentation: 'secondary', checked: false,
			label: localize('sessions.design.previewHtml', 'Preview HTML'),
			onClick: () => {
				this.previewButton.checked = !this.previewButton.checked;
				this.refreshPreview();
			},
		}));
		this.previewButton.hidden = context.workingCopy.kind !== 'design';
		this.exportButton = this._register(new Button(actions, {
			...defaultButtonStyles,
			presentation: 'secondary',
			label: localize('sessions.design.exportCode', 'Export code'),
			onClick: () => this.exportCode(),
		}));
		const content = h(ownerDocument, 'div', { className: 'ash-design-code-content' });
		this.layer.append(header, content);
		this.source = this._register(new InputBox(content, {
			flexibleHeight: true, multiline: { sizing: 'fixed' }, presentation: 'field', readOnly: true, ariaLabel,
		}));
		this.source.element.classList.add('ash-design-code-source');
		this.source.inputElement.wrap = 'off';
		const frame = h(ownerDocument, 'iframe', {
			className: 'ash-design-html-preview',
			attributes: { title: localize('sessions.design.runningPreview', 'Running preview'), sandbox: 'allow-scripts' },
		});
		this.preview = this._register(new ArtifactPreview<string>(frame, {
			render: html => { frame.srcdoc = html; },
			clear: () => { frame.srcdoc = ''; },
		}));
		content.append(this.preview.domNode);
	}

	public setActive(active: boolean): void {
		this.active = active;
		this.layer.classList.toggle('visible', active);
		this.updateSelection();
	}

	public updateSelection(): void {
		const { model, isBusy } = this.context.workingCopy;
		const document = model.value;
		this.exportButton.enabled = !isBusy && document.shapes.length > 0;
		if (this.active && this.document !== document) {
			this.source.value = generateDesignCode(document, this.context.workingCopy.getEmbeddedImageSources(document));
			this.document = document;
		}
		this.refreshPreview();
	}

	private refreshPreview(): void {
		if (this.active && this.previewButton.checked) this.preview.open(this.source.value);
		else this.preview.close();
	}

	public getAccessibleContent(): string | undefined { return this.active ? this.source.value : undefined; }

	public exportCode(): Promise<void> {
		const { workingCopy } = this.context;
		return this.context.runFileOperation(() => workingCopy.exportDocument({
			title: localize('sessions.design.exportCode', 'Export code'),
			filename: 'design.html',
			extension: 'html',
			content: generateDesignCode(workingCopy.model.value, workingCopy.getEmbeddedImageSources()),
		}));
	}
}

registerCanvasEditorContribution(DesignCodeWidget, {
	mode: {
		id: CanvasEditorMode.Code, interaction: 'none',
		title: localize2('sessions.design.codeMode', 'Code'), icon: Lxicon.code,
		help: () => localize('sessions.design.codeToolsHelp', 'Code shows generated HTML/CSS/SVG, CSS keyframes and editable JSON with object IDs. Export code saves a runnable HTML file; it does not mark the design as saved.'),
	},
});
