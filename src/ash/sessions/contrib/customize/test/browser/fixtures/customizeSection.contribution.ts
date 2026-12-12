import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../../base/common/lxicons.js';
import { ExtensionsCapabilityInput } from '../../../../../../workbench/contrib/extensions/common/extensionsInput.js';
import { renderCustomizeRow, type CustomizeCard } from '../../../browser/customizeItems.js';
import { customizeSectionRegistry } from '../../../browser/customizeSectionRegistry.js';

// Deliberately reuse a fixture skill as the detail input of a different section.
customizeSectionRegistry.register({
	id: 'templates',
	label: 'Templates',
	icon: Lxicon.folder,
	title: 'Template library',
	description: 'Browse templates',
	sidebarOrder: 15,
	renderInstalled: renderCustomizeRow,
	showInstalledInSidebar: true,
	create: (_service, host) => {
		const template: CustomizeCard = {
			id: 'guide',
			name: 'Writing template',
			description: 'A template for authors',
			getInput: () => new ExtensionsCapabilityInput({ kind: 'skill', source: 'fixture', name: 'writing-guide' }),
		};
		const cards = [template];
		return {
			...Disposable.None,
			readInstalled: async () => ({ cards: [...cards] }),
			readDiscover: async ({ query }) => ({ cards: [{ ...template, name: query || 'Available template' }] }),
			getAddActions: () => [
				host.browse,
				{
					id: 'duplicate', label: 'Duplicate template', icon: Lxicon.add,
					run: () => {
						cards.push({ ...template, id: 'copy', name: 'Template copy' });
						host.refresh();
					},
				},
			],
		};
	},
});
