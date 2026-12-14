import type { IDimension } from '../../../../base/browser/dom.js';
import type { Icon } from '../../../../base/common/icon.js';
import type { IAction } from '../../../../base/common/actions.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import type { Event } from '../../../../base/common/event.js';
import type { IObservable } from '../../../../base/common/observable.js';
import type { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import type { URI } from '../../../../base/common/uri.js';
import type { ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
import type { ArtifactWorkspaceId } from '../common/artifactWorkspace.js';
import { localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { AgentWindowModeContext } from '../../../common/contextkeys.js';

export interface IArtifactWorkspace extends IDisposable {
	readonly domNode: HTMLElement;
	readonly title: string;
	readonly onDidChangeTitle?: Event<void>;
	readonly detailsContainerId?: string;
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

export interface ArtifactWorkspaceRequest {
	readonly key: string;
	readonly entryId: string;
	readonly title: string;
	readonly help?: string;
	readonly restoreMode?: ArtifactWorkspaceId;
	mount(instantiation: IInstantiationService, container: HTMLElement): IArtifactWorkspace;
}

export interface ArtifactWorkspaceContribution {
	readonly id: ArtifactWorkspaceId;
	readonly title: string;
	readonly description: string;
	readonly icon: Icon;
	readonly help: string;
	mount(instantiation: IInstantiationService, container: HTMLElement): IArtifactWorkspace;
}

export interface ArtifactCard {
	readonly title: string;
	readonly kind: ChatCreationKind | 'project';
	readonly detail: string;
	/** Build a read-only cover only when the card is visible in the grid. */
	readonly createPreview?: (owner: Document, signal: AbortSignal) => Element | undefined | Promise<Element | undefined>;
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
	readonly taskCommand?: { readonly id: string; readonly args: readonly unknown[]; };
	readonly command: { readonly id: string; readonly args: readonly unknown[]; };
}

export interface ArtifactCatalogSource {
	readonly projectCatalog?: boolean;
	readonly cards: IObservable<readonly ArtifactCard[]>;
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
