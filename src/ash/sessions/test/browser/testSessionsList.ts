import { getHoverDelegate } from '../../../base/browser/ui/hover/hoverDelegate.js';
import { Event } from '../../../base/common/event.js';
import { IAccessibilityService } from '../../../platform/accessibility/common/accessibility.js';
import { createTestMenuToolbarServices } from '../../../platform/actions/test/browser/testMenuToolbarServices.js';
import { ContextKeyService, IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { IHoverService } from '../../../platform/hover/browser/hoverService.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { ILabelService } from '../../../platform/label/common/label.js';
import { INotificationService } from '../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../platform/opener/common/opener.js';
import { IWorkspaceContextService } from '../../../platform/workspace/common/workspace.js';
import { TestWorkspaceService } from '../../../workbench/services/configuration/test/common/testServices.js';
import { LabelService } from '../../../workbench/services/label/common/labelService.js';
import { isolatedOpener } from '../../../workbench/test/browser/componentFixtures/fixtureServices.js';
import { createTestPathService, testAppServerApi } from '../../../workbench/test/common/workbenchHostTestServices.js';
import { SessionsList } from '../../../workbench/contrib/sessions/browser/views/sessionsList.js';

export function registerListNotificationServices(services: InstantiationService, notifications: INotificationService): void {
	if (!services.has(INotificationService)) services.registerInstance(INotificationService, notifications);
	if (!services.has(IHoverService)) services.registerInstance(IHoverService, getHoverDelegate() as IHoverService);
	if (!services.has(IOpenerService)) services.registerInstance(IOpenerService, isolatedOpener);
}

export class TestSessionsList extends SessionsList {
	private readonly toolbarServices: InstantiationService;

	constructor(...args: ConstructorParameters<typeof SessionsList>) {
		const parent = args[23];
		const services = createTestMenuToolbarServices(args[12], args[10], parent instanceof InstantiationService ? parent : undefined);
		registerListNotificationServices(services, args[13]);
		if (!services.has(IAccessibilityService)) {
			services.registerInstance(IAccessibilityService, { onDidChangeReducedMotion: Event.None, isMotionReduced: () => true } as IAccessibilityService);
		}
		if (!services.has(IContextKeyService)) {
			services.registerSingleton(IContextKeyService, () => new ContextKeyService());
		}
		args[23] = services;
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
			super(...args);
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
