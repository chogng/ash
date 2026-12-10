import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';

/** Stable command identities shared by Preferences contributions and callers. */
export const OpenSettingsCommandId = 'workbench.action.openSettings';
export const OpenSettingsJsonCommandId = 'workbench.action.openSettingsJson';
export const OpenSettingsUICommandId = 'workbench.action.openSettings2';
export const OpenKeyboardShortcutsCommandId = 'workbench.action.openKeyboardShortcuts';
export const ChangeKeyboardLayoutCommandId = 'workbench.action.changeKeyboardLayout';
export const InspectKeyMappingsCommandId = 'workbench.action.inspectKeyMappings';
export const InspectKeyMappingsJsonCommandId = 'workbench.action.inspectKeyMappingsJSON';
export const ToggleKeyboardShortcutsTroubleshootingCommandId = 'workbench.action.toggleKeyboardShortcutsTroubleshooting';

export const KEYBINDINGS_EDITOR_COMMAND_RECORD_SEARCH_KEYS = 'keybindings.editor.recordSearchKeys';
export const KEYBINDINGS_EDITOR_COMMAND_SORTBY_PRECEDENCE = 'keybindings.editor.toggleSortByPrecedence';
export const KEYBINDINGS_EDITOR_COMMAND_CLEAR_SEARCH_RESULTS = 'keybindings.editor.clearSearchResults';
export const CONTEXT_KEYBINDINGS_EDITOR = new RawContextKey<boolean>('inKeybindings', false);
export const CONTEXT_KEYBINDINGS_SEARCH_FOCUS = new RawContextKey<boolean>('inKeybindingsSearch', false);
export const CONTEXT_KEYBINDINGS_SEARCH_HAS_VALUE = new RawContextKey<boolean>('keybindingsSearchHasValue', false);

export const EXTENSION_SETTING_TAG = 'ext:';

/** Stable settings addresses shared by the Agent catalog and Team links. */
export const AgentDefinitionsSettingsId = 'agents.definitions';

export function agentRoleSettingsItemId(directoryId: string, name: string): string {
	return AgentDefinitionsSettingsId + '/' + encodeURIComponent(directoryId) + '/' + encodeURIComponent(name);
}
