// Échanges avec les joueurs du chat du label : qui cherche mes doublons et a des cartes de ma liste de souhaits.
// Calculs purs (sans accès réseau). La lecture de l'API est dans runs.js (runTrades).
import { RARITY } from './constants.js';

export const TRADE_MAX_PER_SIDE = 5; // le site accepte 5 cartes au plus de chaque côté
export const TRADE_FAIR_RATIO = 1.25; // échange équilibré : chaque côté vaut au plus 25 % de plus que l'autre
const MAX_GIVE_CHOICES = 12;
const MAX_WANT_CHOICES = 8;

/**
 * Joueurs qui ont écrit dans le chat du label (/api/labels/chat), le plus récent d'abord, sans moi.
 * messages : [{ id, who, text, at, mine }].
 */
export function chatPartners(messages) {
  const byWho = new Map();
  for (const m of messages ?? []) {
    if (!m || m.mine || !m.who) continue;
    const p = byWho.get(m.who) ?? { who: m.who, lastAt: 0, count: 0, lastText: '' };
    p.count += 1;
    if ((m.at ?? 0) >= p.lastAt) {
      p.lastAt = m.at ?? 0;
      p.lastText = m.text ?? '';
    }
    byWho.set(m.who, p);
  }
  return [...byWho.values()].sort((a, b) => b.lastAt - a.lastAt);
}

/**
 * Mes cartes que je peux donner. Un exemplaire en coup de cœur ❤ n'est jamais donné (le site le refuse).
 * - lastCopies = false : seulement un exemplaire en trop, je garde toujours au moins un exemplaire ;
 *   lastCopies = true : aussi mes cartes en un seul exemplaire (`last` : la donner la retire de mon classeur) ;
 * - likedSongs = false : aucun titre qui a un coup de cœur n'est proposé ;
 * - likedArtists = false : aucun titre de mes artistes likés ♥ ou protégés 🛡 n'est proposé.
 * stats : /api/stats (copies, lockedSerials, values), déjà sans les numéros en vente (withoutListed).
 * Renvoie une Map id → { track, value, spare, last, likedSong, likedArtist }.
 */
export function giveableCards({
  tracks = [],
  stats = {},
  likedArtistIds = [],
  protectedArtistIds = [],
  likedArtists = false,
  likedSongs = false,
  lastCopies = false,
}) {
  const liked = new Set([...(likedArtistIds ?? []), ...(protectedArtistIds ?? [])].map(String));
  const out = new Map();
  for (const track of tracks ?? []) {
    if (!track?.id) continue;
    const copies = stats?.copies?.[track.id] ?? [];
    if (!copies.length) continue;
    const locked = new Set(stats?.lockedSerials?.[track.id] ?? []);
    const free = copies.filter(([serial]) => !locked.has(serial)).length;
    const spare = lastCopies ? free : Math.min(free, copies.length - 1);
    if (spare <= 0) continue;
    const likedSong = locked.size > 0;
    const likedArtist = liked.has(String(track.artistId));
    if ((likedSong && !likedSongs) || (likedArtist && !likedArtists)) continue;
    out.set(String(track.id), {
      track,
      value: stats?.values?.[track.id] ?? RARITY[track.rarity]?.base ?? 0,
      spare,
      last: copies.length === 1,
      likedSong,
      likedArtist,
    });
  }
  return out;
}

/**
 * Ce qu'un joueur et moi pouvons échanger.
 * player : /api/players/{pseudo} → { username, cards: {id: exemplaires libres}, wishes: [id], tracks: [track] }.
 * myWishes : identifiants des cartes de ma liste de souhaits ; wishTracks : leurs fiches (Map id → track).
 * give : ses souhaits que je peux donner ; want : mes souhaits qu'il a de libres.
 */
export function matchPlayer(player, giveable, myWishes, wishTracks = new Map()) {
  const tracks = new Map([...wishTracks, ...(player?.tracks ?? []).map((t) => [String(t.id), t])]);
  const give = [...new Set((player?.wishes ?? []).map(String))].filter((id) => giveable.has(id)).map((id) => giveable.get(id));
  const want = [...new Set((myWishes ?? []).map(String))]
    .filter((id) => (player?.cards?.[id] ?? 0) > 0)
    .map((id) => ({ track: tracks.get(id) ?? { id, title: `Titre ${id}`, artist: '', rarity: null }, value: null }));
  return { give, want };
}

/** Toutes les combinaisons de 1 à `max` éléments (listes courtes). */
function subsets(items, max) {
  const out = [];
  const walk = (start, picked) => {
    if (picked.length) out.push(picked);
    if (picked.length === max) return;
    for (let i = start; i < items.length; i += 1) walk(i + 1, [...picked, items[i]]);
  };
  walk(0, []);
  return out;
}

const sum = (cards) => cards.reduce((s, c) => s + (c.value ?? 0), 0);
const lastOf = (g) => g.cards.filter((c) => c.last).length;

/**
 * L'échange le plus intéressant entre mes cartes à donner et ses cartes que je veux (5 au plus de chaque côté).
 * Parmi les échanges équilibrés (chaque côté vaut au plus 25 % de plus que l'autre), celui où je reçois le plus.
 * Sans échange équilibré possible, le plus proche de l'équilibre ; `gap` dit combien de Mélodies il manque d'un côté.
 */
export function bestDeal(give, want, { maxPerSide = TRADE_MAX_PER_SIDE, fairRatio = TRADE_FAIR_RATIO } = {}) {
  if (!give?.length || !want?.length) return null;
  const g = [...give].sort((a, b) => b.value - a.value).slice(0, MAX_GIVE_CHOICES);
  const w = [...want].sort((a, b) => b.value - a.value).slice(0, MAX_WANT_CHOICES);
  const gives = subsets(g, maxPerSide)
    .map((cards) => ({ cards, total: sum(cards) }))
    .sort((a, b) => a.total - b.total || lastOf(a) - lastOf(b) || a.cards.length - b.cards.length);

  // Pour une valeur visée, la combinaison de mes cartes dont le total en est le plus proche.
  const closest = (target) => {
    let lo = 0;
    let hi = gives.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (gives[mid].total < target) lo = mid + 1;
      else hi = mid;
    }
    const around = [gives[lo - 1], gives[lo]].filter(Boolean);
    return around.sort(
      (a, b) => Math.abs(a.total - target) - Math.abs(b.total - target) || lastOf(a) - lastOf(b) || a.cards.length - b.cards.length,
    )[0];
  };

  let best = null;
  for (const cards of subsets(w, maxPerSide)) {
    const wantValue = sum(cards);
    const pick = closest(wantValue);
    const giveValue = pick.total;
    const hiSide = Math.max(giveValue, wantValue);
    const loSide = Math.max(1, Math.min(giveValue, wantValue));
    const fair = hiSide / loSide <= fairRatio;
    const deal = {
      give: pick.cards,
      want: cards,
      giveValue,
      wantValue,
      fair,
      gap: wantValue - giveValue, // > 0 : je reçois plus que je ne donne
      lastCount: pick.cards.filter((c) => c.last).length, // cartes que je n'aurai plus
      balance: Math.abs(Math.log(Math.max(1, giveValue) / Math.max(1, wantValue))),
    };
    if (!best || better(deal, best)) best = deal;
  }
  return best;
}

function better(a, b) {
  if (a.fair !== b.fair) return a.fair;
  if (a.fair) {
    if (a.wantValue !== b.wantValue) return a.wantValue > b.wantValue;
    if (a.lastCount !== b.lastCount) return a.lastCount < b.lastCount;
    if (a.balance !== b.balance) return a.balance < b.balance;
  } else {
    if (a.balance !== b.balance) return a.balance < b.balance;
    if (a.wantValue !== b.wantValue) return a.wantValue > b.wantValue;
  }
  return a.give.length + a.want.length < b.give.length + b.want.length;
}

/** Les échanges proposés, les meilleurs d'abord : équilibrés, puis ce que je reçois. */
export function rankTrades(trades) {
  return [...(trades ?? [])].sort(
    (a, b) => Number(b.deal.fair) - Number(a.deal.fair) || b.deal.wantValue - a.deal.wantValue || a.deal.balance - b.deal.balance,
  );
}

/**
 * Lien du site qui ouvre « Nouvel échange » déjà rempli : #echange/{pseudo}/{cartes données}/{cartes demandées}.
 * Le site choisit lui-même mon exemplaire le plus ordinaire et ne propose jamais un coup de cœur.
 */
export function tradeLink(username, giveIds, wantIds) {
  const list = (ids) => (ids?.length ? ids.map(String).join(',') : '-');
  return `#echange/${encodeURIComponent(username)}/${list(giveIds)}/${list(wantIds)}`;
}

export const TRADE_LINK_RE = /^#echange\/[^/]+\/(?:\d+(?:,\d+)*|-)\/(?:\d+(?:,\d+)*|-)$/;
