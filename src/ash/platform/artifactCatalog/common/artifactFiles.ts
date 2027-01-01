import { isUUID } from '../../../base/common/uuid.js';
import { Schemas } from '../../../base/common/network.js';
import { extUriBiasedIgnorePathCase } from '../../../base/common/resources.js';
import { isWindows } from '../../../base/common/platform.js';
import { win32, posix } from '../../../base/common/path.js';
import { URI } from '../../../base/common/uri.js';
import { ConfigurationScope, Extensions, type IConfigurationRegistry } from '../../configuration/common/configurationRegistry.js';
import { Registry } from '../../registry/common/platform.js';

export const artifactFilesChannel = 'artifactFiles';
export const artifactFilesLocation = 'sessions.artifacts.storageLocation';
export const artifactFolder = 'Artifacts';

/** Resolve the same profile mount for reads and writer reservations. */
export function mountedArtifactPackage(resource: URI, home: URI): URI | undefined {
	const logicalRoot = artifactFilesRoot(URI.from({ scheme: Schemas.vscodeUserData, path: '/user' }));
	if (!isArtifactDirectory(resource, logicalRoot)) return undefined;
	return URI.joinPath(artifactFilesRoot(home), resource.path.slice(logicalRoot.path.length + 1));
}

/** A workspace draft lives directly under Artifacts. Library entries also have a kind segment. */
export function isArtifactDirectory(resource: URI, root: URI): boolean {
	if (resource.query || resource.fragment || !extUriBiasedIgnorePathCase.isEqualOrParent(resource, root)) return false;
	const parts = resource.path.slice(root.path.length + 1).split('/');
	return (parts.length === 1 || parts.length === 2 && /^[a-z][a-z0-9-]*$/u.test(parts[0])) && isUUID(parts[parts.length - 1]);
}

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration<string>({
	key: artifactFilesLocation,
	defaultValue: '',
	scope: ConfigurationScope.APPLICATION_MACHINE,
	parse(value: unknown) {
		const path = isWindows ? win32 : posix;
		if (value === '' || typeof value === 'string' && !value.includes('\0') && path.isAbsolute(value) && path.basename(value) === artifactFolder) return value;
		throw new TypeError('Expected an absolute Artifacts directory');
	},
});

export function artifactFilesRoot(profile: URI, configured?: string): URI {
	return configured ? URI.file(configured) : URI.joinPath(profile, artifactFolder);
}
