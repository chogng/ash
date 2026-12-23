import { Lxicon } from '../../../../base/common/lxicons.js';
import { SessionsCodeEditorContext } from '../../../../workbench/common/contextkeys.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { ViewContainerLocation } from '../../../../workbench/common/views.js';
import { SessionsViewRegistry } from '../../../common/views.js';
import { CHANGES_VIEW_CONTAINER_ID, CHANGES_VIEW_ID } from '../../../../workbench/contrib/sessions/common/changes.js';
import { ChangesViewPane } from '../../../../workbench/contrib/sessionChanges/browser/changesView.js';

const localizationKey = { bundle: 'ash', key: 'sessions.changes.title' };
SessionsViewRegistry.registerStaticViewContainer({
	id: CHANGES_VIEW_CONTAINER_ID, title: 'Changes', localizationKey, icon: Lxicon.diffChanges,
	location: ViewContainerLocation.AuxiliaryBar, hideIfEmpty: true,
});
SessionsViewRegistry.registerStaticViews(CHANGES_VIEW_CONTAINER_ID, [{
	id: CHANGES_VIEW_ID, title: 'Changes', localizationKey,
	ctorDescriptor: new SyncDescriptor(ChangesViewPane), when: SessionsCodeEditorContext.isEqualTo(true), canToggleVisibility: false,
}]);
