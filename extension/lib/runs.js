import { FACEOFF, MARKET, RARITIES, RARITY } from './constants.js';
import { buildCards, cheatSheet, deckPoints, deckStrength, findBestDeck, isValidDeck } from './deck.js';
import {
  SNEP_API_LATEST,
  artistQuery,
  evaluateUpgrade,
  isoMinusDays,
  matchTrack,
  normalizeName,
  normalizeTitle,
  parseSnepHtml,
  rarityRank,
  searchQuery,
  snepSinglesUrl,
  targetRarity,
} from './snep.js';
import {
  collectionCandidates,
  demandCandidates,
  evaluateAuction,
  evaluateFlip,
  evaluateSale,
  filterSaleCandidates,
  mergeSaleCandidates,
  preScore,
  rankSales,
  reviewListing,
  screenAuctions,
  screenFlips,
  withoutListed,
} from './analysis.js';
import { PREFILL_EXTRA_DETAILS, prefillPlan } from './prefill.js';
import {
  TRADE_MAX_WISH_CARDS,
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
  TRADE_ARTIST_PAGES,
  startedArtists,
  tradesInProgress,
  withoutReserved,
} from './trades.js';

const DETAIL_TTL = 5 * 60_000;

function wallet(game) {
  const s = game?.state ?? {};
  return { notes: s.notes ?? 0, gems: s.gems ?? 0 };
}

const budgetOf = (settings, w) => (settings.budget > 0 ? settings.budget : w.notes);

function serverClock(serverNow, now) {
  const offset = Number.isFinite(serverNow) ? serverNow - now() : 0;
  return () => now() + offset;
}

const okFirst = (cmp) => (a, b) => Number(b.ok) - Number(a.ok) || cmp(a, b);

export async function runBuy(api, settings, { now = Date.now, progress = () => {} } = {}) {
  progress('Lecture de ton solde...');
  const game = await api.get('/api/game');
  const clock = serverClock(game?.serverNow, now);
  const w = wallet(game);
  const budget = budgetOf(settings, w);
  const rarities = RARITIES.filter((r) => RARITY[r].min <= budget);

  const items = new Map();
  for (const [i, r] of rarities.entries()) {
    progress(`Lecture du Marché : ${RARITY[r].label} (${i + 1}/${rarities.length})...`);
    const qs = new URLSearchParams({
      sort: 'price',
      count: String(settings.scanCount),
      rarity: r,
      max: String(Math.floor(budget)),
    });
    const data = await api.get(`/api/market?${qs}`);
    for (const it of data?.items ?? []) if (it?.track?.id) items.set(it.track.id, it);
  }

  const candidates = screenFlips([...items.values()], {
    budget,
    minProfit: settings.minProfit,
    screenRatio: settings.screenRatio,
  });
  const top = candidates.slice(0, settings.maxDetails);
  const results = [];
  for (const [i, c] of top.entries()) {
    progress(`Ventes récentes : ${c.track.title} (${i + 1}/${top.length})...`);
    const detail = await api.get(`/api/market/${c.track.id}`, { ttlMs: DETAIL_TTL });
    const ev = evaluateFlip(detail, c.track, clock(), { ...settings, budget });
    if (ev) results.push(ev);
  }
  results.sort(okFirst((a, b) => b.profit - a.profit));
  return { at: now(), wallet: w, budget, scanned: items.size, screened: candidates.length, checked: top.length, results };
}

export async function runAuctions(api, settings, { now = Date.now, progress = () => {} } = {}) {
  progress('Lecture de ton solde...');
  const game = await api.get('/api/game');
  const w = wallet(game);
  const budget = budgetOf(settings, w);

  progress('Lecture des enchères...');
  const data = await api.get('/api/auctions', { ttlMs: 30_000 });
  const serverNow = Number.isFinite(data?.serverNow) ? data.serverNow : now();
  const open = data?.open ?? [];
  const candidates = screenAuctions(open, serverNow, { ...settings, budget });
  const top = candidates.slice(0, settings.maxDetails);

  const results = [];
  for (const [i, a] of top.entries()) {
    progress(`Ventes récentes : ${a.track.title} (${i + 1}/${top.length})...`);
    const detail = await api.get(`/api/market/${a.track.id}`, { ttlMs: DETAIL_TTL });
    results.push(evaluateAuction(a, detail, serverNow, { ...settings, budget }));
  }
  results.sort(okFirst((a, b) => b.profit - a.profit));
  return { at: now(), wallet: w, budget, open: open.length, screened: candidates.length, checked: top.length, results };
}

function summarizeDeck(cards) {
  return {
    cards,
    points: deckPoints(cards),
    strength: deckStrength(cards),
    valid: isValidDeck(cards),
    sheet: cheatSheet(cards),
  };
}

const MAX_SNEP_SEARCHES = 80;

export async function runSnep(api, settings, { now = Date.now, progress = () => {}, fetchText } = {}) {
  if (typeof fetchText !== 'function') throw new Error('Lecture du site du SNEP indisponible.');

  progress('Lecture des certifications du SNEP...');
  const certs = [];
  for (let page = 1; page <= 3; page += 1) {
    const items = parseSnepHtml(await fetchText(snepSinglesUrl(page))).filter((c) => /single/i.test(c.category));
    certs.push(...items);
    const latest = certs.reduce((m, c) => (c.certifiedOn && c.certifiedOn > m ? c.certifiedOn : m), '');
    if (!items.length || items.some((c) => c.certifiedOn && c.certifiedOn < isoMinusDays(latest, 6))) break;
  }
  if (!certs.length) throw new Error('Aucune certification lue sur le site du SNEP (la page a peut-être changé).');

  let publishedAt = null;
  try {
    const latestPost = JSON.parse(await fetchText(SNEP_API_LATEST));
    const t = Date.parse(`${latestPost?.[0]?.date_gmt}Z`);
    publishedAt = Number.isFinite(t) ? t : null;
  } catch {
  }

  const latestCertifiedOn = certs.reduce((m, c) => (c.certifiedOn && c.certifiedOn > m ? c.certifiedOn : m), '');
  const cutoff = isoMinusDays(latestCertifiedOn, 6);
  const seen = new Set();
  const batch = certs.filter((c) => {
    const key = `${normalizeTitle(c.title)}|${normalizeName(c.artist)}`;
    if (!targetRarity(c.level) || !c.certifiedOn || c.certifiedOn < cutoff || seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const game = await api.get('/api/game');
  const clock = serverClock(game?.serverNow, now);
  const w = wallet(game);
  const budget = budgetOf(settings, w);

  const pending = [];
  const already = [];
  const unmatched = [];
  const toCheck = batch.slice(0, MAX_SNEP_SEARCHES);
  for (const [i, cert] of toCheck.entries()) {
    progress(`Recherche dans WAX : ${cert.title} (${i + 1}/${toCheck.length})...`);
    const search = (q) => api.get(`/api/search?q=${encodeURIComponent(q)}`, { ttlMs: 10 * 60_000 });
    let track = matchTrack(cert, (await search(searchQuery(cert)))?.tracks ?? []);
    if (!track && artistQuery(cert)) track = matchTrack(cert, (await search(artistQuery(cert)))?.tracks ?? []);
    if (!track) {
      unmatched.push(cert);
      continue;
    }
    if (rarityRank(track.rarity) >= rarityRank(targetRarity(cert.level))) {
      already.push({ cert, track });
      continue;
    }
    const card = await api.get(`/api/cards/${track.id}`, { ttlMs: 5 * 60_000 });
    pending.push(evaluateUpgrade(cert, track, card, { budget, now: clock() }));
  }
  pending.sort((a, b) => Number(b.affordable) - Number(a.affordable) || (b.profit ?? -Infinity) - (a.profit ?? -Infinity));

  return {
    at: now(),
    wallet: w,
    budget,
    publishedAt,
    latestCertifiedOn,
    batchSize: batch.length,
    checked: toCheck.length,
    pending,
    already,
    unmatched,
  };
}

export async function fetchArtistFans(api, { progress = () => {}, maxPages = 40 } = {}) {
  const size = FACEOFF.artistsPageSize;
  const fans = {};
  let pages = null;
  for (let page = 0; page < maxPages && (pages == null || page < pages); page += 1) {
    progress(`Fans des artistes (${page + 1}/${pages ?? '...'})...`);
    const qs = new URLSearchParams({ started: '1', offset: String(page * size), limit: String(size) });
    const data = await api.get(`/api/artists?${qs}`, { ttlMs: FACEOFF.fansCacheMs });
    pages = Math.ceil((Number(data?.total) || 0) / size);
    const items = data?.items ?? [];
    for (const it of items) {
      if (it?.artist?.id != null && Number.isFinite(it.artist.fans)) fans[String(it.artist.id)] = it.artist.fans;
    }
    if (items.length < size) break;
  }
  return fans;
}

export async function runDeck(api, settings, { now = Date.now, progress = () => {}, fansCache = null } = {}) {
  progress('Lecture de ta collection...');
  const game = await api.get('/api/game');
  const stats = await api.get('/api/stats');
  progress('Lecture de ton deck Face to Face...');
  const faceoff = await api.get('/api/faceoff', { ttlMs: 30_000 });

  let fans = {};
  let fansSource = 'approx';
  let fansAt = null;
  const cached = await fansCache?.get?.();
  if (cached?.fans && Object.keys(cached.fans).length && now() - cached.at < FACEOFF.fansCacheMs) {
    fans = cached.fans;
    fansSource = 'cache';
    fansAt = cached.at;
  } else {
    try {
      fans = await fetchArtistFans(api, { progress });
      fansSource = Object.keys(fans).length ? 'api' : 'approx';
      fansAt = now();
      if (fansSource === 'api') await fansCache?.set?.({ at: fansAt, fans });
    } catch (e) {
      if (e?.code === 'ABORTED') throw e;
      fans = {};
    }
  }

  progress('Recherche du meilleur deck...');
  await new Promise((resolve) => setTimeout(resolve, 0)); // laisse le message s'afficher
  const cards = buildCards(game?.tracks ?? [], { values: stats?.values ?? {}, fans });
  const byId = new Map(cards.map((c) => [c.id, c]));
  const deckIds = (faceoff?.deck ?? []).map(String);
  const current = deckIds.map((id) => byId.get(id)).filter(Boolean);
  const best = findBestDeck(cards, { current });

  return {
    at: now(),
    wallet: wallet(game),
    gemsToday: faceoff?.gemsToday ?? null,
    gemsMax: faceoff?.gemsMax ?? null,
    collection: cards.length,
    fansSource,
    fansAt,
    current: current.length ? summarizeDeck(current) : null,
    missingFromDeck: deckIds.length - current.length,
    best: best ? summarizeDeck(best.cards) : null,
  };
}

export async function runSell(api, settings, { now = Date.now, progress = () => {} } = {}) {
  progress('Lecture de ta collection...');
  const game = await api.get('/api/game');
  const clock = serverClock(game?.serverNow, now);
  const stats = await api.get('/api/stats');
  progress('Lecture de tes annonces...');
  const market = await api.get('/api/market?sort=recent&count=90', { ttlMs: 30_000 });

  const tracks = new Map();
  for (const t of [...(game?.tracks ?? []), ...(market?.mine?.tracks ?? [])]) if (t?.id) tracks.set(t.id, t);

  const open = (market?.mine?.listings ?? []).filter((l) => l.status === 'open');
  const listings = [];
  for (const [i, l] of open.entries()) {
    const track = tracks.get(l.trackId) ?? { id: l.trackId, title: `Titre ${l.trackId}`, artist: '', rarity: null };
    progress(`Tes annonces : ${track.title} (${i + 1}/${open.length})...`);
    const detail = await api.get(`/api/market/${l.trackId}`, { ttlMs: DETAIL_TTL });
    listings.push(reviewListing(l, detail, track, clock()));
  }
  const rank = { undercut: 0, high: 1, low: 2, ok: 3 };
  listings.sort((a, b) => rank[a.status] - rank[b.status] || a.hoursLeft - b.hoursLeft);

  const listedSerials = {};
  for (const r of listings) if (r.serial != null) (listedSerials[String(r.listing.trackId)] ??= []).push(r.serial);
  const owned = withoutListed(stats, listedSerials);
  const listedTracks = new Set(open.map((l) => String(l.trackId)));

  progress('Lecture des cartes demandées...');
  let wallPosts = [];
  try {
    wallPosts = (await api.get('/api/wall', { ttlMs: 30_000 }))?.posts ?? [];
  } catch (e) {
    if (e?.code === 'ABORTED') throw e;
  }
  const protectedArtists = game?.state?.protectArtists ?? [];
  const collection = collectionCandidates({
    tracks: game?.tracks ?? [],
    stats: owned,
    protectedArtists,
    hypeRatio: settings.hypeRatio,
    minValue: settings.minHypeValue,
  });
  const demand = demandCandidates({ wanted: market?.wanted ?? [], wallPosts, tracks: game?.tracks ?? [], stats: owned, protectedArtists });
  const { kept, liked } = filterSaleCandidates(mergeSaleCandidates(collection, demand.mine), settings);

  const ranked = [...kept].sort((a, b) => preScore(b) - preScore(a));
  const top = ranked.slice(0, settings.maxDetails);
  const sales = [];
  for (const [i, c] of top.entries()) {
    progress(`Ta collection : ${c.track.title} (${i + 1}/${top.length})...`);
    const detail = await api.get(`/api/market/${c.track.id}`, { ttlMs: DETAIL_TTL });
    sales.push(evaluateSale(c, detail, clock()));
  }

  const free = Math.max(0, MARKET.maxOpenListings - open.length);
  const extra = ranked.slice(top.length).filter((c) => !c.sellIsFavorite).slice(0, PREFILL_EXTRA_DETAILS);
  for (const c of extra) {
    const ready = prefillPlan(sales, free).length;
    if (ready >= free) break;
    progress(`Places d'annonce à remplir : ${ready}/${free} · ${c.track.title}...`);
    const detail = await api.get(`/api/market/${c.track.id}`, { ttlMs: DETAIL_TTL });
    sales.push(evaluateSale(c, detail, clock()));
  }

  return {
    at: now(),
    wallet: wallet(game),
    collectionValue: stats?.value ?? null,
    rank: stats?.rank ?? null,
    players: stats?.players ?? null,
    openCount: open.length,
    maxOpen: MARKET.maxOpenListings,
    listings,
    candidates: kept.length,
    checked: sales.length,
    toSell: rankSales(sales),
    liked,
    options: { sellFavorites: settings.sellFavorites !== false, sellProtectedArtists: settings.sellProtectedArtists !== false },
    demandOthers: demand.others.filter((o) => !listedTracks.has(String(o.track.id))),
    wantPosts: wallPosts.filter((p) => p?.kind === 'want' && !p.mine).length,
  };
}

export async function runTrades(api, settings, { now = Date.now, progress = () => {}, tradeMemory = null } = {}) {
  const use = { chat: settings.tradeFromChat !== false, wall: settings.tradeFromWall !== false, owners: settings.tradeFromOwners !== false };
  if (!use.chat && !use.wall && !use.owners) throw new Error('Coche au moins une source (chat, WAX FM ou possesseurs).');

  progress('Lecture de ta collection et de ta liste de souhaits...');
  const game = await api.get('/api/game');
  const stats = await api.get('/api/stats');
  const market = await api.get('/api/market?sort=recent&count=90', { ttlMs: 30_000 });
  const wishes = (await api.get('/api/wishes', { ttlMs: 30_000 }))?.wishes ?? [];
  let likedArtistIds = [];
  try {
    likedArtistIds = (await api.get('/api/artists/likes'))?.ids ?? [];
  } catch (e) {
    if (e?.code === 'ABORTED') throw e;
  }
  progress('Lecture de tes échanges en cours...');
  const inProgress = tradesInProgress((await api.get('/api/trades', { ttlMs: 30_000 }))?.trades);

  const listedSerials = {};
  for (const l of market?.mine?.listings ?? []) {
    if (l.status === 'open' && l.serial != null) (listedSerials[String(l.trackId)] ??= []).push(l.serial);
  }
  const giveable = withoutReserved(giveableCards({
    tracks: game?.tracks ?? [],
    stats: withoutListed(stats, listedSerials),
    likedArtistIds,
    protectedArtistIds: game?.state?.protectArtists ?? [],
    likedArtists: settings.tradeLikedArtists,
    likedSongs: settings.tradeLikedSongs,
    lastCopies: settings.tradeLastCopies,
  }), inProgress.reserved);
  const wishTracks = new Map(wishes.filter((w) => w?.track?.id).map((w) => [String(w.track.id), w.track]));
  const myWishIds = [...wishTracks.keys()];

  // artistes commencés (les plus avancés d'abord) : on demande aussi les cartes qui me manquent chez eux
  let started = null;
  const owned = new Set();
  if (settings.tradeStartedArtists) {
    for (const [id, n] of Object.entries(game?.state?.collection ?? {})) if (n > 0) owned.add(String(id));
    for (const [id, copies] of Object.entries(stats?.copies ?? {})) if (copies?.length) owned.add(String(id));
    const items = [];
    for (let page = 0; page < TRADE_ARTIST_PAGES; page += 1) {
      progress(`Lecture de tes artistes commencés (${page + 1})...`);
      let data;
      try {
        data = await api.get(`/api/artists?sort=progress&started=1&offset=${page * 60}&limit=60`, { ttlMs: 3_600_000 });
      } catch (e) {
        if (e?.code === 'ABORTED') throw e;
        break;
      }
      items.push(...(data?.items ?? []));
      if ((data?.items?.length ?? 0) < 60) break;
    }
    started = startedArtists(items);
  }

  let chat = [];
  let label = null;
  if (use.chat) {
    progress('Lecture du chat du label...');
    const data = await api.get('/api/labels/chat?after=0', { ttlMs: 30_000 });
    label = data?.label ?? null;
    if (label) chat = chatPartners(data.messages);
  }
  let wallPosts = [];
  if (use.wall) {
    progress('Lecture du mur WAX FM...');
    try {
      wallPosts = (await api.get('/api/wall', { ttlMs: 30_000 }))?.posts ?? [];
    } catch (e) {
      if (e?.code === 'ABORTED') throw e;
    }
  }
  const owners = new Map();
  if (use.owners) {
    const ids = myWishIds.slice(0, TRADE_MAX_WISH_CARDS);
    for (const [i, id] of ids.entries()) {
      progress(`Possesseurs de tes souhaits : ${wishTracks.get(id)?.title ?? id} (${i + 1}/${ids.length})...`);
      try {
        owners.set(id, cardOwners(await api.get(`/api/cards/${id}`, { ttlMs: DETAIL_TTL })));
      } catch (e) {
        if (e?.code === 'ABORTED') throw e;
      }
    }
  }
  const limited = limitOwners(owners, settings.tradeOwnersMaxPerCard);
  const found = tradeCandidates({
    chat,
    wallPosts,
    owners: limited.owners,
    giveable: new Set(giveable.keys()),
    wishes: new Set(myWishIds),
    me: game?.account ?? '',
  });
  const recheckMs = settings.tradeRecheckHours * 3_600_000;
  const memory = loadTradeMemory(await tradeMemory?.get?.(), tradeMemorySig(myWishIds, settings), now(), recheckMs);
  const all = found.filter((c) => !inProgress.partners.has(c.who.toLowerCase()));
  const targeted = all.filter((c) => enoughWishes(c, settings.tradeOwnersMinWishes));
  const fresh = targeted.filter((c) => !readRecently(memory, c.who));
  const partners = fresh.slice(0, settings.maxTradeProfiles);

  const matches = [];
  const oneWay = { theyWant: 0, theyHave: 0 };
  let notFound = 0;
  for (const [i, p] of partners.entries()) {
    progress(`Profils : ${p.who} (${i + 1}/${partners.length})...`);
    let player;
    try {
      player = await api.get(`/api/players/${encodeURIComponent(p.who)}`, { ttlMs: 60_000 });
    } catch (e) {
      if (e?.code === 'ABORTED') throw e;
      notFound += 1;
      memory.players[p.who.toLowerCase()] = now();
      continue;
    }
    if (!player?.username) {
      notFound += 1;
      memory.players[p.who.toLowerCase()] = now();
      continue;
    }
    const m = matchPlayer(player, giveable, myWishIds, wishTracks, { started, owned });
    if (m.give.length && m.want.length) {
      matches.push({ partner: p, player, ...m });
      delete memory.players[p.who.toLowerCase()]; // un échange possible reste proposé à chaque analyse
      continue;
    }
    memory.players[p.who.toLowerCase()] = now();
    if (m.give.length) oneWay.theyWant += 1;
    else if (m.want.length) oneWay.theyHave += 1;
  }

  // les profils donnent la cote de leurs cartes depuis décembre 2026 : une fiche seulement si elle manque
  const quotes = new Map();
  for (const m of matches) {
    for (const [id, q] of Object.entries(m.player.quotes ?? {})) if (Number.isFinite(q) && q > 0) quotes.set(String(id), q);
  }
  const wantIds = [...new Set(matches.flatMap((m) => m.want.map((w) => String(w.track.id))))].filter((id) => !quotes.has(id));
  for (const [i, id] of wantIds.entries()) {
    progress(`Cote des cartes que tu cherches (${i + 1}/${wantIds.length})...`);
    try {
      quotes.set(id, (await api.get(`/api/market/${id}`, { ttlMs: DETAIL_TTL }))?.quote ?? null);
    } catch (e) {
      if (e?.code === 'ABORTED') throw e;
    }
  }

  const trades = [];
  let unbalanced = 0;
  for (const m of matches) {
    for (const w of m.want) w.value = quotes.get(String(w.track.id)) ?? RARITY[w.track.rarity]?.base ?? 0;
    const deal = bestDeal(m.give, m.want);
    if (!deal) {
      unbalanced += 1;
      memory.players[m.player.username.toLowerCase()] = now(); // pas d'échange acceptable : relu après le délai
      continue;
    }
    trades.push({
      who: m.player.username,
      source: m.partner.source,
      sources: m.partner.sources,
      lastAt: m.partner.lastAt,
      lastText: m.partner.lastText,
      theyWant: m.give.length,
      theyHave: m.want.length,
      deal,
      link: tradeLink(
        m.player.username,
        deal.give.map((c) => c.track.id),
        deal.want.map((c) => c.track.id),
      ),
    });
  }

  await tradeMemory?.set?.(memory);

  const count = (src) => all.filter((c) => c.sources.includes(src)).length;
  return {
    at: now(),
    wallet: wallet(game),
    label,
    found: all.length,
    partners: partners.length,
    bySource: { chat: count('chat'), wall: count('wall'), owners: count('owners') },
    noLabel: use.chat && !label,
    inProgress: found.length - all.length,
    startedArtists: started?.size ?? 0,
    unbalanced,
    fewWishes: all.length - targeted.length,
    recentlyRead: targeted.length - fresh.length,
    remaining: fresh.length - partners.length,
    commonCards: limited.common.length,
    recheckHours: settings.tradeRecheckHours,
    ownersMinWishes: settings.tradeOwnersMinWishes,
    ownersMaxPerCard: settings.tradeOwnersMaxPerCard,
    notFound,
    giveable: giveable.size,
    wishes: myWishIds.length,
    oneWay,
    trades: rankTrades(trades),
    options: {
      tradeLikedArtists: Boolean(settings.tradeLikedArtists),
      tradeLikedSongs: Boolean(settings.tradeLikedSongs),
      tradeLastCopies: Boolean(settings.tradeLastCopies),
      tradeStartedArtists: Boolean(settings.tradeStartedArtists),
      tradeFromChat: use.chat,
      tradeFromWall: use.wall,
      tradeFromOwners: use.owners,
    },
  };
}
