import '../../../browser/media/notifications.css';
import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { Badge } from '../../../../base/browser/ui/countBadge/countBadge.js';
import { createLoadingSpinner } from '../../../../base/browser/ui/loadingSpinner/loadingSpinner.js';
import { ProgressBar } from '../../../../base/browser/ui/progressbar/progressbar.js';
import { ActionRunner } from '../../../../base/common/actions.js';
import { Event } from '../../../../base/common/event.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { InMemoryConfigurationService } from '../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { InstantiationService } from '../../../../platform/instantiation/common/instantiationService.js';
import { defaultButtonStyles, defaultInputBoxStyles, defaultCountBadgeStyles, defaultProgressBarStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { NotificationTemplateRenderer } from '../../../browser/parts/notifications/notificationsViewer.js';
import { SessionsEmptyState } from '../../../browser/parts/sessions/sessionsEmptyState.js';
import { ChatReadOnlyBanner } from '../../../contrib/chat/browser/widget/chatReadOnlyBanner.js';
import { TestNotificationService } from '../../../services/notification/test/common/testNotificationService.js';
import { isolatedOpener, menuHost } from './fixtureServices.js';
import { defineComponentFixture, defineThemedFixtureGroup } from './fixtureUtils.js';

const feedback = defineThemedFixtureGroup({ path: 'feedback/' }, {
	ControlStates: defineComponentFixture({
		source: 'src/ash/base/browser/ui/inputbox/inputbox.ts',
		description: 'Compare empty, invalid, disabled and loading states. Type a name to clear the alert. Hover or focus Save to inspect its interactive states.',
		keyboard: 'Tab skips the disabled actions. Enter on Save checks the project name.',
		render: ({ container, disposableStore: store }) => {
			const doc = container.ownerDocument;
			const input = store.add(new InputBox(container, { ariaLabel: 'Project name', placeholder: 'Project name', presentation: 'field', inputBoxStyles: defaultInputBoxStyles }));
			const validate = () => input.showValidation(input.value.trim() ? '' : 'Enter a project name.');
			validate();
			store.add(input.onDidChange(validate));
			const actions = h(doc, 'div');
			Object.assign(actions.style, { display: 'flex', flexWrap: 'wrap', gap: 'var(--ash-spacing-size80)', marginTop: 'var(--ash-spacing-size120)' });
			container.append(actions);
			store.add(new Button(actions, { ...defaultButtonStyles, label: 'Save', presentation: 'primary', onClick: validate }));
			store.add(new Button(actions, { ...defaultButtonStyles, label: 'Save', presentation: 'secondary', enabled: false }));
			const busy = store.add(new Button(actions, { ...defaultButtonStyles, label: 'Saving', presentation: 'secondary', enabled: false }));
			busy.element.setAttribute('aria-busy', 'true');
			busy.element.prepend(createLoadingSpinner(doc));
			return [container];
		},
	}),
	Toast: defineComponentFixture({
		source: 'src/ash/workbench/browser/parts/notifications/notificationsViewer.ts',
		description: 'An isolated notification store drives one dismissible toast.',
		render: ({ container, disposableStore: store }) => {
			const notifications = store.add(new TestNotificationService());
			notifications.info('Review complete. All 12 checks passed.');
			const menus = menuHost(store, container);
			const toast = store.add(new NotificationTemplateRenderer(container, notifications.model.getNotifications()[0], 'toast',
				store.add(new ActionRunner()), id => {
					notifications.model.remove(id);
					toast.dispose();
					container.append(h(container.ownerDocument, 'output', 'Dismissed'));
				}, {
				contextMenuStyle: 'custom', onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None,
				showContextMenu: delegate => menus.showContextMenu({ ...delegate, getActions: delegate.getActions ?? (() => []) }),
				hideContextMenu() { },
			}, notifications, store.add(new InMemoryConfigurationService()), isolatedOpener));
			return [container];
		},
	}),
	Banner: defineComponentFixture({
		source: 'src/ash/workbench/contrib/chat/browser/widget/chatReadOnlyBanner.ts',
		description: 'A read-only conversation offers a local recovery action.',
		render: ({ container, disposableStore }) => {
			const banner = disposableStore.add(new ChatReadOnlyBanner(container.ownerDocument, error => { throw error; }));
			banner.render({ message: 'This conversation is archived.', action: { label: 'Restore', run: async () => banner.render({ message: 'Conversation restored.' }) } });
			container.append(banner.domNode);
			return [container];
		},
	}),
	EmptyState: defineComponentFixture({
		source: 'src/ash/workbench/browser/parts/sessions/sessionsEmptyState.ts',
		description: 'An empty search result with a recovery hint.',
		render: ({ container, disposableStore: store }) => {
			const empty = store.add(new SessionsEmptyState(container, undefined, store.add(new InstantiationService())));
			empty.show({ icon: Lxicon.search, title: 'No matching sessions', description: 'Try a shorter search or clear the filters.' });
			return [container];
		},
	}),
});

const layout = defineThemedFixtureGroup({ path: 'layout/' }, {
	StackAndDivider: defineComponentFixture({
		source: 'src/ash/base/browser/ui/countBadge/countBadge.ts',
		description: 'A wrapping stack of tags uses Badge and a native divider. Spacing follows the theme.',
		render: ({ container, disposableStore }) => {
			const doc = container.ownerDocument;
			const tags = h(doc, 'div');
			Object.assign(tags.style, { display: 'flex', flexWrap: 'wrap', gap: 'var(--ash-spacing-size80)' });
			for (const label of ['Accessibility', 'Design', 'Performance', 'Tests']) disposableStore.add(new Badge(tags, label, { presentation: 'outlined' }, defaultCountBadgeStyles));
			container.append(h(doc, 'strong', 'Review labels'), h(doc, 'hr'), tags);
			return [container];
		},
	}),
});

const display = defineThemedFixtureGroup({ path: 'display/' }, {
	Spinner: defineComponentFixture({
		source: 'src/ash/base/browser/ui/loadingSpinner/loadingSpinner.ts',
		description: 'An indeterminate process with a text alternative.',
		render: ({ container }) => {
			const doc = container.ownerDocument;
			container.append(h(doc, 'span', { attributes: { role: 'status' } }, createLoadingSpinner(doc), ' Loading projects'));
			return [container];
		},
	}),
	ProgressBar: defineComponentFixture({
		source: 'src/ash/base/browser/ui/progressbar/progressbar.ts',
		description: 'A determinate native progress indicator with a normalized value.',
		render: ({ container, disposableStore }) => {
			container.append('Indexing files · 64%');
			const progress = disposableStore.add(new ProgressBar(container, defaultProgressBarStyles));
			progress.element.setAttribute('aria-label', 'Indexing files');
			progress.value = 0.64;
			return [container];
		},
	}),
});

export default [...feedback, ...layout, ...display];
