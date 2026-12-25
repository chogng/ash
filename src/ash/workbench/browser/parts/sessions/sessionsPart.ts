import './media/sessionsPart.css';
import type { IDimension } from '../../../../base/browser/dom.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { Part } from '../../part.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { type ISessionsPartContent, SessionsPartContentRegistry } from './sessionsPartContent.js';

/** Hosts the conversation content selected by the window. */
export class SessionsPart<TContent extends ISessionsPartContent> extends Part {
	readonly content: TContent;

	constructor(
		container: HTMLElement,
		contentId: string,
		options: unknown,
		@IInstantiationService services: IInstantiationService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
	) {
		super(container, 'sessions', themeService, storageService);
		try {
			const ctor = SessionsPartContentRegistry.get(contentId);
			if (!ctor) throw new Error(`Unknown Sessions part content: ${contentId}`);
			this.content = this._register(services.createInstance(ctor, {
				container: this.domNode,
				contentArea: this.contentDomNode,
			}, options) as TContent);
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
