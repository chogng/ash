import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { getGitHubRepositoryFromRemoteUrl } from '../../common/githubUrls.js';

suite('GitHub remote URLs', () => {
	const expected = { owner: 'Team', repo: 'Project' };

	test('preserves repository case across HTTP and SSH transports', () => {
		for (const url of [
			' https://WWW.GitHub.com/Team/Project.GIT/ ',
			'http://user@github.com:8080/Team/Project',
			'HTTPS://user:pass@GitHub.com/Team/Pro%6Aect.git?ref=main#readme',
			'ssh://git@github.com-work:22/Team/Project.git',
			'git@work-github.com:Team/Project.git',
		]) {
			assert.deepEqual(getGitHubRepositoryFromRemoteUrl(url), expected, url);
		}
	});

	test('configured hosts replace the defaults and ignore port numbers', () => {
		const hosts = [' GHE.example.org:443 '];
		const url = 'https://ghe.example.org/Team/Project.git';
		assert.deepEqual(getGitHubRepositoryFromRemoteUrl(url, hosts), expected);
		assert.deepEqual(getGitHubRepositoryFromRemoteUrl('git@ghe.example.org:Team/Project', hosts), expected);
		assert.equal(getGitHubRepositoryFromRemoteUrl(url), undefined);
		assert.equal(getGitHubRepositoryFromRemoteUrl('https://github.com/Team/Project', hosts), undefined);
	});

	test('rejects lookalike web hosts, malformed remotes and non-repository paths', () => {
		for (const url of [
			'https://work-github.com/Team/Project', 'https://github.com.example.org/Team/Project',
			'https://a@b@github.com/Team/Project', 'git@github.com:Team:Project',
			'https://a%40b@github.com/Team/Project', 'https://github.com/extra/../Team/Project',
			'https://github.com/extra/%2e%2e/Team/Project', 'ssh://github.com/Team/%ZZ',
			'git://github.com/Team/Project', 'https://github.com/Team/.git',
			'https://github.com/Team/Project/issues', 'https://github.com/Team',
		]) {
			assert.equal(getGitHubRepositoryFromRemoteUrl(url), undefined, url);
		}
	});
});
