export function isArtifactEmailLink(value: unknown): value is string {
	return typeof value === 'string' && value.length <= 2048 && /^mailto:[^\s<>\u0000-\u001f]+$/iu.test(value);
}

/** Web addresses accepted by stored links, the editor, playback and public output. */
export function isArtifactWebLink(value: unknown): value is string {
	if (typeof value !== 'string' || value.length > 2048 || !/^https?:\/\//iu.test(value) || /[\u0000-\u001f]/u.test(value)) return false;
	try {
		const url = new URL(value);
		return !url.username && !url.password;
	} catch { return false; }
}
