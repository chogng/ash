import { defaultListStyles } from '../../../../../../platform/theme/browser/defaultStyles.js';

export const sidebarListStyles = {
	...defaultListStyles,
	listHoverBackground: 'var(--ash-sidebar-hover-background)',
	listActiveSelectionBackground: 'var(--ash-sidebar-selection-background)',
	listInactiveSelectionBackground: 'var(--ash-sidebar-selection-background)',
	listActiveSelectionForeground: 'var(--ash-foreground)',
};
