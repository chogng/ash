import { addDisposableListener } from '../../../../base/browser/dom.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import type { GitComparisonBranch, GitSessionComparisonSnapshot } from '../../../../platform/git/common/localGitService.js';
import type { IQuickInputService, IQuickPickItem, IQuickPickSeparator } from '../../../../platform/quickinput/common/quickInput.js';

interface BranchItem extends IQuickPickItem {
	readonly branch: GitComparisonBranch;
}

export function branchRef(branch: GitComparisonBranch): string {
	return (branch.remote ? 'refs/remotes/' : 'refs/heads/') + branch.name;
}

export function getBaseBranchItems(
	candidates: Extract<GitSessionComparisonSnapshot, { kind: 'branches'; }>,
	current: string | undefined,
): (BranchItem | IQuickPickSeparator)[] {
	const items: (BranchItem | IQuickPickSeparator)[] = [];
	const branches = candidates.references.filter(branch => !branch.remote || !branch.name.endsWith('/HEAD'));
	const selected = current && branches.find(branch => branchRef(branch) === current);
	const defaultBranch = branches.find(branch => branch.remote && branch.name === candidates.defaultRef);
	const append = (label: string, group: readonly GitComparisonBranch[]) => {
		if (!group.length) { return; }
		items.push({ type: 'separator', presentation: 'section', label });
		for (const branch of group) {
			items.push({ label: branch.name, branch, picked: branch === selected, iconClass: ThemeIcon.asClassName(Lxicon.gitBranch) });
		}
	};
	if (selected && selected !== defaultBranch) {
		append(localize('sessions.changes.currentBase', 'Current Base'), [selected]);
	}
	if (defaultBranch) {
		append(localize('sessions.changes.defaultBranch', 'Default Branch'), [defaultBranch]);
	}
	const others = branches.filter(branch => branch !== selected && branch !== defaultBranch);
	append(localize('sessions.changes.localBranches', 'Local Branches'), others.filter(branch => !branch.remote));
	append(localize('sessions.changes.remoteBranches', 'Remote Branches'), others.filter(branch => branch.remote));
	return items;
}

/** Picks a comparison base without changing the checkout. The caller owns the request signal. */
export async function pickBaseBranch(
	quickInput: IQuickInputService,
	current: string | undefined,
	load: () => Promise<GitSessionComparisonSnapshot>,
	signal: AbortSignal,
): Promise<GitComparisonBranch | undefined> {
	if (signal.aborted) { return undefined; }
	using resources = new DisposableStore();
	const picker = resources.add(quickInput.createQuickPick<BranchItem>());
	picker.ariaLabel = picker.placeholder = localize('sessions.changes.chooseComparisonBranch', 'Choose a branch to compare against');
	picker.sortByLabel = false;
	picker.busy = true;
	return await new Promise<GitComparisonBranch | undefined>((resolve, reject) => {
		resources.add(picker.onDidHide(() => resolve(undefined)));
		resources.add(addDisposableListener(signal, 'abort', () => resolve(undefined), { once: true }));
		resources.add(picker.onDidAccept(() => {
			const branch = picker.selectedItems[0]?.branch;
			if (branch) { resolve(branch); }
		}));
		picker.show();
		load().then(result => {
			if (signal.aborted || resources.isDisposed) { return; }
			if (result.kind !== 'branches') { throw new TypeError('Expected Git comparison branches'); }
			const items = getBaseBranchItems(result, current);
			if (!items.length) { throw new Error(localize('sessions.changes.noBranches', 'There are no other branches to compare.')); }
			picker.items = items;
			picker.busy = false;
		}).catch(reject);
	});
}
