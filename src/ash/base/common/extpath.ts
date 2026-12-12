import { isWindows } from './platform.js';

/**
 * Projects supported verbatim drive and UNC names into URI spelling without consulting
 * the renderer OS. Device namespaces and names whose meaning would change stay opaque.
 */
export function windowsPathForUri(path: string): string | undefined {
	if (!/^[\\/]{2}[?.][\\/]/.test(path)) return path;
	if (!path.startsWith('\\\\?\\') || path.includes('/')) return undefined;
	const drive = /^\\\\\?\\[a-z]:\\/i.test(path);
	if (!drive && !/^\\\\\?\\UNC\\[^\\]+\\[^\\]+(?:\\|$)/i.test(path)) return undefined;
	const names = path.slice(drive ? 7 : 8).split('\\');
	if (names.at(-1) === '') names.pop();
	if (!names.every(name => isValidBasename(name, true))) return undefined;
	return drive ? path.slice(4) : '\\\\' + path.slice(8);
}

/** Checks one decoded filesystem name without interpreting it as a path. */
export function isValidBasename(name: string | null | undefined, isWindowsOS: boolean = isWindows): boolean {
	if (!name || name === '.' || name === '..' || /[\/\u0000]/.test(name)) {
		return false;
	}
	if (!isWindowsOS) {
		return true;
	}
	if (/[\\<>:"|?*\u0001-\u001f]/.test(name) || /[. ]$/.test(name)) {
		return false;
	}
	// Windows device aliases remain reserved when followed by an extension.
	const stem = name.split('.')[0].trimEnd().toUpperCase();
	return !/^(?:CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])$/.test(stem);
}
