// Shared Web Crypto surface consumed by common code and HPKE declarations.
type KeyUsage = 'decrypt' | 'deriveBits' | 'deriveKey' | 'encrypt' | 'sign' | 'unwrapKey' | 'verify' | 'wrapKey';

interface KeyAlgorithm {
	name: string;
}

interface CryptoKey {
	readonly algorithm: KeyAlgorithm;
	readonly extractable: boolean;
	readonly type: 'private' | 'public' | 'secret';
	readonly usages: KeyUsage[];
}

interface CryptoKeyPair {
	privateKey: CryptoKey;
	publicKey: CryptoKey;
}

interface HmacKeyGenParams extends KeyAlgorithm {
	hash: string | KeyAlgorithm;
	length?: number;
}

interface JsonWebKey {
	alg?: string;
	crv?: string;
	d?: string;
	dp?: string;
	dq?: string;
	e?: string;
	ext?: boolean;
	k?: string;
	key_ops?: string[];
	kty?: string;
	n?: string;
	oth?: { d?: string; r?: string; t?: string }[];
	p?: string;
	q?: string;
	qi?: string;
	use?: string;
	x?: string;
	y?: string;
}

interface SubtleCrypto {
	digest(algorithm: string, data: ArrayBufferView | ArrayBuffer): Promise<ArrayBuffer>;
}

interface Crypto {
	getRandomValues<T extends Uint8Array>(array: T): T;
	randomUUID(): `${string}-${string}-${string}-${string}-${string}`;
	readonly subtle: SubtleCrypto;
}

declare var crypto: Crypto;
