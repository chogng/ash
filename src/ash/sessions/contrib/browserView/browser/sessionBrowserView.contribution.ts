import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { SessionBrowserTabsAvailableContext } from '../../../common/contextkeys.js';
import { ISessionsEntryService } from '../../../services/layout/common/sessionsEntryService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { SessionBrowserNetworkContribution } from './sessionBrowserNetwork.js';
import { SessionBrowserViewController } from './sessionBrowserView.js';

// Install policy before browser discovery can open tabs; page restoration still runs after Sessions restoration.
registerWorkbenchContribution(SessionBrowserViewController.ID, WorkbenchPhase.BlockRestore,
	services => services.get(IInstantiationService).createInstance(SessionBrowserViewController));

registerWorkbenchContribution(SessionBrowserNetworkContribution.ID, WorkbenchPhase.BlockRestore,
	services => services.get(IInstantiationService).createInstance(SessionBrowserNetworkContribution));

registerWorkbenchContribution('sessions.contrib.browserTabs', WorkbenchPhase.BlockRestore, accessor => {
	const lifetime = new DisposableStore();
	const entries = accessor.get(ISessionsEntryService);
	const available = SessionBrowserTabsAvailableContext.bindTo(accessor.get(IContextKeyService));
	lifetime.add(toDisposable(() => available.reset()));
	lifetime.add(autorun(reader => available.set(entries.conversationBrowserContext.read(reader) !== undefined)));
	return lifetime;
});
