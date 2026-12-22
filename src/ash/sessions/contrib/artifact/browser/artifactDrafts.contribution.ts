import { ArtifactDraftEditor } from './artifactDraftEditor.js';
import { getActiveElement } from '../../../../base/browser/dom.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ArtifactDraftService } from './artifactDraftService.js';
import { IArtifactDraftService } from '../common/artifactDraftService.js';

registerSingleton(IArtifactDraftService, ArtifactDraftService, InstantiationType.Delayed);
for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
	AccessibleViewRegistry.register({
		type, priority: 95, name: `sessionsArtifactDrafts${type}`,
		getProvider: accessor => {
			const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument) as HTMLElement | null;
			const pane = focused && ArtifactDraftEditor.getFocused(focused);
			if (!pane) return undefined;
			return new AccessibleContentProvider(AccessibleViewProviderId.Artifacts, { type },
				() => type === AccessibleViewType.Help ? pane.getAccessibilityHelp() : pane.getAccessibleContent(),
				() => focused.focus(), AccessibilityVerbositySettingId.Artifacts);
		},
	});
}
