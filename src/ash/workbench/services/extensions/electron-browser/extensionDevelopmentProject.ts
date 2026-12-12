import { isWindows } from '../../../../base/common/platform.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { throwIfCancelled } from '../../../../base/common/cancellation.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { isPackagePath } from '../../../../platform/extensions/common/extensionValidator.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { INativeHostService } from '../../../common/services.js';

// Keep the SDK declarations outside the signed/hashed source directory.
const sdkTypes = import.meta.glob('../../../../../../sdk/typescript/index.d.ts', { query: '?raw', import: 'default' }) as Record<string, () => Promise<string>>;
const rustSources = import.meta.glob([
	'../../../../../../examples/extensions/rust-tool/.gitignore',
	'../../../../../../examples/extensions/rust-tool/.vscode/tasks.json',
	'../../../../../../examples/extensions/rust-tool/Cargo.toml',
	'../../../../../../examples/extensions/rust-tool/Cargo.lock',
	'../../../../../../examples/extensions/rust-tool/src/main.rs',
	'../../../../../../examples/extensions/rust-tool/xtask/Cargo.toml',
	'../../../../../../examples/extensions/rust-tool/xtask/src/main.rs',
], { query: '?raw', import: 'default', exhaustive: true }) as Record<string, () => Promise<string>>;

export async function createDevelopmentProject(accessor: ServicesAccessor, folderUri: unknown, templates: unknown, toolchain: unknown, reviewed?: { name: string; signal: AbortSignal; }) {
	const workspace = accessor.get(IWorkspaceContextService);
	const files = accessor.get(IFileService);
	const dialogs = accessor.get(IDialogService);
	const host = accessor.get(INativeHostService);
	const trust = accessor.get(IWorkspaceTrustManagementService);
	const folder = workspace.getWorkspace().folders.find(entry => entry.uri.toString() === folderUri);
	if (!folder || folder.uri.scheme !== 'file' || folder.uri.authority || !trust.isWorkspaceTrusted()) {
		throw new Error(localize('extensionDevelopment.folder', 'Open a trusted local folder to run an extension.'));
	}
	if (!templates || typeof templates !== 'object' || Array.isArray(templates)) throw new TypeError('Invalid project template');
	const entries = Object.entries(templates);
	if (!entries.length || entries.length > 32 || entries.some(([path, text]) =>
		!isPackagePath(path) || !(path === '.vscode/launch.json' || path.startsWith('extension/')) || typeof text !== 'string' || text.length > 65536)) {
		throw new TypeError('Invalid template file');
	}
	if (toolchain === 'rust') {
		// Only ship the built-in Cargo tasks. A caller cannot inject a workspace task.
		for (const [path, read] of Object.entries(rustSources)) {
			entries.push([path.split('/rust-tool/')[1]!, await read()]);
		}
	} else if (toolchain !== undefined && toolchain !== null) {
		throw new TypeError('Unknown extension toolchain');
	}
	if (entries.some(([file]) => file === 'extension/package.json')) {
		const typescript = entries.some(([file]) => file.endsWith('.ts'));
		const readDeclarations = Object.values(sdkTypes)[0];
		entries.push(['types/ash-sdk.d.ts', await readDeclarations()]);
		entries.push([typescript ? 'tsconfig.json' : 'jsconfig.json', JSON.stringify({
			compilerOptions: {
				target: 'ES2022', module: 'NodeNext',
				...(typescript ? { erasableSyntaxOnly: true, allowImportingTsExtensions: true, verbatimModuleSyntax: true } : { allowJs: true, checkJs: true }),
				strict: true, noEmit: true, paths: { '@ash/sdk': ['./types/ash-sdk.d.ts'] },
			},
			include: [typescript ? 'extension/**/*.ts' : 'extension/**/*.js', 'types/**/*.d.ts'],
		}, null, 2) + '\n']);
	}
	let name = reviewed?.name;
	if (name === undefined) {
		const input = await dialogs.input({
			title: localize('extensionDevelopment.create', 'Create Ash Extension'),
			message: localize('extensionDevelopment.createFolder', 'Create a new extension project in {0} and open it in a new window.', folder.uri.fsPath),
			inputs: [{ placeholder: 'my-extension' }],
			primaryButton: localize('extensionDevelopment.createOpen', 'Create and Open'),
		});
		if (!input.confirmed) return;
		name = input.values?.[0]?.trim() ?? '';
	}
	if (name.length > 48 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u.test(name)) throw new Error(localize('extensionDevelopment.name', 'Start with a lowercase letter. Use up to 48 lowercase letters or digits separated by single hyphens.'));
	const checkActive = () => {
		if (reviewed) throwIfCancelled(reviewed.signal);
		if (!trust.isWorkspaceTrusted() || workspace.getWorkspaceFolder(folder.uri)?.id !== folder.id) {
			throw new Error(localize('extensionDevelopment.folder', 'Open a trusted local folder to run an extension.'));
		}
	};
	checkActive();
	const destination = URI.joinPath(folder.uri, name);
	const staging = URI.joinPath(folder.uri, '.ash-extension-' + crypto.randomUUID());
	await files.createDirectory(staging);
	try {
		const directories = new Set<string>();
		for (const [template, content] of entries) {
			checkActive();
			const path = template.replaceAll('__extension_name__', name);
			const parts = path.split('/');
			let directory = staging;
			for (const part of parts.slice(0, -1)) {
				directory = URI.joinPath(directory, part);
				if (!directories.has(directory.path)) {
					await files.createDirectory(directory);
					directories.add(directory.path);
				}
			}
			const bytes = new TextEncoder().encode((content as string).replaceAll('__extension_name__', name).replaceAll('__exe_suffix__', isWindows ? '.exe' : ''));
			await files.writeFileBytes(URI.joinPath(staging, path), bytes);
		}
		checkActive();
		await files.rename(staging, destination, 'error');
	} catch (error) {
		await files.delete(staging, 'ignore', 'recursive');
		throw error;
	}
	// Keep the initiating chat in focus for edits and follow-up approvals.
	if (reviewed) return { status: 'created', directory: destination.fsPath, id: 'local/' + name };
	checkActive();
	await host.openWorkspace(destination.fsPath, true);
}
