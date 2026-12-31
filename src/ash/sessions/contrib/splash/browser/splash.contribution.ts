import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import type { IAgentWorkbenchLayoutService } from '../../../browser/workbench.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { PartsSplash } from '../../../../workbench/contrib/splash/browser/partsSplash.js';
import { ICustomViewService } from '../../../../workbench/contrib/sessions/browser/customView.js';

registerWorkbenchContribution(
	'sessions.contrib.splash',
	WorkbenchPhase.BlockStartup,
	accessor => {
		const customViews = accessor.get(ICustomViewService);
		const layout = accessor.get(ILayoutService) as IAgentWorkbenchLayoutService;
		return accessor.get(IInstantiationService).createInstance(PartsSplash, {
			// A transient overlay disappears on restart. Keep the last restorable layout.
			shouldCapture: () => !layout.isPhoneLayout && customViews.activeCustomViewOpen.get()?.restorable !== false,
		});
	},
);
