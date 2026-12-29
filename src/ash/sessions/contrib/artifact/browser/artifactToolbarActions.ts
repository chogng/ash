/** Contributed workspace commands precede the editor's tool groups. */
export const artifactFloatingToolbarOptions = {
	primaryGroup: (group: string) => group === 'navigation' || group.startsWith('navigation_'),
	useSeparatorsInPrimaryActions: true,
};
