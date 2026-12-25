import type { IDimension } from '../../../../base/browser/dom.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { Part } from '../../part.js';
import type { ISessionsPartContent, ISessionsPartContentHost } from './sessionsPartContent.js';

/** Hosts the conversation content selected by the window. */
export class SessionsPart<TContent extends ISessionsPartContent> extends Part {
	readonly content: TContent;

	constructor(
		container: HTMLElement,
		createContent: (host: ISessionsPartContentHost) => TContent,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
	) {
		super(container, 'sessions', themeService, storageService);
		try {
			this.content = this._register(createContent({
				container: this.domNode,
				contentArea: this.contentDomNode,
			}));
		} catch (error) {
			this.dispose();
			throw error;
		}
	}

	override get minimumWidth(): number {
		return 300;
	}

	override layout(dimension: IDimension): void {
		this.content.layout(dimension);
	}

	override setVisible(visible: boolean): void {
		super.setVisible(visible);
		this.content.setContentVisible(visible);
	}

	focus(): void {
		this.content.focus();
	}
}
