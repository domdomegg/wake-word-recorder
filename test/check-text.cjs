// Checks the translations against text.en.js.   node test/check-text.cjs [de fr ...]
const fs = require('fs'),
	vm = require('vm'),
	D = __dirname + '/../src';
const load = (f) => {
	const c = vm.createContext({});
	vm.runInContext(fs.readFileSync(f, 'utf8') + '\n;globalThis.OUT = globalThis.TR || { text: TEXT, commands: ENGLISH };', c);
	return c.OUT;
};
const en = load(D + '/text.en.js'),
	OWN = ['readme', 'creditsText'],
	keys = Object.keys(en.text).filter((k) => !OWN.includes(k)),
	blanks = (s) => String([...String(s).matchAll(/\{\w+\}/g)].map((m) => m[0]).sort());
let bad = 0;
const names = process.argv.slice(2).length ? process.argv.slice(2) : fs.readdirSync(D + '/text').map((f) => f.replace('.js', ''));
for (const l of names) {
	const say = (m) => {
		console.log(`${l}: ${m}`);
		bad++;
	};
	let T;
	try {
		T = load(`${D}/text/${l}.js`);
	} catch (e) {
		say(e.message);
		continue;
	}
	if (T.lang !== l) say('lang is ' + T.lang);
	for (const k of keys) {
		const a = en.text[k],
			b = T.text[k];
		if (b == null || !String(b).trim()) {
			say('missing ' + k);
			continue;
		}
		if (Array.isArray(a) ? !Array.isArray(b) || a.length !== b.length : typeof b !== 'string') {
			say('wrong kind: ' + k);
			continue;
		}
		if (blanks(a) !== blanks(b)) say(`blanks differ in ${k}: ${blanks(a)} / ${blanks(b)}`);
		if (/Okay Nabu/.test(a) && !/Okay Nabu/.test(b)) say('lost “Okay Nabu” in ' + k);
		if (/https:\/\/|ESPHome|\.tflite/.test(a) && !/https:\/\/|ESPHome|\.tflite/.test(b)) say('lost a name in ' + k);
	}
	for (const k of Object.keys(T.text)) if (!keys.includes(k)) say('unknown ' + k);
	if (T.commands.length !== en.commands.length) say(`${T.commands.length} phrases, not ${en.commands.length}`);
	if (new Set(T.commands).size !== T.commands.length) say('repeated phrases: ' + T.commands.filter((c, i) => T.commands.indexOf(c) !== i));
	if (T.commands.some((c) => !c.trim() || /Okay Nabu/.test(c))) say('a phrase is empty or includes the wake word');
}
console.log(bad ? `${bad} problems` : `ALL PASS: ${names.join(' ')}`);
process.exit(bad ? 1 : 0);
