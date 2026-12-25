const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUUID(value: string): boolean {
	return uuidPattern.test(value);
}

function generateUuidFromRandomValues(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	bytes[6] = (bytes[6] & 0x0f) | 0x40;
	bytes[8] = (bytes[8] & 0x3f) | 0x80;

	let result = '';
	for (let i = 0; i < bytes.length; i++) {
		if (i === 4 || i === 6 || i === 8 || i === 10) {
			result += '-';
		}
		result += bytes[i].toString(16).padStart(2, '0');
	}
	return result;
}

export const generateUuid: () => string = typeof crypto.randomUUID === 'function'
	? crypto.randomUUID.bind(crypto)
	: generateUuidFromRandomValues;

/** Namespace should be 3 letters, e.g. `abc-<uuid>`. */
export function prefixedUuid(namespace: string): string {
	return `${namespace}-${generateUuid()}`;
}
