import { localize } from '../../../../nls.js';
import { ConfigurationScope, Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { COMMENTS_THREAD_EXPERIMENTAL_STYLE_SETTING, type CommentThreadStyle } from '../common/commentsConfiguration.js';

function flag(title: string, description: string) {
	return { type: 'boolean' as const, default: true, description, scope: ConfigurationScope.WINDOW, ashSetting: { valueType: 'boolean' as const, title, description } };
}

function choice(title: string, description: string, value: string, items: [string, string][]) {
	return {
		type: 'string' as const, enum: items.map(([key]) => key), default: value, description, scope: ConfigurationScope.WINDOW,
		ashSetting: { valueType: 'select' as const, title, description, options: items.map(([key, label]) => ({ value: key, label })) },
	};
}

const inlineLabel = localize('comments.thread.experimental.style.inline', 'Inline');
const floatingLabel = localize('comments.thread.experimental.style.floating', 'Floating');
const description = localize('comments.thread.experimental.style', 'Choose where comments open in editors and review diffs.');

Registry.as<IConfigurationRegistry>(Extensions.Configuration).deltaConfiguration({
	addedConfigurations: [{
		id: 'comments',
		title: localize('comments.configurationTitle', 'Comments'),
		properties: {
			'comments.openView': choice(localize('comments.openTitle', 'Open Comments view'), localize('comments.openDescription', 'Choose when to open the Comments view for files with discussions.'), 'firstFile', [
				['never', localize('comments.never', 'Never')], ['file', localize('comments.everyFile', 'Every file with comments')],
				['firstFile', localize('comments.firstFile', 'First file with comments')], ['firstFileUnresolved', localize('comments.firstUnresolved', 'First file with unresolved comments')],
			]),
			'comments.visible': flag(localize('comments.visibleTitle', 'Editor comments'), localize('comments.visibleDescription', 'Show comment markers and discussions in editors.')),
			'comments.useRelativeTime': flag(localize('comments.timeTitle', 'Relative timestamps'), localize('comments.timeDescription', 'Show how long ago a comment was posted.')),
			'comments.maxHeight': flag(localize('comments.limitTitle', 'Limit comment height'), localize('comments.limitDescription', 'Scroll long discussions inside the comment widget.')),
			'comments.collapseOnResolve': flag(localize('comments.resolveTitle', 'Collapse resolved discussions'), localize('comments.resolveDescription', 'Collapse a discussion when it is resolved.')),
			'comments.thread.confirmOnCollapse': choice(localize('comments.confirmTitle', 'Confirm before collapsing'), localize('comments.confirmDescription', 'Ask before collapsing a discussion with an unsent comment.'), 'whenHasUnsubmittedComments', [
				['whenHasUnsubmittedComments', localize('comments.unsent', 'When a draft exists')], ['never', localize('comments.never', 'Never')],
			]),
			'accessibility.verbosity.comments': flag(localize('comments.verbosityTitle', 'Comments accessibility help'), localize('comments.verbosityDescription', 'Announce how to open accessibility help for comments.')),
			[COMMENTS_THREAD_EXPERIMENTAL_STYLE_SETTING]: {
				type: 'string',
				enum: ['inline', 'floating'] satisfies CommentThreadStyle[],
				default: 'inline',
				description,
				scope: ConfigurationScope.WINDOW,
				tags: ['experimental'],
				ashSetting: {
					valueType: 'select',
					title: localize('comments.thread.styleTitle', 'Review comment style'),
					description,
					options: [{ value: 'inline', label: inlineLabel }, { value: 'floating', label: floatingLabel }],
				},
			},
		},
	}]
});
