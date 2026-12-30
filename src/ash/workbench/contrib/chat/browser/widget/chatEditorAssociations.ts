import { Range } from '../../../../../editor/common/core/range.js';
import type { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { associatedEditorId, type EditorAssociations } from '../../../../services/editor/common/editorConfiguration.js';
import type { EditorOpenOptions } from '../../../../services/editor/common/editorService.js';
import { ChatConfiguration } from '../../common/constants.js';
import type { FileReference } from '../../common/widget/annotations.js';

/** Resolve the same destination and editor association in the current group and side groups. */
export function getChatEditorOptions({ uri, selection, resourceFragment }: FileReference, configuration?: IConfigurationService): EditorOpenOptions | undefined {
	const associations = configuration?.getValue<EditorAssociations>(ChatConfiguration.EditorAssociations);
	const preferredEditorId = associations && associatedEditorId(`${uri.scheme}:${uri.path}`, associations, true);
	const range = selection && new Range(selection.startLineNumber, selection.startColumn,
		selection.endLineNumber ?? selection.startLineNumber, selection.endColumn ?? selection.startColumn);
	if (!range && !resourceFragment && !preferredEditorId) { return undefined; }
	return {
		...(resourceFragment ? { resourceFragment } : {}),
		...(range ? { selection: range } : {}),
		...(preferredEditorId ? { preferredEditorId } : {}),
	};
}
