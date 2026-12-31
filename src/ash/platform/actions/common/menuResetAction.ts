import { localize2 } from '../../../nls.js';
import type { ServicesAccessor } from '../../instantiation/common/instantiation.js';
import { Action2, IMenuService } from './actions.js';

export class MenuHiddenStatesReset extends Action2 {
	constructor() {
		super({
			id: 'menu.resetHiddenStates',
			title: localize2('menu.resetHiddenStates', 'Reset All Menus'),
			category: localize2({ bundle: 'ash.menu', key: 'view' }, 'View'),
			f1: true,
		});
	}

	override run(accessor: ServicesAccessor): void {
		accessor.get(IMenuService).resetHiddenStates();
	}
}
