import { Button } from '../../../../base/browser/ui/button/button.js';
import { SelectBox } from '../../../../base/browser/ui/selectbox/selectbox.js';
import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import { defaultSelectBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { localize } from '../../../../nls.js';
import type { IEditorPane } from '../../../../workbench/common/editor.js';
import { type DocsTypography, DocsFontFamily } from '../../../../workbench/contrib/markdown/common/arkdownTypography.js';
import { ArtifactPropertiesViewPane } from '../../artifact/browser/artifactProperties.js';
import { DOCS_EDITOR_ID } from '../common/docs.js';
import type { DocsEditorPane } from './docsEditorPane.js';

export class DocsPropertiesViewPane extends ArtifactPropertiesViewPane {
	public static readonly properties = {
		kind: 'docs',
		title: 'Document properties', localizationKey: { bundle: 'ash', key: 'sessions.artifacts.docs.properties' },
	} as const;

	public getPropertiesHelp(): string {
		return localize('sessions.artifacts.docs.propertiesHelp', 'Use Tab to reach the heading font, text font and page width. Open a font list with Enter and use the arrow keys to select a font. Press Enter to apply it or Escape to cancel.');
	}

	protected override renderProperties(pane: IEditorPane, store: DisposableStore): void {
		if (pane.id !== DOCS_EDITOR_ID) return;
		const docs = pane as DocsEditorPane;
		const editor = docs.getControl();
		if (!editor || !docs.workingCopy) return;
		const options = docsFontOptions();
		const fonts = (part: keyof DocsTypography) => {
			const label = docsTypographyLabel(part);
			const select = store.add(new SelectBox(this.field(label), {
				ariaLabel: label, presentation: 'field', options,
			}, defaultSelectBoxStyles));
			store.add(select.onDidSelect(({ index }) => {
				editor.setTypography(part, options[index].value);
			}));
			return select;
		};
		const headings = fonts('headings');
		const text = fonts('text');
		const widthLabel = () => editor.isPageWide
			? localize({ bundle: 'ash.docs', key: 'makePageNarrow' }, 'Make page narrow')
			: localize({ bundle: 'ash.docs', key: 'makePageWide' }, 'Make page wide');
		const width = store.add(new Button(this.contentElement, { label: widthLabel(), presentation: 'secondary', onClick: () => editor.togglePageWidth() }));
		const title = localize({ bundle: 'ash.artifacts', key: 'sheetLink' }, 'Link');
		const links = this.section(title);
		const controls = store.add(docs.docsToolbar.createLinkProperties(links, title));
		const updateFonts = () => {
			const typography = editor.getTypography();
			if (headings.value !== typography.headings) headings.value = typography.headings;
			if (text.value !== typography.text) text.value = typography.text;
		};
		const updateState = () => {
			const label = widthLabel();
			if (width.label !== label) width.label = label;
			const rich = editor.getMode() === 'rich';
			if (width.enabled !== rich) width.enabled = rich;
			const editable = rich && !docs.isReadonly;
			const link = docs.docsToolbar.selectedLink;
			links.hidden = !link || (!editable && !link.label);
			controls.update(link?.label);
			if (headings.enabled !== editable) headings.enabled = text.enabled = editable;
		};
		store.add(docs.onDidChangeEditorState(updateState));
		store.add(docs.workingCopy.onDidChangeContent(updateFonts));
		updateState();
		updateFonts();
		this.renderExport(docs.getExportSource(), store);
	}
}

/** The document toolbar and properties view expose the same typography choices. */
export function docsTypographyLabel(part: keyof DocsTypography): string {
	return part === 'headings' ? localize({ bundle: 'ash.docs', key: 'headings' }, 'Headings') : localize({ bundle: 'ash.docs', key: 'typographyText' }, 'Text');
}

export function docsFontOptions() {
	return [
		{ value: DocsFontFamily.Serif, label: localize({ bundle: 'ash.docs', key: 'serif' }, 'Serif') },
		{ value: DocsFontFamily.Sans, label: localize({ bundle: 'ash.docs', key: 'sans' }, 'Sans') },
	];
}
