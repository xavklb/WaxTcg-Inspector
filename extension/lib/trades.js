import { RARITY } from './constants.js';

export const TRADE_MAX_PER_SIDE = 5; // le site accepte 5 cartes au plus de chaque côté
export const TRADE_FAIR_RATIO = 1.25;
export const TRADE_ARTIST_PAGES = 5; // pages de 60 artistes commencés lues (les plus avancés d'abord)
export const TRADE_SITE_MAX_RATIO = 1.5; // au-delà le site refuse (UNBALANCED)
const MAX_GIVE_CHOICES = 12;
const MAX_WANT_CHOICES = 8;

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

export const TRADE_SOURCES = ['chat', 'wall', 'owners']; // ordre d'affichage : chat, puis mur WAX FM, puis possesseurs
const sourceRank = (src) => {
  const i = TRADE_SOURCES.indexOf(src);
  return i < 0 ? TRADE_SOURCES.length : i;
};

export function tradesInProgress(trades) {
  const partners = new Set();
  const reserved = new Map();
  for (const t of trades ?? []) {
    if (t?.status !== 'open' || !t.other) continue;
    partners.add(String(t.other).toLowerCase());
    for (const ref of (t.incoming ? t.want : t.give) ?? []) {
      const id = String(ref).split('#')[0];
      reserved.set(id, (reserved.get(id) ?? 0) + 1);
    }
  }
  return { partners, reserved };
}

export function withoutReserved(giveable, reserved) {
  const out = new Map();
  for (const [id, c] of giveable) {
    const spare = c.spare - (reserved?.get(id) ?? 0);
    if (spare > 0) out.set(id, spare === c.spare ? c : { ...c, spare });
  }
  return out;
}
export const TRADE_MAX_WISH_CARDS = 50;

export function cardOwners(info) {
  const names = new Set();
  // "Invité" = compte invité, sans profil
  for (const c of info?.all ?? []) if (c?.owner && c.owner !== 'Invité' && !c.mine && c.price == null) names.add(c.owner);
  return [...names];
}

export function tradeCandidates({ chat = [], wallPosts = [], owners = new Map(), giveable = new Set(), wishes = new Set(), me = '' }) {
  const byKey = new Map();
  const meKey = String(me ?? '').toLowerCase();
  const get = (who) => {
    const key = String(who).toLowerCase();
    if (!who || key === meKey) return null;
    if (!byKey.has(key)) {
      byKey.set(key, { who, sources: new Set(), lastAt: 0, lastText: '', ownsWishes: new Set(), wallWants: 0, wallGives: 0 });
    }
    return byKey.get(key);
  };
  const seen = (c, at, text) => {
    if ((at ?? 0) >= c.lastAt) {
      c.lastAt = at ?? 0;
      c.lastText = text || c.lastText;
    }
  };
  for (const p of chat) {
    const c = get(p.who);
    if (!c) continue;
    c.sources.add('chat');
    seen(c, p.lastAt, p.lastText);
  }
  for (const post of wallPosts ?? []) {
    if (!post || post.mine) continue;
    const c = get(post.who);
    if (!c) continue;
    c.sources.add('wall');
    const id = String(post.track?.id ?? '');
    if (post.kind === 'want' && giveable.has(id)) c.wallWants += 1;
    if (post.kind === 'give' && wishes.has(id)) {
      c.wallGives += 1;
      c.ownsWishes.add(id);
    }
    seen(c, post.at, post.note ? `WAX FM : ${post.note}` : '');
  }
  for (const [id, names] of owners ?? []) {
    for (const who of names ?? []) {
      const c = get(who);
      if (!c) continue;
      c.sources.add('owners');
      c.ownsWishes.add(String(id));
    }
  }
  const score = (c) => 3 * c.ownsWishes.size + 2 * c.wallWants + (c.sources.has('chat') ? 1 : 0) + (c.sources.has('wall') ? 0.5 : 0);
  return [...byKey.values()]
    .map((c) => {
      const sources = TRADE_SOURCES.filter((src) => c.sources.has(src));
      return { ...c, sources, source: sources[0], ownsWishes: c.ownsWishes.size, score: score(c) };
    })
    .sort((a, b) => sourceRank(a.source) - sourceRank(b.source) || b.score - a.score || b.lastAt - a.lastAt);
}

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

// started : Map artistId -> { name, owned, total } de mes artistes commencés ; owned : ids des cartes que j'ai
export function matchPlayer(player, giveable, myWishes, wishTracks = new Map(), { started = null, owned = null } = {}) {
  const tracks = new Map([...wishTracks, ...(player?.tracks ?? []).map((t) => [String(t.id), t])]);
  const give = [...new Set((player?.wishes ?? []).map(String))].filter((id) => giveable.has(id)).map((id) => giveable.get(id));
  const wishes = new Set((myWishes ?? []).map(String));
  const want = [...wishes]
    .filter((id) => (player?.cards?.[id] ?? 0) > 0)
    .map((id) => ({ track: tracks.get(id) ?? { id, title: `Titre ${id}`, artist: '', rarity: null }, value: null, reason: 'wish', priority: 2 }));
  if (started?.size) {
    for (const [id, n] of Object.entries(player?.cards ?? {})) {
      const track = tracks.get(String(id));
      const artist = track && started.get(String(track.artistId));
      if (!(n > 0) || !artist || wishes.has(String(id)) || owned?.has(String(id))) continue;
      // plus l'artiste est près d'être débloqué, plus la carte compte
      want.push({ track, value: null, reason: 'artist', artist, priority: 1 + (artist.total ? artist.owned / artist.total : 0) });
    }
  }
  return { give, want };
}

/** Mes artistes commencés d'après /api/artists?sort=progress&started=1 (items : { artist, owned, total }). */
export function startedArtists(items) {
  const out = new Map();
  for (const it of items ?? []) {
    if (!it?.artist?.id || !(it.owned > 0)) continue;
    if (it.total && it.owned >= it.total) continue; // déjà débloqué : rien ne manque
    out.set(String(it.artist.id), { name: it.artist.name, owned: it.owned, total: it.total ?? 0 });
  }
  return out;
}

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

export function bestDeal(give, want, { maxPerSide = TRADE_MAX_PER_SIDE, fairRatio = TRADE_FAIR_RATIO, maxRatio = TRADE_SITE_MAX_RATIO } = {}) {
  if (!give?.length || !want?.length) return null;
  const g = [...give].sort((a, b) => b.value - a.value).slice(0, MAX_GIVE_CHOICES);
  const w = [...want].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || b.value - a.value).slice(0, MAX_WANT_CHOICES);
  const gives = subsets(g, maxPerSide)
    .map((cards) => ({ cards, total: sum(cards) }))
    .sort((a, b) => a.total - b.total || lastOf(a) - lastOf(b) || a.cards.length - b.cards.length);

  const closest = (target) => {
    let lo = 0;
    let hi = gives.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (gives[mid].total < target) lo = mid + 1;
      else hi = mid;
    }
    const around = [gives[lo - 1], gives[lo]].filter(Boolean);
    const off = (g) => Math.abs(Math.log(Math.max(1, g.total) / Math.max(1, target)));
    return around.sort((a, b) => off(a) - off(b) || lastOf(a) - lastOf(b) || a.cards.length - b.cards.length)[0];
  };

  let best = null;
  for (const cards of subsets(w, maxPerSide)) {
    const wantValue = sum(cards);
    const pick = closest(wantValue);
    const giveValue = pick.total;
    const hiSide = Math.max(giveValue, wantValue);
    const loSide = Math.max(1, Math.min(giveValue, wantValue));
    if (hiSide / loSide > maxRatio) continue; // refusé par le site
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

export function rankTrades(trades) {
  return [...(trades ?? [])].sort(
    (a, b) =>
      sourceRank(a.source) - sourceRank(b.source) ||
      Number(b.deal.fair) - Number(a.deal.fair) ||
      b.deal.wantValue - a.deal.wantValue ||
      a.deal.balance - b.deal.balance,
  );
}

export function tradeLink(username, giveIds, wantIds) {
  const list = (ids) => (ids?.length ? ids.map(String).join(',') : '-');
  return `#echange/${encodeURIComponent(username)}/${list(giveIds)}/${list(wantIds)}`;
}

export const TRADE_LINK_RE = /^#echange\/[^/]+\/(?:\d+(?:,\d+)*|-)\/(?:\d+(?:,\d+)*|-)$/;

export function limitOwners(owners, maxPerCard) {
  const kept = new Map();
  const common = [];
  for (const [id, names] of owners ?? []) {
    if ((names?.length ?? 0) > maxPerCard) common.push(id);
    else kept.set(id, names);
  }
  return { owners: kept, common };
}

export function enoughWishes(candidate, minWishes) {
  return candidate.sources.some((s) => s !== 'owners') || candidate.ownsWishes >= minWishes;
}

export function tradeMemorySig(wishIds, settings) {
  const flags = ['tradeLikedArtists', 'tradeLikedSongs', 'tradeLastCopies', 'tradeStartedArtists'].map((k) => (settings?.[k] ? 1 : 0)).join('');
  return `${flags}:${[...(wishIds ?? [])].map(String).sort().join(',')}`;
}

export function loadTradeMemory(raw, sig, now, ttlMs) {
  const players = {};
  if (raw?.sig === sig) {
    for (const [who, at] of Object.entries(raw.players ?? {})) if (Number.isFinite(at) && now - at < ttlMs) players[who] = at;
  }
  return { sig, players };
}

export const readRecently = (memory, who) => Object.hasOwn(memory?.players ?? {}, String(who).toLowerCase());
