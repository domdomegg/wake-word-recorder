// ---------- donating recordings. DONATE_API is set when the page is built (see README.md). While it's empty nothing can be sent, and the page says so before and after they choose.
// The service: ../donations/README.md. CONSENT names the exact words shown (donateText and donateMore in text.en.js), so give it a new name whenever they change, there and here.
// Before donating opens: the translated words in text/ need checking by someone who speaks each language, and the service needs to know which language was shown.
const DONATE_API = '__DONATE_API__',
	CONSENT = 'draft-1',
	GIFT_MAX = 5e7;
let gift = null;
if (!DONATE_API) choice = false; // donating isn't open, so nobody is asked
if (DONATE_API && store.get('donateFor', '') !== CONSENT) choice = null; // an answer given before donating opened, or to other words, doesn't count: ask again
function answer(v) {
	choice = v;
	answered = true;
	store.set('donate', v);
	if (DONATE_API && !v) store.set('donateFor', CONSENT);
	shown = '';
	render();
}
// Asked while they wait, and again before they see the model if they haven't answered
function donate() {
	if (choice != null)
		return !answered
			? null
			: gift
				? giftBox()
				: el('section', { class: 'ask' }, el('p', { role: 'status' }, t(choice ? 'donateYesDone' : 'donateNoDone')));
	return el(
		'section',
		{ class: 'ask', 'aria-labelledby': 'askTitle' },
		el('h2', { id: 'askTitle' }, t('donateTitle')),
		DONATE_API
			? el(
					'p',
					{},
					t('donateText'),
					' ',
					linkish(
						t('donateMoreLink'),
						() =>
							dialog(
								t('donateMoreLink'),
								'',
								TEXT.donateMore.map((x) => el('p', {}, x)),
								[btn(t('close'), shut, 'main')],
							),
						'donateMore',
					),
				)
			: [P_('donateText'), muted(t('donateSoon'))],
		actions([btn(t('donateYes'), yes, 'main', null, 'donateYes'), btn(t('donateNo'), () => answer(false), 'second', null, 'donateNo')]),
	);
}
// A yes covers the recordings there are now, of the people named in it. With several people, each has to be turned on: nobody is included by default
function yes() {
	if (!DONATE_API) return answer(true);
	const ids = new Set(wakes(all()).map((c) => c.id)),
		L = people.filter((p) => wakes(of(p.id)).length),
		go = (chosen) => {
			gift = { state: 'sending', ids, chosen };
			answer(true);
			give(gift);
		};
	if (L.length < 2) return go(L.map((p) => p.id));
	const on = new Set(),
		ok = btn(
			t('donateYes'),
			() => {
				if (!on.size) return;
				shut();
				go(L.filter((p) => on.has(p.id)).map((p) => p.id));
			},
			'main',
			null,
			'giftOk',
		);
	ok.disabled = true;
	dialog(
		t('giftWho'),
		'',
		[
			P_('giftWhoText'),
			el(
				'div',
				{},
				L.map((p) => {
					const s = el('ha-switch', { 'aria-label': nameOf(p.id) });
					s.addEventListener('change', () => {
						s.checked ? on.add(p.id) : on.delete(p.id);
						ok.disabled = !on.size;
					});
					return el('label', { class: 'pick' }, el('span', {}, `${nameOf(p.id)} · ${wakes(of(p.id)).length}`), s);
				}),
			),
		],
		[btn(t('cancel'), shut, 'plain'), ok],
	);
}
// The zip that's sent. Not the one people export: no names, times, microphone or model. People are numbers, and a phrase is only written down if it's one this page asks for
// Recordings can be in more than one language, if it was changed part way through
async function askedIn(l) {
	let list = l === LANG ? COMMANDS : l === 'en' ? ENGLISH : [];
	if (l !== LANG && l !== 'en' && LANGS.includes(l))
		try {
			const was = globalThis.TR;
			await script(SITE + `text/${l}.js?asked`);
			PHRASES[l] ??= globalThis.TR.lang === l ? globalThis.TR.commands : [];
			globalThis.TR = was;
			list = PHRASES[l];
		} catch {}
	return new Set(list.map((c) => `${WAKE}, ${c}`));
}
const PHRASES = {};
async function giftFiles({ ids, chosen }) {
	const asked = {};
	for (const l of new Set(all().map((c) => c.lang))) asked[l] = await askedIn(l);
	const r3 = (v) => (v == null ? null : Math.round(v * 1000) / 1000),
		dir = 'okay-nabu-donation/',
		files = [],
		list = [],
		n = {};
	for (const c of all()
		.filter((c) => ids.has(c.id) && chosen.includes(c.person) && c.kind === 'wake' && !c.why)
		.sort((a, b) => a.at - b.at)) {
		const who = 'person-' + (chosen.indexOf(c.person) + 1),
			k = (n[who] = (n[who] || 0) + 1),
			distance = [...BATCHES, 'extra'].includes(c.batch) ? c.batch : 'extra',
			f = `${who}/${String(k).padStart(3, '0')}_${distance}.wav`;
		files.push([dir + f, wav(c.pcm)]);
		list.push({
			file: f,
			person: who,
			text: asked[c.lang].has(c.text) ? c.text : null,
			language: c.lang,
			distance,
			duration_s: r3(c.duration),
			speech_start_s: r3(c.speech_start),
			speech_end_s: r3(c.speech_end),
			speech_db: r3(c.level_db),
			noise_db: r3(c.noise_db),
		});
	}
	return files.length
		? [
				[
					dir + 'recordings.json',
					new TextEncoder().encode(
						JSON.stringify(
							{
								format: 'donation-1',
								wake_word: WAKE,
								language: langOf(all().filter((c) => ids.has(c.id) && chosen.includes(c.person) && c.kind === 'wake' && !c.why)),
								sample_rate: SR,
								consent: CONSENT,
								recordings: list,
							},
							null,
							1,
						),
					),
				],
				...files,
			]
		: files;
}
const quiet = { credentials: 'omit', referrerPolicy: 'no-referrer' },
	post = (path, body) =>
		fetch(DONATE_API + path, { ...quiet, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const remember = (code, sent) => store.set('donations', [...store.get('donations', []).filter((d) => d.code !== code), { code, sent }]);
async function give(g) {
	const over = (state, more) => {
		if (gift !== g) return;
		Object.assign(g, { state }, more);
		if (state === 'sent') store.set('donateFor', CONSENT);
		$('#gift')?.replaceWith(giftBox());
	};
	over('sending');
	try {
		while (making?.what === 'phaseCheck') await new Promise((r) => setTimeout(r, 200)); // the check leaves out the ones that didn't work
		if (gift !== g) return;
		const files = await giftFiles(g);
		if (gift !== g) return;
		if (!files.length) return over('giftNone');
		const z = zip(files),
			mb = (max) => ({ mb: Math.ceil(z.size / 1e6), max: Math.floor(max / 1e6) });
		g.n = files.length - 1;
		if (z.size > GIFT_MAX) return over('giftBig', mb(GIFT_MAX));
		for (let tries = 0; tries < 3; tries++) {
			if (!g.up) {
				const r = await post('/donations', { sizeBytes: z.size, consentVersion: CONSENT, agreed: true }),
					j = await r.json().catch(() => ({}));
				if (!r.ok)
					return over(
						r.status === 409 ? 'giftOld' : r.status === 413 ? 'giftBig' : j.error === 'full_today' ? 'giftFull' : 'giftFail',
						r.status === 413 ? mb(j.maxBytes || GIFT_MAX) : {},
					);
				g.up = j;
				remember(j.deletionCode, false);
			} // kept before sending: if the answer gets lost, they can still delete it
			let u;
			try {
				u = await fetch(g.up.uploadUrl, { ...quiet, method: 'PUT', headers: g.up.uploadHeaders, body: z });
			} catch {
				await new Promise((r) => setTimeout(r, 1000));
				continue;
			}
			if (u.ok || u.status === 412) {
				remember(g.up.deletionCode, true);
				return over('sent', { code: g.up.deletionCode });
			}
			if (u.status === 403) g.up = null;
			else await new Promise((r) => setTimeout(r, 1000));
		}
		over('giftFail');
	} catch (e) {
		console.warn('donation:', e.message);
		over('giftFail');
	}
}
const copyBtn = (text, from) => {
	const b = btn(t('copy'), async () => {
		try {
			await navigator.clipboard.writeText(text);
			b.textContent = t('copied');
		} catch {
			getSelection().selectAllChildren(from);
		}
	});
	b.size = 'm';
	return b;
};
function giftBox() {
	const g = gift,
		box = (...k) => el('section', { id: 'gift', class: 'ask', role: 'status' }, k);
	if (g.state === 'sending') return box(P_('giftSending'));
	if (g.state === 'sent') {
		const code = el('pre', { tabIndex: 0, id: 'giftCode' }, g.code);
		return box(
			el('h2', {}, t('giftThanks')),
			P_('giftSent', { n: g.n }),
			el('div', {}, P_('giftCode'), code, copyBtn(g.code, code)),
			muted(t('giftKeep')),
		);
	}
	const again = ['giftFail', 'giftFull'].includes(g.state);
	return box(
		el('ha-alert', { alertType: 'warning' }, t(g.state, g)),
		again || g.state === 'giftBig'
			? actions([
					btn(
						t('tryAgain'),
						() => {
							if (g.state === 'giftBig')
								g.ids = new Set(
									wakes(all())
										.map((c) => c.id)
										.filter((i) => g.ids.has(i)),
								);
							give(g);
						},
						'second',
						null,
						'giftAgain',
					),
				])
			: null,
	);
}
function deleteGift() {
	const last = store.get('donations', []).at(-1)?.code || '',
		code = el('ha-input', { id: 'code', label: t('giftDeleteCode'), value: last, autocomplete: 'off' }),
		said = el('div', { role: 'status' }),
		say = (k, kind) => said.replaceChildren(el('ha-alert', { alertType: kind }, t(k)));
	dialog(
		t('deleteGift'),
		'',
		[P_('giftDeleteText'), code, said],
		[
			btn(t('cancel'), shut, 'plain'),
			Object.assign(
				btn(
					t('deleteAllYes'),
					async () => {
						try {
							const r = await post('/deletions', { deletionCode: code.value || '' });
							if (r.ok) {
								store.set(
									'donations',
									store.get('donations', []).filter((d) => d.code !== code.value),
								);
								say('giftDeleted', 'success');
							} else say(r.status === 400 ? 'giftBadCode' : 'giftDeleteFail', 'warning');
						} catch {
							say('giftDeleteFail', 'warning');
						}
					},
					'main',
					null,
					'giftDelete',
				),
				{ variant: 'danger' },
			),
		],
	);
}
