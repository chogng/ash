import { defaultButtonStyles } from 'ash:editor/platform/theme/browser/defaultStyles.js';
import { localize, onDidChangeLanguage } from 'ash:editor/nls.js';
import type { IContextMenuProvider } from 'ash:editor/base/browser/contextmenu.js';
import { ToolBar } from 'ash:editor/base/browser/ui/toolbar/toolbar.js';
import type { IAction } from 'ash:editor/base/common/actions.js';
import { Lxicon } from 'ash:editor/base/common/lxicons.js';
import { Disposable, toDisposable } from 'ash:editor/base/common/lifecycle.js';
import type { DocumentTextStyleFontFamily } from '../../../common/model/documentSchema.js';
import { addDisposableListener, h } from 'ash:editor/base/browser/dom.js';
import type { DocumentEditorContributionContext, DocumentFormattingContribution, DocumentFormattingState } from '../../documentContributions.js';

type FormattingContributionOptions = Pick<DocumentEditorContributionContext, 'documentActions' | 'onToggleMark' | 'onSetTextStyle' | 'onClearTextStyle' | 'onRunDocumentAction'>;

/** The host owns formatting state and document commands; this contribution owns its controls and listeners. */
export class FormattingContribution extends Disposable implements DocumentFormattingContribution {
	readonly element: HTMLDivElement;
	private readonly inlineActions: ToolBar;
	private readonly documentActions: ToolBar;
	private readonly typographyControls: HTMLDivElement;
	private readonly codeContext: HTMLDivElement;
	private readonly fontFamily: HTMLSelectElement;
	private readonly fontSize: HTMLSelectElement;
	private state: DocumentFormattingState;

	constructor(container: HTMLElement, private readonly options: FormattingContributionOptions) {
		super();
		const ownerDocument = container.ownerDocument;
		const element = h(ownerDocument, 'div');
		element.className = 'stanza-structured-format-toolbar';
		element.hidden = true;
		element.setAttribute('role', 'group');
		this.element = element;
		container.append(element);
		this._register(toDisposable(() => element.remove()));

		const inlineActions = this._register(new ToolBar(element, {
			buttonStyles: defaultButtonStyles,
			contextMenuProvider: emptyFormattingContextMenuProvider,
			highlightToggledItems: true,
		}));
		inlineActions.element.classList.add('stanza-structured-format-inline-actions');
		this._register(addDisposableListener(inlineActions.element, 'mousedown', event => event.preventDefault()));
		this.inlineActions = inlineActions;

		const typographyControls = h(ownerDocument, 'div');
		typographyControls.className = 'stanza-structured-format-typography-controls';
		typographyControls.setAttribute('role', 'group');
		this.typographyControls = typographyControls;
		const fontFamily = createSelectControl(ownerDocument, () => localize('document.format.font', 'Font'), () => localize('document.format.family', 'Font family'), [
			{ value: '', get label() { return localize('document.format.default', 'Default'); } },
			{ value: 'sans', get label() { return localize('document.style.fontSans', 'Sans serif'); } },
			{ value: 'serif', get label() { return localize('document.style.fontSerif', 'Serif'); } },
			{ value: 'monospace', get label() { return localize('document.style.fontMono', 'Monospace'); } },
		]);
		fontFamily.element.classList.add('stanza-structured-format-font-family');
		this._register(addDisposableListener(fontFamily.select, 'change', () => {
			const value = fontFamily.select.value;
			if (value === '') {
				options.onClearTextStyle();
				return;
			}
			options.onSetTextStyle({ fontFamily: value as DocumentTextStyleFontFamily });
		}));
		this.fontFamily = fontFamily.select;
		const fontSize = createSelectControl(ownerDocument, () => localize('document.format.size', 'Size'), () => localize('document.format.fontSize', 'Font size'), [
			{ value: '', get label() { return localize('document.format.default', 'Default'); } },
			...[10, 11, 12, 14, 16, 18, 20, 24, 28, 32].map(value => ({ value: String(value), label: `${value}` })),
		]);
		fontSize.element.classList.add('stanza-structured-format-font-size');
		this._register(addDisposableListener(fontSize.select, 'change', () => {
			const value = fontSize.select.value;
			if (value === '') {
				options.onClearTextStyle();
				return;
			}
			options.onSetTextStyle({ fontSize: Number(value) });
		}));
		this.fontSize = fontSize.select;
		typographyControls.append(fontFamily.element, fontSize.element);

		const documentActions = this._register(new ToolBar(element, {
			buttonStyles: defaultButtonStyles,
			contextMenuProvider: emptyFormattingContextMenuProvider,
			highlightToggledItems: true,
		}));
		documentActions.element.classList.add('stanza-structured-format-document-actions');
		this._register(addDisposableListener(documentActions.element, 'mousedown', event => event.preventDefault()));
		this.documentActions = documentActions;

		const codeContext = h(ownerDocument, 'div');
		codeContext.className = 'stanza-structured-format-code-context';
		codeContext.setAttribute('role', 'status');
		this.codeContext = codeContext;

		element.append(inlineActions.element, typographyControls, documentActions.element, codeContext);
		this.state = {
			context: 'none',
			readOnly: false,
			bold: false,
			italic: false,
			fontFamily: undefined,
			fontSize: undefined,
			checkedDocumentActionIds: new Set(),
		};
		const refreshLabels = () => {
			element.setAttribute('aria-label', localize('document.format.group', 'Document formatting'));
			inlineActions.setAriaLabel(localize('document.format.text', 'Text formatting'));
			typographyControls.setAttribute('aria-label', localize('document.format.typography', 'Font and size'));
			documentActions.setAriaLabel(localize('document.format.structure', 'Document structure'));
			codeContext.textContent = localize('academy.formatting.codeContext', 'Code block · Academy');
			fontFamily.refreshLabels();
			fontSize.refreshLabels();
			this.setState(this.state);
		};
		refreshLabels();
		this._register(onDidChangeLanguage(refreshLabels));
	}

	setState(state: DocumentFormattingState): void {
		this.state = state;
		const hasTextContext = state.context === 'text';
		this.element.dataset.context = state.context;
		this.inlineActions.element.hidden = !hasTextContext;
		this.typographyControls.hidden = !hasTextContext;
		this.documentActions.element.hidden = !hasTextContext;
		this.codeContext.hidden = state.context !== 'code';
		this.fontFamily.disabled = !hasTextContext || state.readOnly;
		this.fontSize.disabled = !hasTextContext || state.readOnly;
		setSelectValue(this.fontFamily, state.fontFamily ?? '');
		setSelectValue(this.fontSize, state.fontSize === undefined ? '' : String(state.fontSize));
		this.inlineActions.setActions([
			createAction('bold', localize('document.format.bold', 'Bold'), localize('document.format.toggleBold', 'Toggle bold'), Lxicon.bold, hasTextContext && !state.readOnly, state.bold, () => this.options.onToggleMark('strong')),
			createAction('italic', localize('document.format.italic', 'Italic'), localize('document.format.toggleItalic', 'Toggle italic'), Lxicon.italics, hasTextContext && !state.readOnly, state.italic, () => this.options.onToggleMark('em')),
		]);
		this.documentActions.setActions(this.options.documentActions.map(action => createAction(
			action.id,
			action.label,
			action.label,
			undefined,
			hasTextContext && !state.readOnly,
			state.checkedDocumentActionIds.has(action.id),
			() => this.options.onRunDocumentAction(action.id),
		)));
	}
}

function createAction(id: string, label: string, tooltip: string, icon: IAction['icon'], enabled: boolean, checked: boolean, run: () => void): IAction {
	return { id, label, tooltip, icon, enabled, checked, run };
}

function createSelectControl(ownerDocument: Document, label: () => string, ariaLabel: () => string, options: readonly { readonly value: string; readonly label: string; }[]) {
	const element = h(ownerDocument, 'label');
	element.className = 'stanza-structured-format-select-control';
	const text = h(ownerDocument, 'span');
	text.className = 'stanza-structured-format-select-label';
	const select = h(ownerDocument, 'select');
	select.className = 'stanza-structured-format-select';
	for (const option of options) {
		const optionElement = h(ownerDocument, 'option');
		optionElement.value = option.value;
		select.append(optionElement);
	}
	element.append(text, select);
	const refreshLabels = () => {
		text.textContent = label();
		select.setAttribute('aria-label', ariaLabel());
		options.forEach((option, index) => { select.options[index]!.textContent = option.label; });
	};
	return { element, select, refreshLabels };
}

function setSelectValue(select: HTMLSelectElement, value: string): void {
	select.value = value;
	if (select.value !== value) select.value = '';
}

const emptyFormattingContextMenuProvider: IContextMenuProvider = {
	showContextMenu(): never {
		throw new Error('Document formatting toolbars do not define secondary actions');
	},
};
