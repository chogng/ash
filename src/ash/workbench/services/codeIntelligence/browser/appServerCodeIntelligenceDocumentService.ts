import { VSBuffer } from '../../../../base/common/buffer.js';
import { type ICodebaseSymbolsApi } from '../../../../platform/codebaseSymbols/common/codebaseSymbolsApi.js';
import { type CodeIntelligenceDocumentSnapshot, type ICodeIntelligenceDocumentService } from '../common/codeIntelligenceDocumentService.js';

// The App Server opens its codebase with CodebaseLimits::default().
const maxOverlayBytes = 4 * 1024 * 1024;

/** App Server adapter for ephemeral code-intelligence document overlays. */
export class AppServerCodeIntelligenceDocumentService implements ICodeIntelligenceDocumentService {
	constructor(private readonly api: Pick<ICodebaseSymbolsApi, 'synchronize' | 'close'>) { }

	async synchronize(document: CodeIntelligenceDocumentSnapshot): Promise<void> {
		const text = document.text;
		if (text.length > maxOverlayBytes || (text.length * 3 > maxOverlayBytes && VSBuffer.fromString(text).byteLength > maxOverlayBytes)) {
			// A rejected overlay would leave the last smaller revision searchable.
			await this.close(document.path);
			return;
		}
		await this.api.synchronize({ document });
	}

	async close(path: string): Promise<void> {
		await this.api.close({ path });
	}
}
