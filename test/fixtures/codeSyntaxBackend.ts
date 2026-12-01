import { DisposableStore } from '../../src/ash/base/common/lifecycle.js';
import { TreeSitterSyntaxTokenBackend } from '../../src/ash/editor/common/model/tokens/treeSitter/treeSitterSyntaxTokenBackend.js';
import type { ILanguageFeaturesService } from '../../src/ash/editor/common/services/languageFeatures.js';
import { createDisconnectedSyntaxApi } from '../../src/ash/platform/syntax/browser/syntaxApi.js';
import { TestWebWorkerService } from '../../src/ash/platform/webWorker/test/browser/testWebWorkerService.js';
import { createTreeSitterSyntaxSession, TreeSitterLibraryService, TreeSitterSyntaxProviders } from '../../src/ash/workbench/services/treeSitter/browser/treeSitterLibraryService.js';

/** Composes the real host session adapter with the package-owned renderer cache. */
export function createTestSyntaxBackend(...args: Parameters<typeof createTreeSitterSyntaxSession>) {
    const source = createTreeSitterSyntaxSession(...args);
    return source ? new TreeSitterSyntaxTokenBackend(args[0], source.session, source.resolveStyle, source.measure) : undefined;
}

/** Registers an installed grammar's providers for a model with its own test syntax session. */
export function registerTestTreeSitterProviders(features: ILanguageFeaturesService, languageId: string): DisposableStore {
    const disposables = new DisposableStore();
    const syntax = createDisconnectedSyntaxApi(async operation => { throw new Error(`Unexpected syntax request: ${operation}`); });
    const workers = new TestWebWorkerService(() => { throw new Error('Unexpected syntax Worker'); });
    const library = disposables.add(new TreeSitterLibraryService(syntax, workers));
    disposables.add(new TreeSitterSyntaxProviders(features, library));
    library.replaceExtensionGrammars([{
        languageId,
        packageDigest: 'test',
        async load() { throw new Error('Unexpected syntax grammar load'); },
    }]);
    return disposables;
}
