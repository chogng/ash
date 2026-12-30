import { copyHostOutput } from './host.ts';
import { packager } from '@electron/packager';
import { writeApplicationChecksums } from './host.ts';
import { ignoreApplicationFile, prepareProductionDependencyWorkspace, productionDependencyDeployOptions } from './packageApplication.ts';
import { pruneElectronLocales } from './packageLocales.ts';
import { disableElectronNodeInspector } from './packageFuses.ts';
import { prepareElectronAddons } from './addons.ts';
import { spawn } from 'node:child_process';
import { constants, copyFile, cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { AshApplicationId } from '../../src/ash/code/common/application.ts';
import { APP_SERVER_PROTOCOL_MAJOR, APP_SERVER_SCHEMA_HASH } from '../../.build/protocol/typescript/protocol.ts';

const repositoryRoot = resolve(import.meta.dirname, '../..');
const appRoot = repositoryRoot;
const buildRoot = join(repositoryRoot, '.build', 'desktop');
const outputRoot = join(repositoryRoot, 'dist');
const arch = 'arm64';
const target = 'aarch64-apple-darwin';

if (process.platform !== 'darwin' || process.arch !== arch) throw new Error('macOS packaging requires an Apple Silicon Mac');
const options = parseOptions(process.argv.slice(2));
const remoteRelease = options.remoteRelease ?? process.env.ASH_REMOTE_RELEASE_BINDING;
if (!remoteRelease) throw new Error('Remote release binding is required: --remote-release FILE or ASH_REMOTE_RELEASE_BINDING');
const signingIdentity = process.env.ASH_MACOS_SIGNING_IDENTITY;
const adHoc = signingIdentity === '-';
const updatePublicKey = process.env.ASH_UPDATE_PUBLIC_KEY;
if (!updatePublicKey || !/^[a-fA-F0-9]{64}$/u.test(updatePublicKey)) throw new Error('ASH_UPDATE_PUBLIC_KEY must be a 64-digit Ed25519 public key');
if (!options.unsigned && !signingIdentity) throw new Error('ASH_MACOS_SIGNING_IDENTITY is required; use --unsigned only for local testing');
const destination = options.output ?? outputRoot;
const bundlePath = join(destination, `Ash-darwin-${arch}`, 'Ash.app');
if (await exists(bundlePath)) throw new Error(`Bundle already exists: ${bundlePath}`);

await runPnpm(['build:package']);
await mkdir(buildRoot, { recursive: true });
const stage = await mkdtemp(join(buildRoot, 'package-darwin-'));
try {
	const appStage = join(stage, 'app');
	const dependencySource = join(stage, 'dependencies');
	await prepareProductionDependencyWorkspace(repositoryRoot, dependencySource);
	await runPnpm([...productionDependencyDeployOptions, appStage], dependencySource);
	const metadata = JSON.parse(await readFile(join(appStage, 'package.json'), 'utf8'));
	metadata.main = 'dist/main/src/main.js';
	await writeFile(join(appStage, 'package.json'), `${JSON.stringify(metadata, null, 2)}\n`);
	for (const part of ['main', 'preload', 'renderer']) {
		if (part === 'main') await copyHostOutput(join(buildRoot, part), join(appStage, 'dist', part), { bundle: true });
		else await cp(join(buildRoot, part), join(appStage, 'dist', part), { recursive: true });
	}
	await cp(join(repositoryRoot, 'resources', 'tray'), join(appStage, 'resources', 'tray'), { recursive: true });
	await cp(join(repositoryRoot, 'build', 'code', 'install.sh'), join(appStage, 'resources', 'cli', 'install.sh'));
	await mkdir(join(appStage, 'resources', 'darwin'), { recursive: true });
	await cp(join(repositoryRoot, 'resources', 'darwin', 'ash.png'), join(appStage, 'resources', 'darwin', 'ash.png'));
	const electronMetadata = JSON.parse(await readFile(join(appRoot, 'node_modules', 'electron', 'package.json'), 'utf8'));
	await prepareElectronAddons(appStage);
	await writeApplicationChecksums(appStage);

	const sourceBackend = options.backendPackage ?? join(stage, 'backend');
	if (!options.backendPackage) {
		await run(process.env.PYTHON ?? 'python3', [
			'-B', join(repositoryRoot, 'build', 'app_server.py'),
			'--target', target,
			'--javascript-runtime', 'host-provided-node',
			'--media-distribution', 'bundled',
			'--electron-version', electronMetadata.version,
			'--package-dir', sourceBackend,
			'--capability-archive-dir', join(repositoryRoot, '.build', 'releases'),
		], repositoryRoot);
	}
	const backend = join(stage, 'desktop-backend');
	const icuResource = 'Electron.app/Contents/Frameworks/Electron Framework.framework/Resources/icudtl.dat';
	const electronIcu = join(appRoot, 'node_modules', 'electron', 'dist', icuResource);
	await run(process.env.PYTHON ?? 'python3', [
		'-B', join(repositoryRoot, 'build', 'desktop', 'package_runtime.py'),
		'--source', sourceBackend, '--output', backend, '--electron-version', electronMetadata.version,
		'--electron-icu', electronIcu,
		'--remote-release', resolve(remoteRelease), '--strip-pdfium-symbols',
	], repositoryRoot);
	await validateBackend(backend, electronMetadata.version);
	const updateArtifact = join(stage, 'update-host.json');
	await run(process.env.PYTHON ?? 'python3', [
		'-B', join(repositoryRoot, 'build', 'release', 'symbols.py'), 'build-update-host',
		'--target', target, '--artifact-file', updateArtifact,
	], repositoryRoot);
	const updateHost: string = JSON.parse(await readFile(updateArtifact, 'utf8')).binary;
	const updateBin = join(stage, 'bin');
	await cp(join(backend, 'bin'), updateBin, { recursive: true });
	await cp(updateHost, join(updateBin, 'ash-update-host'), { errorOnExist: true, force: false });
	if (process.env.ASH_SYMBOLS_DIR) {
		await run(process.env.PYTHON ?? 'python3', [
			'-B', join(repositoryRoot, 'build', 'release', 'symbols.py'), 'collect',
			'--binary', updateHost,
			'--staged', join(updateBin, 'ash-update-host'), '--target', target,
		], repositoryRoot);
	}
	const updateKeyFile = join(stage, 'update-public-key');
	await writeFile(updateKeyFile, `${updatePublicKey.toLowerCase()}\n`, { flag: 'wx' });
	const resources = [...(await readdir(backend)).filter(entry => entry !== '.lease' && entry !== 'bin').map(entry => join(backend, entry)), updateBin, updateKeyFile];
	await mkdir(destination, { recursive: true });
	const packages = await packager({
		dir: appStage,
		out: destination,
		name: 'Ash',
		executableName: 'Ash',
		appBundleId: AshApplicationId,
		platform: 'darwin',
		protocols: [{ name: 'Ash links', schemes: ['ash'] }],
		arch,
		electronVersion: electronMetadata.version,
		icon: [
			join(repositoryRoot, 'resources', 'darwin', 'ash.icns'),
			join(repositoryRoot, 'resources', 'darwin', 'ash.icon'),
		],
		asar: false,
		prune: false,
		derefSymlinks: true,
		extraResource: resources,
		...(options.unsigned ? {} : {
			osxSign: adHoc ? {
				identity: '-', identityValidation: false, preAutoEntitlements: false,
				optionsForFile: () => ({ hardenedRuntime: false, timestamp: 'none' }),
			} : { identity: signingIdentity! }
		}),
		ignore: path => ignoreApplicationFile(path),
		afterExtract: [async extracted => {
			// Packager extracts a separate distribution from the one used to build the host.
			if (!(await readFile(join(extracted.buildPath, icuResource))).equals(await readFile(electronIcu))) {
				throw new Error('Packaged Electron ICU differs from the Desktop build input');
			}
			await pruneElectronLocales(extracted);
			await disableElectronNodeInspector(extracted, options.unsigned);
		}],
	});
	if (packages.length !== 1 || resolve(packages[0]) !== dirname(bundlePath)) throw new Error('Electron packager returned an unexpected bundle path');
	for (const file of [
		'Contents/MacOS/Ash',
		'Contents/Resources/app/package.json',
		'Contents/Resources/app/dist/main/src/main.js',
		'Contents/Resources/app/dist/preload/src/ash/base/parts/sandbox/electron-browser/preload.cjs',
		'Contents/Resources/app/dist/renderer/ash/electron-browser/workbench/workbench.html',
		'Contents/Resources/app/resources/darwin/ash.png',
		'Contents/Resources/app/resources/tray/ash-black-18.png',
		'Contents/Resources/app/resources/tray/ash-black-27.png',
		'Contents/Resources/app/resources/tray/ash-black-36.png',
		'Contents/Resources/Assets.car',
		'Contents/Resources/ash-package.json',
		'Contents/Resources/bin/ash-app-server',
		'Contents/Resources/bin/ash-update-host',
		'Contents/Resources/update-public-key',
	]) await lstat(join(bundlePath, file));
	if (!(await readFile(join(bundlePath, 'Contents', 'Resources', 'electron.icns'))).equals(await readFile(join(repositoryRoot, 'resources', 'darwin', 'ash.icns')))) {
		throw new Error('The packaged macOS Dock icon does not match Ash artwork');
	}
	if (!options.unsigned) {
		// Refresh the signed backend in its own staging tree. Contents/Resources also
		// contains Electron's application and assets, which have a separate manifest.
		const signedResources = join(bundlePath, 'Contents', 'Resources');
		const backendManifest = join(backend, 'ash-package.json');
		const { files } = JSON.parse(await readFile(backendManifest, 'utf8'));
		for (const relative of Object.keys(files)) {
			await copyFile(join(signedResources, relative), join(backend, relative), constants.COPYFILE_FICLONE);
		}
		await run(process.env.PYTHON ?? 'python3', [
			'-B', join(repositoryRoot, 'build', 'sign.py'),
			'--package-dir', backend, '--target', target, '--verify-only',
		], repositoryRoot);
		await copyFile(backendManifest, join(signedResources, 'ash-package.json'));
		// Packager has signed nested Mach-O files, including the Rust host helpers.
		// Hash their final bytes before sealing the updated package.json in the app.
		await writeApplicationChecksums(join(bundlePath, 'Contents', 'Resources', 'app'));
		const signatureOptions = adHoc ? ['--timestamp=none'] : ['--timestamp', '--options', 'runtime'];
		await run('codesign', ['--force', '--sign', signingIdentity!, ...signatureOptions, '--preserve-metadata=entitlements,requirements,flags', bundlePath], repositoryRoot);
		await run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', bundlePath], repositoryRoot);
	}
	console.log(`Packaged macOS application: ${bundlePath}`);
} finally {
	const [root, directory] = await Promise.all([realpath(buildRoot), realpath(stage)]);
	if (dirname(directory) !== root || !basename(directory).startsWith('package-darwin-')) throw new Error(`Packaging stage is outside the build directory: ${directory}`);
	await rm(directory, { recursive: true, force: true });
}

function parseOptions(args: readonly string[]): { readonly backendPackage?: string; readonly output?: string; readonly remoteRelease?: string; readonly unsigned: boolean; } {
	let backendPackage: string | undefined;
	let output: string | undefined;
	let unsigned = false;
	let remoteRelease: string | undefined;
	for (let index = 0; index < args.length; index++) {
		const option = args[index];
		if (option === '--unsigned' && !unsigned) { unsigned = true; continue; }
		if (option === '--backend-package' && !backendPackage && args[index + 1]) { backendPackage = resolve(args[++index]!); continue; }
		if (option === '--output' && !output && args[index + 1]) { output = resolve(args[++index]!); continue; }
		if (option === '--remote-release' && !remoteRelease && args[index + 1]) { remoteRelease = resolve(args[++index]!); continue; }
		throw new Error(`Invalid macOS package option: ${option}`);
	}
	return { backendPackage, output, remoteRelease, unsigned };
}

async function validateBackend(path: string, electronVersion: string): Promise<void> {
	const metadata = JSON.parse(await readFile(join(path, 'ash-package.json'), 'utf8'));
	const application = JSON.parse(await readFile(join(appRoot, 'package.json'), 'utf8'));
	if (metadata.target !== target || metadata.javascriptRuntime?.kind !== 'hostProvidedNode'
		|| metadata.javascriptRuntime.electronVersion !== electronVersion || metadata.components?.node !== undefined
		|| metadata.components?.remoteServer !== undefined || typeof metadata.remoteRuntimeCatalog?.url !== 'string'
		|| metadata.layoutVersion !== 2 || metadata.version !== application.version
		|| metadata.entrypoint !== 'bin/ash-app-server'
		|| metadata.protocol?.major !== APP_SERVER_PROTOCOL_MAJOR
		|| metadata.protocol?.schemaHash !== APP_SERVER_SCHEMA_HASH
		|| typeof metadata.buildId !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(metadata.buildId)
		|| !/^[a-f0-9]{64}$/u.test(metadata.components?.appServer?.binarySha256)
		|| !/^[a-f0-9]{64}$/u.test(metadata.components?.appServerDaemon?.binarySha256)) {
		throw new Error(`Backend does not match this macOS desktop build: ${path}`);
	}
	await lstat(join(path, metadata.entrypoint));
	for (const relative of ['ash-resources/node', 'ash-resources/licenses/node', 'bin/ash-remote-server', 'ash-remote-runtimes']) {
		if (await exists(join(path, relative))) throw new Error(`Desktop backend contains a separately distributed runtime: ${relative}`);
	}
}

async function exists(path: string): Promise<boolean> {
	try { await lstat(path); return true; }
	catch (error) { if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return false; throw error; }
}

async function runPnpm(args: string[], cwd = repositoryRoot): Promise<void> {
	const pnpm = process.env.npm_execpath;
	if (!pnpm) throw new Error('Run macOS packaging through the pnpm package script');
	if (/\.[cm]?js$/iu.test(pnpm)) await run(process.execPath, [pnpm, ...args], cwd);
	else await run(pnpm, args, cwd);
}

async function run(program: string, args: string[], cwd: string): Promise<void> {
	await new Promise<void>((done, fail) => {
		const child = spawn(program, args, { cwd, stdio: 'inherit', windowsHide: true });
		child.once('error', fail);
		child.once('close', (code, signal) => code === 0 ? done() : fail(new Error(`${program} ${signal ? `stopped by ${signal}` : `exited with status ${code}`}`)));
	});
}
