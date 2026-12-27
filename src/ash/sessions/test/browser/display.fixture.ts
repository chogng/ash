import '../../contrib/projects/browser/media/projectsList.css';
import { h } from '../../../base/browser/dom.js';
import { Lxicon } from '../../../base/common/lxicons.js';
import { defineComponentFixture, defineThemedFixtureGroup } from '../../../workbench/test/browser/componentFixtures/fixtureUtils.js';
import { renderAvatar } from '../../contrib/avatar/browser/avatar.js';
import * as projects from '../../contrib/projects/browser/views/projectsList.js';

export default [
	...defineThemedFixtureGroup({ path: 'display/' }, {
		Avatar: defineComponentFixture({
			source: 'src/ash/sessions/contrib/avatar/browser/avatar.ts',
			description: 'Profile fallbacks for a user and an agent without a custom portrait.',
			render: ({ container }) => {
				for (const fallback of ['A', Lxicon.account]) {
					const avatar = h(container.ownerDocument, 'span');
					renderAvatar(avatar, undefined, fallback);
					container.append(avatar);
				}
				return [container];
			},
		}),
	}),
	// The Git comparison host can load a revisions-old project module without the skeleton export.
	...defineThemedFixtureGroup({ path: 'feedback/' }, typeof projects.createProjectSkeleton !== 'function' ? {} : {
		Skeleton: defineComponentFixture({
			source: 'src/ash/sessions/contrib/projects/browser/views/projectsList.ts',
			description: 'The project grid reserves space for six cards while data loads.',
			render: ({ container }) => {
				const host = h(container.ownerDocument, 'div', { className: 'ash-projects-list-feedback' }, projects.createProjectSkeleton(container.ownerDocument));
				container.append(host);
				return [container];
			},
		}),
	}),
];
