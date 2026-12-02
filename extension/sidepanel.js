import { WaxApi } from './lib/api.js';
import { runAuctions, runBuy, runDeck, runSell, runSnep, runTrades } from './lib/runs.js';
import { strengths } from './lib/deck.js';
import { parseWallet } from './lib/wallet.js';
import { PREFILL_HOURS, buildPrefill, prefillPlan } from './lib/prefill.js';
import { findLikedWishes } from './lib/wishes.js';
import {
  ANNOUNCE_PLACEHOLDERS,
  CHAT_MAX_LENGTH,
  DEFAULT_ANNOUNCE,
  MAX_PER_MESSAGE,
  splitAnnouncements,
  normalizeAnnounce,
} from './lib/announce.js';
import { DEFAULT_SETTINGS, FACEOFF, MIN_DELAY_MS, RARITY, normalizeSettings } from './lib/constants.js';
import { ago, compact, duration, fmt, mmss, pct } from './lib/format.js';

const DAY = 86_400_000;
const LOGO = new URL('./icons/icon-32.png', import.meta.url).href;
const app = document.getElementById('app');
const api = new WaxApi();

const state = {
  tab: 'buy',
  settings: { ...DEFAULT_SETTINGS },
  announce: { ...DEFAULT_ANNOUNCE },
  results: {},
  running: null,
  progress: '',
  error: null,
  requests: 0,
  prefill: { busy: false, message: null, error: null },
  tradeOpen: null,
  wishSync: { busy: false, message: null, error: null },
};

// ------------------------------------------------------------------ stockage

const store = {
  async get(key) {
    try {
      return (await chrome.storage.local.get(key))[key];
    } catch {
      return undefined;
    }
  },
  async set(key, value) {
    try {
      await chrome.storage.local.set({ [key]: value });
    } catch {
      // stockage indisponible : on garde l'état en mémoire
    }
  },
  async clear() {
    try {
      await chrome.storage.local.clear();
    } catch {
      // stockage indisponible : rien à effacer
    }
  },
};

// ------------------------------------------------------------------ DOM

function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') for (const [p, val] of Object.entries(v)) el.style.setProperty(p, val);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
  return el;
}

const notes = (n) => `${fmt(n)} ♫`;

function row(k, ...v) {
  return h('div', { class: 'row' }, h('span', { class: 'k' }, k), h('span', { class: 'v num' }, v.filter(Boolean).join(' · ')));
}

function meta(items) {
  return h('div', { class: 'meta num' }, items.filter(Boolean).map((t) => h('span', null, t)));
}

function profitLine(profit, roi) {
  return h('div', { class: `profit num${profit < 0 ? ' neg' : ''}` }, `${profit >= 0 ? '+' : ''}${notes(profit)} net (${pct(roi)})`);
}

function salesMeta(stats) {
  const liq = stats.count7d ? `${stats.count7d} vente${stats.count7d > 1 ? 's' : ''} / 7 j` : 'aucune vente / 7 j';
  return [liq, stats.lastAt ? `dernière ${ago(stats.lastAt)}` : null];
}

async function openCard(id) {
  try {
    await api.openCard(id);
  } catch (e) {
    state.error = e?.message ?? String(e);
    render();
  }
}

function card(track, body, badges = [], { rank = null } = {}) {
  const rar = RARITY[track?.rarity] ?? { label: track?.rarity ?? '?', color: '#888' };
  return h(
    'article',
    { class: 'card', style: { '--rc': rar.color } },
    h(
      'header',
      { class: 'card-head' },
      rank != null ? h('span', { class: `rank num${rank <= 3 ? ' top' : ''}`, title: 'Ordre conseillé', 'aria-label': `Vente conseillée n° ${rank}` }, rank) : null,
      h('span', { class: 'chip' }, rar.label),
      h('div', { class: 'titles' }, h('strong', { title: track?.title }, track?.title ?? '?'), h('span', { class: 'artist' }, track?.artist ?? '')),
      h('button', { class: 'btn small', title: 'Ouvrir la fiche de la carte sur WAX', onclick: () => openCard(track.id) }, 'Ouvrir'),
    ),
    badges.length ? h('div', { class: 'meta' }, badges) : null,
    body,
  );
}

const badge = (text, kind = '') => h('span', { class: `badge ${kind}` }, text);

// ------------------------------------------------------------------ vues

function flipCard(r) {
  return card(r.track, [
    row('Acheter', notes(r.buy.price), r.buy.serial ? `n°${r.buy.serial}` : null),
    row('Prix d’achat max', notes(r.maxBuy)),
    row('Revendre à', `~${notes(r.resale)}`, `tu touches ${notes(r.net)}`),
    profitLine(r.profit, r.roi),
    meta([
      ...salesMeta(r.stats),
      r.daysToSell != null ? `revente ~${duration(r.daysToSell * DAY)}` : 'revente incertaine',
      `cote ${fmt(r.quote)}`,
      `${r.competitors} en vente`,
    ]),
    r.reasons.length ? h('p', { class: 'reasons' }, r.reasons.join(' · ')) : null,
  ]);
}

function renderBuy(res) {
  const good = res.results.filter((r) => r.ok);
  const rest = res.results.filter((r) => !r.ok);
  return [
    h('p', { class: 'summary num' }, [
      `Budget ${notes(res.budget)}`,
      `${fmt(res.scanned)} titres lus`,
      `${fmt(res.screened)} pistes`,
      `${res.checked} vérifiées`,
    ].map((t) => h('span', null, t))),
    good.length ? good.map(flipCard) : h('p', { class: 'empty' }, 'Aucune bonne affaire avec tes réglages pour l’instant.'),
    rest.length ? h('details', { class: 'rejected' }, h('summary', null, `Écartées après vérification (${rest.length})`), rest.map(flipCard)) : null,
  ];
}

function auctionCard(r) {
  const a = r.auction;
  return card(
    r.track,
    [
      row('Enchère actuelle', notes(a.bid ?? a.start), `${a.bids ?? 0} mise${(a.bids ?? 0) > 1 ? 's' : ''}`),
      row('Prochaine mise', notes(r.price)),
      row('Mise max conseillée', notes(r.maxBid)),
      row('Revendre à', `~${notes(r.resale)}`, `tu touches ${notes(r.net)}`),
      profitLine(r.profit, r.roi),
      meta([...salesMeta(r.stats), `cote ${fmt(r.quote)}`, `achat immédiat ${fmt(a.max)}`]),
      r.reasons.length ? h('p', { class: 'reasons' }, r.reasons.join(' · ')) : null,
    ],
    [badge(`fin dans ${duration(r.endsInMs)}`, r.endsInMs < 15 * 60_000 ? 'warn' : ''), a.serial ? badge(`n°${a.serial}`) : null].filter(Boolean),
  );
}

function renderAuctions(res) {
  const good = res.results.filter((r) => r.ok);
  const rest = res.results.filter((r) => !r.ok);
  return [
    h('p', { class: 'summary num' }, [`Budget ${notes(res.budget)}`, `${res.open} enchères ouvertes`, `${res.screened} pistes`, `${res.checked} vérifiées`].map((t) => h('span', null, t))),
    good.length ? good.map(auctionCard) : h('p', { class: 'empty' }, 'Aucune enchère intéressante dans la fenêtre choisie.'),
    rest.length ? h('details', { class: 'rejected' }, h('summary', null, `Écartées après vérification (${rest.length})`), rest.map(auctionCard)) : null,
  ];
}

function listingCard(r) {
  const l = r.listing;
  let advice;
  if (r.status === 'undercut') {
    advice = r.cantBeat
      ? `Un autre vendeur est à ${notes(r.cheapestOther)}, déjà au prix plancher : impossible de passer devant. Attends ou garde-la.`
      : `Un autre vendeur est à ${notes(r.cheapestOther)}. Retire-la et remets-la à ${notes(r.suggested)} (tu toucheras ${notes(r.suggestedNet)}).`;
    if (!r.cantBeat && r.suggested < r.cheapestOther - 1) advice += ' C’est le prix des dernières ventes : plus bas que lui, elle partira plus vite.';
  } else if (r.status === 'high') {
    advice = `Trop chère : les acheteurs ont payé autour de ${notes(r.stats.recentMedian ?? r.quote)} ces derniers jours, elle risque de ne pas partir. Retire-la et remets-la à ${notes(r.suggested)} (tu toucheras ${notes(r.suggestedNet)}).`;
  } else if (r.status === 'low') {
    advice = `Les dernières ventes sont autour de ${notes(r.stats.recentMedian)}. Tu peux la remettre à ${notes(r.suggested)} (tu toucheras ${notes(r.suggestedNet)}).`;
  } else {
    advice = 'Bien placée : c’est la moins chère, au niveau des ventes récentes.';
  }
  const status = { undercut: badge('Dépassée', 'bad'), high: badge('Trop chère', 'bad'), low: badge('Prix bas', 'warn'), ok: badge('OK', 'good') }[r.status];
  return card(
    r.track,
    [
      row('Mon prix', notes(l.price), `je touche ${notes(r.net)}`),
      meta([...salesMeta(r.stats), `cote ${fmt(r.quote)}`, `${r.competitors} autre${r.competitors > 1 ? 's' : ''} en vente`]),
      h('p', { class: 'advice' }, advice),
    ],
    [status, r.expiringSoon ? badge(`expire dans ${duration(r.hoursLeft * 3_600_000)}`, 'warn') : null].filter(Boolean),
  );
}

const plural = (n, one, many) => (n > 1 ? many : one);

function saleAdvice(r) {
  switch (r.verdict) {
    case 'recycle':
      return `La vente rapporterait ${notes(r.net)}, pas plus que le recyclage (${notes(r.recycle)}) : recycle-la plutôt.`;
    case 'no-seller':
      return `Personne n’en vend : mets-la à ${notes(r.price)} (${r.premium === 2 ? 'le maximum autorisé, 2× la cote' : `${String(r.premium).replace('.', ',')}× la cote`}), tu toucheras ${notes(r.net)}.`;
    case 'illiquid':
      return `Aucune vente sur 7 jours : mets-la à ${notes(r.price)} et sois patient, ou garde-la.`;
    default: {
      let lead;
      if (r.cheapestOther == null) lead = `Personne d’autre n’en vend : mets-la au prix des dernières ventes, ${notes(r.price)}.`;
      else if (r.cantBeat) lead = `Un autre vendeur est déjà au prix plancher (${notes(r.cheapestOther)}) : tu passeras après lui.`;
      else if (r.price === r.cheapestOther - 1) lead = `Passe juste devant le moins cher (${notes(r.cheapestOther)}) à ${notes(r.price)}.`;
      else lead = `Au prix des dernières ventes, ${notes(r.price)}, tu es le moins cher.`;
      const falling = r.verdict === 'sell-fast' ? ` Les prix baissent (${pct(r.stats.momentum)} sur les dernières ventes) : vends tout de suite.` : '';
      const wait = r.fairPrice > r.price && !r.falling ? ' Si tu peux attendre, le prix cote rapporte plus.' : '';
      return lead + falling + wait;
    }
  }
}

/** Gain qui classe la carte : ce que la vente rapporte (de plus que le recyclage pour un doublon) et ses chances. */
function gainLine(r) {
  const text = r.duplicates > 0 ? `+${notes(r.gain)} de plus qu’au recyclage` : `+${notes(r.net)} net`;
  return h('div', { class: 'profit num' }, text, h('span', { class: 'muted' }, ` · ~${Math.round(r.chance * 100)} % de chances sous 3 j`));
}

function saleCard(r, rank = null) {
  const verdicts = {
    recycle: badge('Recycler', 'warn'),
    'no-seller': badge('Personne n’en vend', 'good'),
    illiquid: badge('Peu demandée', 'warn'),
    'sell-fast': badge('Vendre vite', 'bad'),
    sell: badge('Vendre', 'good'),
  };
  const otherFavorites = (r.favoriteSerials ?? []).filter((s) => s !== r.sellSerial);
  const badges = [
    verdicts[r.verdict] ?? verdicts.sell,
    r.sellIsFavorite ? badge('❤ Coup de cœur', 'bad') : null,
    r.protectedArtist ? badge('🛡 Artiste protégé', 'bad') : null,
    r.wanted && r.verdict !== 'no-seller' ? badge('Demandée', 'good') : null,
    r.falling && r.verdict !== 'sell-fast' ? badge('Prix en baisse', 'warn') : null,
    r.duplicates > 0 ? badge(`doublon ×${r.duplicates}`) : r.reason === 'hype' ? badge(`hype ×${r.ratio.toFixed(1).replace('.', ',')}`) : null,
    badge(`vends le n°${r.sellSerial}`),
    !r.sellIsFavorite && otherFavorites.length ? badge(`❤ n°${otherFavorites.join(', ')} en coup de cœur`) : null,
    r.upgradedFrom ? badge(`montée (tirée en ${RARITY[r.upgradedFrom]?.label ?? r.upgradedFrom})`, 'good') : null,
    r.listedByMe ? badge(`déjà ${r.listedByMe} en vente`, 'warn') : null,
  ].filter(Boolean);
  return card(
    r.track,
    [
      row('Prix conseillé', notes(r.price), `tu touches ${notes(r.net)}`),
      r.fairPrice !== r.price ? row('Prix cote', notes(r.fairPrice), `tu touches ${notes(r.fairNet)}`) : null,
      r.verdict === 'recycle' ? null : gainLine(r),
      meta([
        r.wishes ? `${fmt(r.wishes)} joueur${plural(r.wishes, '', 's')} la souhaite${plural(r.wishes, '', 'nt')}` : null,
        r.requests ? `${r.requests} annonce${plural(r.requests, '', 's')} « Cherche »` : null,
        ...salesMeta(r.stats),
        r.cheapestOther != null ? `moins cher en vente ${fmt(r.cheapestOther)}` : 'personne d’autre en vente',
        r.duplicates > 0 ? `recyclage ${fmt(r.recycle)}` : null,
      ]),
      (r.posts ?? []).slice(0, 3).map((p) =>
        h('p', { class: 'quote-post' }, h('b', null, p.who || 'Un joueur'), ' cherche cette carte', p.at ? ` (${ago(p.at)})` : '', p.note ? ` : « ${p.note} »` : ''),
      ),
      h('p', { class: 'advice' }, saleAdvice(r), r.requests ? ` Tu peux aussi ${r.requests > 1 ? 'leur' : 'lui'} proposer un échange depuis WAX FM.` : ''),
      r.sellIsFavorite
        ? h('p', { class: 'reasons' }, `Le n°${r.sellSerial} est en coup de cœur : retire le cœur sur la carte avant de la mettre en vente.`)
        : null,
      r.protectedArtist ? h('p', { class: 'reasons' }, `Tu as protégé ${r.track.artist || 'cet artiste'} : vérifie que tu veux vraiment vendre.`) : null,
      r.lastCopy ? h('p', { class: 'reasons' }, `Dernier exemplaire : ta valeur de collection baissera d’environ ${notes(r.value ?? r.quote)}.`) : null,
      r.listedByMe ? h('p', { class: 'reasons' }, `Tu as déjà ${r.listedByMe} annonce${plural(r.listedByMe, '', 's')} sur ce titre (voir Mes annonces).`) : null,
    ],
    badges,
    { rank },
  );
}

/** Coups de cœur et artistes protégés : proposés ou non à la vente (réglage enregistré). */
const LIKED_OPTIONS = [
  {
    key: 'sellFavorites',
    short: 'mes coups de cœur ❤',
    label: 'Proposer mes titres coup de cœur ❤',
    hint: 'Décoché : une carte dont le numéro à vendre a un cœur n’est jamais proposée. Un doublon sans cœur du même titre peut l’être.',
  },
  {
    key: 'sellProtectedArtists',
    short: 'mes artistes protégés 🛡',
    label: 'Proposer les titres de mes artistes protégés 🛡',
    hint: 'Décoché : aucun titre de ces artistes n’est proposé à la vente.',
  },
];

/** Cases à cocher « Me proposer aussi : … », enregistrées dans les réglages. */
function likedOptions(options, ariaLabel, title = 'Me proposer aussi :') {
  return h(
    'div',
    { class: 'options', role: 'group', 'aria-label': ariaLabel },
    h('span', { class: 'muted' }, title),
    options.map((o) => {
      const id = `opt-${o.key}`;
      return h(
        'label',
        { class: 'check', for: id, title: o.hint },
        h('input', {
          type: 'checkbox',
          id,
          checked: state.settings[o.key],
          onchange: async (e) => {
            state.settings = normalizeSettings({ ...state.settings, [o.key]: e.target.checked });
            await store.set('settings', state.settings);
            render();
            document.getElementById(id)?.focus();
          },
        }),
        o.short,
      );
    }),
  );
}

const sellOptions = () => likedOptions(LIKED_OPTIONS, 'Cartes à me proposer à la vente');

/** Cartes que mes réglages ne veulent pas voir proposées (y compris celles écartées avant l'analyse). */
function likedNote(res) {
  const s = state.settings;
  const liked = res.liked ?? { favorites: 0, protectedArtists: 0 };
  const parts = [];
  if (!s.sellFavorites && liked.favorites) parts.push(`${liked.favorites} carte${plural(liked.favorites, '', 's')} en coup de cœur ❤`);
  if (!s.sellProtectedArtists && liked.protectedArtists) {
    parts.push(`${liked.protectedArtists} carte${plural(liked.protectedArtists, '', 's')} de tes artistes protégés 🛡`);
  }
  const rerun =
    (s.sellFavorites && res.options?.sellFavorites === false && liked.favorites > 0) ||
    (s.sellProtectedArtists && res.options?.sellProtectedArtists === false && liked.protectedArtists > 0);
  if (!parts.length && !rerun) return null;
  return h(
    'p',
    { class: 'lead' },
    parts.length ? `Pas proposées, comme tu l’as choisi : ${parts.join(' et ')}.` : '',
    rerun ? `${parts.length ? ' ' : ''}Relance l’analyse pour voir les cartes que tu viens d’autoriser.` : '',
  );
}

/** Bouton qui coche les meilleures ventes dans la fenêtre « Vendre / Enchères » du site et remplit leurs prix. */
function prefillPanel(list, free) {
  const preview = prefillPlan(list, free);
  const favorites = list.filter((r) => r.sellIsFavorite && r.verdict !== 'recycle').length;
  const p = state.prefill;
  const run = async () => {
    state.prefill = { busy: true, message: 'Relecture des prix du Marché…', error: null };
    render();
    try {
      const { items, skipped } = await buildPrefill(api, list, free, {
        progress: (text) => {
          state.prefill = { ...state.prefill, message: text };
          render();
        },
      });
      if (!items.length) throw new Error('Aucune vente ne rapporte plus que le recyclage au prix du moment.');
      const res = await api.prefillSell(items, PREFILL_HOURS);
      const miss = res.missing?.length ?? 0;
      const lasts = items.filter((i) => i.last).length;
      state.prefill = {
        busy: false,
        error: null,
        message:
          `${res.filled} carte${plural(res.filled, '', 's')} prête${plural(res.filled, '', 's')} sur WAX, au prix qui a le plus de chances de partir. ` +
          (miss ? `${miss} introuvable${plural(miss, '', 's')} dans la fenêtre du site. ` : '') +
          (res.noRoom?.length ? `${res.noRoom.length} de plus que tes places d’annonce libres sur WAX. ` : '') +
          (skipped.length
            ? `${skipped.length} carte${plural(skipped.length, '', 's')} écartée${plural(skipped.length, '', 's')} : à ce prix, ${plural(skipped.length, 'elle rapporterait', 'elles rapporteraient')} moins que le recyclage. `
            : '') +
          (lasts
            ? `${lasts} ${plural(lasts, 'est ton dernier exemplaire', 'sont tes derniers exemplaires')} : sur WAX, coche « Je ${plural(lasts, 'la', 'les')} vends quand même ». `
            : '') +
          'Vérifie les prix, puis clique toi-même sur « Tout mettre en vente ».',
      };
    } catch (e) {
      state.prefill = { busy: false, message: null, error: e?.message ?? String(e) };
    }
    render();
  };
  return h(
    'div',
    { class: 'prefill' },
    h(
      'button',
      {
        class: 'btn primary',
        disabled: p.busy || !preview.length || Boolean(state.running),
        title: 'Coche ces cartes dans « Vendre / Enchères » sur WAX et remplit leurs prix. La mise en vente reste à toi.',
        onclick: run,
      },
      p.busy ? 'Préremplissage…' : `Préremplir les ${preview.length} meilleure${plural(preview.length, '', 's')} sur WAX`,
    ),
    h(
      'p',
      { class: 'note' },
      `Ouvre la vente groupée du Marché, coche ces cartes et remplit leurs prix (vente ${PREFILL_HOURS} h), jusqu’à remplir tes ${free} place${plural(free, '', 's')} libre${plural(free, '', 's')}. ` +
        'Chaque prix est relu au moment de préremplir : 1 ♫ sous l’annonce la moins chère des autres joueurs, sans dépasser le prix des dernières ventes (si les autres sont trop chers, tu passes nettement devant). ' +
        'Rien n’est mis en vente : tu vérifies et tu cliques sur « Tout mettre en vente ».',
      preview.length < free
        ? ` Parmi les cartes vérifiées, seulement ${preview.length} vente${plural(preview.length, '', 's')} rapporte${plural(preview.length, '', 'nt')} plus que le recyclage.`
        : '',
      favorites
        ? ` ${favorites} carte${plural(favorites, '', 's')} en coup de cœur ${plural(favorites, 'reste', 'restent')} à vendre depuis ${plural(favorites, 'sa', 'leur')} fiche.`
        : '',
    ),
    p.message ? h('p', { class: 'lead' }, p.message) : null,
    p.error ? h('p', { class: 'error' }, p.error) : null,
  );
}

function toSellSection(res) {
  if (!res.toSell) {
    return h('p', { class: 'empty' }, 'Relance l’analyse : les ventes sont maintenant classées de la plus intéressante à la moins intéressante.');
  }
  const s = state.settings;
  const hidden = (r) => (!s.sellFavorites && r.sellIsFavorite) || (!s.sellProtectedArtists && r.protectedArtist);
  const visible = res.toSell.filter((r) => !hidden(r));
  const sell = visible.filter((r) => r.verdict !== 'recycle');
  const recycle = visible.filter((r) => r.verdict === 'recycle');
  const free = Math.max(0, res.maxOpen - res.openCount);
  return [
    h('h2', { class: 'section' }, `À vendre en priorité (${sell.length})`),
    sell.length
      ? h(
          'p',
          { class: 'lead' },
          free > 0
            ? `Il te reste ${free} place${plural(free, '', 's')} d’annonce sur ${res.maxOpen} : commence par le haut de la liste.`
            : `Tes ${res.maxOpen} places d’annonce sont prises : attends une vente, ou retire une annonce qui rapporte moins que le haut de cette liste.`,
          res.candidates > res.checked ? ` Les ${res.checked} cartes les plus prometteuses sur ${res.candidates} ont été vérifiées.` : '',
        )
      : null,
    likedNote(res),
    free > 0 && prefillPlan(visible, free).length ? prefillPanel(visible, free) : null,
    sell.length
      ? sell.map((r, i) => saleCard(r, i + 1))
      : h('p', { class: 'empty' }, 'Ni doublon, ni carte en pleine hype, ni carte demandée à vendre dans ta collection.'),
    recycle.length ? h('details', { class: 'rejected' }, h('summary', null, `Mieux vaut recycler (${recycle.length})`), recycle.map((r) => saleCard(r))) : null,
  ];
}

function othersWanted(res) {
  const others = res.demandOthers ?? [];
  if (!others.length) return null;
  return h(
    'details',
    { class: 'rejected' },
    h('summary', null, `Les plus souhaitées du Marché, que tu n’as pas (${others.length})`),
    h(
      'div',
      { class: 'sheet' },
      others.map((o) =>
        h(
          'div',
          { class: 'row' },
          h('span', { class: 'k' }, `${o.track.title} – ${o.track.artist}`),
          h('span', { class: 'v num' }, `${fmt(o.wishes)} souhaits · ${o.marketBest != null ? `dès ${notes(o.marketBest)}` : 'aucune en vente'}`),
        ),
      ),
    ),
  );
}

async function copyText(text, textarea) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      textarea.select();
      return document.execCommand('copy');
    } catch {
      return false;
    }
  }
}

/** Annonce de mes ventes à copier dans le chat du label (jamais envoyée par l'extension). */
function announcePanel(res) {
  const listings = res.listings.map((r) => ({
    title: r.track?.title,
    artist: r.track?.artist,
    price: r.listing?.price,
    rarity: r.track?.rarity,
    serial: r.serial ?? null,
  }));
  if (!listings.length) return null;
  const max = Math.min(MAX_PER_MESSAGE, listings.length);
  const perMessage = () => Math.min(state.announce.perMessage, max);

  const summary = h('p', { class: 'summary num' });
  const list = h('div', { class: 'announce-list' });

  const messageView = (m, i, n) => {
    const output = h('textarea', { class: 'announce-text', readonly: true, rows: 3, 'aria-label': `Message ${i + 1} sur ${n} à copier` });
    output.value = m.text;
    const copied = h('span', { class: 'progress' });
    return h(
      'div',
      { class: 'announce-message' },
      output,
      h(
        'div',
        { class: 'actions' },
        h(
          'button',
          {
            class: 'btn primary small',
            type: 'button',
            onclick: async () => {
              copied.textContent = (await copyText(output.value, output)) ? 'Copié !' : 'Copie impossible : sélectionne le texte.';
            },
          },
          n > 1 ? `Copier ${i + 1}/${n}` : 'Copier',
        ),
        h('span', { class: 'progress num' }, `${m.titles} titre${m.titles > 1 ? 's' : ''} · ${m.length}/${CHAT_MAX_LENGTH} signes`),
        copied,
      ),
      m.tooLong ? h('p', { class: 'reasons' }, 'Un seul titre dépasse déjà 240 signes : raccourcis le format dans Réglages.') : null,
    );
  };

  const update = () => {
    const { messages, total } = splitAnnouncements(listings, { ...state.announce, perMessage: perMessage() });
    summary.textContent = `${total} titre${total > 1 ? 's' : ''} en vente → ${messages.length} message${messages.length > 1 ? 's' : ''} à envoyer l’un après l’autre`;
    list.replaceChildren(...messages.map((m, i) => messageView(m, i, messages.length)));
  };
  const save = () => {
    store.set('announce', state.announce);
    update();
  };

  const select = h(
    'select',
    {
      'aria-label': 'Nombre de titres par message',
      onchange: (e) => {
        state.announce.perMessage = Number(e.target.value);
        save();
      },
    },
    Array.from({ length: max }, (_, i) => i + 1).map((n) =>
      h('option', { value: n, selected: n === perMessage() }, `${n} titre${n > 1 ? 's' : ''} par message`),
    ),
  );
  const upper = h('input', {
    type: 'checkbox',
    id: 'announce-upper',
    checked: state.announce.uppercase,
    onchange: (e) => {
      state.announce.uppercase = e.target.checked;
      save();
    },
  });
  update();

  return h(
    'section',
    { class: 'announce' },
    h('h2', { class: 'section' }, 'Annonce pour le chat du label'),
    h('div', { class: 'announce-controls' }, select, h('label', { class: 'check', for: 'announce-upper' }, upper, 'Titre et artiste en majuscules')),
    summary,
    list,
    h(
      'p',
      { class: 'note' },
      'L’extension n’envoie rien : colle chaque message dans Social → Discussion du label et envoie-le toi-même (le chat accepte un message toutes les 4 secondes). Le format se règle dans Réglages.',
    ),
  );
}

function renderSell(res) {
  return [
    h('p', { class: 'summary num' }, [
      `Annonces ${res.openCount}/${res.maxOpen}`,
      res.collectionValue != null ? `Collection ${fmt(res.collectionValue)}` : null,
      res.rank != null ? `Rang ${fmt(res.rank)} / ${fmt(res.players)}` : null,
      res.wantPosts != null ? `${res.wantPosts} annonce${plural(res.wantPosts, '', 's')} « Cherche » sur WAX FM` : null,
    ].filter(Boolean).map((t) => h('span', null, t))),
    toSellSection(res),
    h(
      'h2',
      { class: 'section' },
      `Mes annonces (${res.listings.length})`,
      (() => {
        const fix = res.listings.filter((l) => l.status !== 'ok').length;
        return fix ? ` · ${fix} à corriger` : '';
      })(),
    ),
    res.listings.length ? res.listings.map(listingCard) : h('p', { class: 'empty' }, 'Aucune annonce en cours.'),
    announcePanel(res),
    othersWanted(res),
  ];
}

/** Donnée qui décide d'une question : « 8,2 M fans », « 1994 », « 3:25 », « 861 ♫ », « Diamant ». */
function factText(fact) {
  if (!fact) return null;
  switch (fact.kind) {
    case 'fans':
      return `${compact(fact.value)} fans`;
    case 'notes':
      return notes(fact.value);
    case 'year':
      return String(fact.value);
    case 'duration':
      return mmss(fact.value);
    case 'rarity':
      return RARITY[fact.value]?.label ?? fact.value;
    default:
      return null;
  }
}

function deckCard(c) {
  const f = c.facts ?? {};
  return card(
    c.track,
    [
      meta(strengths(c).map((s) => `${s.label} ${s.note}`)),
      meta([
        Number.isFinite(f.fans) ? `${compact(f.fans)} fans` : null,
        Number.isFinite(f.year) && f.year > 0 ? String(f.year) : null,
        Number.isFinite(f.duration) ? mmss(f.duration) : null,
        Number.isFinite(f.quote) ? notes(f.quote) : null,
      ]),
      c.themes.length ? meta([`Thèmes : ${c.themes.map((t) => FACEOFF.themes[t] ?? t).join(', ')}`]) : null,
    ],
    [badge(`${c.points} pt${c.points > 1 ? 's' : ''}`)],
  );
}

function sheetView(sheet) {
  return h(
    'div',
    { class: 'sheet' },
    sheet.map((s) => {
      const [first, second] = s.picks;
      const fact = factText(first.fact);
      return h(
        'div',
        { class: 'sheet-item' },
        h('div', { class: 'sheet-q' }, h('b', null, s.label), s.question ? h('span', { class: 'muted' }, ` · ${s.question}`) : null),
        h(
          'div',
          { class: 'sheet-a' },
          '▸ ',
          h('strong', null, first.title),
          h('span', { class: 'num' }, ` ${first.note}`),
          fact ? h('span', { class: 'muted num' }, ` · ${fact}`) : null,
          second ? h('span', { class: 'muted' }, ` · puis ${second.title}`) : null,
        ),
      );
    }),
  );
}

const sameDeck = (a, b) => a.map((c) => c.id).sort().join() === b.map((c) => c.id).sort().join();

function renderDeck(res) {
  const max = FACEOFF.maxPoints;
  if (!res.best) {
    return h('p', { class: 'empty' }, 'Impossible de composer un deck valide avec ta collection (5 cartes, 20 points, 2 par artiste).');
  }
  const cur = res.current;
  const same = cur && sameDeck(cur.cards, res.best.cards);
  const diff = cur ? res.best.strength - cur.strength : null;
  return [
    h('p', { class: 'summary num' }, [
      res.gemsToday != null ? `Gemmes du jour ${fmt(res.gemsToday)}/${fmt(res.gemsMax)}` : null,
      `${fmt(res.collection)} cartes évaluées`,
    ].filter(Boolean).map((t) => h('span', null, t))),
    h('h2', { class: 'section' }, `Deck conseillé · ${res.best.points}/${max} pts`),
    h(
      'div',
      { class: 'profit num' },
      `Force estimée ${fmt(res.best.strength)}`,
      cur && !same ? h('span', { class: 'muted' }, ` · ton deck ${fmt(cur.strength)} (${diff >= 0 ? '+' : ''}${fmt(diff)})`) : null,
    ),
    h(
      'p',
      { class: 'advice' },
      same ? 'C’est déjà ton deck actuel : rien à changer.' : 'Pour l’appliquer : Face to Face → Modifier le deck, puis Valider le deck.',
    ),
    res.best.cards.map(deckCard),
    h('h2', { class: 'section' }, 'Quelle carte poser selon le critère'),
    sheetView(res.best.sheet),
    h('p', { class: 'note' }, 'En partie, une carte du thème tiré prend +15 : à note proche, pose plutôt celle-là.'),
    cur && !same
      ? h(
          'details',
          { class: 'rejected' },
          h('summary', null, `Ton deck actuel · ${cur.points}/${max} pts · antisèche`),
          sheetView(cur.sheet),
          cur.cards.map(deckCard),
        )
      : null,
    res.missingFromDeck > 0
      ? h('p', { class: 'reasons' }, `${res.missingFromDeck} carte${res.missingFromDeck > 1 ? 's' : ''} de ton deck actuel ne ${res.missingFromDeck > 1 ? 'sont' : 'est'} plus dans ta collection.`)
      : null,
    h(
      'p',
      { class: 'note' },
      'Force = note moyenne attendue par manche, bonus de thème moyen compris. Chaque note (0 à 100) compare tes cartes entre elles sur la donnée de la question : ' +
        'popularité Deezer du son, fans de l’artiste, cote, année, durée, rareté. ',
      res.fansSource === 'approx'
        ? 'Fans approchés par le titre le plus populaire de l’artiste (les vrais chiffres n’ont pas pu être lus). '
        : `Fans réels des artistes, lus ${ago(res.fansAt)} (relus une fois par jour). `,
      'Le jeu calcule les vraies notes de son côté : sers-t’en comme d’un guide.',
    ),
  ];
}

/** Lecture du site public du SNEP (permission d'hôte snepmusique.com, lecture seule). */
async function fetchSnepText(url) {
  if (!String(url).startsWith('https://snepmusique.com/')) throw new Error(`Adresse non autorisée : ${url}`);
  const res = await fetch(url, { credentials: 'omit' });
  if (!res.ok) throw new Error(`Site du SNEP : erreur ${res.status}`);
  return res.text();
}

const frDay = (iso) => (iso ? iso.split('-').reverse().slice(0, 2).join('/') : '');
const frDateTime = (ts) =>
  new Date(ts).toLocaleString('fr-FR', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

function upgradeCard(r) {
  const label = (k) => RARITY[k]?.label ?? k;
  return card(
    r.track,
    [
      row('Acheter', r.buy != null ? `dès ${notes(r.buy)}` : 'aucune en vente', r.listings ? `${r.listings} en vente` : null),
      row('Après la montée', r.expected != null ? `≥ ~${notes(r.expected)}` : '—', r.net != null ? `tu touches ${notes(r.net)}` : null),
      r.profit != null ? profitLine(r.profit, r.buy ? r.profit / r.buy : 0) : null,
      meta([
        `certifié ${r.cert.level} (constat du ${frDay(r.cert.certifiedOn)})`,
        r.quote != null ? `cote actuelle ${fmt(r.quote)}` : null,
        `${r.sales7d} vente${r.sales7d > 1 ? 's' : ''} / 7 j`,
      ]),
      r.buy == null ? h('p', { class: 'reasons' }, 'Personne n’en vend pour l’instant : surveille le Marché, ou garde-la si tu l’as déjà.') : null,
      r.buy != null && !r.affordable ? h('p', { class: 'reasons' }, `Au-dessus de ton budget (${notes(r.buy)}).`) : null,
    ],
    [badge(`${label(r.from)} → ${label(r.to)}`, 'good'), r.multiple ? badge(`×${r.multiple.toLocaleString('fr-FR', { maximumFractionDigits: 1 })}`) : null].filter(Boolean),
  );
}

function compactList(items) {
  return h(
    'div',
    { class: 'sheet' },
    items.map(([k, v]) => h('div', { class: 'row' }, h('span', { class: 'k' }, k), h('span', { class: 'v' }, v))),
  );
}

function renderSnep(res) {
  return [
    h('p', { class: 'summary num' }, [
      res.publishedAt ? `SNEP publié ${frDateTime(res.publishedAt)}` : null,
      res.latestCertifiedOn ? `lot du ${frDay(res.latestCertifiedOn)}` : null,
      `${res.batchSize} singles certifiés`,
      `${res.already.length} déjà monté${res.already.length > 1 ? 's' : ''}`,
    ].filter(Boolean).map((t) => h('span', null, t))),
    h('h2', { class: 'section' }, `Pas encore montées dans WAX (${res.pending.length})`),
    res.pending.length
      ? res.pending.map(upgradeCard)
      : h(
          'p',
          { class: 'empty' },
          'Toutes les cartes du dernier lot SNEP sont déjà montées dans WAX. Le prochain lot sort en général le lundi après-midi : relance l’analyse à ce moment-là.',
        ),
    res.already.length
      ? h(
          'details',
          { class: 'rejected' },
          h('summary', null, `Déjà montées dans WAX (${res.already.length})`),
          compactList(res.already.map((a) => [`${a.track.title} – ${a.track.artist}`, RARITY[a.track.rarity]?.label ?? a.track.rarity])),
        )
      : null,
    res.unmatched.length
      ? h(
          'details',
          { class: 'rejected' },
          h('summary', null, `Introuvables dans WAX (${res.unmatched.length})`),
          compactList(res.unmatched.map((c) => [`${c.title} – ${c.artist}`, c.level])),
        )
      : null,
    h(
      'p',
      { class: 'note' },
      'Le SNEP publie ses certifications le lundi après-midi ; WAX les a appliquées de 12 h à 3 jours après (novembre 2026). ' +
        'À la montée, la cote repart du niveau de la nouvelle rareté (×1,6 à ×6 sur les exemples observés). ' +
        '« Après la montée » est une estimation prudente, d’après la formule de cote de départ du jeu.',
    ),
  ];
}

// ------------------------------------------------------------------ Échanges

const TRADE_OPTIONS = [
  {
    key: 'tradeLastCopies',
    short: 'mes cartes en un seul exemplaire',
    hint: 'Coché : tes cartes sans doublon peuvent être proposées (tu ne les auras plus). Décoché : seulement tes doublons, tu gardes toujours un exemplaire.',
  },
  {
    key: 'tradeLikedArtists',
    short: 'mes artistes likés ♥ et protégés 🛡',
    hint: 'Décoché : aucun titre de tes artistes likés ou protégés n’est proposé dans un échange.',
  },
  {
    key: 'tradeLikedSongs',
    short: 'mes sons en coup de cœur ❤',
    hint: 'Décoché : aucun titre où tu as un coup de cœur n’est proposé. Coché : un doublon sans cœur peut l’être, jamais le numéro en cœur.',
  },
];

const TRADE_SOURCES = [
  { key: 'tradeFromChat', short: 'le chat du label', hint: 'Les joueurs qui ont écrit récemment dans le chat de ton label.' },
  { key: 'tradeFromWall', short: 'le mur WAX FM', hint: 'Les joueurs qui ont publié une annonce « Cherche » ou « Échange » sur le mur WAX FM.' },
  {
    key: 'tradeFromOwners',
    short: 'les possesseurs de mes souhaits',
    hint: 'Les joueurs qui ont une carte de ta liste de souhaits (1 requête par carte souhaitée, 50 au plus).',
  },
];
const SOURCE_LABELS = { chat: 'chat du label', wall: 'WAX FM', owners: 'a tes souhaits' };
const SOURCE_TITLES = { chat: 'Chat du label', wall: 'Mur WAX FM', owners: 'Possesseurs de tes souhaits' };

/** Échanges groupés par source, dans l'ordre chat → mur WAX FM → possesseurs, numérotés à la suite. */
function tradeGroups(trades) {
  const out = [];
  let rank = 0;
  for (const src of ['chat', 'wall', 'owners']) {
    const group = trades.filter((t) => (t.source ?? t.sources?.[0]) === src);
    if (!group.length) continue;
    out.push(h('h3', { class: 'trade-group' }, `${SOURCE_TITLES[src]} (${group.length})`));
    for (const t of group) out.push(tradeCard(t, (rank += 1)));
  }
  const rest = trades.filter((t) => !['chat', 'wall', 'owners'].includes(t.source ?? t.sources?.[0]));
  for (const t of rest) out.push(tradeCard(t, (rank += 1)));
  return out;
}

const tradeOptions = () => [
  likedOptions(TRADE_SOURCES, 'Où chercher des joueurs', 'Chercher dans :'),
  likedOptions(TRADE_OPTIONS, 'Cartes à me proposer dans les échanges'),
  wishPanel(),
];

// ------------------------------------------------------------------ Liste de souhaits

let wishStop = false;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Ajoute à ma liste de souhaits les cartes de mes artistes likés que je n'ai pas (au plus `wishAddMax` par passage),
 * avec le bouton « Me prévenir si en vente » de leur fiche, sur le site. S'arrête à la vérification « Es-tu humain ? ».
 */
async function syncLikedWishes(report) {
  wishStop = false;
  const found = await findLikedWishes(api, {
    progress: report,
    sheetCache: { get: () => store.get('artistSheets'), set: (v) => store.set('artistSheets', v) },
  });
  const todo = found.missing.slice(0, state.settings.wishAddMax);
  const out = { liked: found.liked, missing: found.missing.length, added: 0, done: 0, humanCheck: false, errors: [] };
  if (!todo.length) return out;
  await api.showWaxTab();
  try {
    for (const [i, t] of todo.entries()) {
      if (wishStop) break;
      report(`Liste de souhaits : ${t.title} (${i + 1}/${todo.length})…`);
      const r = await api.wishCard(t.id);
      if (r.humanCheck) {
        out.humanCheck = true;
        break;
      }
      out.done += 1;
      if (r.added) out.added += 1;
      if (!r.ok) out.errors.push(`${t.title} : ${r.error}`);
      if (i < todo.length - 1) await sleep(2000 + Math.random() * 2000); // rythme d'un humain, pas d'un robot
    }
  } finally {
    if (!out.humanCheck) await api.showWaxTab({ close: true });
    api.forget('/api/wishes');
  }
  return out;
}

function wishSummary(r) {
  if (!r.liked) return 'Tu n’as pas encore d’artiste liké.';
  const left = r.missing - r.done;
  return [
    r.missing ? `${r.added} carte${plural(r.added, '', 's')} ajoutée${plural(r.added, '', 's')} à ta liste de souhaits.` : 'Toutes les cartes de tes artistes likés sont déjà dans ton classeur ou ta liste de souhaits.',
    left > 0 ? `Encore ${left} à ajouter : relance pour continuer.` : '',
    r.humanCheck ? 'Le site demande « Es-tu humain ? » : réponds-y dans l’onglet WAX, puis relance.' : '',
    r.errors.length ? `${r.errors.length} refusée${plural(r.errors.length, '', 's')} : ${r.errors.slice(0, 2).join(' · ')}` : '',
  ]
    .filter(Boolean)
    .join(' ');
}

function wishPanel() {
  const w = state.wishSync;
  const run = async () => {
    state.wishSync = { busy: true, message: 'Recherche des cartes de tes artistes likés…', error: null };
    render();
    try {
      api.reset();
      const r = await syncLikedWishes((text) => {
        state.wishSync = { ...state.wishSync, message: text };
        render();
      });
      state.wishSync = { busy: false, message: wishSummary(r), error: null };
    } catch (e) {
      state.wishSync = { busy: false, message: null, error: e?.message ?? String(e) };
    }
    render();
  };
  return h(
    'div',
    { class: 'wish-sync' },
    h('span', { class: 'muted' }, 'Liste de souhaits :'),
    h(
      'div',
      { class: 'wish-actions' },
      w.busy
        ? h('button', { class: 'btn small', onclick: () => (wishStop = true) }, 'Arrêter')
        : h(
            'button',
            {
              class: 'btn small',
              disabled: Boolean(state.running),
              title: `Ajoute les cartes de tes artistes likés que tu n’as pas (${state.settings.wishAddMax} au plus par passage), avec le bouton « Me prévenir si en vente » de leur fiche sur WAX.`,
              onclick: run,
            },
            'Ajouter les cartes de mes artistes likés',
          ),
    ),
    likedOptions(
      [
        {
          key: 'autoWishLiked',
          short: 'avant chaque analyse des échanges',
          hint: 'Ajoute d’abord à ta liste de souhaits les cartes de tes artistes likés que tu n’as pas, puis cherche les échanges.',
        },
      ],
      'Ajout automatique à ma liste de souhaits',
      'Le faire automatiquement :',
    ),
    w.message ? h('p', { class: 'note' }, w.message) : null,
    w.error ? h('p', { class: 'error' }, w.error) : null,
  );
}

function tradeLine(c, liked = false) {
  return h(
    'li',
    null,
    h('span', { class: 'chip', style: { '--rc': RARITY[c.track.rarity]?.color ?? '#888' } }, RARITY[c.track.rarity]?.label ?? '?'),
    h('span', { class: 'trade-title' }, c.track.title, h('span', { class: 'artist' }, ` · ${c.track.artist ?? ''}`)),
    liked && c.likedArtist ? h('span', { title: 'Artiste liké ou protégé' }, ' ♥') : null,
    liked && c.likedSong ? h('span', { title: 'Titre avec un coup de cœur (le numéro en cœur reste chez toi)' }, ' ❤') : null,
    liked && c.last ? h('span', { class: 'badge warn', title: 'Ton seul exemplaire : tu ne l’auras plus' }, 'dernier') : null,
    h('span', { class: 'num muted' }, notes(c.value)),
  );
}

async function openTrade(t) {
  state.tradeOpen = { who: t.who, error: null };
  render();
  try {
    await api.openTrade(t.link);
  } catch (e) {
    state.tradeOpen = { who: t.who, error: e?.message ?? String(e) };
    render();
  }
}

function tradeCard(t, rank) {
  const d = t.deal;
  const balance = d.fair
    ? badge('Équilibré', 'good')
    : badge(d.gap > 0 ? `Tu reçois ${notes(d.gap)} de plus` : `Tu donnes ${notes(-d.gap)} de plus`, 'warn'); // reste sous la limite du site (1,5)
  const opened = state.tradeOpen?.who === t.who;
  return h(
    'article',
    { class: 'card trade' },
    h(
      'header',
      { class: 'card-head' },
      h('span', { class: `rank num${rank <= 3 ? ' top' : ''}` }, rank),
      h('div', { class: 'titles' }, h('strong', null, t.who), h('span', { class: 'artist' }, t.lastAt ? `actif ${ago(t.lastAt)}` : '')),
      h(
        'button',
        { class: 'btn primary small', title: 'Ouvre « Nouvel échange » déjà rempli sur WAX. Tu l’envoies toi-même.', onclick: () => openTrade(t) },
        'Préparer l’échange',
      ),
    ),
    h('div', { class: 'meta' }, [
      balance,
      ...(t.sources ?? []).map((src) => badge(SOURCE_LABELS[src] ?? src)),
      badge(`il cherche ${t.theyWant} de tes cartes`),
      badge(`il a ${t.theyHave} de tes souhaits`),
    ]),
    h('div', { class: 'trade-side' }, h('span', { class: 'k' }, `Tu donnes · ${notes(d.giveValue)}`), h('ul', null, d.give.map((c) => tradeLine(c, true)))),
    h('div', { class: 'trade-side' }, h('span', { class: 'k' }, `Tu reçois · ${notes(d.wantValue)}`), h('ul', null, d.want.map((c) => tradeLine(c)))),
    t.lastText ? h('p', { class: 'note' }, `Dernier message : « ${t.lastText.slice(0, 140)} »`) : null,
    opened && state.tradeOpen.error ? h('p', { class: 'error' }, state.tradeOpen.error) : null,
    opened && !state.tradeOpen.error
      ? h('p', { class: 'lead' }, 'Échange prêt sur WAX : vérifie-le, ajoute des Mélodies si besoin, puis clique sur « Envoyer la proposition ».')
      : null,
  );
}

/** Ce qui n'a pas été lu cette fois, et pourquoi. */
function tradeReadNotes(res) {
  const notesList = [];
  if (res.commonCards) {
    notesList.push(
      `${res.commonCards} carte${plural(res.commonCards, '', 's')} de ta liste ${plural(res.commonCards, 'a', 'ont')} plus de ${fmt(res.ownersMaxPerCard)} possesseurs : ignorée${plural(res.commonCards, '', 's')} pour chercher des possesseurs.`,
    );
  }
  if (res.fewWishes) {
    notesList.push(
      `${fmt(res.fewWishes)} possesseur${plural(res.fewWishes, '', 's')} ${plural(res.fewWishes, 'a', 'ont')} moins de ${res.ownersMinWishes} cartes de ta liste : pas lu${plural(res.fewWishes, '', 's')}.`,
    );
  }
  if (res.recentlyRead) {
    notesList.push(
      `${fmt(res.recentlyRead)} joueur${plural(res.recentlyRead, '', 's')} lu${plural(res.recentlyRead, '', 's')} il y a moins de ${res.recheckHours} h sans échange possible : ${plural(res.recentlyRead, 'il sera relu', 'ils seront relus')} après ce délai.`,
    );
  }
  if (res.remaining) {
    notesList.push(`Encore ${fmt(res.remaining)} joueur${plural(res.remaining, '', 's')} à lire : relance l’analyse pour lire les suivants.`);
  }
  if (!notesList.length) return null;
  return h(
    'div',
    { class: 'note' },
    notesList.map((t) => h('p', { class: 'note' }, t)),
    res.recentlyRead
      ? h(
          'button',
          {
            class: 'btn small',
            disabled: Boolean(state.running),
            title: 'Oublie les joueurs déjà lus : la prochaine analyse repart des plus prometteurs.',
            onclick: async () => {
              await store.set('tradeMemory', null);
              start('trades');
            },
          },
          'Tout relire maintenant',
        )
      : null,
  );
}

function renderTrades(res) {
  const s = state.settings;
  const rerun =
    res.options && [...TRADE_SOURCES, ...TRADE_OPTIONS].some((o) => res.options[o.key] !== undefined && res.options[o.key] !== s[o.key]);
  const by = res.bySource ?? {};
  const found = [
    by.chat ? `${by.chat} du chat` : null,
    by.wall ? `${by.wall} du mur WAX FM` : null,
    by.owners ? `${by.owners} qui ${plural(by.owners, 'a', 'ont')} tes souhaits` : null,
  ].filter(Boolean);
  return [
    h('p', { class: 'summary num' }, [
      `${res.partners} profil${plural(res.partners, '', 's')} lu${plural(res.partners, '', 's')}${res.found > res.partners ? ` sur ${res.found} joueurs trouvés` : ''}`,
      `${res.giveable} carte${plural(res.giveable, '', 's')} échangeable${plural(res.giveable, '', 's')}`,
      `${res.wishes} souhait${plural(res.wishes, '', 's')}`,
    ].map((t) => h('span', null, t))),
    found.length ? h('p', { class: 'note' }, `Joueurs trouvés : ${found.join(', ')} (un joueur peut venir de plusieurs sources).`) : null,
    tradeReadNotes(res),
    res.noLabel ? h('p', { class: 'note' }, 'Tu n’as pas encore de label : pas de chat à lire.') : null,
    rerun ? h('p', { class: 'lead' }, 'Relance l’analyse pour appliquer tes nouveaux choix.') : null,
    h('h2', { class: 'section' }, `Échanges possibles (${res.trades.length})`),
    res.trades.length
      ? h(
          'p',
          { class: 'lead' },
          'Chacun cherche certaines de tes cartes et a des cartes de ta liste de souhaits. « Préparer l’échange » ouvre « Nouvel échange » déjà rempli sur WAX (la page se recharge) : tu vérifies et tu l’envoies toi-même. Valeurs à la cote.',
        )
      : h(
          'p',
          { class: 'empty' },
          !res.wishes
            ? 'Ta liste de souhaits est vide : ajoute des cartes (« Me prévenir si en vente » sur leur fiche) pour trouver des échanges.'
            : 'Aucun joueur trouvé ne cherche tes cartes tout en ayant une carte de ta liste de souhaits.',
        ),
    res.inProgress
      ? h(
          'p',
          { class: 'note' },
          `${res.inProgress} joueur${plural(res.inProgress, '', 's')} avec un échange déjà en cours sur WAX : pas ${plural(res.inProgress, 'reproposé', 'reproposés')}, d’autres joueurs sont lus à la place. Les cartes que tu as déjà promises ne sont pas redonnées.`,
        )
      : null,
    res.unbalanced
      ? h(
          'p',
          { class: 'note' },
          `${res.unbalanced} autre${plural(res.unbalanced, '', 's')} joueur${plural(res.unbalanced, '', 's')} ${plural(res.unbalanced, 'a', 'ont')} des cartes à échanger avec toi, mais un côté vaudrait plus de 1,5 fois l’autre : le site refuserait l’échange.`,
        )
      : null,
    tradeGroups(res.trades),
    res.oneWay.theyWant || res.oneWay.theyHave || res.notFound
      ? h(
          'p',
          { class: 'note' },
          [
            res.oneWay.theyWant ? `${res.oneWay.theyWant} joueur${plural(res.oneWay.theyWant, '', 's')} cherche${plural(res.oneWay.theyWant, '', 'nt')} tes cartes sans avoir tes souhaits.` : '',
            res.oneWay.theyHave ? `${res.oneWay.theyHave} joueur${plural(res.oneWay.theyHave, '', 's')} ${plural(res.oneWay.theyHave, 'a', 'ont')} tes souhaits sans chercher tes cartes.` : '',
            res.notFound ? `${res.notFound} profil${plural(res.notFound, '', 's')} introuvable${plural(res.notFound, '', 's')}.` : '',
          ]
            .filter(Boolean)
            .join(' '),
        )
      : null,
  ];
}

const VIEWS = {
  buy: {
    label: 'Acheter',
    intro: 'Titres en vente sous leur prix de revente réaliste, vérifiés sur les ventes récentes. Tu achètes toi-même sur le site.',
    run: runBuy,
    render: renderBuy,
  },
  auctions: {
    label: 'Enchères',
    intro: 'Enchères (Or et plus) qui se terminent bientôt sous leur valeur de revente, avec ta mise maximale.',
    run: runAuctions,
    render: renderAuctions,
  },
  sell: {
    label: 'Vendre',
    intro:
      'Tes cartes à vendre, de la plus intéressante à la moins intéressante : ce que la vente rapporte, ses chances de partir sous 3 jours et la demande des joueurs. Puis tes annonces dépassées ou trop basses.',
    controls: sellOptions,
    run: runSell,
    render: renderSell,
  },
  trades: {
    label: 'Échanges',
    intro:
      'Les joueurs du chat de ton label, du mur WAX FM ou qui possèdent tes souhaits, qui cherchent tes cartes et ont des cartes de ta liste de souhaits. Pour chacun, l’échange équilibré où tu reçois le plus (5 cartes au plus de chaque côté).',
    controls: tradeOptions,
    run: runTrades,
    render: renderTrades,
  },
  deck: {
    label: 'Deck',
    intro: 'Face to Face : le deck de 5 cartes qui couvre le mieux les 9 critères (20 points au plus, 2 cartes par artiste), et la carte à poser pour chaque critère.',
    run: runDeck,
    render: renderDeck,
  },
  snep: {
    label: 'SNEP',
    intro: 'Cartes certifiées par le SNEP mais pas encore montées dans WAX. Achète-les avant la montée : leur cote repart alors du niveau de la nouvelle rareté.',
    run: runSnep,
    render: renderSnep,
  },
};

const FIELDS = [
  { key: 'budget', label: 'Budget max (♫)', hint: '0 = toutes tes Mélodies', step: 10 },
  { key: 'minProfit', label: 'Gain net minimum (♫)', step: 5 },
  { key: 'minRoi', label: 'Rendement minimum (%)', step: 1, percent: true },
  { key: 'minSales7d', label: 'Ventes minimum du titre sur 7 jours', hint: 'Évite les cartes qu’on n’arrive pas à revendre', step: 1 },
  { key: 'maxDetails', label: 'Cartes vérifiées par analyse', hint: '1 requête par carte, 50 au plus', step: 1 },
  { key: 'delayMs', label: 'Pause entre deux requêtes (ms)', hint: `${MIN_DELAY_MS} ms au moins`, step: 100 },
  { key: 'hypeRatio', label: 'Seuil « hype » (× cote de base de la rareté)', step: 0.5 },
  { key: 'auctionHorizonMin', label: 'Enchères qui finissent dans (minutes)', step: 5 },
  { key: 'maxTradeProfiles', label: 'Échanges : profils lus par analyse', hint: '1 requête par joueur, 100 au plus', step: 1 },
  {
    key: 'tradeRecheckHours',
    label: 'Échanges : relire un profil sans échange après (heures)',
    hint: 'Entre-temps, les analyses suivantes lisent d’autres joueurs',
    step: 1,
  },
  { key: 'wishAddMax', label: 'Souhaits : cartes ajoutées par passage', hint: 'Une fiche ouverte par carte, 2 à 4 s chacune', step: 5 },
  { key: 'tradeOwnersMinWishes', label: 'Échanges : possesseurs avec au moins … de mes souhaits', step: 1 },
  { key: 'tradeOwnersMaxPerCard', label: 'Échanges : ignorer une carte souhaitée au-delà de … possesseurs', hint: 'Une carte très courante noie les autres', step: 50 },
];

function settingsView() {
  const inputs = {};
  const checks = {};
  const form = h(
    'form',
    {
      class: 'settings',
      onsubmit: async (e) => {
        e.preventDefault();
        const raw = {};
        for (const f of FIELDS) {
          const v = inputs[f.key].value;
          raw[f.key] = f.percent && v !== '' ? Number(v) / 100 : v;
        }
        for (const o of LIKED_OPTIONS) raw[o.key] = checks[o.key].checked;
        state.settings = normalizeSettings({ ...state.settings, ...raw });
        await store.set('settings', state.settings);
        state.saved = true;
        render();
      },
    },
    FIELDS.map((f) => {
      const value = f.percent ? Math.round(state.settings[f.key] * 100) : state.settings[f.key];
      inputs[f.key] = h('input', { id: `f-${f.key}`, type: 'number', step: f.step, min: 0, value });
      return h('div', { class: 'field' }, h('label', { for: `f-${f.key}` }, f.label), f.hint ? h('span', { class: 'hint' }, f.hint) : null, inputs[f.key]);
    }),
    h('h2', { class: 'section' }, 'Vendre'),
    LIKED_OPTIONS.map((o) => {
      checks[o.key] = h('input', { id: `s-${o.key}`, type: 'checkbox', checked: state.settings[o.key] });
      return h('div', { class: 'field' }, h('label', { class: 'check', for: `s-${o.key}` }, checks[o.key], o.label), h('span', { class: 'hint' }, o.hint));
    }),
    h(
      'div',
      { class: 'actions' },
      h('button', { class: 'btn primary', type: 'submit' }, 'Enregistrer'),
      h(
        'button',
        {
          class: 'btn',
          type: 'button',
          onclick: async () => {
            state.settings = { ...DEFAULT_SETTINGS };
            await store.set('settings', state.settings);
            render();
          },
        },
        'Valeurs par défaut',
      ),
      state.saved ? h('span', { class: 'progress' }, 'Enregistré.') : null,
    ),
  );
  state.saved = false;
  return [form, announceSettingsView(), dataView()];
}

const ANNOUNCE_FIELDS = [
  { key: 'header', label: 'Format du message', hint: `Champs : ${ANNOUNCE_PLACEHOLDERS.header.join(' ')} ({page}/{pages} = numéro du message)` },
  { key: 'item', label: 'Format d’un titre', hint: `Champs : ${ANNOUNCE_PLACEHOLDERS.item.join(' ')}` },
  { key: 'separator', label: 'Séparateur entre les titres' },
];

const ANNOUNCE_SAMPLE = [
  { title: 'Dernier métro', artist: 'Kalia', price: 980, rarity: 'or', serial: 412 },
  { title: 'Sans filtre', artist: 'Vega', price: 305, rarity: 'hit', serial: 1288 },
  { title: 'Néon', artist: 'Nova', price: 120, rarity: 'single', serial: 77 },
];

function announceSettingsView() {
  const inputs = {};
  const preview = h('p', { class: 'note' });
  const draft = () => normalizeAnnounce({ ...state.announce, ...Object.fromEntries(ANNOUNCE_FIELDS.map((f) => [f.key, inputs[f.key].value])) });
  const refresh = () => {
    const [first] = splitAnnouncements(ANNOUNCE_SAMPLE, { ...draft(), perMessage: 2 }).messages;
    preview.textContent = first ? `Exemple (${first.length}/${CHAT_MAX_LENGTH}) : ${first.text}` : '';
  };
  const form = h(
    'form',
    {
      class: 'settings',
      onsubmit: async (e) => {
        e.preventDefault();
        state.announce = draft();
        await store.set('announce', state.announce);
        state.announceSaved = true;
        render();
      },
    },
    h('h2', { class: 'section' }, 'Annonce pour le chat du label'),
    ANNOUNCE_FIELDS.map((f) => {
      inputs[f.key] = h('input', { id: `a-${f.key}`, type: 'text', maxlength: CHAT_MAX_LENGTH, value: state.announce[f.key], oninput: refresh });
      return h('div', { class: 'field' }, h('label', { for: `a-${f.key}` }, f.label), f.hint ? h('span', { class: 'hint' }, f.hint) : null, inputs[f.key]);
    }),
    preview,
    h(
      'div',
      { class: 'actions' },
      h('button', { class: 'btn primary', type: 'submit' }, 'Enregistrer'),
      h(
        'button',
        {
          class: 'btn',
          type: 'button',
          onclick: async () => {
            state.announce = { ...DEFAULT_ANNOUNCE, perMessage: state.announce.perMessage, uppercase: state.announce.uppercase };
            await store.set('announce', state.announce);
            render();
          },
        },
        'Format par défaut',
      ),
      state.announceSaved ? h('span', { class: 'progress' }, 'Enregistré.') : null,
    ),
  );
  state.announceSaved = false;
  refresh();
  return form;
}

/** Tout ce que l'extension garde est dans le navigateur ; un bouton l'efface. */
function dataView() {
  const done = state.dataCleared;
  state.dataCleared = false;
  return h(
    'section',
    { class: 'settings' },
    h('h2', { class: 'section' }, 'Mes données'),
    h(
      'p',
      { class: 'lead' },
      'Tout reste dans ce navigateur : tes réglages, tes dernières analyses et les fans des artistes (relus une fois par jour). L’extension n’envoie rien ailleurs.',
    ),
    h(
      'div',
      { class: 'actions' },
      h(
        'button',
        {
          class: 'btn',
          type: 'button',
          onclick: async () => {
            if (!window.confirm('Effacer tes réglages et tes analyses enregistrées ?')) return;
            await store.clear();
            state.settings = { ...DEFAULT_SETTINGS };
            state.announce = { ...DEFAULT_ANNOUNCE };
            state.results = {};
            state.dataCleared = true;
            render();
          },
        },
        'Effacer les données de l’extension',
      ),
      done ? h('span', { class: 'progress' }, 'Données effacées.') : null,
    ),
  );
}

function runView(tab) {
  const view = VIEWS[tab];
  const res = state.results[tab];
  const running = state.running === tab;
  return [
    h('p', { class: 'intro' }, view.intro),
    view.controls ? view.controls() : null,
    h(
      'div',
      { class: 'actions' },
      running
        ? h('button', { class: 'btn', onclick: () => ((wishStop = true), api.abort()) }, 'Arrêter')
        : h('button', { class: 'btn primary', disabled: Boolean(state.running), onclick: () => start(tab) }, 'Analyser'),
      h('span', { class: 'progress', id: 'progress' }, running ? state.progress : res ? `Analyse ${ago(res.at)}` : ''),
    ),
    state.error && state.errorTab === tab ? h('div', { class: 'error', role: 'alert' }, state.error) : null,
    res ? view.render(res) : h('p', { class: 'empty' }, 'Lance une analyse. Garde un onglet waxtcg.com ouvert et connecté.'),
  ];
}

/** Solde : en direct depuis la page WAX si elle est ouverte, sinon celui de la dernière analyse. */
function walletView() {
  const live = state.liveWallet;
  const w = live ?? Object.values(state.results).filter(Boolean).sort((a, b) => b.at - a.at)[0]?.wallet;
  const source = live ? 'en direct depuis la page WAX' : 'à la dernière analyse';
  return h(
    'div',
    { class: `wallet num${live ? ' live' : ''}`, 'aria-live': 'polite' },
    w?.notes != null ? h('span', { class: 'pill', title: `Mélodies, ${source}` }, notes(w.notes)) : null,
    w?.gems != null ? h('span', { class: 'pill', title: `Gemmes, ${source}` }, `${fmt(w.gems)} 💎`) : null,
  );
}

function setLiveWallet(raw) {
  const wallet = parseWallet(raw);
  if (!wallet) return;
  state.liveWallet = wallet;
  app.querySelector('.wallet')?.replaceWith(walletView());
}

function header() {
  return h(
    'div',
    { class: 'top' },
    h('div', { class: 'brand' }, h('h1', null, h('img', { class: 'logo', src: LOGO, alt: '' }), 'WAX Inspector'), walletView()),
    h(
      'nav',
      { class: 'tabs', role: 'tablist' },
      [...Object.entries(VIEWS).map(([id, v]) => [id, v.label]), ['settings', '⚙']].map(([id, label]) =>
        h(
          'button',
          {
            class: id === 'settings' ? 'tab tab-icon' : 'tab',
            role: 'tab',
            title: id === 'settings' ? 'Réglages' : null,
            'aria-label': id === 'settings' ? 'Réglages' : null,
            'aria-selected': String(state.tab === id),
            onclick: () => {
              state.tab = id;
              render();
            },
          },
          label,
        ),
      ),
    ),
  );
}

function footer() {
  return h(
    'footer',
    { class: 'foot' },
    `L’extension n’achète et ne vend jamais à ta place. ${state.requests} requête${state.requests > 1 ? 's' : ''} depuis l’ouverture du panneau. `,
    'Les règles de WAX interdisent les scripts : analyse avec modération.',
  );
}

function render() {
  app.replaceChildren(header(), h('main', { class: 'panel' }, state.tab === 'settings' ? settingsView() : runView(state.tab)), footer());
}

// ------------------------------------------------------------------ actions

async function start(tab) {
  state.running = tab;
  state.error = null;
  state.progress = 'Démarrage…';
  api.reset();
  api.delayMs = state.settings.delayMs;
  render();
  const progress = (msg) => {
    state.progress = msg;
    const el = document.getElementById('progress');
    if (el) el.textContent = msg;
  };
  try {
    // Échanges : d'abord compléter ma liste de souhaits avec les cartes de mes artistes likés, si je l'ai choisi.
    if (tab === 'trades' && state.settings.autoWishLiked) {
      try {
        state.wishSync = { busy: false, message: wishSummary(await syncLikedWishes(progress)), error: null };
      } catch (e) {
        if (e?.code === 'ABORTED') throw e;
        state.wishSync = { busy: false, message: null, error: e?.message ?? String(e) };
      }
    }
    const res = await VIEWS[tab].run(api, state.settings, {
      fansCache: { get: () => store.get('artistFans'), set: (entry) => store.set('artistFans', entry) },
      tradeMemory: { get: () => store.get('tradeMemory'), set: (memory) => store.set('tradeMemory', memory) },
      fetchText: fetchSnepText,
      progress,
    });
    state.results[tab] = res;
    await store.set('results', state.results);
  } catch (e) {
    state.error = e?.message ?? String(e);
    state.errorTab = tab;
  } finally {
    state.running = null;
    render();
  }
}

api.onRequest = (n) => {
  state.requests = n;
  const foot = app.querySelector('.foot');
  if (foot) foot.replaceWith(footer());
};

async function init() {
  state.settings = normalizeSettings(await store.get('settings'));
  state.announce = normalizeAnnounce(await store.get('announce'));
  state.results = (await store.get('results')) ?? {};
  render();
  // Solde en direct : la page WAX l'envoie à chaque changement ; on lui demande la valeur actuelle à l'ouverture.
  try {
    const tab = await api.findTab();
    setLiveWallet(await chrome.tabs.sendMessage(tab.id, { type: 'wax-inspector:wallet?' }));
  } catch {
    // pas d'onglet WAX ouvert (ou pas encore rechargé) : solde de la dernière analyse
  }
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'wax-inspector:wallet') setLiveWallet(msg.wallet);
});

init();
