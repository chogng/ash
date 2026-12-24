import type { IDisposable } from '../../../base/common/lifecycle.js';
import { createServiceIdentifier } from '../../../platform/instantiation/common/instantiation.js';
import { type LanguageFeatureRegistry, type LanguageCompletionProviderRegistry, type SyntaxProviderRegistry } from '../languageFeatureRegistry.js';
import type { LanguageSelector } from '../languageSelector.js';
import type * as languages from '../languages.js';

/** Provider registries shared by standalone callers and Workbench adapters. */
export interface ILanguageFeaturesService extends IDisposable {
	readonly _serviceBrand: undefined;
	readonly syntaxProvider: SyntaxProviderRegistry;
	readonly completionProvider: LanguageCompletionProviderRegistry;
	readonly codeActionProvider: LanguageFeatureRegistry<languages.CodeActionProvider>;
	readonly codeLensProvider: LanguageFeatureRegistry<languages.CodeLensProvider>;
	readonly documentSymbolProvider: LanguageFeatureRegistry<languages.DocumentSymbolProvider>;
	readonly documentFormattingEditProvider: LanguageFeatureRegistry<languages.DocumentFormattingEditProvider>;
	readonly documentRangeFormattingEditProvider: LanguageFeatureRegistry<languages.DocumentRangeFormattingEditProvider>;
	readonly onTypeFormattingEditProvider: LanguageFeatureRegistry<languages.OnTypeFormattingEditProvider>;
	readonly hoverProvider: LanguageFeatureRegistry<languages.HoverProvider>;
	readonly inlayHintsProvider: LanguageFeatureRegistry<languages.InlayHintsProvider>;
	readonly inlineCompletionsProvider: LanguageFeatureRegistry<languages.InlineCompletionsProvider>;
	readonly linkedEditingRangeProvider: LanguageFeatureRegistry<languages.LinkedEditingRangeProvider>;
	readonly linkProvider: LanguageFeatureRegistry<languages.LinkProvider>;
	readonly signatureHelpProvider: LanguageFeatureRegistry<languages.SignatureHelpProvider>;
	readonly renameProvider: LanguageFeatureRegistry<languages.RenameProvider>;
	readonly colorProvider: LanguageFeatureRegistry<languages.DocumentColorProvider>;
	readonly definitionProvider: LanguageFeatureRegistry<languages.DefinitionProvider>;
	readonly declarationProvider: LanguageFeatureRegistry<languages.DeclarationProvider>;
	readonly implementationProvider: LanguageFeatureRegistry<languages.ImplementationProvider>;
	readonly typeDefinitionProvider: LanguageFeatureRegistry<languages.TypeDefinitionProvider>;
	readonly referenceProvider: LanguageFeatureRegistry<languages.ReferenceProvider>;
	readonly workspaceSymbolProvider: LanguageFeatureRegistry<languages.IWorkspaceSymbolProvider>;
	readonly callHierarchyProvider: LanguageFeatureRegistry<languages.CallHierarchyProvider>;
	readonly typeHierarchyProvider: LanguageFeatureRegistry<languages.TypeHierarchyProvider>;
	readonly documentSemanticTokensProvider: LanguageFeatureRegistry<languages.DocumentSemanticTokensProvider>;
	readonly foldingRangeProvider: LanguageFeatureRegistry<languages.FoldingRangeProvider>;
	readonly selectionRangeProvider: LanguageFeatureRegistry<languages.SelectionRangeProvider>;
	readonly documentHighlightProvider: LanguageFeatureRegistry<languages.DocumentHighlightProvider>;
	readonly multiDocumentHighlightProvider: LanguageFeatureRegistry<languages.MultiDocumentHighlightProvider>;
	readonly documentPasteEditProvider: LanguageFeatureRegistry<languages.DocumentPasteEditProvider>;
	readonly documentDropEditProvider: LanguageFeatureRegistry<languages.DocumentDropEditProvider>;
	setNotebookTypeResolver(resolver: import('../languageFeatureRegistry.js').NotebookInfoResolver | undefined): void;
	registerProviderBatch(providers: LanguageProviderBatch): LanguageProviderBatchRegistration;
}

export const ILanguageFeaturesService = createServiceIdentifier<ILanguageFeaturesService>('ILanguageFeaturesService');

/** One runtime generation contributing several provider kinds atomically. */
export interface LanguageProviderBatchEntry<TProvider> {
	readonly selector: LanguageSelector;
	readonly provider: TProvider;
}

export interface LanguageProviderBatch {
	readonly documentHighlights?: readonly LanguageProviderBatchEntry<languages.DocumentHighlightProvider>[];
	readonly syntax?: readonly languages.SyntaxProvider[];
	readonly workspaceSymbols?: readonly LanguageProviderBatchEntry<languages.IWorkspaceSymbolProvider>[];
	readonly definitions?: readonly LanguageProviderBatchEntry<languages.DefinitionProvider>[];
	readonly references?: readonly LanguageProviderBatchEntry<languages.ReferenceProvider>[];
	readonly renames?: readonly LanguageProviderBatchEntry<languages.RenameProvider>[];
	readonly documentSymbols?: readonly LanguageProviderBatchEntry<languages.DocumentSymbolProvider>[];
	readonly foldingRanges?: readonly LanguageProviderBatchEntry<languages.FoldingRangeProvider>[];
	readonly documentLinks?: readonly LanguageProviderBatchEntry<languages.LinkProvider>[];
	readonly codeActions?: readonly LanguageProviderBatchEntry<languages.CodeActionProvider>[];
	readonly selectionRanges?: readonly LanguageProviderBatchEntry<languages.SelectionRangeProvider>[];
	readonly completions?: readonly languages.CompletionProviderRegistrationOptions[];
	readonly hovers?: readonly LanguageProviderBatchEntry<languages.HoverProvider>[];
	readonly formatting?: readonly LanguageProviderBatchEntry<languages.DocumentFormattingEditProvider | languages.DocumentRangeFormattingEditProvider | languages.OnTypeFormattingEditProvider>[];
	readonly inlayHints?: readonly LanguageProviderBatchEntry<languages.InlayHintsProvider>[];
	readonly linkedEditing?: readonly LanguageProviderBatchEntry<languages.LinkedEditingRangeProvider>[];
	readonly parameterHints?: readonly LanguageProviderBatchEntry<languages.SignatureHelpProvider>[];
}

export interface LanguageProviderBatchRegistration extends IDisposable {
	replace(providers: LanguageProviderBatch): void;
}
