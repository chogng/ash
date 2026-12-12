import type { CancellationToken } from '../../../../base/common/cancellation.js';
import type { Event } from '../../../../base/common/event.js';
import type { Icon } from '../../../../base/common/icon.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import type { IObservable } from '../../../../base/common/observable.js';
import type { URI } from '../../../../base/common/uri.js';
import type { ExtensionUiTarget } from '../../../../platform/extensionManagement/common/extensionManagementService.js';
import type { IExtensionApi } from '../../../../platform/extensions/common/extensionApi.js';
import type { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ExtensionsCapabilityInput, ExtensionsInput, type ExtensionsCapabilityTarget, type ExtensionsInputSource } from '../../../../workbench/contrib/extensions/common/extensionsInput.js';
import type { ParsedPromptFile } from '../../../../workbench/contrib/chat/common/promptSyntax/promptFileParser.js';

export type ExtensionDetailInput = ExtensionsInput | ExtensionsCapabilityInput;

/** Common facts have one label, placement and display order across all detail providers. */
export interface ExtensionDetailFacts {
	readonly developer?: { readonly name: string; readonly verified?: boolean; };
	readonly identifier?: string;
	readonly version?: string;
	readonly windows?: readonly ExtensionUiTarget[];
	readonly updated?: string;
	readonly license?: string;
	readonly source?: string;
	readonly compatibility?: string;
}

export interface ExtensionDetailSection {
	readonly label?: string;
	readonly rows: readonly { readonly label: string; readonly value: string; }[];
}

export interface ExtensionDetailAction {
	readonly label: string;
	readonly run: () => Promise<unknown>;
	readonly enabled?: boolean | IObservable<boolean>;
	readonly primary?: boolean;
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

export interface ExtensionDetailWidget {
	mount(container: HTMLElement, setVisible: (visible: boolean) => void): IDisposable & { refresh?(): Promise<boolean>; };
}

export interface ExtensionDetailTab {
	readonly id: string;
	readonly label: string;
	readonly wide?: boolean;
	readonly content:
	| { readonly kind: 'text'; readonly text: string; readonly heading?: string; }
	| { readonly kind: 'markdown'; readonly load: (token: CancellationToken) => Promise<ExtensionDetailDocument>; }
	| ({ readonly kind: 'widget'; readonly initiallyHidden?: boolean; } & ExtensionDetailWidget);
}

export interface ExtensionDetailIcon {
	readonly glyph?: Icon;
	readonly uri?: URI;
	readonly loadRegistryIcon?: () => Promise<string | undefined>;
}

export interface ExtensionDetailResource {
	readonly label: string;
	readonly open: () => Promise<unknown>;
}

export interface ExtensionDetails {
	readonly title: string;
	readonly icon?: ExtensionDetailIcon;
	/** One-line description below the title. */
	readonly description?: string;
	/** Task examples and usage notes in the Overview tab. */
	readonly overview?: string;
	readonly overviewWidget?: ExtensionDetailWidget;
	readonly facts?: ExtensionDetailFacts;
	readonly sections?: readonly ExtensionDetailSection[];
	readonly categories?: readonly string[];
	readonly resources?: readonly ExtensionDetailResource[];
	readonly tabs?: readonly ExtensionDetailTab[];
	readonly actions?: readonly ExtensionDetailAction[];
	readonly enablement?: ExtensionDetailEnablement;
	readonly status?: string;
}

export interface ExtensionDetailContext {
	readonly signal: AbortSignal;
	readonly document: Document;
	readonly sessionId: string | undefined;
	update(details: Partial<ExtensionDetails>): void;
	isCurrent(): boolean;
	own(resource: IDisposable): void;
	refresh(input?: ExtensionDetailInput): Promise<void>;
	refreshAfter(operation?: () => Promise<unknown>): Promise<void>;
	open(input: ExtensionDetailInput): Promise<void>;
	openInstalledVersions(query: string): Promise<void>;
	showStatus(message: string): void;
	dismiss(message: string): void;
}

export interface ExtensionDetailProvider {
	readonly onDidChange: Event<unknown>;
	preview(): ExtensionDetails;
	resolve(context: ExtensionDetailContext): Promise<void>;
}

type Factory = (input: ExtensionDetailInput, service: IInstantiationService) => ExtensionDetailProvider;

class CustomizeDetailRegistry {
	private readonly providers = new Map<ExtensionsInputSource | ExtensionsCapabilityTarget['kind'], Factory>();

	public registerPackage(source: ExtensionsInputSource, create: (input: ExtensionsInput, service: IInstantiationService) => ExtensionDetailProvider): void {
		this.register(source, (input, service) => {
			if (!(input instanceof ExtensionsInput)) { throw new TypeError('Expected a package detail input'); }
			return create(input, service);
		});
	}

	public registerCapability<K extends ExtensionsCapabilityTarget['kind']>(kind: K, create: (target: Extract<ExtensionsCapabilityTarget, { kind: K; }>, service: IInstantiationService) => ExtensionDetailProvider): void {
		this.register(kind, (input, service) => {
			if (!(input instanceof ExtensionsCapabilityInput) || input.target.kind !== kind) { throw new TypeError('Expected a matching capability detail input'); }
			return create(input.target as Extract<ExtensionsCapabilityTarget, { kind: K; }>, service);
		});
	}

	public create(input: ExtensionDetailInput, service: IInstantiationService): ExtensionDetailProvider {
		const kind = input instanceof ExtensionsInput ? input.source : input.target.kind;
		const create = this.providers.get(kind);
		if (!create) { throw new Error(`Missing extension details provider for ${kind}`); }
		return create(input, service);
	}

	private register(kind: ExtensionsInputSource | ExtensionsCapabilityTarget['kind'], create: Factory): void {
		if (this.providers.has(kind)) { throw new Error(`Duplicate extension details provider for ${kind}`); }
		this.providers.set(kind, create);
	}
}

export const customizeDetailRegistry = new CustomizeDetailRegistry();
