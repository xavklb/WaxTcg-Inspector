// Liste de souhaits : les cartes de mes artistes likés que je n'ai pas encore.
// Calculs purs et lecture de l'API (GET). L'ajout lui-même passe par le bouton « Me prévenir si en vente »
// de la fiche de chaque carte, sur le site (voir wish.js) : l'extension ne fabrique aucune requête d'écriture.
import { RARITY } from './constants.js';

export const ARTIST_SHEET_TTL_MS = 3 * 86_400_000; // une discographie bouge peu : relue tous les 3 jours

const rankOf = (t) => RARITY[t?.rarity] ? Object.keys(RARITY).indexOf(t.rarity) : -1;

/** Titres d'un artiste d'après sa fiche (/api/artists/{id} → { albums: [{ trackIds }], tracks }). */
export function sheetTracks(sheet) {
  const ids = new Set((sheet?.albums ?? []).flatMap((a) => a?.trackIds ?? []).map(String));
  const tracks = (sheet?.tracks ?? []).filter((t) => t?.id && (ids.size === 0 || ids.has(String(t.id))));
  return tracks.map((t) => ({ id: String(t.id), title: t.title, artist: t.artist, artistId: t.artistId, rarity: t.rarity, rank: t.rank ?? 0 }));
}

/**
 * Cartes à ajouter : titres de mes artistes likés que je n'ai pas (collection) et qui ne sont pas déjà souhaités.
 * Les plus rares d'abord, puis les plus populaires.
 */
export function missingLikedTracks({ tracksByArtist = new Map(), collection = {}, wishedIds = [] }) {
  const wished = new Set((wishedIds ?? []).map(String));
  const seen = new Set();
  const out = [];
  for (const tracks of tracksByArtist.values()) {
    for (const t of tracks ?? []) {
      if (seen.has(t.id)) continue;
      seen.add(t.id);
      if ((collection?.[t.id] ?? 0) > 0 || wished.has(t.id)) continue;
      out.push(t);
    }
  }
  return out.sort((a, b) => rankOf(b) - rankOf(a) || (b.rank ?? 0) - (a.rank ?? 0));
}

/**
 * Lit mes artistes likés, leur discographie (gardée 3 jours dans `sheetCache`), ma collection et ma liste de souhaits.
 * Renvoie { liked, missing } : missing = cartes à ajouter à ma liste de souhaits.
 */
export async function findLikedWishes(api, { now = Date.now, progress = () => {}, sheetCache = null } = {}) {
  progress('Lecture de tes artistes likés…');
  const likedIds = ((await api.get('/api/artists/likes', { ttlMs: 0 }))?.ids ?? []).map(String);
  if (!likedIds.length) return { liked: 0, missing: [] };
  const game = await api.get('/api/game');
  const wishedIds = ((await api.get('/api/wishes', { ttlMs: 0 }))?.wishes ?? []).map((w) => String(w?.track?.id));

  const cache = (await sheetCache?.get?.()) ?? {};
  const fresh = {};
  const tracksByArtist = new Map();
  for (const [i, id] of likedIds.entries()) {
    let entry = cache[id];
    if (!entry || !(now() - entry.at < ARTIST_SHEET_TTL_MS)) {
      progress(`Discographie de tes artistes likés (${i + 1}/${likedIds.length})…`);
      try {
        entry = { at: now(), tracks: sheetTracks(await api.get(`/api/artists/${encodeURIComponent(id)}`)) };
      } catch (e) {
        if (e?.code === 'ABORTED') throw e;
        continue;
      }
    }
    fresh[id] = entry;
    tracksByArtist.set(id, entry.tracks);
  }
  await sheetCache?.set?.(fresh); // seulement les artistes encore likés

  return { liked: likedIds.length, missing: missingLikedTracks({ tracksByArtist, collection: game?.state?.collection ?? {}, wishedIds }) };
}
