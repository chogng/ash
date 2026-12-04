import index from '../../../../../../.build/builtin/extensionDeclarations.json' with { type: 'json' };

export interface BuiltinExtensionDeclaration {
	readonly packageSha256: string;
	readonly manifestSha256: string;
	readonly manifest: unknown;
	readonly messages: Readonly<Record<string, string>>;
}

/** Package-owned declaration inputs generated with the renderer bundle. */
export const builtinExtensionDeclarations: Readonly<Record<string, BuiltinExtensionDeclaration>> = index;
