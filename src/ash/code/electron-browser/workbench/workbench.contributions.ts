// One import lets the renderer fetch all startup contributions together.
// Keep the desktop registrations ahead of their window-specific consumers.
import '../../../workbench/workbench.desktop.main.js';
import '../../../workbench/contrib/sessions/electron-browser/openAgentsWindow.contribution.js';
import '../../../workbench/contrib/sessions/browser/editorWindow/workbenchChat.contribution.js';
import '../../../workbench/contrib/sessions/providers/remoteAgentHost/browser/remoteAgentHost.contribution.js';
import '../../../workbench/contrib/sessionChanges/browser/changesMultiDiffSource.contribution.js';
