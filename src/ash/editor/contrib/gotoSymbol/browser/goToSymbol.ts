import { type CancellationToken } from '../../../../base/common/cancellation.js';
import { onUnexpectedExternalError } from '../../../../base/common/errors.js';
import { type LanguageFeatureRegistry } from '../../../common/languageFeatureRegistry.js';
import { createLanguageFeatureRequest, isLanguageFeatureRequestCurrent, type ProviderResult, type Definition, type LocationLink, type LanguageLocationRequest, type DefinitionProvider, type DeclarationProvider, type ImplementationProvider, type TypeDefinitionProvider, type ReferenceProvider } from '../../../common/languages.js';
import { type TextModel } from '../../../common/model/textModel.js';
import { type Position } from '../../../common/core/position.js';
import { Range } from '../../../common/core/range.js';

async function collect<T>(
	registry: LanguageFeatureRegistry<T>,
	model: TextModel,
	position: Position,
	recursive: boolean,
	token: CancellationToken,
	provide: (provider: T, request: LanguageLocationRequest) => ProviderResult<Definition>,
	onError: (error: unknown) => void,
): Promise<LocationLink[]> {
	const request = { ...createLanguageFeatureRequest(model, model.getLanguageId(), token), resource: model.uri, position };
	const results: LocationLink[] = [];
	for (const provider of registry.ordered(model, recursive)) {
		if (!isLanguageFeatureRequestCurrent(request)) { return []; }
		try {
			const value = await provide(provider, request);
			const locations: readonly LocationLink[] = !value ? [] : Array.isArray(value) ? value : [value as LocationLink];
			if (!isLanguageFeatureRequestCurrent(request)) { return []; }
			for (const location of locations) {
				const range = Range.lift(location.range);
				const targetSelectionRange = location.targetSelectionRange && Range.lift(location.targetSelectionRange);
				if (targetSelectionRange && !range.containsRange(targetSelectionRange)) {
					throw new RangeError('Symbol selection must be contained by its target range');
				}
				results.push({ uri: location.uri, originSelectionRange: location.originSelectionRange, range, targetSelectionRange });
			}
		} catch (error) {
			if (!token.isCancellationRequested) { onError(error); }
		}
	}
	return results;
}

export function getDefinitionsAtPosition(
	registry: LanguageFeatureRegistry<DefinitionProvider>,
	model: TextModel,
	position: Position,
	recursive: boolean,
	token: CancellationToken,
	onError: (error: unknown) => void = onUnexpectedExternalError,
): Promise<LocationLink[]> {
	return collect(registry, model, position, recursive, token, (provider, request) => provider.provideDefinition(request.model, request.position, request.token), onError);
}

export function getDeclarationsAtPosition(
	registry: LanguageFeatureRegistry<DeclarationProvider>,
	model: TextModel,
	position: Position,
	recursive: boolean,
	token: CancellationToken,
	onError: (error: unknown) => void = onUnexpectedExternalError,
): Promise<LocationLink[]> {
	return collect(registry, model, position, recursive, token, (provider, request) => provider.provideDeclaration(request.model, request.position, request.token), onError);
}

export function getImplementationsAtPosition(
	registry: LanguageFeatureRegistry<ImplementationProvider>,
	model: TextModel,
	position: Position,
	recursive: boolean,
	token: CancellationToken,
	onError: (error: unknown) => void = onUnexpectedExternalError,
): Promise<LocationLink[]> {
	return collect(registry, model, position, recursive, token, (provider, request) => provider.provideImplementation(request.model, request.position, request.token), onError);
}

export function getTypeDefinitionsAtPosition(
	registry: LanguageFeatureRegistry<TypeDefinitionProvider>,
	model: TextModel,
	position: Position,
	recursive: boolean,
	token: CancellationToken,
	onError: (error: unknown) => void = onUnexpectedExternalError,
): Promise<LocationLink[]> {
	return collect(registry, model, position, recursive, token, (provider, request) => provider.provideTypeDefinition(request.model, request.position, request.token), onError);
}

export function getReferencesAtPosition(
	registry: LanguageFeatureRegistry<ReferenceProvider>,
	model: TextModel,
	position: Position,
	compact: boolean,
	recursive: boolean,
	token: CancellationToken,
	onError: (error: unknown) => void = onUnexpectedExternalError,
): Promise<LocationLink[]> {
	return collect(registry, model, position, recursive, token, (provider, request) => provider.provideReferences(request.model, request.position, { includeDeclaration: !compact }, request.token), onError);
}
