import type { IAction } from '../../../../base/common/actions.js';
import { localize } from '../../../../nls.js';
import type { TitlebarBreadcrumbsProvider } from '../../titlebarBreadcrumbs/browser/titlebarBreadcrumbsService.js';

export function projectBreadcrumbs(getActions: () => readonly IAction[]): Pick<TitlebarBreadcrumbsProvider, 'navigationLabel' | 'picker'> {
	return {
		navigationLabel: localize('projects.breadcrumbs', 'Project breadcrumbs'),
		picker: {
			label: localize('projects.switch', 'Switch project'),
			searchLabel: localize('projects.search', 'Search projects'),
			filterStatus: count => count ? localize('projects.matchCount', 'Projects ({0})', count) : localize('projects.noMatches', 'No matching projects.'),
			getActions,
		},
	};
}
