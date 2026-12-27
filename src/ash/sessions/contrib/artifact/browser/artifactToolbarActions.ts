import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';

export const artifactCommentsMenu = { id: Menus.ArtifactEditorToolbar, group: 'navigation', order: 4 };

/** Contributed workspace commands precede the editor's tool groups. */
export const artifactFloatingToolbarOptions = {
	primaryGroup: (group: string) => group === 'navigation' || group.startsWith('navigation_'),
	useSeparatorsInPrimaryActions: true,
};
