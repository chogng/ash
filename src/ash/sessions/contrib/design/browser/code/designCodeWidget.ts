import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import './designCodeWidget.css';
import { h } from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import type { CanvasEditorContributionContext } from '../../../canvasEditor/browser/canvasEditorBrowser.js';
import type { CanvasDocument } from '../../../canvasEditor/common/model/canvasDocument.js';
import { generateDesignCode } from './designCodeGenerator.js';

/** Shows source from the same document snapshot used by file export. */
export class DesignCodeWidget extends Disposable {
	public static readonly ID = 'canvas.code';
	public readonly domNode: HTMLElement;
	public get layer(): HTMLElement { return this.domNode; }
	public readonly exportFormats = new Map([['html', () => this.exportCode()]]);
	private readonly source: HTMLTextAreaElement;
	private readonly exportButton: Button;
	private document: CanvasDocument | undefined;
	private active = false;

	constructor(private readonly context: CanvasEditorContributionContext) {
		super();
		const { ownerDocument } = context;
		this.domNode = h(ownerDocument, 'section', { className: 'ash-design-code-widget', attributes: { 'aria-label': localize('sessions.design.generatedCode', 'Generated code') } });
		const header = h(ownerDocument, 'div', { className: 'ash-design-code-header' });
		header.append(h(ownerDocument, 'span', {}, localize('sessions.design.codeHint', 'Runnable HTML/CSS/SVG with object IDs, keyframes and editable design JSON for agents.')));
		this.exportButton = this._register(new Button(header, {
			...defaultButtonStyles,
			presentation: 'secondary',
			label: localize('sessions.design.exportCode', 'Export code'),
			onClick: () => this.exportCode(),
		}));
		this.source = h(ownerDocument, 'textarea', { properties: { readOnly: true, spellcheck: false }, attributes: { 'aria-label': localize('sessions.design.generatedCode', 'Generated code') } });
		this.domNode.append(header, this.source);
	}

	public setActive(active: boolean): void {
		this.active = active;
		this.domNode.classList.toggle('visible', active);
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
