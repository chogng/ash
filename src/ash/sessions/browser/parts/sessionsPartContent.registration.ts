import { SessionsPartContentRegistry } from '../../../workbench/browser/parts/sessions/sessionsPartContent.js';
import { SessionsGridContent } from '../../../workbench/contrib/sessions/browser/parts/sessionsGridContent.js';

SessionsPartContentRegistry.register({ id: SessionsGridContent.ID, ctor: SessionsGridContent });
