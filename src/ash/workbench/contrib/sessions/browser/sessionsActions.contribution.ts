import { registerSessionsActions } from './sessionsActions.js';
import { registerSessionsViewActions } from './views/sessionsViewActions.js';
import { registerSessionAppearanceActions } from './views/sessionGroupAppearancePicker.js';
import { registerSessionContextMenus } from './views/sessionsListActions.js';
import { registerProjectActions } from './projects/projectsActions.js';
import { registerChatCreationMenu } from './chat/chatInputArtifactPill.js';

registerSessionsActions();
registerSessionsViewActions();
registerSessionAppearanceActions();
registerSessionContextMenus();
registerProjectActions();
registerChatCreationMenu();