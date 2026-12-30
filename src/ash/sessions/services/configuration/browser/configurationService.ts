import { DeferredPromise } from '../../../../base/common/async.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { Event } from '../../../../base/common/event.js';
import { AccessibilityConfiguration } from '../../../../platform/accessibility/common/accessibility.js';
import { SessionsConfiguration } from '../../../../workbench/services/sessions/common/configuration.js';
import type { IConfigurationOverrides } from '../../../../platform/configuration/common/configuration.js';
import { SESSIONS_DIFF_HIGHLIGHT_WORDS, SESSIONS_DIFF_IGNORE_WHITESPACE } from '../../../../workbench/services/sessions/common/editorConfiguration.js';
import { SESSIONS_DIFF_EDITOR_WORD_WRAP_SETTING, SESSIONS_DIFF_VIEW_MODE, SESSIONS_EDITOR_WORD_WRAP_SETTING, sessionsWordWrap } from '../../../../workbench/services/editor/common/diffEditorOptionsService.js';
import type { IRegisteredConfiguration } from '../../../../platform/configuration/common/configurationRegistry.js';
import { WorkspaceService, type WorkspaceServiceOptions } from '../../../../workbench/services/configuration/browser/configurationService.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import type { IAnyWorkspaceIdentifier, IWorkspace } from '../../../../platform/workspace/common/workspace.js';
import { IUserDataProfileService } from '../../../../workbench/services/userDataProfile/common/userDataProfile.js';

const windowOverrides: ReadonlyMap<string, string> = new Map([
	[AccessibilityConfiguration.reduceMotion, SessionsConfiguration.reduceMotion],
	['diffEditor.renderSideBySide', SESSIONS_DIFF_VIEW_MODE],
	['diffEditor.useInlineViewWhenSpaceIsLimited', SESSIONS_DIFF_VIEW_MODE],
	['diffEditor.ignoreTrimWhitespace', SESSIONS_DIFF_IGNORE_WHITESPACE],
	['diffEditor.showInlineChanges', SESSIONS_DIFF_HIGHLIGHT_WORDS],
	['diffEditor.wordWrap', SESSIONS_DIFF_EDITOR_WORD_WRAP_SETTING],
	['editor.wordWrap', SESSIONS_EDITOR_WORD_WRAP_SETTING],
]);

/** Resolves Agents Window defaults without changing the shared settings resource. */
export class ConfigurationService extends WorkspaceService {
	private workspaceProjection: { readonly resolution: Promise<IWorkspace>; readonly settled: DeferredPromise<void>; } | undefined;

	override readonly onDidChangeConfiguration = Event.map(this.configurationChanges, event => {
		const keys = [...windowOverrides].filter(([, setting]) => event.affectsConfiguration(setting)).map(([key]) => key);
		return {
			...event,
			affectedKeys: new Set([...event.affectedKeys, ...keys]),
			change: { ...event.change, keys: [...event.change.keys, ...keys] },
			affectsConfiguration: (section: string, overrides?: IConfigurationOverrides) =>
				event.affectsConfiguration(section, overrides) || keys.some(key => key === section || key.startsWith(section + '.')),
		};
	});

	protected override resolveSection(section: string, overrides?: IConfigurationOverrides): unknown {
		const setting = windowOverrides.get(section);
		if (!setting) return super.resolveSection(section, overrides);
		const value = super.resolveSection(setting, overrides);
		if (section === AccessibilityConfiguration.reduceMotion) return value;
		if (section === 'diffEditor.renderSideBySide') return value !== 'inline';
		if (section === 'diffEditor.useInlineViewWhenSpaceIsLimited') return value === 'automatic';
		if (section === 'diffEditor.ignoreTrimWhitespace' || section === 'diffEditor.showInlineChanges') return value ?? super.resolveSection(section, overrides);
		const wrap = sessionsWordWrap(value);
		return wrap === 'inherit' ? super.resolveSection(section, overrides) : wrap;
	}

	constructor(
		options: Omit<WorkspaceServiceOptions, 'defaults' | 'readOnlyKeys'> = {},
		@IFileService files: IFileService,
		@ILogService log: ILogService,
		@IUserDataProfileService profile: IUserDataProfileService,
	) {
		super({ ...options, defaults: new Map([['diffEditor.experimental.reviewPreview', true]]) }, files, log, profile);
	}

	public override async getCompleteWorkspace(): Promise<IWorkspace> {
		await super.getCompleteWorkspace();
		let projection: typeof this.workspaceProjection;
		do {
			projection = this.workspaceProjection;
			await projection?.settled.p;
		} while (projection !== this.workspaceProjection);
		return this.getWorkspace();
	}

	public override updateWorkspace(workspace: IAnyWorkspaceIdentifier | IWorkspace, resolvedWorkspace?: Promise<IWorkspace>): void {
		const previous = this.workspaceProjection;
		if (previous && previous.resolution === resolvedWorkspace) {
			return;
		}
		const projection = resolvedWorkspace && { resolution: resolvedWorkspace, settled: new DeferredPromise<void>() };
		this.workspaceProjection = projection;
		void previous?.settled.complete();
		if (projection) {
			void projection.resolution.then(resolved => {
				// A late folder binding only belongs to the selection that requested this projection.
				if (!this.isDisposed && this.workspaceProjection === projection) {
					super.updateWorkspace(resolved);
				}
			}).catch(onUnexpectedError).finally(() => projection.settled.complete());
		}
		super.updateWorkspace(workspace);
	}

	protected override disposeCore(): void {
		void this.workspaceProjection?.settled.complete();
		this.workspaceProjection = undefined;
		super.disposeCore();
	}

	protected override defaultValue(configuration: IRegisteredConfiguration): unknown {
		return configuration.agentsWindow ? configuration.agentsWindow.default : super.defaultValue(configuration);
	}

	protected override isReadOnly(key: string): boolean {
		// Resolve current registrations so extension reloads cannot leave stale window rules.
		return this.registry.getConfiguration(key)?.agentsWindow?.readOnly === true;
	}
}
