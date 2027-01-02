import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { match, parse, parseExcludeExpression } from '../../common/glob.js';

suite('Configured path globs', () => {
	test('only enabled relative exceptions override excludes, including sibling rules', () => {
		const rules = parseExcludeExpression({
			'!keep.js': true, '*.js': { when: '$(basename).ts' }, '!drop.js': false, '!/absolute.js': true, '!': true, '{!}notes': true,
		});
		assert.deepEqual(rules.exceptions, ['keep.js']);
		assert.equal(rules.matches('keep.js', undefined, () => true), null);
		assert.equal(rules.matches('drop.js', undefined, () => true), '*.js');
		assert.equal(rules.matches('!notes'), '{!}notes');
		assert.equal(parse('!notes')('!notes'), true);
	});

	test('wildcards traverse only possible exception paths and skip unnamed version control folders', () => {
		const rules = parseExcludeExpression({ '**': true, '!src/{one,two}/**/Keep': true }, { ignoreCase: true });
		assert.equal(rules.couldExceptionMatchBeneath('src/ONE/lib'), true);
		assert.equal(rules.couldExceptionMatchBeneath('src/three'), false);
		assert.equal(rules.couldExceptionMatchBeneath('src/one/.git'), false);
		assert.equal(rules.isExcepted('src/two/a/b/keep/foo'), true);
		assert.equal(rules.isExcepted('src/one/.git/keep'), false);
		const branches = parseExcludeExpression({ '!{lib/js,lib/ts,docs}/entry': true });
		assert.equal(branches.couldExceptionMatchBeneath('lib'), true);
		assert.equal(branches.couldExceptionMatchBeneath('lib/js'), true);
		assert.equal(branches.couldExceptionMatchBeneath('lib/private'), false);
		assert.equal(parse({ base: '/Root', pattern: '*.TS' }, { ignoreCase: true })('/root/main.ts'), true);
	});

	test('matches zero or more directories, alternatives and character classes', () => {
		assert.deepEqual([
			match('**/*.ts', 'main.ts'),
			match('**/*.ts', 'src/nested/main.ts'),
			match('src/**/*.{ts,tsx}', 'src/main.tsx'),
			match('src/**/file[0-9]?.ts', 'src/deep/file1a.ts'),
			match('src/[!a]*.ts', 'src/b.ts'),
			match('src/[!a]*.ts', 'src/a.ts'),
			match('*.ts', 'src/main.ts'),
			match('**/*.{ts,{js,jsx}}', 'main.jsx'),
		], [true, true, true, true, true, false, false, true]);
	});

	test('uses relative bases and normalizes Windows separators', () => {
		assert.equal(match({ base: 'C:\\project', pattern: 'src\\**\\*.ts' }, 'C:\\project\\src\\main.ts'), true);
	});

	test('keeps broad relative patterns inside the exact base directory', () => {
		const matches = parse({ base: 'C:\\project\\', pattern: '**' });
		assert.deepEqual([
			matches('C:\\project\\main.ts'),
			matches('C:\\project\\nested\\main.ts'),
			matches('C:\\project'),
			matches('C:\\other\\main.ts'),
			matches('C:\\project-sibling\\main.ts'),
			matches('D:\\project\\main.ts'),
			match({ base: '/', pattern: '**' }, '/main.ts'),
		], [true, true, true, false, false, false, true]);
	});

	test('disables false rules and evaluates sibling conditions only when supplied', () => {
		const expression = parse({ '**/*.map': false, '**/*.js': { when: '$(basename).ts' } });
		assert.deepEqual([
			expression('main.map'),
			expression('src/main.js'),
			expression('src/main.js', undefined, name => name === 'main.ts'),
			expression('src/main.js', undefined, name => name === 'other.ts'),
		], [null, null, '**/*.js', null]);
	});
});
