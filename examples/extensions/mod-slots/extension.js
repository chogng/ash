const { mods } = require('@ash/sdk');

exports.activate = () => {
	mods.register('counter', on => {
		let count = 0;
		let step = 1;
		const show = $ => $.ui.place({
			id: 'count', kind: 'band', slot: 'abovePrompt', title: 'Counter', text: String(count),
			actions: [{ id: 'add', label: step === 1 ? 'Add one' : 'Add ' + step }, { id: 'close', label: 'Close' }],
		});
		on('activate', $ => {
			$.command.register({
				name: 'slot-demo', description: 'Open a local counter', runOnAccept: true,
				parameters: [
					{ name: 'start', description: 'Initial count', choices: ['0', '5', '10'] },
					{
						name: 'step', kind: 'option', description: 'Increment',
						choices: {
							search(query, { start }) {
								const steps = Number(start) >= 10 ? ['1', '5', '10'] : ['1', '2', '5'];
								const aliases = { 1: 'one 一', 2: 'two 二', 5: 'five 五', 10: 'ten 十' };
								return steps.filter(value => value.startsWith(query) || aliases[value].includes(query.toLowerCase()));
							},
						},
					},
				],
			});
		});
		on('command.run', { command: 'slot-demo' }, ($, { params = {} }) => {
			const start = Number(params.start ?? count);
			const increment = Number(params.step ?? 1);
			if (!Number.isSafeInteger(start) || !Number.isSafeInteger(increment) || increment <= 0) {
				return $.ui.place({ id: 'error', kind: 'band', title: 'Counter', text: 'Use a whole number and a positive step.' });
			}
			count = start;
			step = increment;
			show($);
		});
		on('ui.action', { id: 'count' }, ($, { action }) => {
			if (action === 'close') return $.ui.close({ id: 'count' });
			if (action === 'add') {
				count += step;
				show($);
			}
		});
	});
};
