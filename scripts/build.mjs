import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
// Builds dist/: the page as one file, with Home Assistant's components, its design tokens and Roboto inside, and the files it loads as it runs.
const FRONTEND = '20261125.7',
	root = path.resolve(import.meta.dirname, '..'),
	fe = root + '/.frontend/' + FRONTEND,
	nm = root + '/node_modules',
	dist = root + '/dist',
	out = dist + '/index.html',
	here = root + '/src';
if (!fs.existsSync(fe)) {
	const tmp = fe + '.tmp';
	fs.rmSync(tmp, { recursive: true, force: true });
	const git = (...a) => execFileSync('git', a, { stdio: 'inherit' });
	git(
		'clone',
		'--quiet',
		'--depth',
		'1',
		'--branch',
		FRONTEND,
		'--filter=blob:none',
		'--sparse',
		'-c',
		'advice.detachedHead=false',
		'https://github.com/home-assistant/frontend.git',
		tmp,
	);
	git('-C', tmp, 'sparse-checkout', 'set', 'src', 'packages');
	fs.renameSync(tmp, fe);
}
fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });
const esbuild = createRequire(nm + '/x.js')('esbuild');
const stub = {
	name: 'no-translations',
	setup(b) {
		// ha-alert only uses translations for a dismiss button we never show; the real module pulls in the whole app
		b.onResolve({ filter: /consume-context-entry$/ }, () => ({ path: 'stub', namespace: 'stub' }));
		b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const consumeLocalize = () => () => {};' }));
	},
};
const noIcons = {
	name: 'no-font-awesome',
	setup(b) {
		// the base button registers a Font Awesome icon element (100 KB, can fetch from a CDN) for a menu arrow we never show
		b.onResolve({ filter: /\/icon\/icon(\.js)?$/ }, () => ({ path: 'icon', namespace: 'none' }));
		b.onLoad({ filter: /.*/, namespace: 'none' }, () => ({ contents: 'export default class {}' }));
	},
};
const addJs = {
	name: 'js-extension',
	setup(b) {
		// the frontend's own bundler adds these extensions; esbuild doesn't
		b.onResolve({ filter: /^(lit|@home-assistant\/webawesome\/dist)\// }, (a) =>
			a.path.endsWith('.js') ? undefined : b.resolve(a.path + '.js', { kind: a.kind, resolveDir: nm, importer: a.importer }),
		);
	},
};
const opts = {
	bundle: true,
	minify: true,
	write: false,
	target: 'es2022',
	format: 'iife',
	nodePaths: [nm],
	alias: { '@ha': fe + '/src' },
	plugins: [stub, noIcons, addJs],
	legalComments: 'none',
	metafile: true,
	conditions: ['ha-source'],
	tsconfigRaw: { compilerOptions: { experimentalDecorators: true, useDefineForClassFields: false } },
	define: { __STATIC_PATH__: '""', __DEV__: 'false' },
};
const js = await esbuild.build({ ...opts, entryPoints: [here + '/components.ts'] });
const th = await esbuild.build({ ...opts, format: 'cjs', platform: 'node', entryPoints: [here + '/theme.ts'] });
const m = { exports: {} };
new Function('module', 'exports', 'require', th.outputFiles[0].text)(m, m.exports, createRequire(nm + '/x.js'));
const css = (await esbuild.transform(m.exports.default, { loader: 'css', minify: true })).code;
const font = [400, 500]
	.map(
		(w) =>
			`@font-face{font-family:Roboto;font-weight:${w};src:url(data:font/woff2;base64,${fs.readFileSync(`${here}/fonts/roboto-${w}.woff2`).toString('base64')}) format("woff2")}`,
	)
	.join('');
// DONATE_API=https://… (the backend's apiUrl) opens donating. DONATE_UPLOAD: where uploads go, if not S3 in eu-west-1
const api = (process.env.DONATE_API || '').replace(/\/$/, '');
if (api && (!/^https?:$/.test(new URL(api).protocol) || /['"\s;]/.test(api))) throw Error('DONATE_API must be a web address');
const part = (f) => fs.readFileSync(here + '/' + f, 'utf8').replaceAll('</script', '<\\/script');
const code = js.outputFiles[0].text.replaceAll('</script', '<\\/script'),
	html = fs
		.readFileSync(here + '/index.src.html', 'utf8')
		.replace('/*THEME*/', () => font + css)
		.replace('/*COMPONENTS*/', () => code)
		.replace('/*TEXT*/', () => part('text.en.js'))
		.replace('/*AUDIO*/', () => part('audio.js'))
		.replace('/*APP*/', () => part('app.js'))
		.replace('/*MODEL*/', () => part('model.js'))
		.replace('/*DONATE*/', () => part('donate.js').replace('__DONATE_API__', api))
		.replace(
			"connect-src 'self'",
			() =>
				"connect-src 'self'" + (api && ` ${new URL(api).origin} ${process.env.DONATE_UPLOAD || 'https://*.s3.eu-west-1.amazonaws.com'}`),
		)
		.replace('/*REMOTE*/', () => part('remote.js'));
// translations go beside the page, and only the one needed is loaded
const names = fs.readdirSync(here + '/text').filter((f) => /^[\w-]+\.js$/.test(f)),
	dir = path.dirname(out) + '/text';
fs.mkdirSync(dir, { recursive: true });
for (const f of names) fs.copyFileSync(`${here}/text/${f}`, `${dir}/${f}`);
fs.writeFileSync(
	out + '.tmp',
	html.replace('__LANGS__', () => JSON.stringify(['en', ...names.map((f) => f.slice(0, -3))])),
);
fs.renameSync(out + '.tmp', out);
for (const [d, want] of [
	['engine', /\.(js|wasm)$/],
	['data', /./],
]) {
	fs.mkdirSync(`${dist}/${d}`);
	for (const f of fs.readdirSync(`${root}/${d}`).filter((f) => want.test(f))) fs.copyFileSync(`${root}/${d}/${f}`, `${dist}/${d}/${f}`);
}
for (const f of ['LICENCES.md', 'LICENSE-APACHE-2.0.txt']) fs.copyFileSync(`${root}/${f}`, `${dist}/${f}`);
console.log(
	`components ${code.length >> 10} KB, theme ${css.length >> 10} KB, fonts ${font.length >> 10} KB, page ${html.length >> 10} KB`,
);
if (process.env.DETAIL)
	console.log(
		Object.entries(Object.values(js.metafile.outputs)[0].inputs)
			.sort((a, b) => b[1].bytesInOutput - a[1].bytesInOutput)
			.slice(0, 12)
			.map(([k, v]) => `${v.bytesInOutput} ${k.split('/').slice(-3).join('/')}`)
			.join('\n'),
	);
