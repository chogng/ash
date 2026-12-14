import type { IAction } from '../../../../base/common/actions.js';
import type { CancellationToken } from '../../../../base/common/cancellation.js';
import type { Event } from '../../../../base/common/event.js';
import type { Icon } from '../../../../base/common/icon.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import type { IObservable } from '../../../../base/common/observable.js';
import type { URI } from '../../../../base/common/uri.js';
import type { ExtensionUiTarget } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import type { IExtensionApi } from '../../../../platform/extensions/common/extensionApi.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { IResourceEditorInput } from '../../../common/editor.js';
import type { EditorInput } from '../../../common/editor/editorInput.js';
import type { ParsedPromptFile } from '../../chat/common/promptSyntax/promptFileParser.js';

/** Common facts have one label, placement and display order across all detail providers. */
export interface ExtensionDetailFacts {
	readonly label?: string;
	readonly license?: string;
	/** Plain author attribution has no verification status and receives no badge. */
	readonly developer?: { readonly name: string; readonly verified?: boolean; };
	readonly identifier?: string;
	readonly version?: string;
	readonly windows?: readonly ExtensionUiTarget[];
	readonly updated?: string;
	readonly size?: { readonly kind: 'installed' | 'download' | 'archive'; readonly bytes: number; };
	readonly source?: string;
	readonly compatibility?: string;
}

export interface ExtensionDetailSection {
	readonly label?: string;
	readonly rows: readonly { readonly label: string; readonly value: string; }[];
}

export interface ExtensionDetailAction {
	readonly label: string | IObservable<string>;
	readonly run: () => Promise<unknown>;
	readonly enabled?: boolean | IObservable<boolean>;
	readonly primary?: boolean;
	readonly showSpinner?: boolean;
	readonly allowWhileWorking?: boolean;
}

export interface ExtensionDetailEnablement {
	readonly label: string;
	readonly checked: boolean;
	readonly enabled?: boolean;
	readonly change?: (checked: boolean) => Promise<unknown>;
}

export interface ExtensionDetailDocument {
	readonly markdown: string;
	readonly source: { readonly resource: URI; readonly api: IExtensionApi; } | { readonly prompt: ParsedPromptFile; };
}

export interface ExtensionOverviewWidget {
	mount(container: HTMLElement): IDisposable;
}

export interface ExtensionDetailTab {
	readonly id: string;
	readonly label: string;
	readonly wide?: boolean;
	readonly content:
	| { readonly kind: 'text'; readonly text: string; readonly heading?: string; }
	| { readonly kind: 'markdown'; readonly load: (token: CancellationToken) => Promise<ExtensionDetailDocument>; }
	| {
		readonly kind: 'widget';
		readonly initiallyHidden?: boolean;
		mount(container: HTMLElement, setVisible: (visible: boolean) => void): IDisposable;
	};
}

export interface ExtensionDetailIcon {
	readonly glyph?: Icon;
	readonly uri?: URI;
	readonly onError?: () => void;
	readonly loadRegistryIcon?: () => Promise<string | undefined>;
}

export interface ExtensionDetailResource {
	readonly label: string;
	readonly open: () => Promise<unknown>;
}

export interface ExtensionDetails {
	/** Refresh the mounted resource after a write or notification. Return false when its structure has changed. */
	readonly refresh?: (isCurrent: () => boolean) => Promise<boolean>;
	readonly title: string;
	/** A pending package manifest reserves the slot with null until its artwork is known. */
	readonly icon?: ExtensionDetailIcon | null;
	/** One-line description below the title. */
	readonly description?: string;
	/** Task examples and usage notes in the Overview tab. */
	readonly overview?: string;
	readonly readme?: ExtensionDetailDocument;
	readonly overviewWidgets?: readonly ExtensionOverviewWidget[];
	/** Secondary identity displayed by the standalone editor. */
	readonly metadata?: string;
	readonly facts?: ExtensionDetailFacts;
	readonly sections?: readonly ExtensionDetailSection[];
	readonly categories?: readonly string[];
	readonly resources?: readonly ExtensionDetailResource[];
	readonly tabs?: readonly ExtensionDetailTab[];
	readonly actions?: readonly ExtensionDetailAction[];
	readonly secondaryActions?: readonly IAction[];
	readonly enablement?: ExtensionDetailEnablement;
	readonly status?: string;
}

export interface ExtensionDetailContext {
	readonly signal: AbortSignal;
	readonly document: Document;
	readonly target: ExtensionUiTarget;
	readonly sessionId: string | undefined;
	update(details: Partial<ExtensionDetails>): void;
	isCurrent(): boolean;
	own(resource: IDisposable): void;
	refresh(input?: EditorInput): Promise<void>;
	refreshAfter(operation?: () => Promise<unknown>): Promise<void>;
	open(input: EditorInput): Promise<void>;
	openInstalledVersions(query: string): Promise<void>;
	showStatus(message: string): void;
	dismiss(message: string): void;
}

export interface ExtensionDetailProvider {
	readonly onDidChange: Event<unknown>;
	preview(): ExtensionDetails;
	resolve(context: ExtensionDetailContext): Promise<void>;
}

type InputConstructor<T extends EditorInput> = abstract new (...args: never[]) => T;

/** Both hosts resolve the same inputs. An embedded resource can register its own input without a persisted editor type. */
class ExtensionDetailRegistry {
	private readonly providers = new Map<InputConstructor<EditorInput>, (input: EditorInput, service: IInstantiationService) => ExtensionDetailProvider | undefined>();

	public register<T extends EditorInput>(type: InputConstructor<T>, create: (input: T, service: IInstantiationService) => ExtensionDetailProvider): void {
		if (this.providers.has(type)) { throw new Error(`Duplicate extension details provider for ${type.name}`); }
		this.providers.set(type, (input, service) => input instanceof type ? create(input, service) : undefined);
	}

	public supports(input: IResourceEditorInput): input is EditorInput {
		for (const type of this.providers.keys()) {
			if (input instanceof type) { return true; }
		}
		return false;
	}

	public create(input: EditorInput, service: IInstantiationService): ExtensionDetailProvider {
		for (const create of this.providers.values()) {
			const provider = create(input, service);
			if (provider) { return provider; }
		}
		throw new Error(`Missing extension details provider for ${input.typeId}`);
	}
}

export const extensionDetailRegistry = new ExtensionDetailRegistry();
