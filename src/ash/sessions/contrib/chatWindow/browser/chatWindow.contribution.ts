import '../../../../workbench/contrib/chatWindow/browser/chatWindow.contribution.js';
import './chatWindowActions.js';
import './openChatInWindow.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { IChatWindowService } from '../../../../workbench/contrib/chatWindow/browser/chatWindow.js';
import type { SessionsGridContent } from '../../../../workbench/contrib/sessions/browser/parts/sessionsGridContent.js';
import { SessionsChatWindowProvider } from './sessionsChatWindowProvider.js';
import { ChatWindowDragOutContribution } from './chatWindowDragOut.js';

/** Bind the retained grid before the window starts restoring its saved tabs. */
export function registerSessionsChatWindows(services: IInstantiationService, grid: SessionsGridContent, document: Document): DisposableStore {
	const registrations = new DisposableStore();
	registrations.add(services.get(IChatWindowService).registerProvider(services.createInstance(SessionsChatWindowProvider, grid)));
	registrations.add(services.createInstance(ChatWindowDragOutContribution, document));
	return registrations;
}
