import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { type LanguageFeatureRegistry } from '../../../common/languageFeatureRegistry.js';
import { SignatureHelpTriggerKind, isLanguageFeatureRequestCurrent, type SignatureHelp, type SignatureHelpProvider, type LanguageParameterHintsRequest, type ParameterInformation } from '../../../common/languages.js';

export const Context = {
	Visible: new RawContextKey<boolean>('parameterHintsVisible', false),
	MultipleSignatures: new RawContextKey<boolean>('parameterHintsMultipleSignatures', false),
};

/** Tries matching providers in priority order using one versioned editor request. */
export async function provideSignatureHelp(
	registry: LanguageFeatureRegistry<SignatureHelpProvider>,
	request: LanguageParameterHintsRequest,
	onError: (error: unknown) => void,
): Promise<SignatureHelp | undefined> {
	for (const provider of registry.ordered(request.model)) {
		if (!isLanguageFeatureRequestCurrent(request)) return undefined;
		if (request.context.triggerKind === SignatureHelpTriggerKind.TriggerCharacter && request.context.triggerCharacter !== undefined
			&& !provider.signatureHelpTriggerCharacters?.includes(request.context.triggerCharacter)
			&& !(request.context.isRetrigger && provider.signatureHelpRetriggerCharacters?.includes(request.context.triggerCharacter))) {
			continue;
		}
		try {
			using value = await provider.provideSignatureHelp(request.model, request.position, request.token, request.context);
			if (!isLanguageFeatureRequestCurrent(request)) return undefined;
			if (value) {
				const hints = normalizeParameterHints(value.value);
				if (hints.signatures.length > 0) return hints;
			}
		} catch (error) {
			if (isLanguageFeatureRequestCurrent(request)) onError(error);
		}
	}
	return undefined;
}

function normalizeParameterHints(value: SignatureHelp): SignatureHelp {
	if (!value || typeof value !== 'object' || !Array.isArray(value.signatures)) {
		throw new TypeError('Parameter hints signatures must be an array');
	}
	validateActiveIndex(value.activeSignature, value.signatures.length);
	const signatures = value.signatures.map(signature => {
		if (!signature || typeof signature.label !== 'string' || !Array.isArray(signature.parameters)
			|| (signature.documentation !== undefined && typeof signature.documentation !== 'string' && typeof signature.documentation?.value !== 'string')) {
			throw new TypeError('Parameter hints must contain a label, parameters and optional text documentation');
		}
		validateActiveIndex(signature.activeParameter, signature.parameters.length);
		const parameters = signature.parameters.map((parameter: ParameterInformation) => {
			if (!parameter || (typeof parameter.label !== 'string' && (!Array.isArray(parameter.label) || parameter.label.length !== 2 || !parameter.label.every(Number.isInteger) || parameter.label[0] < 0 || parameter.label[0] > parameter.label[1] || parameter.label[1] > signature.label.length))
				|| (parameter.documentation !== undefined && typeof parameter.documentation !== 'string' && typeof parameter.documentation?.value !== 'string')) {
				throw new TypeError('Invalid parameter label or documentation');
			}
			return Object.freeze({ label: parameter.label, documentation: parameter.documentation });
		});
		return Object.freeze({
			label: signature.label,
			documentation: signature.documentation,
			parameters: Object.freeze(parameters),
			activeParameter: signature.activeParameter,
		});
	});
	validateActiveIndex(value.activeParameter, signatures[value.activeSignature]?.parameters.length ?? 0);
	return Object.freeze({ signatures: Object.freeze(signatures), activeSignature: value.activeSignature, activeParameter: value.activeParameter });
}

function validateActiveIndex(index: number | undefined, length: number): void {
	if (index !== undefined && (!Number.isInteger(index) || index < 0 || index >= Math.max(1, length))) {
		throw new TypeError('Parameter hints active index is outside the returned signatures or parameters');
	}
}
