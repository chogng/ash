import type { IShareSource } from '../../share/browser/shareService.js';
import type { IDimension } from '../../../../base/browser/dom.js';
import type { Icon } from '../../../../base/common/icon.js';
import type { IAction } from '../../../../base/common/actions.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import type { Event } from '../../../../base/common/event.js';
import type { IObservable } from '../../../../base/common/observable.js';
import type { IMenuWorkbenchToolBarOptions } from '../../../../platform/actions/browser/toolbar.js';
import type { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import type { URI } from '../../../../base/common/uri.js';
import type { ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
import type { IAgentWindowEntryOpenOptions } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import type { ArtifactWorkspaceId } from '../common/artifactWorkspace.js';
import type { ArtifactComments } from './artifactComments.js';
import { localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';

export interface IArtifactWorkspace extends IDisposable {
	readonly shareSource?: IShareSource;
	readonly domNode: HTMLElement;
	readonly comments?: ArtifactComments;
	/** Local scope and item renderers for contributions to Menus.ArtifactEditorToolbar. */
	readonly editorToolbarOptions?: Pick<IMenuWorkbenchToolBarOptions, 'contextKeyService' | 'actionViewItemProvider' | 'responsiveBehavior'>;
	readonly artifactKind?: ChatCreationKind;
	readonly title: string;
	readonly onDidChangeTitle?: Event<void>;
	readonly exportActions?: readonly IAction[];
	readonly showVersions?: () => Promise<void>;
	getCodeAttachment?(): { readonly name: string; readonly content: string; };
	rename?(title: string): Promise<void>;
	delete?(): Promise<void>;
	getAccessibilityHelp?(): string;
	setVisible(visible: boolean): void;
	layout(dimension: IDimension): void;
	revealInitialContent?(): void;
	focus(): void;
	getAccessibleContent(): string;
}

export interface IArtifactWorkspaceDocument {
	readonly name: string;
	readonly mode: ArtifactWorkspaceId;
	readonly workspaceKey?: string;
	confirmDiscard(): Promise<boolean>;
}

/** A draft can offer a content-specific starting point before it has an editor or a saved resource. */
export interface ArtifactStarter extends IDisposable {
	readonly element: HTMLElement;
	readonly instruction: string;
	/** Only a document actually edited in this draft becomes a bound target. */
	readonly resource?: URI;
	/** Resolves after looking up an existing local document on window restore. */
	readonly ready?: Promise<void>;
	openPreview?(): Promise<void>;
}

export interface ArtifactStarterDraft {
	readonly documentId?: string;
	rememberDocument(id: string | undefined): void;
}

type CreateArtifactStarter = (owner: Document, services: IInstantiationService, prompt: (next: string, prefixes: readonly string[]) => void, draft?: ArtifactStarterDraft) => ArtifactStarter;
const starters = new Map<ChatCreationKind, CreateArtifactStarter>();

export function registerArtifactStarter(kind: ChatCreationKind, create: CreateArtifactStarter): void {
	if (starters.has(kind)) throw new Error(`Duplicate artifact starter: ${kind}`);
	starters.set(kind, create);
}

export function getArtifactStarter(kind: ChatCreationKind): CreateArtifactStarter | undefined {
	return starters.get(kind);
}

export interface ArtifactWorkspaceContribution {
	readonly id: ArtifactWorkspaceId;
	readonly title: string;
	readonly description: string;
	readonly icon: Icon;
	readonly help: string;
	readonly resourceKinds?: readonly string[];
	open(accessor: ServicesAccessor, options?: IAgentWindowEntryOpenOptions): Promise<void>;
	resolve(services: IInstantiationService, resource: URI): Promise<IArtifactWorkspaceDocument | undefined>;
	mount(instantiation: IInstantiationService, container: HTMLElement, document: IArtifactWorkspaceDocument): IArtifactWorkspace;
}

/** Catalog sources supply content and commands for the shared ArtifactCardWidget. */
export interface ArtifactCard {
	readonly shareSource?: IShareSource;
	readonly title: string;
	readonly kind: ChatCreationKind | 'project';
	readonly detail: string;
	/** The default frame shows the full preview. A page shows the top of a taller document. */
	readonly previewLayout?: 'frame' | 'page';
	/** Build a read-only cover only when the card is visible in the grid. */
	readonly createPreview?: (owner: Document, signal: AbortSignal) => Element | undefined | Promise<Element | undefined>;
	/** File-backed covers need a watch while the preview is cached. */
	readonly watchPreviewResource?: boolean;
	/** Only visible covers subscribe to edits that don't affect catalog metadata. */
	readonly previewVersion?: IObservable<string | number>;
	/** Ownership relative to the current user. Missing ownership stays unknown. */
	readonly owner?: 'you' | 'others';
	/** Persisted content resource; reading metadata must never materialize or save a document. */
	readonly resource?: URI;
	readonly createdAt?: number;
	readonly modifiedAt?: number;
	readonly workspaceKey?: string;
	readonly artifactResource?: string;
	/** A canvas editor uses a different URI from its preview manifest. */
	readonly editorResource?: URI;
	readonly rename?: (title: string) => Promise<void>;
	readonly duplicate?: (title: string) => Promise<void>;
	readonly delete?: () => Promise<void>;
	readonly showDetailWithDate?: boolean;
	readonly folder?: string;
	readonly contextActions?: readonly { readonly id: string; readonly label: string; readonly icon: Icon; readonly args: readonly unknown[]; }[];
	readonly command: { readonly id: string; readonly args: readonly unknown[]; };
}

export interface ArtifactCatalogSource {
	readonly filterKind?: ArtifactCard['kind'];
	readonly cards: IObservable<readonly ArtifactCard[]>;
	readonly activeWorkspaceKey?: IObservable<string | undefined>;
	readonly isRestoring?: IObservable<boolean>;
	readonly error?: IObservable<string | undefined>;
}

const artifactCatalogSources: Array<(accessor: ServicesAccessor) => ArtifactCatalogSource> = [];

export function registerArtifactCatalogSource(create: (accessor: ServicesAccessor) => ArtifactCatalogSource): void {
	artifactCatalogSources.push(create);
}

export function createArtifactCatalogSources(instantiation: IInstantiationService): readonly ArtifactCatalogSource[] {
	return artifactCatalogSources.map(create => instantiation.invokeFunction(create));
}

/** Workspace content is mounted lazily; entries are registered before the editor opens. */
const artifactWorkspaces = new Map<ArtifactWorkspaceId, ArtifactWorkspaceContribution>();

export function getArtifactWorkspace(mode: string): ArtifactWorkspaceContribution | undefined {
	return artifactWorkspaces.get(mode as ArtifactWorkspaceId);
}

export async function resolveArtifactWorkspaceDocument(services: IInstantiationService, resource: URI): Promise<IArtifactWorkspaceDocument | undefined> {
	const kind = resource.path.split('/')[1];
	const workspace = getArtifactWorkspace(kind) ?? [...artifactWorkspaces.values()].find(entry => entry.resourceKinds?.includes(kind));
	return workspace?.resolve(services, resource);
}

export function registerArtifactWorkspace(contribution: ArtifactWorkspaceContribution): void {
	if (artifactWorkspaces.has(contribution.id)) throw new Error(`Duplicate artifact workspace: ${contribution.id}`);
	artifactWorkspaces.set(contribution.id, contribution);
	registerAction2(class OpenWorkspace extends Action2 {
		constructor() {
			super({ id: `sessions.artifacts.open.${contribution.id}`, title: localize2('sessions.artifacts.openMode', 'Open {0}', contribution.title), f1: true, precondition: AgentWindowModeContext.isEqualTo('chat') });
		}
		public override async run(accessor: ServicesAccessor): Promise<void> {
			if (accessor.get(IContextKeyService).getValue(AgentWindowModeContext.key) !== 'chat') return;
			await accessor.get(ICommandService).executeCommand('sessions.artifacts.openMode', contribution.id);
		}
	});
}
