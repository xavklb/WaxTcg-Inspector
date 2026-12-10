import { MARKET, RARITY } from './constants.js';
import { fmt, pct } from './format.js';

const DAY = 86_400_000;

export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

export function median(values) {
  const xs = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!xs.length) return null;
  const mid = xs.length >> 1;
  return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
}

export function netAfterTax(price, rate = MARKET.taxRate) {
  if (!(price > 0)) return 0;
  return price - Math.ceil(price * rate);
}

export function maxBuyPrice(net, { minProfit = 0, minRoi = 0 } = {}) {
  return Math.max(0, Math.floor(Math.min(net - minProfit, net / (1 + minRoi)) + 1e-9));
}

// même calcul que le site ; une Worldwide ou un n° 1 à 10 peut monter jusqu'au max de la rareté
export function allowedRange(quote, rarity, serial) {
  const lim = RARITY[rarity] ?? { min: 1, max: Number.MAX_SAFE_INTEGER };
  const min = Math.min(lim.max, Math.max(lim.min, Math.floor(quote * MARKET.below)));
  const topSerial = Number.isInteger(serial) && serial >= 1 && serial <= 10;
  const max = rarity === 'worldwide' || topSerial ? lim.max : Math.min(lim.max, Math.ceil(quote * MARKET.above));
  return { min, max: Math.max(min, max) };
}

export function salesStats(history, now) {
  const sales = (history ?? [])
    .filter((s) => s && s.price > 0 && Number.isFinite(s.at) && s.at <= now)
    .sort((a, b) => b.at - a.at);
  if (!sales.length) {
    return { total: 0, count7d: 0, count24h: 0, perDay: 0, recentMedian: null, lastPrice: null, lastAt: null, momentum: null };
  }
  const oldest = sales[sales.length - 1].at;
  const count7d = sales.filter((s) => now - s.at <= 7 * DAY).length;
  const spanDays = clamp((now - oldest) / DAY, 1, 7);
  const recent = median(sales.slice(0, 5).map((s) => s.price));
  const older = median(sales.slice(5, 15).map((s) => s.price));
  return {
    total: sales.length,
    count7d,
    count24h: sales.filter((s) => now - s.at <= DAY).length,
    perDay: count7d / spanDays,
    recentMedian: Math.round(recent),
    lastPrice: sales[0].price,
    lastAt: sales[0].at,
    momentum: older ? (recent - older) / older : null,
  };
}

export function otherListings(listings) {
  return (listings ?? []).filter((l) => l && !l.mine && l.price > 0).sort((a, b) => a.price - b.price);
}

export const SELL_CEILING = Object.freeze({ normal: 1, wanted: 1.15, tooHigh: 1.15 });

export function sellCeiling({ stats, quote = 0, range = null, wanted = false, noSeller = false }) {
  const ref = stats?.recentMedian ?? quote ?? 0;
  const k = wanted && noSeller && (stats?.count7d ?? 0) > 0 ? SELL_CEILING.wanted : SELL_CEILING.normal;
  const r = range ?? { min: 1, max: Number.MAX_SAFE_INTEGER };
  return clamp(Math.round(ref * k), r.min, r.max);
}

export function resalePrice({ quote, rarity, range, stats, competitor }) {
  const r = range ?? allowedRange(quote, rarity);
  let target = stats?.recentMedian ?? quote;
  if (competitor != null) target = Math.min(target, competitor - 1);
  return clamp(Math.round(target), r.min, r.max);
}

function liquidityReason(stats, minSales7d) {
  return stats.count7d < minSales7d ? `Peu de ventes (${stats.count7d} en 7 j)` : null;
}

export function screenFlips(items, { budget, minProfit = 0, screenRatio = 0.88 }) {
  return (items ?? [])
    .filter((it) => it?.track?.id && it.quote > 0 && it.best > 0 && it.best <= budget)
    .filter((it) => it.best <= it.quote * screenRatio)
    .map((it) => ({ ...it, potential: netAfterTax(it.quote) - it.best }))
    .filter((it) => it.potential >= minProfit)
    .sort((a, b) => b.potential - a.potential);
}

export function evaluateFlip(detail, track, now, settings) {
  const others = otherListings(detail?.listings);
  if (!others.length) return null;
  const buy = others[0];
  const stats = salesStats(detail.history, now);
  const quote = detail.quote ?? 0;
  const resale = resalePrice({
    quote,
    rarity: track.rarity,
    range: detail.range,
    stats,
    competitor: others[1]?.price ?? null,
  });
  const net = netAfterTax(resale);
  const profit = net - buy.price;
  const roi = buy.price > 0 ? profit / buy.price : 0;
  const reasons = [];
  if (buy.price > settings.budget) reasons.push(`Au-dessus du budget (${fmt(buy.price)} ♫)`);
  if (profit < settings.minProfit) reasons.push(`Gain trop faible (${fmt(profit)} ♫)`);
  else if (roi < settings.minRoi) reasons.push(`Rendement trop faible (${pct(roi).replace('+', '')})`);
  const liq = liquidityReason(stats, settings.minSales7d);
  if (liq) reasons.push(liq);
  return {
    kind: 'flip',
    track,
    quote,
    buy,
    competitors: others.length,
    resale,
    net,
    profit,
    roi,
    maxBuy: maxBuyPrice(net, settings),
    stats,
    daysToSell: stats.perDay > 0 ? 1 / stats.perDay : null,
    ok: reasons.length === 0,
    reasons,
  };
}

const auctionPrice = (a) => a.next ?? a.bid ?? a.start;

export function screenAuctions(open, serverNow, { budget, auctionHorizonMin = 120, screenRatio = 0.88, minProfit = 0 }) {
  return (open ?? [])
    .filter((a) => a?.track?.id && !a.mine && !a.leading && !a.passed && a.quote > 0)
    .filter((a) => a.endsAt > serverNow && a.endsAt - serverNow <= auctionHorizonMin * 60_000)
    .map((a) => ({ ...a, price: auctionPrice(a), potential: netAfterTax(a.quote) - auctionPrice(a) }))
    .filter((a) => a.price <= budget && a.price <= a.quote * screenRatio && a.potential >= minProfit)
    .sort((x, y) => y.potential - x.potential);
}

export function evaluateAuction(auction, detail, serverNow, settings) {
  const others = otherListings(detail?.listings);
  const stats = salesStats(detail?.history, serverNow);
  const quote = detail?.quote ?? auction.quote;
  const resale = resalePrice({
    quote,
    rarity: auction.track.rarity,
    range: detail?.range,
    stats,
    competitor: others[0]?.price ?? null,
  });
  const net = netAfterTax(resale);
  const price = auctionPrice(auction);
  const profit = net - price;
  const roi = price > 0 ? profit / price : 0;
  const maxBid = maxBuyPrice(net, settings);
  const reasons = [];
  if (price > settings.budget) reasons.push(`Au-dessus du budget (${fmt(price)} ♫)`);
  if (price > maxBid) reasons.push(`Mise minimale (${fmt(price)} ♫) au-dessus de ta mise max (${fmt(maxBid)} ♫)`);
  const liq = liquidityReason(stats, settings.minSales7d);
  if (liq) reasons.push(liq);
  return {
    kind: 'auction',
    auction,
    track: auction.track,
    quote,
    price,
    resale,
    net,
    profit,
    roi,
    maxBid,
    stats,
    competitors: others.length,
    endsInMs: auction.endsAt - serverNow,
    ok: reasons.length === 0,
    reasons,
  };
}

export function reviewListing(listing, detail, track, now) {
  const others = otherListings(detail?.listings);
  const stats = salesStats(detail?.history, now);
  const quote = detail?.quote ?? 0;
  const range = detail?.range ?? allowedRange(quote, track?.rarity);
  const cheapestOther = others[0]?.price ?? null;
  const fair = stats.recentMedian ?? quote;
  const ceiling = sellCeiling({ stats, quote, range });
  let status = 'ok';
  let suggested = listing.price;

  if (cheapestOther != null && cheapestOther < listing.price) {
    status = 'undercut';
    suggested = clamp(Math.min(cheapestOther - 1, ceiling), range.min, range.max);
  } else if (fair > 0 && listing.price > fair * SELL_CEILING.tooHigh && ceiling < listing.price) {
    status = 'high';
    suggested = ceiling;
  } else if (fair > 0 && listing.price < fair * 0.9) {
    const target = cheapestOther != null ? Math.min(fair, cheapestOther - 1) : fair;
    const up = clamp(Math.round(target), range.min, range.max);
    if (up > listing.price) {
      status = 'low';
      suggested = up;
    }
  }
  const hoursLeft = (listing.expiresAt - now) / 3_600_000;
  const mineEntry = (detail?.listings ?? []).find((l) => l && l.id === listing.id);
  return {
    listing,
    serial: mineEntry?.serial ?? null,
    track,
    quote,
    range,
    stats,
    cheapestOther,
    competitors: others.length,
    status,
    suggested,
    cantBeat: status === 'undercut' && suggested >= cheapestOther,
    net: netAfterTax(listing.price),
    suggestedNet: netAfterTax(suggested),
    hoursLeft,
    expiringSoon: hoursLeft < 6,
  };
}

export function collectionCandidates({ tracks, stats, protectedArtists = [], hypeRatio = 3, minValue = 0 }) {
  const protectedIds = new Set((protectedArtists ?? []).map(String));
  const out = [];
  for (const track of tracks ?? []) {
    if (!track?.id) continue;
    const copies = (stats?.copies?.[track.id] ?? []).map(([serial, origin]) => ({ serial, origin }));
    if (!copies.length) continue;
    const locked = new Set(stats?.lockedSerials?.[track.id] ?? []);
    const keep = Math.min(...copies.map((c) => c.serial));

    const duplicates = copies.length - 1;
    const value = stats?.values?.[track.id] ?? 0;
    const base = RARITY[track.rarity]?.base ?? 0;
    const ratio = base ? value / base : 0;
    const hype = ratio >= hypeRatio && value >= minValue;
    if (duplicates <= 0 && !hype) continue;

    const bySerialDesc = [...copies].sort((a, b) => b.serial - a.serial);
    const sell =
      (duplicates > 0 && bySerialDesc.find((c) => !locked.has(c.serial) && c.serial !== keep)) ||
      bySerialDesc.find((c) => !locked.has(c.serial)) ||
      bySerialDesc[0];
    out.push({
      track,
      value,
      ratio,
      copies: copies.length,
      duplicates,
      sellSerial: sell.serial,
      lastCopy: duplicates <= 0,
      upgradedFrom: copies.find((c) => c.origin)?.origin ?? null,
      reason: duplicates > 0 ? 'duplicate' : 'hype',
      favorite: locked.size > 0,
      favoriteSerials: [...locked].sort((a, b) => a - b),
      sellIsFavorite: locked.has(sell.serial),
      protectedArtist: protectedIds.has(String(track.artistId)),
    });
  }
  return out.sort((a, b) => (b.duplicates > 0) - (a.duplicates > 0) || b.value - a.value);
}

const WISHES_HOT = 100;

export function demandCandidates({ wanted = [], wallPosts = [], tracks = [], stats = {}, protectedArtists = [] }) {
  const ownedTracks = new Map((tracks ?? []).filter((t) => t?.id).map((t) => [String(t.id), t]));
  const protectedIds = new Set((protectedArtists ?? []).map(String));
  const byId = new Map();
  const entry = (track) => {
    const id = String(track.id);
    if (!byId.has(id)) byId.set(id, { track: ownedTracks.get(id) ?? track, wishes: 0, marketBest: null, topWanted: false, posts: [] });
    return byId.get(id);
  };
  for (const w of wanted ?? []) {
    if (!w?.track?.id) continue;
    const e = entry(w.track);
    e.wishes = Number(w.wishes) || 0;
    e.marketBest = w.best ?? null;
    e.topWanted = true;
  }
  for (const p of wallPosts ?? []) {
    if (p?.kind !== 'want' || p.mine || !p.track?.id) continue;
    entry(p.track).posts.push({ who: p.who ?? '', note: p.note ?? '', at: p.at ?? null });
  }

  const mine = [];
  const others = [];
  for (const e of byId.values()) {
    const id = String(e.track.id);
    const copies = (stats?.copies?.[id] ?? []).map(([serial, origin]) => ({ serial, origin }));
    const posts = e.posts.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
    const base = { track: e.track, wishes: e.wishes, topWanted: e.topWanted, marketBest: e.marketBest, posts, requests: posts.length };
    if (!copies.length) {
      if (e.topWanted) others.push(base);
      continue;
    }
    const locked = new Set(stats?.lockedSerials?.[id] ?? []);
    const bySerialDesc = [...copies].sort((a, b) => b.serial - a.serial);
    const sell = bySerialDesc.find((c) => !locked.has(c.serial)) ?? bySerialDesc[0];
    mine.push({
      ...base,
      owned: copies.length,
      value: stats?.values?.[id] ?? null,
      sellSerial: sell.serial,
      lastCopy: copies.length === 1,
      upgradedFrom: copies.find((c) => c.origin)?.origin ?? null,
      favorite: locked.size > 0,
      favoriteSerials: [...locked].sort((a, b) => a - b),
      sellIsFavorite: locked.has(sell.serial),
      protectedArtist: protectedIds.has(String(e.track.artistId)),
    });
  }
  mine.sort((a, b) => b.wishes - a.wishes || b.requests - a.requests || (b.value ?? 0) - (a.value ?? 0));
  others.sort((a, b) => b.wishes - a.wishes);
  return { mine, others };
}

export const SELL_PRIORITY = Object.freeze({
  horizonDays: 3, // durée d'annonce la plus longue (72 h)
  lastCopy: 0.5,
  liked: 0.7,
  falling: 1.2, // prix en baisse : mieux vaut vendre tout de suite
  fallingMomentum: -0.15, // baisse des 5 dernières ventes face aux 10 précédentes
  wantedBoost: 1.5,
});

export function withoutListed(stats, listedSerials = {}) {
  const ids = Object.keys(listedSerials ?? {});
  if (!stats?.copies || !ids.length) return stats;
  const copies = { ...stats.copies };
  for (const id of ids) {
    const listed = new Set((listedSerials[id] ?? []).map(Number));
    if (copies[id]) copies[id] = copies[id].filter(([serial]) => !listed.has(Number(serial)));
  }
  return { ...stats, copies };
}

export function mergeSaleCandidates(collection = [], demand = []) {
  const byId = new Map();
  const noDemand = { wishes: 0, requests: 0, posts: [], topWanted: false, marketBest: null, wanted: false };
  for (const c of collection ?? []) if (c?.track?.id) byId.set(String(c.track.id), { ...noDemand, ...c });
  for (const d of demand ?? []) {
    if (!d?.track?.id) continue;
    const info = {
      wishes: d.wishes ?? 0,
      requests: d.requests ?? 0,
      posts: d.posts ?? [],
      topWanted: Boolean(d.topWanted),
      marketBest: d.marketBest ?? null,
    };
    info.wanted = info.wishes > 0 || info.requests > 0;
    const id = String(d.track.id);
    const known = byId.get(id);
    if (known) {
      Object.assign(known, info);
      continue;
    }
    const base = RARITY[d.track.rarity]?.base ?? 0;
    const value = d.value ?? 0;
    byId.set(id, {
      track: d.track,
      value,
      ratio: base ? value / base : 0,
      copies: d.owned,
      duplicates: d.owned - 1,
      sellSerial: d.sellSerial,
      lastCopy: d.lastCopy,
      upgradedFrom: d.upgradedFrom ?? null,
      reason: d.owned > 1 ? 'duplicate' : 'demand',
      favorite: d.favorite,
      favoriteSerials: d.favoriteSerials,
      sellIsFavorite: d.sellIsFavorite,
      protectedArtist: d.protectedArtist,
      ...info,
    });
  }
  return [...byId.values()];
}

export function filterSaleCandidates(cands, { sellFavorites = true, sellProtectedArtists = true } = {}) {
  const liked = { favorites: 0, protectedArtists: 0 };
  const kept = [];
  for (const c of cands ?? []) {
    if (c.sellIsFavorite) liked.favorites += 1;
    if (c.protectedArtist) liked.protectedArtists += 1;
    if ((c.sellIsFavorite && !sellFavorites) || (c.protectedArtist && !sellProtectedArtists)) continue;
    kept.push(c);
  }
  return { kept, liked };
}

const likedFactor = (c) => (c.sellIsFavorite ? SELL_PRIORITY.liked : 1) * (c.protectedArtist ? SELL_PRIORITY.liked : 1);
const keepFactor = (c) => (c.duplicates > 0 ? 1 : SELL_PRIORITY.lastCopy);
const recycleOf = (track) => RARITY[track?.rarity]?.recycle ?? 0;

export function preScore(cand) {
  const net = netAfterTax(cand.value ?? 0);
  const gain = cand.duplicates > 0 ? net - recycleOf(cand.track) : net;
  return Math.max(0, gain) * keepFactor(cand) * likedFactor(cand) * (cand.wanted ? SELL_PRIORITY.wantedBoost : 1);
}

export function demandPremium({ wishes = 0, requests = 0 } = {}) {
  return wishes >= WISHES_HOT || requests >= 2 ? SELL_CEILING.wanted : 1.05;
}

export function saleChance({ perDay = 0, ahead = 0, wanted = false, noSeller = false, wishes = 0, horizonDays = SELL_PRIORITY.horizonDays } = {}) {
  const mu = Math.max(0, perDay) * horizonDays;
  let term = Math.exp(-mu);
  let below = 0; // P(moins de ahead + 1 acheteurs)
  for (let i = 0; i <= Math.min(Math.max(0, ahead), 50); i += 1) {
    below += term;
    term *= mu / (i + 1);
  }
  let p = 1 - below;
  if (wanted) p = Math.max(p, noSeller ? (wishes >= WISHES_HOT ? 0.9 : 0.75) : 0.5);
  return clamp(p, 0.02, 0.99);
}

export function evaluateSale(cand, detail, now) {
  const listings = (detail?.listings ?? []).filter((l) => l && l.price > 0);
  const others = otherListings(listings);
  const stats = salesStats(detail?.history, now);
  const quote = detail?.quote ?? cand.value ?? 0;
  const range = detail?.range ?? allowedRange(quote, cand.track.rarity);
  const cheapestOther = others[0]?.price ?? null;
  const fairPrice = clamp(Math.round(stats.recentMedian ?? quote), range.min, range.max);
  const wanted = cand.wanted ?? ((cand.wishes ?? 0) > 0 || (cand.requests ?? 0) > 0);
  const recycle = recycleOf(cand.track);

  const noSeller = cheapestOther == null;
  const ceiling = sellCeiling({ stats, quote, range, wanted, noSeller });
  let premium = null;
  let price;
  if (noSeller) {
    premium = wanted && stats.count7d > 0 ? demandPremium(cand) : null;
    price = premium ? Math.min(ceiling, clamp(Math.round(fairPrice * premium), range.min, range.max)) : fairPrice;
  } else {
    price = clamp(Math.min(cheapestOther - 1, ceiling), range.min, range.max);
  }
  const net = netAfterTax(price);
  const ahead = listings.filter((l) => l.price <= price).length;
  const chance = saleChance({ perDay: stats.perDay, ahead, wanted, noSeller: cheapestOther == null, wishes: cand.wishes ?? 0 });
  const falling = stats.momentum != null && stats.momentum <= SELL_PRIORITY.fallingMomentum;
  const gain = cand.duplicates > 0 ? net - recycle : net;

  let verdict = 'sell';
  if (cand.duplicates > 0 && net <= recycle) verdict = 'recycle';
  else if (wanted && cheapestOther == null) verdict = 'no-seller';
  else if (stats.count7d === 0 && !wanted) verdict = 'illiquid';
  else if (falling) verdict = 'sell-fast';

  const score =
    verdict === 'recycle' ? 0 : Math.max(0, gain) * chance * keepFactor(cand) * likedFactor(cand) * (falling ? SELL_PRIORITY.falling : 1);

  return {
    ...cand,
    wanted,
    quote,
    range,
    stats,
    cheapestOther,
    competitors: others.length,
    ahead,
    listedByMe: listings.filter((l) => l.mine).length,
    cantBeat: cheapestOther != null && price >= cheapestOther,
    premium,
    price,
    net,
    fairPrice,
    fairNet: netAfterTax(fairPrice),
    recycle,
    gain,
    chance,
    falling,
    score: Math.round(score),
    verdict,
  };
}

export function rankSales(sales) {
  return [...(sales ?? [])].sort(
    (a, b) => Number(a.verdict === 'recycle') - Number(b.verdict === 'recycle') || b.score - a.score || b.net - a.net,
  );
}
