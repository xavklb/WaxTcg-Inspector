(() => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function waitFor(fn, timeout = 8000, step = 100) {
    const end = Date.now() + timeout;
    for (;;) {
      const v = fn();
      if (v) return v;
      if (Date.now() > end) return null;
      await sleep(step);
    }
  }

  const humanCheck = () => document.querySelector('.human-check');
  const cardActions = () => document.querySelector('.cp-actions');
  const wishButton = () => cardActions()?.querySelector('button.wish-btn') ?? null;

  function lastToast() {
    const texts = [...document.querySelectorAll('[class*="toast"]')].map((t) => t.textContent.trim()).filter(Boolean);
    return texts.at(-1) ?? null;
  }

  async function wish(id) {
    if (humanCheck()) return { ok: false, humanCheck: true };
    const before = cardActions();
    location.hash = `#carte/${id}`;
    const actions = await waitFor(() => {
      const a = cardActions();
      return a && a !== before ? a : null;
    }, 12000);
    if (!actions) return { ok: false, error: "La fiche de la carte ne s'est pas ouverte." };
    await sleep(150);
    const btn = wishButton();
    if (!btn) return { ok: true, skipped: 'owned' }; // je l'ai : le site n'affiche pas le bouton
    if (btn.getAttribute('aria-pressed') === 'true') return { ok: true, already: true };
    btn.click(); // vrai bouton du site, il envoie son propre jeton
    const done = await waitFor(() => (humanCheck() ? 'human' : wishButton()?.getAttribute('aria-pressed') === 'true' ? 'ok' : null), 10000);
    if (done === 'ok') return { ok: true, added: true };
    if (done === 'human') return { ok: false, humanCheck: true };
    return { ok: false, error: lastToast() ?? "Le site n'a pas confirmé l'ajout." };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'wax-inspector:wish-card') {
      const id = String(msg.id ?? '');
      if (!/^\d+$/.test(id)) {
        sendResponse({ ok: false, error: 'Carte invalide.' });
        return false;
      }
      wish(id)
        .then(sendResponse)
        .catch((e) => sendResponse({ ok: false, error: e?.message ?? String(e) }));
      return true; // réponse asynchrone
    }
    if (msg?.type === 'wax-inspector:close-card') {
      if (location.hash.startsWith('#carte/')) location.hash = '#classeur';
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });
})();
