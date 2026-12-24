import { combinedDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { localize2 } from '../../../../nls.js';
import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { MenusRegistry } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { TitlebarBreadcrumbsControl } from './titlebarBreadcrumbs.js';
import { ITitlebarBreadcrumbsService, TitlebarBreadcrumbsService } from './titlebarBreadcrumbsService.js';

registerSingleton(ITitlebarBreadcrumbsService, TitlebarBreadcrumbsService, InstantiationType.Delayed);

const id = 'sessions.titlebar.breadcrumbs';
MenusRegistry.appendMenuItem(Menus.TitleBarCenterLeft, {
	command: { id, title: localize2({ bundle: 'ash.regions', key: 'titleBarCenterLeft' }, 'Title bar navigation') },
	group: 'navigation', when: ContextKeyExpr.has(id),
});

registerWorkbenchContribution(id, WorkbenchPhase.BlockRestore, accessor => {
	const breadcrumbs = accessor.get(ITitlebarBreadcrumbsService);
	const visible = accessor.get(IContextKeyService).createKey<boolean>(id, false);
	return combinedDisposable(
		accessor.get(IActionViewItemService).register(Menus.TitleBarCenterLeft, id, (action, options, instantiation) =>
			instantiation.createInstance(TitlebarBreadcrumbsControl, action, options)),
		autorun(reader => visible.set(!!breadcrumbs.activeProvider.read(reader))),
		toDisposable(() => visible.reset()),
	);
});
