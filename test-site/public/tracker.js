// Faux tracking pour le site de test. Les identifiants sont fictifs et les requêtes
// partent vers ce même serveur local, avec les chemins et paramètres des vrais outils
// (/g/collect pour GA4, /tr/ pour Meta) : le moteur d'Ichnaea les reconnaît à leur
// signature, sans exception pour le site de test.
window.dataLayer = window.dataLayer || [];

function getConsent() {
  var m = document.cookie.match(/(?:^|; )consent=(granted|denied)/);
  return m ? m[1] : null;
}

function setConsent(value) {
  document.cookie = 'consent=' + value + '; path=/; SameSite=Lax';
}

// Imite une requête de mesure GA4 : en = nom de l'événement, cu = devise,
// epn.* = paramètre numérique, ep.* = paramètre texte.
// _s = compteur de séquence (comme le vrai GA4) : il rend chaque requête unique, sinon
// Chromium fusionne deux pixels ayant exactement la même URL.
var ga4Seq = 0;
function sendGa4(eventName, params) {
  ga4Seq += 1;
  var q = new URLSearchParams(Object.assign({ v: '2', tid: 'G-TEST000000', en: eventName, _s: String(ga4Seq) }, params || {}));
  new Image().src = '/g/collect?' + q.toString();
}

// Imite une requête Meta Pixel : ev = nom de l'événement.
function sendMeta(eventName) {
  var q = new URLSearchParams({ id: '000000000000000', ev: eventName, ts: String(Date.now()) });
  new Image().src = '/tr/?' + q.toString();
}

function push(entry) {
  window.dataLayer.push(entry);
}
