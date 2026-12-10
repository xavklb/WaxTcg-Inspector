import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ARTIST_SHEET_TTL_MS, findLikedWishes, missingLikedTracks, sheetTracks } from '../extension/lib/wishes.js';
import { DEFAULT_SETTINGS, normalizeSettings } from '../extension/lib/constants.js';
import { respond, NOW } from '../dev/fixtures.js';

const t = (id, rarity, rank = 0) => ({ id: String(id), title: `Titre ${id}`, artist: 'A', artistId: '1', rarity, rank });

test("discographie : les titres des albums de l'artiste", () => {
  const sheet = { albums: [{ trackIds: ['1', '2'] }], tracks: [t(1, 'hit'), t(2, 'or'), t(9, 'demo')] };
  assert.deepEqual(sheetTracks(sheet).map((x) => x.id), ['1', '2'], "un titre hors de ses albums n'est pas gardé");
  assert.deepEqual(sheetTracks(null), []);
});

test("cartes à souhaiter : ni dans mon classeur, ni déjà souhaitées ; les plus rares d'abord", () => {
  const tracksByArtist = new Map([
    ['1', [t(1, 'hit', 10), t(2, 'or', 5), t(3, 'demo', 99), t(4, 'or', 50)]],
    ['2', [t(4, 'or', 50), t(5, 'single')]], // un featuring peut apparaître chez deux artistes
  ]);
  const out = missingLikedTracks({ tracksByArtist, collection: { 1: 2, 5: 0 }, wishedIds: ['3'] });
  assert.deepEqual(out.map((x) => x.id), ['4', '2', '5']);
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

test("findLikedWishes : cartes de mes artistes likés que je n'ai pas", async () => {
  const res = await findLikedWishes(fakeApi(), { now: () => NOW });
  assert.equal(res.liked, 1);
  assert.deepEqual(res.missing.map((x) => x.id), ['7400', '7401'], '7001 est dans mon classeur');
});

test('findLikedWishes : discographie gardée 3 jours, puis relue', async () => {
  let saved = null;
  const sheetCache = { get: async () => saved, set: async (v) => { saved = structuredClone(v); } };
  const first = fakeApi();
  await findLikedWishes(first, { now: () => NOW, sheetCache });
  assert.ok(first.calls.includes('/api/artists/103'));
  const second = fakeApi();
  await findLikedWishes(second, { now: () => NOW + 3_600_000, sheetCache });
  assert.ok(!second.calls.includes('/api/artists/103'), 'pas relue le lendemain');
  const later = fakeApi();
  await findLikedWishes(later, { now: () => NOW + ARTIST_SHEET_TTL_MS + 1, sheetCache });
  assert.ok(later.calls.includes('/api/artists/103'));
  assert.deepEqual(Object.keys(saved), ['103']);
});

test('findLikedWishes : sans artiste liké, rien à lire', async () => {
  const api = { calls: [], async get(p) { this.calls.push(p); return p === '/api/artists/likes' ? { ids: [] } : null; } };
  assert.deepEqual(await findLikedWishes(api), { liked: 0, missing: [], wished: 0 });
  assert.deepEqual(api.calls, ['/api/artists/likes']);
});

test('réglages : ajout automatique désactivé par défaut, 30 cartes par passage', () => {
  assert.equal(DEFAULT_SETTINGS.autoWishLiked, false);
  assert.equal(DEFAULT_SETTINGS.wishAddMax, 30);
  const s = normalizeSettings({ autoWishLiked: true, wishAddMax: 1000 });
  assert.equal(s.autoWishLiked, true);
  assert.equal(s.wishAddMax, 200);
});

test('findLikedWishes : compte ma liste de souhaits (200 cartes max sur le site)', async () => {
  const res = await findLikedWishes(fakeApi(), { now: () => NOW });
  assert.equal(res.wished, 4);
});
