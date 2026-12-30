import { Lxicon } from '../../../../base/common/lxicons.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { SessionsEmptyState, type ISessionsEmptyStateOptions } from '../../../browser/parts/sessions/sessionsEmptyState.js';
import { Menus } from '../../sessions/browser/menus.js';

type ChangesEmptyScope = 'session' | 'branch' | 'uncommitted';

export class ChangesEmptyState extends Disposable {
	private readonly state: SessionsEmptyState;
	readonly defaultTitle = localize('sessions.changes.empty', 'No changes to show');

	constructor(
		container: HTMLElement,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		this.state = this._register(instantiation.createInstance(SessionsEmptyState, container, {
			menuId: Menus.EmptyChangesActions,
			ariaLabel: localize('sessions.changes.emptyActions', 'Changes actions'),
			contextKeyService,
		}));
	}

	get accessibleContent(): string | undefined { return this.state.accessibleContent; }
	show(scope: ChangesEmptyScope): void { this.state.show(this.getOptions(scope)); }
	hide(): void { this.state.hide(); }
	focus(): boolean { return this.state.focus(); }

	private getOptions(scope: ChangesEmptyScope): ISessionsEmptyStateOptions {
		const icon = Lxicon.diffChanges;
		if (scope === 'branch') {
			return {
				icon,
				title: localize('sessions.changes.noBranchChanges', 'No differences'),
				description: localize('sessions.changes.branchDescription', 'The working tree matches the common ancestor.'),
			};
		}
		if (scope === 'uncommitted') {
			return { icon, title: localize('sessions.changes.noUncommittedChanges', 'No uncommitted changes') };
		}
		return {
			icon,
			title: this.defaultTitle,
			description: localize('sessions.changes.emptyDescription', 'Changes to this session’s files appear here.'),
		};
	}
}
