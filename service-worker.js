/* Service worker – Kassa Kerstmarkt FC Cara Nero
 * Zorgt dat de app ook zonder internet opent.
 * Strategie: eerst uit de cache (snel, werkt offline), op de achtergrond een nieuwe versie ophalen.
 * Een update op GitHub is dus zichtbaar vanaf de tweede keer openen.
 * Verhoog CACHE_NAAM als je bestanden toevoegt of verwijdert.
 */
const CACHE_NAAM = 'kassa-caranero-v2';
const BESTANDEN = [
  './',
  './index.html',
  './manifest.json',
  './icon.svg',
  './icon-192.png',
  './icon-512.png',
  './apple-touch-icon.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAAM)
      .then(cache => cache.addAll(BESTANDEN.map(url => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(namen => Promise.all(namen.filter(n => n !== CACHE_NAAM).map(n => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  const url = new URL(req.url);
  // Enkel eigen bestanden; verkeer naar Google Apps Script gaat altijd rechtstreeks naar het netwerk.
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;

  const isPagina = req.mode === 'navigate';
  const sleutel = isPagina ? './index.html' : req;

  event.respondWith(
    caches.open(CACHE_NAAM).then(cache =>
      cache.match(sleutel, { ignoreSearch: true }).then(gecached => {
        // Een navigatie-verzoek mag niet met extra opties gekopieerd worden: maak een nieuw verzoek.
        const netwerkVerzoek = isPagina
          ? new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' })
          : new Request(req, { cache: 'no-cache' });
        const vanNetwerk = fetch(netwerkVerzoek)
          .then(antwoord => {
            if (antwoord && antwoord.ok && antwoord.type === 'basic') {
              cache.put(sleutel, antwoord.clone());
            }
            return antwoord;
          })
          .catch(() => null);

        if (gecached) {
          event.waitUntil(vanNetwerk); // stil bijwerken op de achtergrond
          return gecached;
        }
        return vanNetwerk.then(antwoord => antwoord || cache.match('./index.html'))
          .then(antwoord => antwoord || new Response('Offline', { status: 503, statusText: 'Offline' }));
      })
    )
  );
});
