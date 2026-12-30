import type { DiffEditorViewMode } from '../../../../editor/common/config/editorOptions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { observableConfigValue } from '../../../../platform/observable/common/platformObservableUtils.js';
import { type IDiffEditorOptionsService, SESSIONS_DIFF_EDITOR_WORD_WRAP_SETTING, SESSIONS_DIFF_VIEW_MODE, SESSIONS_EDITOR_WORD_WRAP_SETTING, sessionsWordWrap, type SessionsWordWrap } from '../common/diffEditorOptionsService.js';

export class DiffEditorOptionsService implements IDiffEditorOptionsService {
	declare readonly _serviceBrand: undefined;
	readonly viewMode;
	readonly renderSideBySide;
	readonly diffEditorWordWrap;
	readonly editorWordWrap;

	constructor(@IConfigurationService private readonly configuration: IConfigurationService) {
		this.viewMode = observableConfigValue<DiffEditorViewMode>(SESSIONS_DIFF_VIEW_MODE, 'automatic', configuration);
		this.renderSideBySide = this.viewMode.map(mode => mode !== 'inline');
		this.diffEditorWordWrap = observableConfigValue<boolean | 'inherit'>(SESSIONS_DIFF_EDITOR_WORD_WRAP_SETTING, false, configuration).map(sessionsWordWrap);
		this.editorWordWrap = observableConfigValue<boolean | 'inherit'>(SESSIONS_EDITOR_WORD_WRAP_SETTING, false, configuration).map(sessionsWordWrap);
	}

	setViewMode(mode: DiffEditorViewMode): Promise<void> {
		return this.configuration.updateValue(SESSIONS_DIFF_VIEW_MODE, mode);
	}

	toggleRenderSideBySide(): Promise<void> {
		return this.setViewMode(this.renderSideBySide.get() ? 'inline' : 'automatic');
	}

	setDiffEditorWordWrap(wordWrap: SessionsWordWrap): Promise<void> {
		return this.configuration.updateValue(SESSIONS_DIFF_EDITOR_WORD_WRAP_SETTING, wordWrap === 'inherit' ? wordWrap : wordWrap === 'on');
	}

	setEditorWordWrap(wordWrap: SessionsWordWrap): Promise<void> {
		return this.configuration.updateValue(SESSIONS_EDITOR_WORD_WRAP_SETTING, wordWrap === 'inherit' ? wordWrap : wordWrap === 'on');
	}
}
