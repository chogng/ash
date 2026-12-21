import { Disposable } from '../../../../../base/common/lifecycle.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { observableConfigValue } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { ChatConfiguration } from '../../common/constants.js';
import { CHAT_DEFAULT_MAX_CONTENT_WIDTH, IChatLayoutService } from '../../common/widget/chatLayoutService.js';

/** Shares configuration projections without retaining a second copy of the settings. */
export class ChatLayoutService extends Disposable implements IChatLayoutService {
	readonly _serviceBrand = undefined;
	readonly fontFamily: IChatLayoutService['fontFamily'];
	readonly fontSize: IChatLayoutService['fontSize'];
	readonly maxContentWidth: IChatLayoutService['maxContentWidth'];

	constructor(@IConfigurationService configuration: IConfigurationService) {
		super();
		this.fontFamily = observableConfigValue(ChatConfiguration.FontFamily, 'default', configuration)
			.map(value => value === 'default' || !value.trim() ? null : value);
		this.fontSize = observableConfigValue(ChatConfiguration.FontSize, 13, configuration);
		this.maxContentWidth = observableConfigValue<unknown>(ChatConfiguration.MaxContentWidth, CHAT_DEFAULT_MAX_CONTENT_WIDTH, configuration)
			.map(value => {
				if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return CHAT_DEFAULT_MAX_CONTENT_WIDTH;
				return value === 0 ? Number.POSITIVE_INFINITY : value;
			});
	}
}
