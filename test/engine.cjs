// The training engine on made-up data: training from the starting model has to learn.   node test/engine.cjs
const crypto = require('crypto'),
	fs = require('fs'),
	path = require('path'),
	root = path.join(__dirname, '..');
const { Nabu } = require('../engine/nabu.js'),
	Tflite = require('../engine/tflite.js');
let seed = 1;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const check = (name, pass, extra) => {
	console.log(pass ? 'ok  ' : 'FAIL', name, extra);
	if (!pass) process.exitCode = 1;
};

(async () => {
	const template = new Uint8Array(fs.readFileSync(root + '/data/template.tflite'));
	const net = await Nabu.create(fs.readFileSync(root + '/engine/nabu.wasm')),
		size = 6440,
		batch = 32;
	const start = new Uint8Array(fs.readFileSync(root + '/data/start.tflite'));
	net.weights = Tflite.read(start);
	// Each example is smooth noise. Wake words have an extra rising band
	const x = new Float32Array(batch * size),
		y = new Float32Array(batch),
		weight = new Float32Array(batch).fill(1);
	for (let i = 0; i < batch; i++) {
		y[i] = i % 2;
		for (let row = 0; row < size / 40; row++)
			for (let band = 0; band < 40; band++)
				x[i * size + row * 40 + band] = random() * 8 + (y[i] && row > 100 && Math.abs(band - row / 5) < 4 ? 14 : 0);
	}
	const losses = [];
	for (let i = 0; i < 40; i++) losses.push(net.step(x, y, weight, batch, 1e-3));
	check(
		'training learns',
		losses.at(-1) < losses[0] / 2 && losses.every(Number.isFinite),
		`${losses[0].toFixed(3)} to ${losses.at(-1).toFixed(3)}`,
	);
	check(
		'the comparison is with the official okay_nabu 20241226.3',
		crypto.createHash('sha256').update(template).digest('hex') === 'd89128c4d16a72de429119fb2254ce46649553c2a24f5dd840175c80d7b9d094',
		'',
	);
	check('the official model is valid', Tflite.valid(template, template), '');
	check('the starting model is valid', Tflite.valid(start, template), '');
})();
