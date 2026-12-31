import './media/sessionsPart.css';
import type { IDimension } from '../../../../base/browser/dom.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { Part } from '../../part.js';
import { type ISessionsPartContent, type ISessionsPartContentHost, SessionsPartContentRegistry } from './sessionsPartContent.js';

/** Hosts the conversation content selected by the window. */
export class SessionsPart extends Part implements ISessionsPartContentHost {
	readonly content: ISessionsPartContent;
	private lastLayout: IDimension | undefined;
	private partVisible = true;
	private contentVisible = true;

	constructor(
		container: HTMLElement,
		contentId: string,
		@IInstantiationService services: IInstantiationService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
	) {
		super(container, 'sessions', themeService, storageService);
		try {
			const descriptor = SessionsPartContentRegistry.get(contentId);
			if (!descriptor) throw new Error(`Unknown Sessions part content: ${contentId}`);
			this.content = this._register(services.createInstance(descriptor.ctor, this));
			this.content.render(this.contentDomNode);
		} catch (error) {
			this.dispose();
			throw error;
		}
	}

	getContent<T extends ISessionsPartContent>(kind: abstract new (...args: never[]) => T): T | undefined {
		return this.content instanceof kind ? this.content : undefined;
	}

	override get minimumWidth(): number {
		return 300;
	}

	override layout(dimension: IDimension): void {
		this.lastLayout = dimension;
		this.content.layout(dimension);
	}

	requestLayout(): void {
		if (this.lastLayout) this.layout(this.lastLayout);
	}

	setContentVisible(visible: boolean): void {
		if (this.contentVisible === visible) return;
		this.contentVisible = visible;
		if (this.partVisible) this.content.setVisible(visible);
	}

	override setVisible(visible: boolean): void {
		if (this.partVisible === visible) return;
		this.partVisible = visible;
		// Capture the reading anchor before the browser collapses the viewport.
		if (this.contentVisible && !visible) this.content.setVisible(false);
		super.setVisible(visible);
		if (this.contentVisible && visible) this.content.setVisible(true);
	}

	focus(): void {
		this.content.focus();
	}
}
