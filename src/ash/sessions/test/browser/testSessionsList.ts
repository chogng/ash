import { getHoverDelegate } from '../../../base/browser/ui/hover/hoverDelegate.js';
import { Event } from '../../../base/common/event.js';
import { IAccessibilityService } from '../../../platform/accessibility/common/accessibility.js';
import { createTestMenuToolbarServices } from '../../../platform/actions/test/browser/testMenuToolbarServices.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { InMemoryConfigurationService } from '../../../platform/configuration/common/inMemoryConfigurationService.js';
import { ContextKeyService, IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { IHoverService } from '../../../platform/hover/browser/hoverService.js';
import type { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { ILabelService } from '../../../platform/label/common/label.js';
import { INotificationService } from '../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../platform/opener/common/opener.js';
import { IWorkspaceContextService } from '../../../platform/workspace/common/workspace.js';
import { TestWorkspaceService } from '../../../workbench/services/configuration/test/common/testServices.js';
import { LabelService } from '../../../workbench/services/label/common/labelService.js';
import { isolatedOpener } from '../../../workbench/test/browser/componentFixtures/fixtureServices.js';
import { createTestPathService, testAppServerApi } from '../../../workbench/test/common/workbenchHostTestServices.js';
import { ISessionProviderScopeService } from '../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import { SessionsList } from '../../../workbench/contrib/sessions/browser/views/sessionsList.js';

export function registerListNotificationServices(services: InstantiationService, notifications: INotificationService): void {
	if (!services.has(INotificationService)) services.registerInstance(INotificationService, notifications);
	if (!services.has(IHoverService)) services.registerInstance(IHoverService, getHoverDelegate() as IHoverService);
	if (!services.has(IOpenerService)) services.registerInstance(IOpenerService, isolatedOpener);
}

type FixtureServices = [IContextKeyService, IHoverService, IInstantiationService, IConfigurationService];
type ListArguments = ConstructorParameters<typeof SessionsList> extends [...infer Args, ...FixtureServices] ? Args : never;

export class TestSessionsList extends SessionsList {
	private readonly toolbarServices: InstantiationService;

	constructor(...args: [...ListArguments, context?: IContextKeyService, hover?: IHoverService, scopes?: ISessionProviderScopeService, parent?: IInstantiationService]) {
		const [
			container, title, presentation, sessions, view, github, groups, storage, projects, commands,
			contextMenus, customViews, menus, notifications, listModel, order, indicator, dialogs, log, preferences,
			context, hover, scopes, parent,
		] = args;
		const services = createTestMenuToolbarServices(menus, contextMenus, parent instanceof InstantiationService ? parent : undefined);
		registerListNotificationServices(services, notifications);
		if (scopes) services.registerInstance(ISessionProviderScopeService, scopes);
		if (!services.has(IAccessibilityService)) {
			services.registerInstance(IAccessibilityService, { onDidChangeReducedMotion: Event.None, isMotionReduced: () => true } as IAccessibilityService);
		}
		if (!services.has(IContextKeyService)) {
			services.registerSingleton(IContextKeyService, () => new ContextKeyService());
		}
		try {
			if (!services.has(ILabelService)) {
				if (!services.has(IWorkspaceContextService)) {
					services.registerSingleton(IWorkspaceContextService, () => new TestWorkspaceService({ id: 'test-sessions-list', folders: [] }));
				}
				services.registerSingleton(ILabelService, () => {
					const workspace = services.get(IWorkspaceContextService);
					return new LabelService(workspace, createTestPathService({}, workspace), testAppServerApi({}));
				});
			}
			if (!services.has(IConfigurationService)) services.registerSingleton(IConfigurationService, () => new InMemoryConfigurationService());
			super(
				container, title, presentation, sessions, view, github, groups, storage, projects, commands,
				contextMenus, customViews, menus, notifications, listModel, order, indicator, dialogs, log, preferences,
				context ?? services.get(IContextKeyService), hover ?? services.get(IHoverService), services, services.get(IConfigurationService),
			);
		} catch (error) {
			services.dispose();
			throw error;
		}
		this.toolbarServices = services;
	}

	protected override disposeCore(): void {
		// Releasing pinned project rows resets toolbar actions through these services.
		try {
			super.disposeCore();
		} finally {
			this.toolbarServices.dispose();
		}
	}
}
