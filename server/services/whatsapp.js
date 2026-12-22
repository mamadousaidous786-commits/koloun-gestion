// ============================================================
// WHATSAPP (Cloud API de Meta, via le prestataire de « coexistence ») — l'agent IA répond sur le WhatsApp de la boutique
// Le numéro reste dans l'application WhatsApp Business du téléphone : le vendeur peut toujours répondre lui-même.
//  - Un client écrit → si personne ne lui a répondu après WHATSAPP_DELAI_MINUTES (5 par défaut), l'agent répond.
//  - Le vendeur répond depuis son téléphone → l'agent se tait pour ce client pendant WHATSAPP_REPRISE_HEURES (6 par défaut).
// Variables Render :
//   WHATSAPP_TOKEN          jeton d'accès (donné par le prestataire / Meta) — obligatoire pour répondre
//   WHATSAPP_VERIFY_TOKEN   mot de passe libre à recopier dans la configuration du webhook
//   WHATSAPP_APP_SECRET     facultatif : vérifie que les messages viennent bien de Meta
//   WHATSAPP_PHONE_NUMBER_ID facultatif (sinon lu dans chaque message reçu)
//   WHATSAPP_API_URL        facultatif (défaut https://graph.facebook.com/v24.0)
// ============================================================
const crypto = require('crypto');
const sequelize = require('../config/database');
const agent = require('../utils/agentKoloun');
const { Notification } = require('../models');

const SELECT = { type: sequelize.QueryTypes.SELECT };
const sql = (t, r = []) => sequelize.query(t, { ...SELECT, replacements: r });
const exec = (t, r = []) => sequelize.query(t, { replacements: r });

const cfg = () => ({
  jeton: String(process.env.WHATSAPP_TOKEN || '').trim(),
  verif: String(process.env.WHATSAPP_VERIFY_TOKEN || '').trim(),
  secret: String(process.env.WHATSAPP_APP_SECRET || '').trim(),
  phoneId: String(process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim(),
  api: (process.env.WHATSAPP_API_URL || 'https://graph.facebook.com/v24.0').replace(/\/$/, ''),
  delaiMs: Math.max(0, Number(process.env.WHATSAPP_DELAI_MINUTES ?? 5)) * 60000,
  repriseMs: Math.max(0, Number(process.env.WHATSAPP_REPRISE_HEURES ?? 6)) * 3600000,
});

// ---------------------------------------------------------------- Vérification du webhook (GET)
exports.verifier = (req, res) => {
  const { verif } = cfg();
  if (verif && req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === verif) {
    return res.status(200).send(String(req.query['hub.challenge'] || ''));
  }
  return res.sendStatus(403);
};

function signatureValide(req) {
  const { secret } = cfg();
  if (!secret) return true; // vérification facultative
  const recu = String(req.get('x-hub-signature-256') || '');
  if (!req.rawBody || !recu.startsWith('sha256=')) return false;
  const attendu = `sha256=${crypto.createHmac('sha256', secret).update(req.rawBody).digest('hex')}`;
  return recu.length === attendu.length && crypto.timingSafeEqual(Buffer.from(recu), Buffer.from(attendu));
}

// ---------------------------------------------------------------- Envoi
// Ce que L'AGENT envoie : WhatsApp peut en renvoyer une copie (« echo ») — ce n'est pas une réponse du vendeur
const envoisAgent = new Map(); // identifiant du message → date
const textesAgent = new Map(); // numéro client → [{ texte normalisé, date }]
function noterEnvoiAgent(id, to, texte) {
  if (id) { envoisAgent.set(id, Date.now()); if (envoisAgent.size > 5000) envoisAgent.delete(envoisAgent.keys().next().value); }
  if (to && texte) {
    const l = (textesAgent.get(to) || []).filter((x) => Date.now() - x.date < 3600000);
    l.push({ t: normaliser(texte), date: Date.now() }); textesAgent.set(to, l.slice(-20));
  }
}
function estEnvoiAgent(e, numero) {
  if (e.id && envoisAgent.has(e.id)) return true;
  const corps = e.text?.body || e.image?.caption || '';
  const n = normaliser(corps);
  if (!n && (e.type === 'image' || e.image)) return (textesAgent.get(numero) || []).length > 0 && Date.now() - textesAgent.get(numero).at(-1).date < 120000;
  return !!n && (textesAgent.get(numero) || []).some((x) => x.t === n);
}

async function appelApi(phoneId, corps) {
  const { jeton, api } = cfg();
  if (!jeton || !phoneId) throw new Error('WHATSAPP_TOKEN ou numéro WhatsApp manquant');
  const r = await fetch(`${api}/${phoneId}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jeton}` },
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', ...corps }),
    signal: AbortSignal.timeout(15000),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d?.error?.message || `WhatsApp ${r.status}`);
  return d;
}

// Photos envoyées par l'agent : identifiant WhatsApp → article (quand le client cite une photo, on sait laquelle)
const photosEnvoyees = new Map();
async function envoyer(phoneId, to, { textes = [], images = [] }) {
  for (const t of textes) {
    const corps = String(t).slice(0, 4000);
    noterEnvoiAgent(null, to, corps); // avant l'envoi : l'echo peut arriver très vite
    const d = await appelApi(phoneId, { to, type: 'text', text: { body: corps, preview_url: true } });
    noterEnvoiAgent(d?.messages?.[0]?.id, null, null);
  }
  for (const im of images.slice(0, 6)) {
    if (!im?.url) continue;
    if (im.legende) noterEnvoiAgent(null, to, String(im.legende).slice(0, 1000));
    else noterEnvoiAgent(null, to, '');
    const d = await appelApi(phoneId, { to, type: 'image', image: { link: im.url, ...(im.legende ? { caption: String(im.legende).slice(0, 1000) } : {}) } });
    const id = d?.messages?.[0]?.id;
    noterEnvoiAgent(id, null, null);
    if (id) {
      photosEnvoyees.set(id, { article_id: im.article_id, nom: im.nom || String(im.legende || '').split('\n')[0], tailles: im.tailles });
      if (photosEnvoyees.size > 3000) photosEnvoyees.delete(photosEnvoyees.keys().next().value);
    }
  }
}

// ---------------------------------------------------------------- Photos envoyées par le client
// Meta donne un identifiant (et parfois une adresse) ; on télécharge l'image pour que l'agent la voie.
async function telechargerPhoto(media, phoneId) {
  const { jeton, api } = cfg();
  const entetes = { Authorization: `Bearer ${jeton}` };
  const lire = async (url) => {
    const r = await fetch(url, { headers: media.publique ? {} : entetes, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`${r.status}`);
    const type = (r.headers.get('content-type') || media.mime_type || 'image/jpeg').split(';')[0].trim();
    if (!type.startsWith('image/')) throw new Error(`pas une image (${type})`);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 4.5 * 1024 * 1024) throw new Error('photo trop lourde');
    return { media_type: type === 'image/jpg' ? 'image/jpeg' : type, data: buf.toString('base64') };
  };
  const essais = [];
  if (media.url) essais.push(() => lire(media.url));
  if (media.id) {
    essais.push(async () => {
      const r = await fetch(`${api}/${media.id}${phoneId ? `?phone_number_id=${phoneId}` : ''}`, { headers: entetes, signal: AbortSignal.timeout(15000) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.url) throw new Error(d?.error?.message || `adresse introuvable (${r.status})`);
      return lire(d.url);
    });
  }
  let derniere = 'aucune information';
  for (const essai of essais) {
    try { return await essai(); } catch (e) { derniere = e.message; }
  }
  console.warn(`[WhatsApp] photo du client non téléchargée : ${derniere}`);
  return null;
}

// ---------------------------------------------------------------- Réception
const vus = new Set();               // identifiants déjà traités (Meta renvoie parfois deux fois)
const enAttente = new Map();          // numéro client → { textes, nom, phoneId, depuis, minuteur }
const derniereReponseVendeur = new Map(); // numéro client → date de la dernière réponse du vendeur

// Dans les journaux on n'écrit que la fin du numéro du client (confidentialité)
const masque = (n) => `…${String(n || '').slice(-4) || '????'}`;

const dejaVu = (id) => {
  if (!id) return false;
  if (vus.has(id)) return true;
  vus.add(id);
  if (vus.size > 2000) vus.delete(vus.values().next().value);
  return false;
};

function texteDuMessage(m) {
  switch (m.type) {
    case 'text': return m.text?.body || '';
    case 'button': return m.button?.text || '';
    case 'interactive': return m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || '';
    case 'image': return m.image?.caption ? `[Photo envoyée] ${m.image.caption}` : '[Le client a envoyé une photo]';
    case 'audio': return ''; // message vocal : l'agent ne répond pas (le vendeur est prévenu)
    case 'video': return '[Le client a envoyé une vidéo]';
    case 'document': return '[Le client a envoyé un document]';
    case 'location': return `[Position envoyée : ${m.location?.name || ''} ${m.location?.address || ''}]`.trim();
    case 'sticker': return '';
    default: return '';
  }
}

// Messages AUTOMATIQUES envoyés depuis ton numéro (salutation des publicités Meta, message d'absence, de bienvenue…) :
// ce ne sont pas des réponses du vendeur, l'agent ne doit pas se taire pour autant.
const normaliser = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const AUTO_CONNUS = [
  'Bonjour ! Dites-nous comment nous pouvons vous aider.',
  'Hello! How can we help you?',
  'Bonjour ! Comment pouvons-nous vous aider ?',
  ...String(process.env.WHATSAPP_MESSAGES_AUTO || '').split('|'),
].map(normaliser).filter(Boolean);
const textesEchos = new Map(); // texte normalisé → numéros de clients qui l'ont reçu (détection des messages répétés)
function estAutomatique(texte, numero) {
  const n = normaliser(texte);
  if (!n) return true; // pas de texte (autocollant, réaction…) : on ne compte pas
  if (AUTO_CONNUS.some((a) => n === a || (a.length > 20 && n.startsWith(a)))) return true;
  // Le même texte envoyé à 3 clients différents en 24 h = un message automatique (ou un copier-coller de bienvenue)
  const vu = textesEchos.get(n) || { numeros: new Set(), depuis: Date.now() };
  if (Date.now() - vu.depuis > 86400000) { vu.numeros.clear(); vu.depuis = Date.now(); }
  vu.numeros.add(numero); textesEchos.set(n, vu);
  if (textesEchos.size > 500) textesEchos.delete(textesEchos.keys().next().value);
  return vu.numeros.size >= 3;
}

async function noterVendeur(numero, texte) {
  if (!numero) return; // on ne sait pas à quel client : on ne bloque personne
  if (estAutomatique(texte, numero)) {
    console.log(`[WhatsApp] message automatique vers ${masque(numero)} (salutation de pub, absence…) : l'agent continue de répondre`);
    return;
  }
  console.log(`[WhatsApp] tu as répondu à ${masque(numero)} : l'agent se tait pour ce client seulement (${cfg().repriseMs / 3600000} h)`);
  derniereReponseVendeur.set(numero, Date.now());
  const p = enAttente.get(numero);
  if (p) { clearTimeout(p.minuteur); enAttente.delete(numero); }
  try {
    const conv = await agent.conversation('whatsapp', numero, { telephone: `+${numero}` });
    if (texte) await exec("INSERT INTO agent_messages (conversation_id, auteur, texte) VALUES (?, 'vendeur', ?)", [conv.id, String(texte).slice(0, 4000)]);
    await exec("UPDATE agent_conversations SET mode = 'humain' WHERE id = ?", [conv.id]);
  } catch (e) { console.warn('[WhatsApp] réponse du vendeur non enregistrée :', e.message); }
}

// Le vendeur a-t-il répondu récemment ? Sinon, l'agent reprend la main.
async function peutRepondre(numero, depuis) {
  const { repriseMs } = cfg();
  let derniere = derniereReponseVendeur.get(numero) || 0;
  const conv = await agent.conversation('whatsapp', numero, { telephone: `+${numero}` });
  if (!derniere) {
    const [m] = await sql("SELECT created_at FROM agent_messages WHERE conversation_id = ? AND auteur = 'vendeur' ORDER BY id DESC LIMIT 1", [conv.id]);
    if (m) derniere = new Date(m.created_at).getTime();
  }
  if (derniere >= depuis) { console.log(`[WhatsApp] ${masque(numero)} : tu as répondu pendant l'attente, l'agent ne répond pas`); return false; }
  if (derniere && Date.now() - derniere < repriseMs) { // le vendeur suit ce client en ce moment
    console.log(`[WhatsApp] ${masque(numero)} : tu lui as répondu il y a ${Math.round((Date.now() - derniere) / 60000)} min, l'agent le laisse à toi`);
    return false;
  }
  if (conv.mode === 'humain') {
    // Conversation passée au vendeur (commande enregistrée, client qui veut un humain…) :
    // l'agent ne reprend qu'après WHATSAPP_REPRISE_HEURES sans échange de sa part ni du vendeur
    const [a] = await sql("SELECT created_at FROM agent_messages WHERE conversation_id = ? AND auteur = 'agent' ORDER BY id DESC LIMIT 1", [conv.id]);
    const derniereActivite = Math.max(derniere, a ? new Date(a.created_at).getTime() : 0);
    if (Date.now() - derniereActivite < repriseMs) {
      console.log(`[WhatsApp] ${masque(numero)} : conversation passée au vendeur (commande ou demande), l'agent ne répond pas`);
      return false;
    }
    await exec("UPDATE agent_conversations SET mode = 'ia' WHERE id = ?", [conv.id]); // il reprend la main
  }
  return true;
}

async function traiter(numero) {
  const p = enAttente.get(numero);
  if (!p) return;
  enAttente.delete(numero);
  const texte = p.textes.filter(Boolean).join('\n');
  if (!texte && !p.photos?.length) return;
  try {
    if (!(await peutRepondre(numero, p.depuis))) {
      // Le vendeur s'en occupe : on garde seulement la trace du message du client
      const conv = await agent.conversation('whatsapp', numero, { nom: p.nom, telephone: `+${numero}` });
      await exec("INSERT INTO agent_messages (conversation_id, auteur, texte) VALUES (?, 'client', ?)", [conv.id, texte.slice(0, 4000)]);
      return;
    }
    const photos = (await Promise.all((p.photos || []).slice(0, 3).map((m) => telechargerPhoto(m, p.phoneId)))).filter(Boolean);
    const r = await agent.repondre({ canal: 'whatsapp', identifiant: numero, texte: photos.length ? texte.replace(/\[Le client a envoyé une photo\]\n?/g, '').replace(/\[Photo envoyée\] /g, '').trim() : texte, nom: p.nom, telephone: `+${numero}`, photos });
    if (r.mode === 'arret') console.log(`[WhatsApp] ${masque(numero)} : agent désactivé dans Gestion, pas de réponse`);
    if (r.mode === 'humain' && !r.textes?.length) console.log(`[WhatsApp] ${masque(numero)} : conversation passée au vendeur dans Gestion, l'agent ne répond pas`);
    if (r.textes?.length || r.images?.length) {
      await envoyer(p.phoneId, numero, r);
      console.log(`[WhatsApp] ${masque(numero)} : l'agent a répondu (${r.textes.length} message(s), ${r.images?.length || 0} photo(s))`);
    }
  } catch (e) {
    console.warn('[WhatsApp] réponse de l\'agent impossible :', e.message);
    // Le client ne doit pas rester sans réponse : message d'attente + alerte au vendeur
    try {
      await envoyer(p.phoneId, numero, { textes: ['Merci pour votre message ! Un conseiller Koloun Luxure vous répond dans quelques instants.'] });
      Notification.create({ boutique_id: agent.BOUTIQUE_ID, type: 'agent_humain', message: `L'agent n'a pas pu répondre à un client WhatsApp (${p.nom || masque(numero)}) : répondez-lui depuis votre téléphone.`.slice(0, 255) }).catch(() => {});
    } catch { /* rien */ }
  }
}

function recevoirMessage(m, value) {
  if (dejaVu(m.id)) return;
  const numero = String(m.from || '').replace(/\D/g, '');
  if (!numero) return;
  let texte = texteDuMessage(m);
  console.log(`[WhatsApp] message reçu de ${masque(numero)} (${m.type})`);
  if (m.type === 'audio') {
    const qui = value.contacts?.[0]?.profile?.name || `+${numero}`;
    Notification.create({ boutique_id: agent.BOUTIQUE_ID, type: 'agent_humain', message: `🎤 Message vocal WhatsApp de ${qui} : à écouter sur votre téléphone (l'agent ne répond pas aux vocaux).`.slice(0, 255) }).catch(() => {});
    return; // aucun traitement par l'agent
  }
  // Le client répond en citant une photo envoyée par l'agent
  // Le client arrive d'une PUBLICITÉ Facebook/Instagram (« Envoyer un message WhatsApp ») : l'agent voit la pub
  const pub = m.referral;
  if (pub) {
    const desc = [pub.headline, pub.body].filter(Boolean).join(' — ').slice(0, 300);
    texte = `[Le client vient de ta publicité${desc ? ` : « ${desc} »` : ''}. La photo de la pub est jointe : c'est de cet article qu'il parle.] ${texte}`;
    console.log(`[WhatsApp] ${masque(numero)} vient d'une publicité (${pub.source_type || 'pub'})`);
  }
  const cite = m.context?.id && photosEnvoyees.get(m.context.id);
  if (cite) texte = `[Le client répond à ta photo de l'article ${cite.article_id || ''} « ${cite.nom} »${cite.tailles ? `, tailles dispo : ${cite.tailles}` : ''}] ${texte}`;
  const nom = value.contacts?.find((c) => c.wa_id === m.from)?.profile?.name || value.contacts?.[0]?.profile?.name || null;
  const phoneId = cfg().phoneId || value.metadata?.phone_number_id;
  const { delaiMs } = cfg();
  let p = enAttente.get(numero);
  if (!p) { p = { textes: [], photos: [], nom, phoneId, depuis: Date.now() }; enAttente.set(numero, p); }
  p.textes.push(texte);
  if (m.type === 'image' && (m.image?.id || m.image?.url)) p.photos.push(m.image);
  const imagePub = pub && (pub.image_url || pub.thumbnail_url);
  if (imagePub) p.photos.push({ url: imagePub, mime_type: 'image/jpeg', publique: true });
  // Un nouveau message relance l'attente : l'agent répond une fois au groupe de messages
  clearTimeout(p.minuteur);
  // Les clients envoient souvent une photo puis tapent la taille juste après (« 43 ») :
  // on attend un peu pour tout lire d'un coup (12 s après une photo, 6 s sinon ; chaque nouveau message relance l'attente)
  const attente = p.photos.length ? Number(process.env.WHATSAPP_ATTENTE_PHOTO_S || 12) * 1000 : Number(process.env.WHATSAPP_ATTENTE_S || 6) * 1000;
  p.minuteur = setTimeout(() => traiter(numero), Math.max(delaiMs, attente));
}

// POST /api/whatsapp/webhook
exports.recevoir = (req, res) => {
  if (!signatureValide(req)) return res.sendStatus(401);
  res.sendStatus(200); // Meta attend une réponse rapide ; le traitement continue ensuite
  try {
    for (const entree of req.body?.entry || []) {
      for (const ch of entree.changes || []) {
        const v = ch.value || {};
        if (ch.field === 'messages') {
          for (const m of v.messages || []) recevoirMessage(m, v);
        } else if (ch.field === 'smb_message_echoes') {
          // Réponse envoyée par le vendeur depuis l'application WhatsApp Business du téléphone
          for (const e of v.message_echoes || []) {
            if (dejaVu(e.id)) continue;
            const client = String(e.to || e.recipient_id || '').replace(/\D/g, '');
            if (estEnvoiAgent(e, client)) continue; // copie d'un message envoyé par l'agent lui-même
            if (!client) console.warn('[WhatsApp] réponse du vendeur sans numéro de client :', Object.keys(e).join(','));
            noterVendeur(client, e.text?.body || '').catch(() => {});
          }
        }
      }
    }
  } catch (e) { console.warn('[WhatsApp] message illisible :', e.message); }
};

exports.etat = () => ({ branche: !!cfg().jeton, delai_minutes: cfg().delaiMs / 60000, reprise_heures: cfg().repriseMs / 3600000 });
exports._test = { texteDuMessage, enAttente, traiter };
