import { isWindows } from '../../../base/common/platform.js';
import { win32, posix } from '../../../base/common/path.js';
import { URI } from '../../../base/common/uri.js';
import { ConfigurationScope, Extensions, type IConfigurationRegistry } from '../../configuration/common/configurationRegistry.js';
import { Registry } from '../../registry/common/platform.js';

export const artifactFilesChannel = 'artifactFiles';
export const artifactFilesLocation = 'sessions.artifacts.storageLocation';
export const artifactFolder = 'Artifacts';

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
