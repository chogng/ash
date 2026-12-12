import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../../base/common/lxicons.js';
import { Event } from '../../../../../../base/common/event.js';
import { URI } from '../../../../../../base/common/uri.js';
import { EditorInput } from '../../../../../../workbench/common/editor/editorInput.js';
import { extensionDetailRegistry } from '../../../../../../workbench/contrib/extensions/browser/extensionDetails.js';
import { extensionFeaturesRegistry } from '../../../../../../workbench/contrib/extensions/browser/extensionFeatures.js';
import type { CustomizeItem } from '../../../browser/customizeItems.js';
import { customizeSectionRegistry } from '../../../browser/customizeSectionRegistry.js';

class TemplateInput extends EditorInput {
	readonly typeId = 'test.template';
	readonly resource = URI.from({ scheme: 'test-template', path: '/guide' });
	readonly onDidChangeLabel = undefined;
	public getName(): string { return 'Writing template'; }
}

extensionDetailRegistry.register(TemplateInput, input => ({
	onDidChange: Event.None,
	preview: () => ({ title: input.getName() }),
	resolve: async context => context.update({ overview: 'Template instructions', status: '' }),
}));

extensionFeaturesRegistry.register({
	id: 'samples',
	resolve: (_pkg, input) => input.summary.id === 'marketplace.chatgpt-web@ash'
		? { tab: { label: 'Samples', content: { kind: 'text', text: 'Example from a contributed feature' } } }
		: undefined,
});

extensionFeaturesRegistry.register({
	id: 'unavailable',
	resolve: (_pkg, input) => {
		if (input.summary.id === 'marketplace.chatgpt-web@ash') { throw new Error('Sample feature unavailable'); }
		return undefined;
	},
});

customizeSectionRegistry.register({
	id: 'templates',
	label: 'Templates',
	icon: Lxicon.folder,
	title: 'Template library',
	description: 'Browse templates',
	sidebarOrder: 15,
	showInstalledInSidebar: true,
	create: (_service, host) => {
		const template: CustomizeItem = {
			id: 'guide',
			name: 'Writing template',
			description: 'A template for authors',
			getInput: () => new TemplateInput(),
		};
		const items = [template];
		return {
			...Disposable.None,
			readInstalled: async () => ({ items: [...items] }),
			readDiscover: async ({ query }) => ({ items: [{ ...template, name: query || 'Available template' }] }),
			getAddActions: () => [
				host.browse,
				{
					id: 'duplicate', label: 'Duplicate template', icon: Lxicon.add,
					run: () => {
						items.push({ ...template, id: 'copy', name: 'Template copy' });
						host.refresh();
					},
				},
			],
		};
	},
});
