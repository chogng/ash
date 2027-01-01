export const stillView = { x: -30, y: -20, width: 320, height: 200 };
export const stillShapes = [
	{ id: 'rect', kind: 'rectangle', x: -18, y: 2, width: 83, height: 47, rotation: 17, fill: '#4374bf' },
	{ id: 'oval', kind: 'ellipse', x: 89, y: 24, width: 180, height: 72, rotation: -8, fill: '#f40954' },
	{ id: 'label', kind: 'text', x: -12, y: 111, width: 205, height: 44, rotation: 0, fill: '#121213', text: 'North 42°', fontSize: 27 },
] as const;
