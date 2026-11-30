import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runTrades } from '../extension/lib/runs.js';
import { DEFAULT_SETTINGS, normalizeSettings } from '../extension/lib/constants.js';
import { TRADE_LINK_RE, bestDeal, chatPartners, giveableCards, matchPlayer, rankTrades, tradeLink } from '../extension/lib/trades.js';
import { respond, NOW } from '../dev/fixtures.js';

const track = (id, o = {}) => ({ id: String(id), title: `Titre ${id}`, artist: 'Artiste', artistId: 'a1', rarity: 'hit', ...o });
const card = (id, value) => ({ track: track(id), value });

test('chat du label : un joueur par pseudo, le plus récent d’abord, sans moi', () => {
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
  assert.deepEqual([...all.keys()], ['1', '2'], 'un seul exemplaire en coup de cœur n’est jamais donné');
  assert.equal(all.get('1').last, false);
  assert.equal(all.get('1').spare, 2);
  assert.equal(all.get('2').last, true);
});

test('correspondance : ses souhaits que je peux donner, mes souhaits qu’il a de libres', () => {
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

test('meilleur échange : à valeur égale, un doublon plutôt qu’un dernier exemplaire', () => {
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

test('meilleur échange : sans équilibre possible, le plus proche, avec l’écart', () => {
  const d = bestDeal([card(1, 25)], [card(7, 260), card(8, 900)]);
  assert.equal(d.fair, false);
  assert.deepEqual(d.want.map((c) => c.track.id), ['7']);
  assert.equal(d.gap, 235);
  assert.equal(bestDeal([], [card(7, 1)]), null);
});

test('classement : équilibrés d’abord, puis ce que je reçois', () => {
  const t = (who, fair, wantValue) => ({ who, deal: { fair, wantValue, balance: 0 } });
  assert.deepEqual(rankTrades([t('a', false, 5000), t('b', true, 100), t('c', true, 900)]).map((x) => x.who), ['c', 'b', 'a']);
});

test('lien d’échange du site', () => {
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
  assert.equal(s.maxTradeProfiles, 60);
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

test('runTrades : lit le chat du label et propose les échanges dans les deux sens', async () => {
  const api = fakeApi();
  const res = await runTrades(api, { ...DEFAULT_SETTINGS, tradeLastCopies: false }, opts);
  assert.equal(res.label, 'bleu');
  assert.equal(res.partners, 5, 'tous les auteurs du chat sauf moi');
  assert.equal(res.notFound, 1);
  assert.ok(!api.calls.includes('/api/players/Moi'));
  assert.deepEqual(res.trades.map((t) => t.who), ['Lina_92', 'Kenzo']);
  const lina = res.trades[0];
  assert.deepEqual(lina.deal.give.map((c) => c.track.id), ['7004'], 'sans mes coups de cœur ni mes artistes protégés');
  assert.match(lina.link, /^#echange\/Lina_92\/7004\/\d+(,\d+)*$/);
  assert.deepEqual(res.oneWay, { theyWant: 0, theyHave: 1 });
  assert.ok(api.calls.every((p) => !p.startsWith('/api/trades')), 'aucune proposition envoyée');
});

test('runTrades : avec mes cartes likées, l’échange équilibré avec Lina_92', async () => {
  const res = await runTrades(fakeApi(), { ...DEFAULT_SETTINGS, tradeLikedArtists: true, tradeLikedSongs: true }, opts);
  const lina = res.trades.find((t) => t.who === 'Lina_92');
  assert.equal(lina.deal.fair, true);
  assert.deepEqual(lina.deal.give.map((c) => c.track.id).sort(), ['7003', '7004']);
  assert.deepEqual(lina.deal.want.map((c) => c.track.id).sort(), ['7300', '7301']);
  assert.equal(res.oneWay.theyWant, 1, 'Prod cherche Gravité (artiste protégé) mais n’a rien de ma liste');
});

test('runTrades : par défaut, aussi mes cartes en un seul exemplaire', async () => {
  const res = await runTrades(fakeApi(), DEFAULT_SETTINGS, opts);
  const nadia = res.trades.find((t) => t.who === 'Nadia');
  assert.ok(nadia, 'Nadia cherche deux cartes que je n’ai qu’en un exemplaire');
  assert.equal(nadia.deal.fair, true);
  assert.deepEqual(nadia.deal.give.map((c) => [c.track.id, c.last]).sort(), [['7002', true], ['7005', true]]);
  assert.deepEqual(nadia.deal.want.map((c) => c.track.id), ['7303']);
  assert.equal(res.trades[0].who, 'Nadia', 'équilibré, et c’est là que je reçois le plus');
  const off = await runTrades(fakeApi(), { ...DEFAULT_SETTINGS, tradeLastCopies: false }, opts);
  assert.ok(!off.trades.some((t) => t.who === 'Nadia'));
});

test('runTrades : limite le nombre de profils lus', async () => {
  const api = fakeApi();
  const res = await runTrades(api, { ...DEFAULT_SETTINGS, maxTradeProfiles: 2 }, opts);
  assert.equal(res.partners, 2);
  assert.equal(api.calls.filter((p) => p.startsWith('/api/players/')).length, 2);
});
