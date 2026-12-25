import type { DisposableStore, IDisposable } from '../../base/common/lifecycle.js';
import { createServiceIdentifier } from '../../platform/instantiation/common/instantiation.js';
import type { InstantiationService } from '../../platform/instantiation/common/instantiationService.js';
import type { IEditorPartOptions } from '../../workbench/browser/parts/editor/editorPart.js';
import type { SessionsPart } from '../../workbench/browser/parts/sessions/sessionsPart.js';
import type { IBrowserViewWorkbenchService } from '../../workbench/contrib/browserView/common/browserView.js';
import type { IOpenSettingsOptions } from '../../workbench/services/preferences/common/preferences.js';
import type { AgentWindowMode } from '../../workbench/services/sessions/common/agentWindowService.js';
import type { SessionsService } from '../../workbench/contrib/sessions/browser/sessionsService.js';
import type { EditorParts } from './parts/editorParts.js';
import type { SessionsGridContent, SessionsGridContentOptions } from '../../workbench/contrib/sessions/browser/parts/sessionsGridContent.js';
import type { IAgentWorkbenchLayoutService, IWorkbenchOptions } from './workbench.js';

export interface IConversationHost {
	readonly sessionsView: SessionsService;
	readonly sessionsPart: SessionsPart<SessionsGridContent>;
	readonly layoutService: IAgentWorkbenchLayoutService;
	showConversation(mode?: AgentWindowMode): Promise<void>;
	openAshChat(sessionId: string, threadId: string): Promise<void>;
}

export interface IWindowPreferences {
	open(options?: IOpenSettingsOptions): Promise<void>;
	close(): Promise<boolean>;
}

export type RestoreToolTabs = (workspaceReady: Promise<void>) => Promise<void>;

/** Synchronous window setup that must precede the regular Workbench contribution phases. */
export interface IWindowContributions {
	registerViews(): IDisposable;
	registerSessionActions(services: InstantiationService): void;
	registerShell(services: InstantiationService, lifetime: DisposableStore, container: HTMLElement, layout: IAgentWorkbenchLayoutService, adjustContentWidth: () => void, openExtensions: IWorkbenchOptions['openIdeExtensions']): IWindowPreferences;
	registerSidebar(services: InstantiationService, lifetime: DisposableStore, showContextMenu: (event: MouseEvent | KeyboardEvent) => void): void;
	createPanes(services: InstantiationService, lifetime: DisposableStore, createNewSession: () => void): Pick<SessionsGridContentOptions, 'createChatPane' | 'createComparisonControls'>;
	registerConversation(services: InstantiationService, lifetime: DisposableStore, primaryProviderId: string, host: IConversationHost): void;
	openLinkedArtifact(services: InstantiationService, resource: string): Promise<boolean>;
	readonly createEmptyState: IEditorPartOptions['createEmptyState'];
	registerAgentWindow(services: InstantiationService, initialMode: AgentWindowMode | undefined): void;
	registerEditorActions(services: InstantiationService, lifetime: DisposableStore, editor: EditorParts, browsers: IBrowserViewWorkbenchService | undefined, host: IConversationHost, options: IWorkbenchOptions): RestoreToolTabs;
}

export const IWindowContributions = createServiceIdentifier<IWindowContributions>('sessions.windowContributions');
