import type { CustomizePage } from './customizeSectionRegistry.js';

/** Only complete pages with live actions can be reused within this editor. */
export class CustomizeDiscoveryCache {
	private readonly pages = new Map<string, { page: CustomizePage; expires: number; sessionId?: string; }>();

	invalidate(sectionId: string): void {
		this.pages.delete(sectionId);
	}

	clear(): void {
		this.pages.clear();
	}

	get(sectionId: string, sessionId?: string): { page: CustomizePage; fresh: boolean; } | undefined {
		const cached = this.pages.get(sectionId);
		return cached && cached.sessionId === sessionId ? { page: cached.page, fresh: cached.expires > Date.now() } : undefined;
	}

	remember(sectionId: string, page: CustomizePage, sessionId?: string): void {
		if (page.note || page.sourceFailed) return;
		// Continuations belong to the original query.
		if (page.cursor || page.continuations?.size) {
			this.invalidate(sectionId);
			return;
		}
		this.pages.set(sectionId, { page, sessionId, expires: Date.now() + 60_000 });
	}
}
