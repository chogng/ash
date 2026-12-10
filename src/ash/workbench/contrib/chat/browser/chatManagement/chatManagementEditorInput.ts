import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { EditorInputCapabilities } from '../../../../common/editor.js';

export class ModelsManagementEditorInput extends EditorInput {
	static readonly ID = 'workbench.input.modelsManagement';
	static readonly resource = URI.from({ scheme: 'ash-models', path: '/manage' });
	override readonly typeId = ModelsManagementEditorInput.ID;
	override readonly editorId = 'workbench.editor.modelsManagement';
	readonly resource = ModelsManagementEditorInput.resource;
	readonly onDidChangeLabel = undefined;
	readonly readOnly = true;
	readonly showBreadcrumbs = false;
	readonly capabilities = EditorInputCapabilities.Singleton;

	override getName(): string { return localize('sessions.settings.models', 'Models'); }
}
