import { MARKET, RARITY } from './constants.js';
import { allowedRange, clamp, netAfterTax, otherListings, salesStats, sellCeiling } from './analysis.js';
import { fmt } from './format.js';

export const PREFILL_HOURS = 72;
export const PREFILL_EXTRA_DETAILS = 60;
export const PREFILL_FRESH_MS = 30_000;

export function frontPrice(sale, detail = null, now = Date.now()) {
  const quote = detail?.quote ?? sale.quote ?? 0;
  const range = detail?.range ?? sale.range ?? allowedRange(quote, sale.track?.rarity);
  const cheapest = detail ? (otherListings(detail.listings)[0]?.price ?? null) : (sale.cheapestOther ?? null);
  const stats = detail ? salesStats(detail.history, now) : (sale.stats ?? null);
  const noSeller = cheapest == null;
  const ceiling = sellCeiling({ stats, quote, range, wanted: Boolean(sale.wanted), noSeller });
  const target = noSeller ? sale.price : cheapest - 1;
  const price = Math.round(clamp(Math.min(target, ceiling), range.min, range.max));
  const net = netAfterTax(price);
  const recycle = RARITY[sale.track?.rarity]?.recycle ?? 0;
  return {
    price,
    cheapest,
    front: noSeller || price < cheapest,
    capped: !noSeller && price < cheapest - 1,
    net,
    gain: sale.duplicates > 0 ? net - recycle : net,
  };
}

export function prefillBlocker(r, fp = null) {
  if (!r || !r.track?.id || !(r.price > 0)) return 'pas de prix';
  if (r.sellIsFavorite) return 'numéro en coup de cœur : à vendre depuis sa fiche';
  if ((r.listedByMe ?? 0) > 0 && !(r.duplicates > 0)) return 'déjà en vente, plus de doublon';
  if (r.duplicates > 0 && (fp ?? frontPrice(r)).gain <= 0) return 'rapporterait moins que le recyclage';
  return null;
}

function candidates(toSell) {
  const ok = (toSell ?? []).filter((r) => !prefillBlocker(r));
  return [...ok.filter((r) => !((r.listedByMe ?? 0) > 0)), ...ok.filter((r) => (r.listedByMe ?? 0) > 0)];
}

const maxItems = (free) => Math.max(0, Math.min(free, MARKET.maxOpenListings));

function item(r, fp) {
  return {
    id: String(r.track.id),
    title: r.track.title ?? '',
    artist: r.track.artist ?? '',
    rarityLabel: RARITY[r.track.rarity]?.label ?? '',
    price: fp.price,
    last: !(r.duplicates > 0),
    note: prefillNote(r, fp),
  };
}

export function prefillPlan(toSell, free) {
  return candidates(toSell)
    .slice(0, maxItems(free))
    .map((r) => item(r, frontPrice(r)));
}

export async function buildPrefill(api, toSell, free, { progress = () => {} } = {}) {
  const want = maxItems(free);
  const list = candidates(toSell);
  const items = [];
  const skipped = [];
  for (const r of list) {
    if (items.length >= want) break;
    progress(`Prix du moment : ${r.track.title} (${items.length + 1}/${want})...`);
    const detail = await api.get(`/api/market/${r.track.id}`, { ttlMs: PREFILL_FRESH_MS });
    const fp = frontPrice(r, detail);
    if (prefillBlocker(r, fp)) skipped.push({ id: String(r.track.id), title: r.track.title, ...fp });
    else items.push(item(r, fp));
  }
  return { items, skipped };
}

export function prefillNote(r, fp) {
  const why =
    fp.cheapest == null
      ? r.premium
        ? `personne d'autre ne la vend, elle est demandée : +${Math.round((r.premium - 1) * 100)} %`
        : "personne d'autre ne la vend : prix des dernières ventes"
      : !fp.front
        ? `le moins cher (${fmt(fp.cheapest)} ♫) est sous le prix minimum autorisé : prix minimum`
        : fp.capped
          ? `prix des dernières ventes : les autres vendeurs (dès ${fmt(fp.cheapest)} ♫) sont trop chers`
          : `1 ♫ sous le moins cher (${fmt(fp.cheapest)} ♫)`;
  const gain = r.duplicates > 0 ? ` (+${fmt(fp.gain)} vs recyclage)` : '';
  return `${why} · net ${fmt(fp.net)} ♫${gain}`;
}
