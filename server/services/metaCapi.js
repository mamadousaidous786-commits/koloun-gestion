// ============================================================
// META — API CONVERSIONS (envoi des événements depuis le serveur)
// Complète le pixel du site : rien n'est perdu à cause des bloqueurs de pub ou des iPhone.
// Variables Render : META_PIXEL_ID, META_CAPI_TOKEN (jeton du Gestionnaire d'événements)
//   facultatif : META_TAUX_USD (GNF pour 1 $, défaut 8650), META_TEST_EVENT_CODE (onglet « Évènements de test »)
// Événements : Purchase (commande envoyée), Lead (réservation), VenteConfirmee (commande livrée et payée).
// Le téléphone, l'e-mail et le nom sont cryptés (SHA-256) avant l'envoi, comme Meta l'exige.
// Un échec n'empêche jamais la commande : tout est fait en arrière-plan.
// ============================================================
const crypto = require('crypto');

const VERSION = process.env.META_GRAPH_VERSION || 'v24.0';
const config = () => ({
  pixel: String(process.env.META_PIXEL_ID || '').trim(),
  jeton: String(process.env.META_CAPI_TOKEN || '').trim(),
  taux: Number(process.env.META_TAUX_USD) || 8650,
  test: String(process.env.META_TEST_EVENT_CODE || '').trim(),
});
const actif = () => { const c = config(); return !!(c.pixel && c.jeton); };

const sha = (v) => crypto.createHash('sha256').update(String(v).trim().toLowerCase()).digest('hex');
const hacher = (v) => (v === undefined || v === null || String(v).trim() === '' ? undefined : [sha(v)]);

// Numéro guinéen → format international sans « + » (ex. 224622334455)
function telephoneInternational(tel) {
  let d = String(tel || '').replace(/\D/g, '');
  if (!d) return null;
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 9) d = `224${d}`;
  return d.length >= 10 ? d : null;
}

const usd = (gnf) => Math.round((Number(gnf) || 0) / config().taux * 100) / 100;

// Informations de suivi du navigateur au moment de la commande (cookies du pixel, adresse IP, navigateur)
function suiviDepuisRequete(req) {
  const s = (req.body && typeof req.body.suivi === 'object' && req.body.suivi) || {};
  const court = (v, n) => (v ? String(v).slice(0, n) : undefined);
  return {
    fbp: court(s.fbp, 200),
    fbc: court(s.fbc, 300),
    url: court(s.url, 500),
    ip: court(req.ip, 64),
    ua: court(req.get && req.get('user-agent'), 500),
  };
}

function donneesClient({ telephone, email, nom, compteId, suivi = {} }) {
  const [prenom, ...reste] = String(nom || '').trim().split(/\s+/);
  const ud = {
    ph: hacher(telephoneInternational(telephone)),
    em: hacher(email && String(email).includes('@') ? email : null),
    fn: hacher(prenom),
    ln: hacher(reste.join(' ')),
    country: hacher('gn'),
    external_id: hacher(compteId ? `client-${compteId}` : null),
    client_ip_address: suivi.ip,
    client_user_agent: suivi.ua,
    fbp: suivi.fbp,
    fbc: suivi.fbc,
  };
  Object.keys(ud).forEach((k) => ud[k] === undefined && delete ud[k]);
  return ud;
}

function contenus(lignes = []) {
  return {
    content_type: 'product',
    content_ids: lignes.map((l) => String(l.produit_id || l.special_id || l.id || '')).filter(Boolean),
    contents: lignes.map((l) => ({ id: String(l.produit_id || l.special_id || l.id || ''), quantity: Number(l.quantite) || 1 })),
    num_items: lignes.reduce((s, l) => s + (Number(l.quantite) || 1), 0),
  };
}

async function envoyer(evenement) {
  const c = config();
  if (!actif()) return { ignore: true };
  const corps = { data: [evenement] };
  if (c.test) corps.test_event_code = c.test;
  try {
    const r = await fetch(`https://graph.facebook.com/${VERSION}/${c.pixel}/events?access_token=${encodeURIComponent(c.jeton)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corps), signal: AbortSignal.timeout(10000),
    });
    const rep = await r.json().catch(() => ({}));
    if (!r.ok) console.warn(`[Meta API Conversions] ${evenement.event_name} refusé :`, rep.error?.message || r.status);
    return rep;
  } catch (e) {
    console.warn(`[Meta API Conversions] ${evenement.event_name} non envoyé :`, e.message);
    return { erreur: e.message };
  }
}

function evenement(nom, { eventId, suivi = {}, client, lignes, totalGnf, extra = {} }) {
  const ev = {
    event_name: nom,
    event_time: Math.floor(Date.now() / 1000),
    event_id: eventId,
    action_source: 'website',
    event_source_url: suivi.url || 'https://www.kolounluxure.com/',
    user_data: donneesClient({ ...client, suivi }),
    custom_data: { ...contenus(lignes), value: usd(totalGnf), currency: 'USD', ...extra },
  };
  // Sans navigateur connu (ex. commande ancienne), Meta demande un autre type de source
  if (!ev.user_data.client_user_agent) ev.action_source = 'system_generated';
  return ev;
}

// Commande envoyée depuis la boutique → « Purchase » (même identifiant que le pixel : compté une seule fois)
exports.commandeEnvoyee = ({ reference, suivi, client, lignes, total }) =>
  envoyer(evenement('Purchase', { eventId: `cmd-${reference}`, suivi, client, lignes, totalGnf: total, extra: { order_id: reference } }));

// Réservation → « Lead »
exports.reservationEnvoyee = ({ numero, suivi, client, lignes, total }) =>
  envoyer(evenement('Lead', { eventId: `res-${numero}`, suivi, client, lignes, totalGnf: total, extra: { content_category: 'reservation' } }));

// Commande en ligne livrée et payée (validée dans Koloun Gestion) → « VenteConfirmee »
exports.venteConfirmee = ({ reference, suivi, client, lignes, total }) =>
  envoyer(evenement('VenteConfirmee', { eventId: `liv-${reference}`, suivi, client, lignes, totalGnf: total, extra: { order_id: reference } }));

exports.suiviDepuisRequete = suiviDepuisRequete;
exports.actif = actif;
exports._test = { telephoneInternational, donneesClient, evenement };
