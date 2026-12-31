import type { CancellationToken } from '../../../../base/common/cancellation.js';
import { extUri } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import type { Selection } from '../../../../editor/common/core/selection.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { FileKind, IFileService } from '../../../../platform/files/common/files.js';
import { IGitHubService } from '../../../../platform/github/common/githubService.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IExtensionHostService } from '../../../services/extensionHost/common/extensionHostService.js';
import { IExtensionService } from '../../../services/extensions/common/extensionService.js';
import { githubRemotes, readLocalRepositories } from '../../../services/github/common/localRepository.js';
import { IWorkingCopyService } from '../../../services/workingCopy/common/workingCopyService.js';
import type { IShareableItem, IShareProvider } from '../../share/common/share.js';

export class VscodeDevShareProvider implements IShareProvider {
	readonly id = 'copyVscodeDevLink';
	readonly label = localize('github.share.dev', 'Copy vscode.dev Link');
	readonly priority = 10;
	readonly selector = { scheme: 'file' };

	constructor(@IInstantiationService private readonly services: IInstantiationService) { }

	async provideShare(item: IShareableItem, token: CancellationToken): Promise<URI | undefined> {
		const url = await this.services.invokeFunction(createGitHubShareLink, { target: 'vscodeDev', permalink: false }, item.resourceUri, item.selection, token);
		return url ? URI.parse(url) : undefined;
	}
}

/** The generic Share action and the dedicated GitHub commands use the same publication checks. */
export async function createGitHubShareLink(
	accessor: ServicesAccessor,
	action: { target: 'vscodeDev' | 'gitHub'; permalink: boolean; },
	resource: URI | undefined,
	range: Selection | undefined,
	token: CancellationToken,
): Promise<string | undefined> {
	const gitHost = accessor.get(IExtensionHostService);
	const extensions = accessor.get(IExtensionService);
	const commands = accessor.get(ICommandService);
	const quick = accessor.get(IQuickInputService);
	const dialogs = accessor.get(IDialogService);
	const github = accessor.get(IGitHubService);
	const workingCopies = accessor.get(IWorkingCopyService);
	const files = accessor.get(IFileService);
	await gitHost.start();
	await extensions.activateByEvent('onCommand:git.getRepositoryContexts');
	if (token.isCancellationRequested) return;
	const repositories = await readLocalRepositories(commands);
	if (token.isCancellationRequested) return;
	let checkout = resource
		? repositories.filter(repository => extUri.isEqualOrParent(resource, repository.root)).sort((a, b) => b.root.path.length - a.root.path.length)[0]
		: (await quick.pick(repositories.map(repository => ({ label: repository.label, description: repository.root.fsPath, repository })),
			{ placeHolder: localize('github.share.checkout', 'Choose a repository to share') }, token))?.repository;
	if (!checkout && (!resource || token.isCancellationRequested)) return;
	if (!checkout) throw new Error(localize('github.share.noCheckout', 'Open a file in a Git repository to share a link.'));
	const checkoutId = checkout.id;
	const remotes = githubRemotes(checkout);
	if (!remotes.length) {
		if ((await dialogs.confirm({ message: localize('github.share.publish', 'Publish this repository on GitHub before sharing?') })).confirmed && !token.isCancellationRequested) await commands.executeCommand('github.publish');
		return;
	}
	const remote = remotes.length === 1 || checkout.head.upstream?.name.startsWith(`${remotes[0]!.name}/`)
		? remotes[0]
		: (await quick.pick(remotes.map(remote => ({
			label: remote.name, description: `${remote.identity!.host}/${remote.identity!.owner}/${remote.identity!.repository}`, remote,
		})), { placeHolder: localize('github.share.remote', 'Choose a GitHub remote') }, token))?.remote;
	if (token.isCancellationRequested || !remote?.identity) return;
	if (checkout.head.type === 'branch' && !checkout.head.upstream?.name.startsWith(`${remote.name}/`)) {
		if (!(await dialogs.confirm({ message: localize('github.share.publishBranch', 'Publish the current branch before sharing?') })).confirmed || token.isCancellationRequested) return;
		await commands.executeCommand('git.executeRepositoryCommand', checkout.id, { kind: 'publishBranch', remote: remote.name, name: checkout.head.name, branch: checkout.head.name, expectedHead: checkout.head.objectId });
	} else if ((checkout.head.upstream?.ahead ?? 0) > 0) {
		if (!(await dialogs.confirm({ message: localize('github.share.push', 'Push local commits before sharing?') })).confirmed || token.isCancellationRequested) return;
		await commands.executeCommand('git.push', checkout.id);
	}
	checkout = (await readLocalRepositories(commands)).find(repository => repository.id === checkoutId);
	if (token.isCancellationRequested) return;
	if (checkout?.head.upstream && checkout.head.upstream.behind > 0 && !action.permalink) {
		if (!(await dialogs.confirm({ message: localize('github.share.pull', 'Pull remote commits before sharing a link to the branch?') })).confirmed || token.isCancellationRequested) return;
		await commands.executeCommand('git.pull', checkout.id);
		checkout = (await readLocalRepositories(commands)).find(repository => repository.id === checkoutId);
		if (checkout?.head.upstream && checkout.head.upstream.behind > 0) throw new Error(localize('github.share.behind', 'The local branch is still behind the remote. Pull the latest changes before sharing.'));
	}
	if (token.isCancellationRequested || !checkout) return;
	if (!checkout.head.objectId) throw new Error(localize('github.share.commitRequired', 'Create and publish a commit before sharing a link.'));
	if (checkout.head.type === 'branch' && (!checkout.head.upstream?.name.startsWith(`${remote.name}/`) || checkout.head.upstream.ahead > 0)) throw new Error(localize('github.share.unpublished', 'The branch still has unpublished commits. Publish or push it before sharing.'));
	if ((checkout.uncommittedChanges ?? 0) > 0 || resource && workingCopies.get(resource).some(copy => copy.isDirty)) {
		if (!(await dialogs.confirm({ message: localize('github.share.dirty', 'Copy a link to the committed version?'), detail: localize('github.share.dirtyDetail', 'Local changes are not included. Line numbers may differ from the published file.'), primaryButton: localize('github.share.copyAnyway', 'Continue') })).confirmed || token.isCancellationRequested) return;
	}
	const file = resource && resource.path !== checkout.root.path ? resource.path.slice(checkout.root.path.replace(/\/$/, '').length + 1) : undefined;
	const directory = resource ? (await files.stat(resource)).kind === FileKind.Directory : false;
	if (token.isCancellationRequested) return;
	const selection = directory ? undefined : range;
	return github.shareLink({
		repository: { host: remote.identity.host, owner: remote.identity.owner, name: remote.identity.repository },
		reference: action.permalink || checkout.head.type !== 'branch' ? checkout.head.objectId : checkout.head.upstream!.name.slice(remote.name.length + 1),
		referenceKind: action.permalink || checkout.head.type !== 'branch' ? 'commit' : 'branch', target: action.target,
		...(file ? { path: file, pathKind: directory ? 'directory' as const : 'file' as const } : {}),
		...(file && selection ? { lines: { start: selection.startLineNumber, end: selection.endLineNumber - (selection.endColumn === 1 && selection.endLineNumber > selection.startLineNumber ? 1 : 0) } } : {}),
	});
}
