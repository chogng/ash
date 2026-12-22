import { localize } from '../../nls.js';

/** VS Code settings tags describe maturity independently of feature enablement. */
export function getFeatureMaturity(tags: readonly string[] | undefined) {
	if (tags?.includes('experimental')) return 'experimental';
	if (tags?.includes('preview')) return 'preview';
	return undefined;
}

export function getFeatureMaturityInfo(tags: readonly string[] | undefined, presentation: 'settings' | 'navigation') {
	switch (getFeatureMaturity(tags)) {
		case 'experimental':
			return {
				label: localize({ bundle: 'ash.settings', key: 'status.experimental' }, 'Experimental'),
				description: localize({ bundle: 'ash.settings', key: 'status.experimentalDescription' }, 'This feature is experimental and may change or be removed.'),
			};
		case 'preview':
			return presentation === 'navigation' ? {
				label: localize({ bundle: 'ash.settings', key: 'status.beta' }, 'Beta'),
				description: localize({ bundle: 'ash.settings', key: 'status.betaDescription' }, 'This feature is in beta. How it works may still change.'),
			} : {
				label: localize({ bundle: 'ash.settings', key: 'status.preview' }, 'Preview'),
				description: localize({ bundle: 'ash.settings', key: 'status.previewDescription' }, 'This feature is in preview and may change.'),
			};
		default:
			return undefined;
	}
}
