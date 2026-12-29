/* ============================================================================
   Service worker di Palestra 50
   ----------------------------------------------------------------------------
   Due strategie, perché i file hanno esigenze diverse:

   · APP SHELL (index.html, app.js, styles.css, i JSON dei dati)
     network-first con ricaduta sulla cache. Quando c'è rete l'app carica
     sempre la versione più recente, quindi un aggiornamento pubblicato arriva
     da solo al primo avvio utile; senza rete si usa la copia in cache e tutto
     continua a funzionare offline, com'è indispensabile in palestra.

   · RISORSE STATICHE (icone, schermate di avvio)
     cache-first: non cambiano quasi mai e non vale la pena interrogare la rete.

   Alla fine dell'installazione il nuovo worker resta in attesa e la pagina lo
   attiva da sola (dalla 7S 4) appena non c'è una seduta in corso né una
   scheda aperta: niente più pulsante «Aggiornamento pronto», e nessun
   aggiornamento irrompe a metà seduta.
   ========================================================================== */
const CACHE = 'palestra50-v131';

const SHELL = [
  './', './index.html', './styles.css', './app.js',
  './exercises.json', './programs.json', './poses.json', './quotes.json',
  './manifest.webmanifest'
];
const STATIC = [
  './icon-192.png', './icon-512.png', './icon-512-maskable.png',
  './launch-1170x2532.png', './launch-1125x2436.png',
  './launch-1284x2778.png', './launch-1179x2556.png'
];

const isShell = url =>
  SHELL.some(p => url.pathname.endsWith(p.replace('./', '/'))) ||
  url.pathname.endsWith('/') ;

/* (9.20) FUNZIONAMENTO SENZA RETE, PIÙ ROBUSTO
   · Rete «appesa» (Wi-Fi senza internet, segnale debolissimo): prima la
     pagina aspettava la rete senza limite e l'app non si apriva. Ora, se la
     rete non risponde entro NET_WAIT, si usa la copia salvata; la rete, se
     poi risponde, aggiorna la copia per la volta dopo.
   · Si salvano solo risposte valide (200): prima anche un «file non trovato»
     preso mentre GitHub pubblicava i file nuovi sostituiva la copia buona, e
     senza rete l'app non partiva.
   · Le risposte arrivate dopo un reindirizzamento si salvano «pulite»:
     Safari rifiuta di usarle per aprire la pagina.
   · La ricerca nella copia ignora parametri e intestazioni variabili, e per
     l'apertura della pagina ricade su index.html. */
const NET_WAIT = 3000;
const clean = res => res.redirected
  ? res.blob().then(b => new Response(b, { status: res.status, statusText: res.statusText, headers: res.headers }))
  : Promise.resolve(res);
const fromCache = async (req, nav) => {
  const opt = { ignoreSearch: true, ignoreVary: true };
  return (await caches.match(req, opt)) ||
    (nav ? (await caches.match('./index.html', opt)) || (await caches.match('./', opt)) : null);
};
const store = async (req, res) => {
  if (!res || !res.ok || res.type === 'opaque') return;
  const c = await caches.open(CACHE);
  await c.put(req, await clean(res.clone()));
};

self.addEventListener('install', e => {
  // addAll fallisce in blocco se manca un file: le risorse statiche si
  // aggiungono una per una, così un'icona assente non impedisce l'installazione
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    // (9.20) richieste senza cache HTTP, così la copia è davvero quella nuova
    await Promise.all(SHELL.map(async u => {
      const res = await fetch(new Request(u, { cache: 'reload' }));
      if (!res.ok) throw new Error('file mancante: ' + u);   // installazione rifiutata: resta la versione precedente
      await c.put(u, await clean(res));
    }));
    await Promise.all(STATIC.map(u => c.add(u).catch(() => {})));
  })());
  // niente skipWaiting qui: lo chiede la pagina quando non c'è una seduta in corso
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

/* La pagina chiede di applicare subito l'aggiornamento. */
self.addEventListener('message', e => {
  if (e.data === 'skipWaiting') self.skipWaiting();
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  const nav = req.mode === 'navigate';

  if (isShell(url) || nav) {
    // network-first con un limite di attesa: la rete decide se risponde in
    // tempo, altrimenti la copia salvata; la rete in ritardo aggiorna la copia
    const net = fetch(req).then(async res => { await store(req, res).catch(() => {}); return res; });
    e.waitUntil(net.then(() => {}, () => {}));
    e.respondWith((async () => {
      let timer;
      const late = new Promise(r => { timer = setTimeout(() => r(null), NET_WAIT); });
      try {
        const res = await Promise.race([net, late]);
        clearTimeout(timer);
        if (res && res.ok) return nav ? clean(res) : res;
        const hit = await fromCache(req, nav);
        if (hit) return hit;
        if (res) return res;                 // nessuna copia: la risposta della rete, anche se di errore
        return await net;                    // nessuna copia e rete lenta: si aspetta la rete
      } catch (err) {
        clearTimeout(timer);
        const hit = await fromCache(req, nav);
        if (hit) return hit;
        return new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><body style="font:16px -apple-system,sans-serif;background:#0E1620;color:#E6EDF5;padding:24px"><h2>Palestra 50</h2><p>Senza rete e senza la copia salvata sul telefono l\'app non può aprirsi. Riaprila una volta con la rete: da quel momento funziona anche offline.</p></body>',
          { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      }
    })());
    return;
  }

  // cache-first per tutto il resto
  e.respondWith((async () => {
    const hit = await fromCache(req, false);
    if (hit) return hit;
    try {
      const res = await fetch(req);
      store(req, res).catch(() => {});
      return res;
    } catch (err) {
      return new Response('', { status: 504 });
    }
  })());
});
