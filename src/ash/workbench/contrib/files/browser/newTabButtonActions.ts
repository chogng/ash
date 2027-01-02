import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize2 } from '../../../../nls.js';
import { registerNewTabButtonAction } from '../../../browser/parts/editor/newTabButton.js';
import { CODE_EDITOR_ID } from '../../../browser/parts/editor/textResourceEditor.js';
import { MARKDOWN_EDITOR_ID } from '../../markdown/common/arkdownEditor.js';
import { openUntitledTextEditor } from './fileCommands.js';

export function registerNewTabButtonActions(): void {
	registerNewTabButtonAction({
		id: 'workbench.action.files.newUntitledFileFromNewTabButton',
		title: localize2('files.newUntitledFileFromNewTabButton', 'New Untitled Text File'),
		icon: Lxicon.newFile,
		order: 1,
		open: (accessor, group, options) => openUntitledTextEditor(accessor, group, { ...options, preferredEditorId: CODE_EDITOR_ID }),
	});
	registerNewTabButtonAction({
		id: 'workbench.action.files.newMarkdownDocumentFromNewTabButton',
		title: localize2('files.newMarkdownDocumentFromNewTabButton', 'New Markdown Document'),
		icon: Lxicon.markdown,
		order: 2,
		open: (accessor, group, options) => openUntitledTextEditor(accessor, group, {
			...options, languageId: 'markdown', preferredEditorId: MARKDOWN_EDITOR_ID,
		}),
	});
}
