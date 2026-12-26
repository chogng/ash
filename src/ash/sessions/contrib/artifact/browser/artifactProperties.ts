import { getActiveElement } from '../../../../base/browser/dom.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize2, type ILocalizedString, type LocalizationKey } from '../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { MenusRegistry } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { type Constructor, SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import type { ViewPane } from '../../../../workbench/browser/parts/views/viewPane.js';
import { AuxiliaryBarVisibleContext, FocusedViewContext } from '../../../../workbench/common/contextkeys.js';
import { ViewContainerLocation } from '../../../../workbench/common/views.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { AgentWindowModeContext, SessionsEntryDetailsContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { SessionsViewRegistry } from '../../../common/views.js';
import { artifactDetailEntry, artifactPropertiesContainerId, type ArtifactPropertiesKind } from '../common/artifactWorkspace.js';

export const toggleArtifactDetails = 'sessions.artifacts.toggleDetails';
export const artifactDetailsWhen = ContextKeyExpr.and(
	AgentWindowModeContext.isEqualTo('chat'),
	ContextKeyExpr.has(artifactDetailEntry.activityContext),
	ContextKeyExpr.has(SessionsEntryDetailsContext.key),
);

export interface ArtifactPropertiesOptions {
	readonly kind: ArtifactPropertiesKind;
	readonly title: string;
	readonly localizationKey: LocalizationKey;
}

export type PropertiesViewPaneConstructor<TPane extends ViewPane = ViewPane, TOptions extends ArtifactPropertiesOptions = ArtifactPropertiesOptions> = Constructor<TPane> & {
	readonly properties: TOptions;
	readonly getHelp?: () => string;
};

/** The contribution supplies the concrete pane. Its static options are also available before first reveal. */
export function registerArtifactProperties(pane: PropertiesViewPaneConstructor, toggleLabels?: { readonly show: ILocalizedString; readonly hide: ILocalizedString; }): void {
	const { kind, title, localizationKey } = pane.properties;
	const ctorDescriptor = new SyncDescriptor(pane, [pane.properties]);
	const id = artifactPropertiesContainerId(kind);
	const viewId = `${id}.view`;
	SessionsViewRegistry.registerStaticViewContainer({ id, title, localizationKey, location: ViewContainerLocation.AuxiliaryBar, order: 2 });
	SessionsViewRegistry.registerStaticViews(id, [{ id: viewId, title, localizationKey, ctorDescriptor, canToggleVisibility: false, canMoveView: false }]);

	const show = toggleLabels?.show ?? localize2('sessions.artifacts.showProperties', 'Show Properties');
	const hide = toggleLabels?.hide ?? localize2('sessions.artifacts.hideProperties', 'Hide Properties');
	MenusRegistry.appendMenuItem(Menus.ArtifactEditorToolbar, {
		command: {
			id: toggleArtifactDetails, title: show, tooltip: show, icon: Lxicon.settings,
			toggled: { condition: AuxiliaryBarVisibleContext.isEqualTo(true), title: hide, tooltip: hide },
		},
		when: ContextKeyExpr.and(artifactDetailsWhen, SessionsEntryDetailsContext.isEqualTo(id)), group: 'navigation', order: 100,
	});

	const { getHelp } = pane;
	if (getHelp) {
		AccessibleViewRegistry.register({
			type: AccessibleViewType.Help, name: `${viewId}.help`, priority: 100, when: FocusedViewContext.isEqualTo(viewId),
			getProvider: accessor => {
				const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument) as HTMLElement;
				return new AccessibleContentProvider(AccessibleViewProviderId.Artifacts, { type: AccessibleViewType.Help },
					getHelp, () => focused.focus(), AccessibilityVerbositySettingId.Artifacts);
			},
		});
	}
}
