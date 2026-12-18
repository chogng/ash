import { localize } from '../../../../nls.js';
import { DocsFontFamily, type DocsTypography } from '../../../../workbench/contrib/markdown/common/arkdownTypography.js';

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

export function docsPageWidthLabel(wide: boolean): string {
	return wide ? localize({ bundle: 'ash.docs', key: 'makePageNarrow' }, 'Make page narrow') : localize({ bundle: 'ash.docs', key: 'makePageWide' }, 'Make page wide');
}
