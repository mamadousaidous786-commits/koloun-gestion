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

async function envoyer(phoneId, to, { textes = [], images = [] }) {
  for (const t of textes) await appelApi(phoneId, { to, type: 'text', text: { body: String(t).slice(0, 4000), preview_url: true } });
  for (const im of images.slice(0, 6)) {
    if (im?.url) await appelApi(phoneId, { to, type: 'image', image: { link: im.url, ...(im.legende ? { caption: String(im.legende).slice(0, 1000) } : {}) } });
  }
}

// ---------------------------------------------------------------- Réception
const vus = new Set();               // identifiants déjà traités (Meta renvoie parfois deux fois)
const enAttente = new Map();          // numéro client → { textes, nom, phoneId, depuis, minuteur }
const derniereReponseVendeur = new Map(); // numéro client → date de la dernière réponse du vendeur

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
    case 'audio': return '[Le client a envoyé un message vocal : demande-lui gentiment de l\'écrire]';
    case 'video': return '[Le client a envoyé une vidéo]';
    case 'document': return '[Le client a envoyé un document]';
    case 'location': return `[Position envoyée : ${m.location?.name || ''} ${m.location?.address || ''}]`.trim();
    case 'sticker': return '';
    default: return '';
  }
}

async function noterVendeur(numero, texte) {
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
  if (derniere >= depuis) return false;                       // le vendeur a répondu pendant l'attente
  if (derniere && Date.now() - derniere < repriseMs) return false; // le vendeur suit ce client en ce moment
  if (conv.mode === 'humain') await exec("UPDATE agent_conversations SET mode = 'ia' WHERE id = ?", [conv.id]); // il reprend la main
  return true;
}

async function traiter(numero) {
  const p = enAttente.get(numero);
  if (!p) return;
  enAttente.delete(numero);
  const texte = p.textes.filter(Boolean).join('\n');
  if (!texte) return;
  try {
    if (!(await peutRepondre(numero, p.depuis))) {
      // Le vendeur s'en occupe : on garde seulement la trace du message du client
      const conv = await agent.conversation('whatsapp', numero, { nom: p.nom, telephone: `+${numero}` });
      await exec("INSERT INTO agent_messages (conversation_id, auteur, texte) VALUES (?, 'client', ?)", [conv.id, texte.slice(0, 4000)]);
      return;
    }
    const r = await agent.repondre({ canal: 'whatsapp', identifiant: numero, texte, nom: p.nom, telephone: `+${numero}` });
    if (r.textes?.length || r.images?.length) await envoyer(p.phoneId, numero, r);
  } catch (e) {
    console.warn('[WhatsApp] réponse de l\'agent impossible :', e.message);
  }
}

function recevoirMessage(m, value) {
  if (dejaVu(m.id)) return;
  const numero = String(m.from || '').replace(/\D/g, '');
  if (!numero) return;
  const texte = texteDuMessage(m);
  const nom = value.contacts?.find((c) => c.wa_id === m.from)?.profile?.name || value.contacts?.[0]?.profile?.name || null;
  const phoneId = cfg().phoneId || value.metadata?.phone_number_id;
  const { delaiMs } = cfg();
  let p = enAttente.get(numero);
  if (!p) { p = { textes: [], nom, phoneId, depuis: Date.now() }; enAttente.set(numero, p); }
  p.textes.push(texte);
  // Un nouveau message relance l'attente : l'agent répond une fois au groupe de messages
  clearTimeout(p.minuteur);
  p.minuteur = setTimeout(() => traiter(numero), delaiMs);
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
            noterVendeur(String(e.to || '').replace(/\D/g, ''), e.text?.body || '').catch(() => {});
          }
        }
      }
    }
  } catch (e) { console.warn('[WhatsApp] message illisible :', e.message); }
};

exports.etat = () => ({ branche: !!cfg().jeton, delai_minutes: cfg().delaiMs / 60000, reprise_heures: cfg().repriseMs / 3600000 });
exports._test = { texteDuMessage, enAttente, traiter };
