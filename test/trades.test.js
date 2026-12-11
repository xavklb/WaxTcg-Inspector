import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runTrades } from '../extension/lib/runs.js';
import { DEFAULT_SETTINGS, normalizeSettings } from '../extension/lib/constants.js';
import {
  TRADE_LINK_RE,
  bestDeal,
  cardOwners,
  chatPartners,
  giveableCards,
  matchPlayer,
  rankTrades,
  tradeCandidates,
  tradeLink,
  enoughWishes,
  limitOwners,
  loadTradeMemory,
  readRecently,
  tradeMemorySig,
  startedArtists,
  tradesInProgress,
  withoutReserved,
} from '../extension/lib/trades.js';
import { respond, NOW } from '../dev/fixtures.js';

const track = (id, o = {}) => ({ id: String(id), title: `Titre ${id}`, artist: 'Artiste', artistId: 'a1', rarity: 'hit', ...o });
const card = (id, value) => ({ track: track(id), value });

test("chat du label : un joueur par pseudo, le plus récent d'abord, sans moi", () => {
  const out = chatPartners([
    { id: 1, who: 'A', text: 'salut', at: 10 },
    { id: 2, who: 'Moi', text: 'yo', at: 20, mine: true },
    { id: 3, who: 'B', text: 'hello', at: 30 },
    { id: 4, who: 'A', text: 'je cherche Gravité', at: 40 },
  ]);
  assert.deepEqual(out.map((p) => [p.who, p.count, p.lastText]), [['A', 2, 'je cherche Gravité'], ['B', 1, 'hello']]);
});

test('cartes à donner : un exemplaire en trop, jamais un coup de cœur', () => {
  const tracks = [track(1), track(2), track(3), track(4, { artistId: 'liked' }), track(5, { artistId: 'prot' })];
  const stats = {
    copies: { 1: [[10, null], [20, null]], 2: [[5, null]], 3: [[7, null], [8, null]], 4: [[1, null], [2, null]], 5: [[3, null], [4, null]] },
    lockedSerials: { 3: [8] },
    values: { 1: 100, 3: 300, 4: 400, 5: 500 },
  };
  const base = { tracks, stats, likedArtistIds: ['liked'], protectedArtistIds: ['prot'] };
  assert.deepEqual([...giveableCards(base).keys()], ['1'], 'sans les likés : seulement le doublon ordinaire');
  const all = giveableCards({ ...base, likedArtists: true, likedSongs: true });
  assert.deepEqual([...all.keys()], ['1', '3', '4', '5']);
  assert.equal(all.get('3').spare, 1, 'le numéro en cœur reste chez moi');
  assert.equal(all.get('3').likedSong, true);
  assert.equal(all.get('4').likedArtist, true);
  assert.deepEqual([...giveableCards({ ...base, likedSongs: true }).keys()], ['1', '3']);
  assert.deepEqual([...giveableCards({ ...base, likedArtists: true }).keys()], ['1', '4', '5']);
});

test('cartes à donner : mes cartes en un seul exemplaire, si je le choisis', () => {
  const tracks = [track(1), track(2), track(3)];
  const stats = { copies: { 1: [[10, null], [20, null]], 2: [[5, null]], 3: [[7, null]] }, lockedSerials: { 3: [7] }, values: { 1: 100, 2: 200, 3: 300 } };
  assert.deepEqual([...giveableCards({ tracks, stats }).keys()], ['1']);
  const all = giveableCards({ tracks, stats, lastCopies: true });
  assert.deepEqual([...all.keys()], ['1', '2'], "un seul exemplaire en coup de cœur n'est jamais donné");
  assert.equal(all.get('1').last, false);
  assert.equal(all.get('1').spare, 2);
  assert.equal(all.get('2').last, true);
});

test("correspondance : ses souhaits que je peux donner, mes souhaits qu'il a de libres", () => {
  const giveable = new Map([['1', card(1, 100)], ['2', card(2, 200)]]);
  const player = { username: 'Lina', wishes: ['2', '9'], cards: { 7: 1, 8: 0 }, tracks: [track(7)] };
  const m = matchPlayer(player, giveable, ['7', '8', '6'], new Map([['6', track(6)]]));
  assert.deepEqual(m.give.map((c) => c.track.id), ['2']);
  assert.deepEqual(m.want.map((c) => c.track.id), ['7']);
});

test('meilleur échange : équilibré, où je reçois le plus', () => {
  const give = [card(1, 100), card(2, 300), card(3, 900)];
  const want = [card(7, 950), card(8, 280)];
  const d = bestDeal(give, want);
  assert.equal(d.fair, true);
  assert.deepEqual(d.want.map((c) => c.track.id).sort(), ['7', '8']);
  assert.equal(d.wantValue, 1230);
  assert.ok(d.giveValue >= 1230 / 1.25 && d.giveValue <= 1230 * 1.25);
});

test("meilleur échange : à valeur égale, un doublon plutôt qu'un dernier exemplaire", () => {
  const last = { ...card(1, 500), last: true };
  const dup = { ...card(2, 500), last: false };
  const d = bestDeal([last, dup], [card(7, 500)]);
  assert.deepEqual(d.give.map((c) => c.track.id), ['2']);
  assert.equal(d.lastCount, 0);
});

test('meilleur échange : 5 cartes au plus de chaque côté', () => {
  const give = Array.from({ length: 10 }, (_, i) => card(i + 1, 100));
  const want = Array.from({ length: 10 }, (_, i) => card(i + 20, 100));
  const d = bestDeal(give, want);
  assert.equal(d.give.length, 5);
  assert.equal(d.want.length, 5);
  assert.equal(d.fair, true);
});

test("meilleur échange : sans équilibre, le plus proche s'il reste sous la limite du site (1,5)", () => {
  const d = bestDeal([card(1, 100)], [card(7, 140), card(8, 900)]);
  assert.equal(d.fair, false, '1,4 : accepté par le site, mais pas équilibré');
  assert.deepEqual(d.want.map((c) => c.track.id), ['7']);
  assert.equal(d.gap, 40);
  assert.equal(bestDeal([card(1, 100)], [card(7, 160)]), null, '1,6 : le site refuserait');
  assert.equal(bestDeal([card(1, 160)], [card(7, 100)]), null, "dans l'autre sens aussi");
  assert.equal(bestDeal([card(1, 150)], [card(7, 100)]).fair, false, '1,5 tout juste : accepté');
  assert.equal(bestDeal([card(1, 25)], [card(7, 260), card(8, 900)]), null);
  assert.equal(bestDeal([], [card(7, 1)]), null);
});

test('classement : chat puis mur WAX FM puis possesseurs ; dans chaque groupe, équilibrés puis ce que je reçois', () => {
  const t = (who, source, fair, wantValue) => ({ who, source, deal: { fair, wantValue, balance: 0 } });
  const ranked = rankTrades([
    t('own', 'owners', true, 9000),
    t('wallFair', 'wall', true, 100),
    t('chatUnfair', 'chat', false, 5000),
    t('chatSmall', 'chat', true, 100),
    t('chatBig', 'chat', true, 900),
  ]);
  assert.deepEqual(ranked.map((x) => x.who), ['chatBig', 'chatSmall', 'chatUnfair', 'wallFair', 'own']);
});

test('échanges en cours : joueurs écartés et cartes promises retirées', () => {
  const { partners, reserved } = tradesInProgress([
    { other: 'Kenzo', incoming: false, status: 'open', give: ['7003#2210', '7004'], want: ['7302#31'] },
    { other: 'Lina', incoming: true, status: 'open', give: ['7300#11'], want: ['7004#6100'] },
    { other: 'Zoe', incoming: false, status: 'declined', give: ['7005'], want: [] },
  ]);
  assert.deepEqual([...partners].sort(), ['kenzo', 'lina']);
  assert.deepEqual(Object.fromEntries(reserved), { 7003: 1, 7004: 2 }, 'ce que je donne, dans les deux sens');
  const giveable = new Map([['7003', { spare: 2 }], ['7004', { spare: 2 }], ['7005', { spare: 1 }]]);
  const left = withoutReserved(giveable, reserved);
  assert.deepEqual([...left.keys()], ['7003', '7005']);
  assert.equal(left.get('7003').spare, 1);
});

test("lien d'échange du site", () => {
  assert.equal(tradeLink('Lina_92', ['7003', '7004'], ['7200']), '#echange/Lina_92/7003,7004/7200');
  assert.equal(tradeLink('-MZ- x', [], ['1']), '#echange/-MZ-%20x/-/1');
  assert.ok(TRADE_LINK_RE.test(tradeLink('Kenzo', ['1'], ['2'])));
  assert.ok(!TRADE_LINK_RE.test('#echange/a/b/c'));
  assert.ok(!TRADE_LINK_RE.test('#echange/a/1/2?x=1'));
});

test('réglages : cartes likées exclues des échanges par défaut', () => {
  assert.equal(DEFAULT_SETTINGS.tradeLikedArtists, false);
  assert.equal(DEFAULT_SETTINGS.tradeLikedSongs, false);
  assert.equal(DEFAULT_SETTINGS.tradeLastCopies, true);
  assert.equal(normalizeSettings({ tradeLastCopies: false }).tradeLastCopies, false);
  const s = normalizeSettings({ tradeLikedArtists: true, tradeLikedSongs: 'oui', maxTradeProfiles: 500 });
  assert.equal(s.tradeLikedArtists, true);
  assert.equal(s.tradeLikedSongs, false);
  assert.equal(s.maxTradeProfiles, 100);
  assert.equal(DEFAULT_SETTINGS.tradeFromChat && DEFAULT_SETTINGS.tradeFromWall && DEFAULT_SETTINGS.tradeFromOwners, true);
});

function fakeApi() {
  const calls = [];
  return {
    calls,
    async get(path) {
      calls.push(path);
      const data = respond(path);
      if (data == null) throw new Error(`route inattendue : ${path}`);
      return structuredClone(data);
    },
  };
}
const opts = { now: () => NOW };

test('runTrades : chat du label seul, échanges dans les deux sens', async () => {
  const api = fakeApi();
  const chatOnly = { tradeFromWall: false, tradeFromOwners: false };
  const res = await runTrades(api, { ...DEFAULT_SETTINGS, ...chatOnly, tradeLastCopies: false }, opts);
  assert.equal(res.label, 'bleu');
  assert.equal(res.partners, 4, 'les auteurs du chat, sans moi ni Kenzo (échange déjà en cours)');
  assert.equal(res.inProgress, 1);
  assert.ok(!api.calls.includes('/api/players/Kenzo'));
  assert.equal(res.notFound, 1);
  assert.ok(!api.calls.includes('/api/players/Moi'));
  assert.deepEqual(res.trades, []);
  assert.equal(res.unbalanced, 1);
  assert.deepEqual(res.oneWay, { theyWant: 0, theyHave: 1 });
  assert.deepEqual(api.calls.filter((p) => p.startsWith('/api/trades')), ['/api/trades'], 'lecture seule : aucune proposition envoyée');
});

test("runTrades : avec mes cartes likées, l'échange équilibré avec Lina_92", async () => {
  const res = await runTrades(fakeApi(), { ...DEFAULT_SETTINGS, tradeLikedArtists: true, tradeLikedSongs: true }, opts);
  const lina = res.trades.find((t) => t.who === 'Lina_92');
  assert.equal(lina.deal.fair, true);
  assert.deepEqual(lina.deal.give.map((c) => c.track.id).sort(), ['7003', '7004']);
  assert.deepEqual(lina.deal.want.map((c) => c.track.id).sort(), ['7300', '7301']);
  assert.equal(res.oneWay.theyWant, 1, "Prod cherche Gravité (artiste protégé) mais n'a rien de ma liste");
});

test('runTrades : par défaut, aussi mes cartes en un seul exemplaire', async () => {
  const res = await runTrades(fakeApi(), DEFAULT_SETTINGS, opts);
  const nadia = res.trades.find((t) => t.who === 'Nadia');
  assert.ok(nadia, "Nadia cherche deux cartes que je n'ai qu'en un exemplaire");
  assert.equal(nadia.deal.fair, true);
  assert.deepEqual(nadia.deal.give.map((c) => [c.track.id, c.last]).sort(), [['7002', true], ['7005', true]]);
  assert.deepEqual(nadia.deal.want.map((c) => c.track.id), ['7303']);
  assert.equal(res.trades[0].who, 'Nadia', "équilibré, et c'est là que je reçois le plus");
  const off = await runTrades(fakeApi(), { ...DEFAULT_SETTINGS, tradeLastCopies: false }, opts);
  assert.ok(!off.trades.some((t) => t.who === 'Nadia'));
});

test('runTrades : limite le nombre de profils lus', async () => {
  const api = fakeApi();
  const res = await runTrades(api, { ...DEFAULT_SETTINGS, maxTradeProfiles: 2 }, opts);
  assert.equal(res.partners, 2);
  assert.equal(api.calls.filter((p) => p.startsWith('/api/players/')).length, 2);
});

test("possesseurs d'une carte : sans moi, sans les exemplaires en vente", () => {
  const info = { all: [
    { serial: 1, owner: 'A', price: null },
    { serial: 2, owner: 'A', price: null },
    { serial: 3, owner: 'B', price: 900 },
    { serial: 4, owner: 'Moi', price: null, mine: true },
    { serial: 5, owner: null, price: null },
  ] };
  assert.deepEqual(cardOwners(info), ['A']);
  assert.deepEqual(cardOwners(null), []);
});

test('joueurs de plusieurs sources : réunis par pseudo, chat puis mur WAX FM puis possesseurs', () => {
  const out = tradeCandidates({
    chat: [{ who: 'lina', lastAt: 50, lastText: 'salut' }, { who: 'Chatty', lastAt: 90, lastText: 'yo' }],
    wallPosts: [
      { kind: 'want', track: { id: '1' }, who: 'Lina', at: 60, note: 'je cherche' },
      { kind: 'give', track: { id: '9' }, who: 'Wally', at: 70, note: '' },
      { kind: 'want', track: { id: '1' }, who: 'Moi', at: 80, mine: true },
    ],
    owners: new Map([['9', ['Zoe', 'Lina']], ['8', ['Zoe']]]),
    giveable: new Set(['1']),
    wishes: new Set(['8', '9']),
    me: 'Moi',
  });
  assert.deepEqual(out.map((c) => [c.who, c.source]), [['lina', 'chat'], ['Chatty', 'chat'], ['Wally', 'wall'], ['Zoe', 'owners']]);
  const lina = out[0];
  assert.deepEqual(lina.sources, ['chat', 'wall', 'owners']);
  assert.equal(lina.wallWants, 1);
  assert.equal(lina.ownsWishes, 1);
  assert.equal(lina.lastText, 'WAX FM : je cherche', 'le plus récent');
  assert.equal(out[3].ownsWishes, 2);
  assert.ok(!out.some((c) => c.who === 'Moi'));
});

test("runTrades : le mur WAX FM et les possesseurs de mes souhaits trouvent d'autres joueurs", async () => {
  const api = fakeApi();
  const res = await runTrades(api, DEFAULT_SETTINGS, opts);
  assert.deepEqual(res.bySource, { chat: 4, wall: 5, owners: 5 });
  assert.equal(res.found, 9);
  assert.equal(res.inProgress, 1);
  assert.deepEqual(res.trades.map((t) => [t.source, t.who]), [['chat', 'Nadia'], ['wall', 'MawKuro'], ['owners', 'Zoe']]);
  assert.ok(!res.trades.some((t) => t.who === 'Kenzo'), 'échange déjà en cours avec Kenzo');
  const who = res.trades.map((t) => t.who);
  assert.ok(who.includes('Zoe'), "Zoe n'écrit pas dans le chat mais a une carte de ma liste");
  assert.ok(who.includes('MawKuro'), 'MawKuro cherche une de mes cartes sur le mur WAX FM');
  assert.deepEqual(res.trades.find((t) => t.who === 'Zoe').sources, ['owners']);
  assert.equal(res.trades.find((t) => t.who === 'Zoe').deal.fair, true);
  assert.deepEqual(api.calls.filter((p) => p.startsWith('/api/cards/')).sort(), ['/api/cards/7300', '/api/cards/7301', '/api/cards/7302', '/api/cards/7303']);
  assert.ok(!api.calls.includes('/api/players/Moi'));
});

test('runTrades : une seule source à la fois', async () => {
  const wall = await runTrades(fakeApi(), { ...DEFAULT_SETTINGS, tradeFromChat: false, tradeFromOwners: false }, opts);
  assert.deepEqual(wall.bySource, { chat: 0, wall: 5, owners: 0 });
  assert.ok(wall.trades.some((t) => t.who === 'MawKuro'));
  const owners = fakeApi();
  const own = await runTrades(owners, { ...DEFAULT_SETTINGS, tradeFromChat: false, tradeFromWall: false }, opts);
  assert.ok(!owners.calls.includes('/api/labels/chat?after=0') && !owners.calls.includes('/api/wall'));
  assert.ok(own.trades.some((t) => t.who === 'Zoe'));
  await assert.rejects(
    runTrades(fakeApi(), { ...DEFAULT_SETTINGS, tradeFromChat: false, tradeFromWall: false, tradeFromOwners: false }, opts),
    /au moins une source/,
  );
});

test("runTrades : les profils les plus prometteurs d'abord quand on en lit peu", async () => {
  const api = fakeApi();
  await runTrades(api, { ...DEFAULT_SETTINGS, maxTradeProfiles: 3 }, opts);
  const read = api.calls.filter((p) => p.startsWith('/api/players/')).map((p) => decodeURIComponent(p.split('/').pop()));
  assert.equal(read.length, 3);
  assert.equal(read[0], 'Lina_92', 'deux de mes souhaits, et elle cherche mes cartes');
});

test('possesseurs : cartes trop courantes écartées, au moins N de mes souhaits', () => {
  const { owners, common } = limitOwners(new Map([['1', ['A', 'B', 'C']], ['2', ['A']]]), 2);
  assert.deepEqual([...owners.keys()], ['2']);
  assert.deepEqual(common, ['1']);
  assert.equal(enoughWishes({ sources: ['owners'], ownsWishes: 1 }, 2), false);
  assert.equal(enoughWishes({ sources: ['owners'], ownsWishes: 2 }, 2), true);
  assert.equal(enoughWishes({ sources: ['chat', 'owners'], ownsWishes: 0 }, 2), true, 'le chat et le mur sont toujours gardés');
});

test('mémoire des profils lus : délai, puis relecture ; tout est relu si ma liste ou mes choix changent', () => {
  const sig = tradeMemorySig(['2', '1'], { tradeLastCopies: true });
  assert.equal(sig, tradeMemorySig(['1', '2'], { tradeLastCopies: true }), "l'ordre de la liste ne compte pas");
  const H = 3_600_000;
  const raw = { sig, players: { lina: 0, zoe: 20 * H } };
  const m = loadTradeMemory(raw, sig, 25 * H, 24 * H);
  assert.equal(readRecently(m, 'Lina'), false, 'lue il y a 25 h : relue');
  assert.equal(readRecently(m, 'ZOE'), true, 'lue il y a 5 h : pas encore');
  assert.deepEqual(loadTradeMemory(raw, tradeMemorySig(['1', '2', '3'], { tradeLastCopies: true }), 25 * H, 24 * H).players, {});
  assert.deepEqual(loadTradeMemory(null, sig, 0, H), { sig, players: {} });
});

test("runTrades : chaque analyse lit d'autres joueurs, puis relit les premiers après le délai", async () => {
  let saved = null;
  const tradeMemory = { get: async () => saved, set: async (m) => { saved = structuredClone(m); } };
  const H = 3_600_000;
  const reads = async (at) => {
    const api = fakeApi();
    const res = await runTrades(api, { ...DEFAULT_SETTINGS, maxTradeProfiles: 3, tradeRecheckHours: 24 }, { now: () => at, tradeMemory });
    return { res, read: api.calls.filter((p) => p.startsWith('/api/players/')).map((p) => decodeURIComponent(p.split('/').pop())) };
  };
  const first = await reads(NOW);
  const second = await reads(NOW + H);
  assert.equal(first.read.length, 3);
  const skipped = first.read.filter((w) => !first.res.trades.some((t) => t.who === w));
  assert.ok(skipped.length > 0);
  assert.ok(skipped.every((w) => !second.read.includes(w)), 'les profils sans échange ne sont pas relus tout de suite');
  assert.ok(second.read.some((w) => !first.read.includes(w)), "d'autres joueurs sont lus à leur place");
  assert.ok(first.res.trades.every((t) => second.res.trades.some((x) => x.who === t.who)), 'les échanges possibles restent affichés');
  assert.equal(second.res.recentlyRead, skipped.length);
  const later = await reads(NOW + 30 * H);
  assert.deepEqual(later.read, first.read, 'après 24 h, les premiers sont relus');
  assert.equal(later.res.recentlyRead, 0);
});

test('runTrades : possesseurs ciblés', async () => {
  const res = await runTrades(fakeApi(), DEFAULT_SETTINGS, opts);
  assert.equal(res.fewWishes, 1, "Ghost2 n'a qu'une carte de ma liste");
  assert.ok(res.trades.some((t) => t.who === 'Zoe'), 'Zoe en a deux');
  const strict = await runTrades(fakeApi(), { ...DEFAULT_SETTINGS, tradeOwnersMaxPerCard: 2 }, opts);
  assert.equal(strict.commonCards, 1, 'la carte aux 3 possesseurs est ignorée');
  const loose = await runTrades(fakeApi(), { ...DEFAULT_SETTINGS, tradeOwnersMinWishes: 1 }, opts);
  assert.equal(loose.fewWishes, 0);
});

test('runTrades : aucun échange proposé au-delà de la limite du site', async () => {
  const res = await runTrades(fakeApi(), DEFAULT_SETTINGS, opts);
  for (const t of res.trades) {
    const { giveValue, wantValue } = t.deal;
    assert.ok(Math.max(giveValue, wantValue) <= 1.5 * Math.min(giveValue, wantValue), `${t.who} : ${giveValue} contre ${wantValue}`);
  }
  assert.equal(res.unbalanced, 1, "Lina_92 : seulement Disque d'or (2 400 ♫) contre 1 160 ♫");
});

test('possesseurs : les comptes invités sont ignorés', () => {
  const info = { all: [{ serial: 1, owner: 'Invité', price: null }, { serial: 2, owner: 'Zoe', price: null }] };
  assert.deepEqual(cardOwners(info), ['Zoe']);
});

test('runTrades : cotes lues dans les profils, sans fiche du Marché', async () => {
  const base = fakeApi();
  const api = {
    calls: base.calls,
    async get(path) {
      const data = await base.get(path);
      if (path.startsWith('/api/players/') && data?.cards) {
        data.quotes = Object.fromEntries(Object.keys(data.cards).map((id) => [id, respond(`/api/market/${id}`).quote]));
      }
      return data;
    },
  };
  const res = await runTrades(api, DEFAULT_SETTINGS, opts);
  assert.ok(res.trades.length > 0);
  assert.ok(!api.calls.some((p) => /^\/api\/market\/73\d\d$/.test(p)), 'pas de fiche pour les cartes voulues');
  const nadia = res.trades.find((t) => t.who === 'Nadia');
  assert.equal(nadia.deal.wantValue, 3000);
});

test('artistes commencés : progression, sans les artistes déjà débloqués', () => {
  const out = startedArtists([
    { artist: { id: 'a1', name: 'Freeze Corleone' }, owned: 74, total: 76 },
    { artist: { id: 'a2', name: 'Menace Santana' }, owned: 12, total: 12 },
    { artist: { id: 'a3', name: 'Personne' }, owned: 0, total: 9 },
  ]);
  assert.deepEqual([...out.keys()], ['a1']);
  assert.deepEqual(out.get('a1'), { name: 'Freeze Corleone', owned: 74, total: 76 });
});

test('correspondance : aussi les cartes qui me manquent chez mes artistes commencés', () => {
  const giveable = new Map([['1', card(1, 100)]]);
  const player = {
    username: 'Lou',
    wishes: ['1'],
    cards: { 7: 1, 8: 1, 9: 1, 10: 1 },
    tracks: [track(7, { artistId: 'fc' }), track(8, { artistId: 'fc' }), track(9, { artistId: 'autre' }), track(10, { artistId: 'jos' })],
  };
  const started = new Map([['fc', { name: 'Freeze Corleone', owned: 74, total: 76 }], ['jos', { name: 'Josman', owned: 99, total: 118 }]]);
  const m = matchPlayer(player, giveable, ['10'], new Map(), { started, owned: new Set(['8']) });
  assert.deepEqual(m.want.map((w) => [w.track.id, w.reason]), [['10', 'wish'], ['7', 'artist']], '8 déjà à moi, 9 artiste pas commencé');
  assert.equal(m.want[1].artist.name, 'Freeze Corleone');
  assert.ok(m.want[0].priority > m.want[1].priority, 'mes souhaits passent avant');
  assert.equal(matchPlayer(player, giveable, ['10'], new Map()).want.length, 1, 'option désactivée : seulement les souhaits');
});

test('meilleur échange : souhaits et artistes presque débloqués avant les cartes chères', () => {
  const want = [
    ...Array.from({ length: 8 }, (_, i) => ({ ...card(100 + i, 900), priority: 1.1 })), // artistes peu avancés, cartes chères
    { ...card(7, 100), priority: 1.97 }, // Freeze Corleone 74/76
  ];
  const d = bestDeal([card(1, 100)], want);
  assert.deepEqual(d.want.map((c) => c.track.id), ['7']);
});

test('runTrades : propose les cartes qui me manquent chez mes artistes commencés', async () => {
  // Lou écrit dans le chat, cherche deux de mes cartes et a "Rue sombre" de Nova, un artiste que j'ai commencé
  const lou = {
    username: 'Lou',
    wishes: ['7004', '7017'],
    cards: { 7500: 1 },
    copies: { 7500: [[12, null]] },
    tracks: [{ id: '7500', title: 'Rue sombre', artist: 'Nova', artistId: '100', rarity: 'single' }],
    quotes: { 7500: 90 },
  };
  const make = () => {
    const base = fakeApi();
    return {
      calls: base.calls,
      async get(path) {
        if (path === '/api/players/Lou') {
          base.calls.push(path);
          return structuredClone(lou);
        }
        const data = await base.get(path);
        if (path.startsWith('/api/labels/chat')) data.messages.push({ id: 999, who: 'Lou', text: 'yo', at: NOW, mine: false });
        return data;
      },
    };
  };
  const api = make();
  const res = await runTrades(api, DEFAULT_SETTINGS, opts);
  assert.ok(api.calls.some((p) => p.startsWith('/api/artists?sort=progress&started=1')));
  const t = res.trades.find((x) => x.who === 'Lou');
  assert.ok(t, 'échange proposé avec Lou');
  assert.deepEqual(t.deal.want.map((c) => [c.track.id, c.reason, c.artist?.name]), [['7500', 'artist', 'Nova']]);
  assert.equal(t.deal.fair, true);
  const off = await runTrades(make(), { ...DEFAULT_SETTINGS, tradeStartedArtists: false }, opts);
  assert.ok(!off.trades.some((x) => x.who === 'Lou'));
});
