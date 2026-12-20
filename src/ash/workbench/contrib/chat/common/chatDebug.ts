import { localize2 } from '../../../../nls.js';

export const chatDebugTitle = localize2('chatDebugInputName', 'Agent Debug Logs');
// Keep existing shortcut conditions and settings links working in both windows.
export const chatDebugFocused = 'agentTraceFocused';
export const chatDebugSettingsId = 'execution-trace';

export const OpenChatDebugCommandId = 'workbench.action.chat.openAgentDebugPanel';
export const OpenChatDebugForSessionCommandId = 'workbench.action.chat.openAgentDebugPanelForSession';
export const ImportChatDebugLogCommandId = 'workbench.action.chat.importAgentDebugLog';
export const ExportChatDebugLogCommandId = 'workbench.action.chat.exportAgentDebugLog';
