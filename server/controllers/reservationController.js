// ============================================================
// RÉSERVATIONS — articles du stock mis de côté pour un client.
// À la réservation : le stock est bloqué (retiré de la vente), le prix accordé est noté.
// Au retrait : la vente est enregistrée en caisse avec son reçu (le stock a déjà été retiré).
// Annulation : le stock est remis en vente.
// Réservations faites par les clients dans Koloun Boutique : elles arrivent « À confirmer » sans toucher au stock ;
// quand le vendeur confirme, le stock est bloqué (stock_bloque = 1).
// ============================================================
const { Op } = require('sequelize');
const { sequelize, Vente, DetailVente, ProduitTaille, ProduitVariante, Produit, Recu, Notification } = require('../models');
const { trouverOuCreerClient } = require('../utils/clients');
const { numeroRecu, moyenValide } = require('../utils/venteEnLigne');

const SELECT = { type: sequelize.QueryTypes.SELECT };
// Délai pour venir chercher une réservation mise de côté (après : annulation automatique, stock remis en vente)
const JOURS_RESERVATION = Math.max(1, Number(process.env.RESERVATION_JOURS) || 7);
// Date limite : 7 jours après la confirmation, ou après la date de passage annoncée si elle est plus tardive
const SQL_EXPIRATION = `DATE_ADD(GREATEST(NOW(), COALESCE(TIMESTAMP(date_retrait_prevue, '23:59:00'), NOW())), INTERVAL ${JOURS_RESERVATION} DAY)`;
const erreur = (code, message) => Object.assign(new Error(message), { code });
const repondreErreur = (res, e) => (e.code && e.code < 500
  ? res.status(e.code).json({ message: e.message })
  : res.status(500).json({ message: 'Erreur serveur.', erreur: e.message }));

async function numeroReservation(boutique_id, transaction) {
  const d = new Date();
  const prefixe = `RES-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const [r] = await sequelize.query('SELECT COUNT(*) AS n FROM reservations WHERE boutique_id = ? AND numero LIKE ?', { ...SELECT, replacements: [boutique_id, `${prefixe}%`], transaction });
  return `${prefixe}-${String(Number(r.n) + 1).padStart(3, '0')}`;
}

// Retire du stock les quantités réservées (contrôle + alertes stock), dans la transaction donnée
async function bloquerStock(boutique_id, totalParTaille, t) {
  const tailles = await ProduitTaille.findAll({
    where: { id: [...totalParTaille.keys()] },
    include: [{ model: ProduitVariante, attributes: ['id'], include: [{ model: Produit, attributes: ['id', 'nom', 'boutique_id'] }] }],
    transaction: t, lock: t.LOCK.UPDATE,
  });
  const parId = new Map(tailles.filter((x) => x.ProduitVariante?.Produit?.boutique_id === boutique_id).map((x) => [x.id, x]));
  for (const [id, qte] of totalParTaille) {
    const x = parId.get(id);
    if (!x) throw erreur(409, "Un des articles réservés n'existe plus dans les produits.");
    if (x.quantite < qte) throw erreur(409, `Stock insuffisant pour « ${x.ProduitVariante.Produit.nom} » (taille ${x.taille}) : ${x.quantite} disponible${x.quantite > 1 ? 's' : ''}, ${qte} réservé${qte > 1 ? 's' : ''}.`);
  }
  const notifications = [];
  for (const [id, qte] of totalParTaille) {
    const x = parId.get(id);
    await x.decrement('quantite', { by: qte, transaction: t });
    const reste = x.quantite - qte; const nom = x.ProduitVariante.Produit.nom;
    if (reste === 0) notifications.push({ boutique_id, type: 'rupture_stock', message: `Le produit "${nom}" (taille ${x.taille}) est en rupture de stock (réservé).` });
    else if (reste <= x.seuil_alerte) notifications.push({ boutique_id, type: 'stock_faible', message: `Le stock du produit "${nom}" (taille ${x.taille}) est faible (${reste} restant(s)).` });
  }
  if (notifications.length) await Notification.bulkCreate(notifications, { transaction: t });
}

// Réservations avec leurs articles, le nom de qui les a faites et le reçu de vente
async function charger(boutique_id, { id, statut, recherche } = {}) {
  const conditions = ['r.boutique_id = ?'];
  const valeurs = [boutique_id];
  if (id) { conditions.push('r.id = ?'); valeurs.push(id); }
  if (statut && statut !== 'toutes') { conditions.push('r.statut = ?'); valeurs.push(statut); }
  if (recherche) {
    conditions.push('(r.client_nom LIKE ? OR r.client_telephone LIKE ? OR r.numero LIKE ? OR EXISTS (SELECT 1 FROM reservation_articles a WHERE a.reservation_id = r.id AND a.produit_nom LIKE ?))');
    const m = `%${recherche}%`; valeurs.push(m, m, m, m);
  }
  const liste = await sequelize.query(
    `SELECT r.*, v.numero_recu, lv.numero AS livraison_numero, lv.statut AS livraison_statut, lv.date_livraison, CONCAT_WS(' ', u.nom, u.prenom) AS cree_par_nom, CONCAT_WS(' ', t.nom, t.prenom) AS traite_par_nom
     FROM reservations r
     LEFT JOIN ventes v ON v.id = r.vente_id
     LEFT JOIN livraisons lv ON lv.id = r.livraison_id
     LEFT JOIN utilisateurs u ON u.id = r.cree_par
     LEFT JOIN utilisateurs t ON t.id = r.traite_par
     WHERE ${conditions.join(' AND ')}
     ORDER BY FIELD(r.statut, 'a_confirmer', 'en_attente', 'en_livraison', 'retiree', 'annulee'), r.created_at DESC LIMIT 300`, { ...SELECT, replacements: valeurs });
  if (!liste.length) return [];
  const articles = await sequelize.query(
    `SELECT * FROM reservation_articles WHERE reservation_id IN (${liste.map((r) => Number(r.id)).join(',')}) ORDER BY id`, SELECT);
  return liste.map((r) => ({
    ...r,
    total: Number(r.total),
    articles: articles.filter((a) => a.reservation_id === r.id).map((a) => ({ ...a, prix: Number(a.prix), prix_normal: Number(a.prix_normal) })),
  }));
}

// GET /api/reservations?statut=en_attente|retiree|annulee|toutes&q=
exports.lister = async (req, res) => {
  await require('../utils/tachesBoutique').verifierReservations().catch(() => {}); // délais dépassés : à jour avant d'afficher
  try {
    res.json(await charger(req.utilisateur.boutique_id, { statut: req.query.statut || 'toutes', recherche: (req.query.q || '').trim() }));
  } catch (e) { repondreErreur(res, e); }
};

// POST /api/reservations { client_id | client_nom + client_telephone, date_retrait_prevue, note, articles: [{ produit_taille_id, quantite, prix }] }
exports.creer = async (req, res) => {
  let t;
  try {
    const boutique_id = req.utilisateur.boutique_id;
    const { client_id, client_nom, client_telephone, date_retrait_prevue, note } = req.body;
    const demandes = (Array.isArray(req.body.articles) ? req.body.articles : [])
      .map((a) => ({ produit_taille_id: Number(a.produit_taille_id), quantite: Math.max(1, Math.floor(Number(a.quantite) || 1)), prix: a.prix }))
      .filter((a) => a.produit_taille_id);
    if (!demandes.length) throw erreur(400, 'Choisissez au moins un article à réserver.');
    if (!client_id && !(client_nom || '').trim()) throw erreur(400, 'Indiquez le nom du client.');

    const client = await trouverOuCreerClient(boutique_id, { client_id, nom: client_nom, telephone: client_telephone });
    t = await sequelize.transaction();

    const ids = [...new Set(demandes.map((a) => a.produit_taille_id))];
    const tailles = await ProduitTaille.findAll({
      where: { id: ids },
      include: [{ model: ProduitVariante, attributes: ['id', 'image'], include: [{ model: Produit, attributes: ['id', 'nom', 'prix_normal', 'boutique_id'] }] }],
      transaction: t, lock: t.LOCK.UPDATE,
    });
    const parId = new Map(tailles.filter((x) => x.ProduitVariante?.Produit?.boutique_id === boutique_id).map((x) => [x.id, x]));
    const totalParTaille = new Map();
    for (const a of demandes) {
      if (!parId.has(a.produit_taille_id)) throw erreur(404, "Un des articles choisis n'existe plus. Rechargez la page.");
      totalParTaille.set(a.produit_taille_id, (totalParTaille.get(a.produit_taille_id) || 0) + a.quantite);
    }
    for (const [id, qte] of totalParTaille) {
      const x = parId.get(id);
      if (x.quantite < qte) throw erreur(409, `Stock insuffisant pour « ${x.ProduitVariante.Produit.nom} » (taille ${x.taille}) : ${x.quantite} disponible${x.quantite > 1 ? 's' : ''}.`);
    }

    const lignes = demandes.map((a) => {
      const x = parId.get(a.produit_taille_id);
      const normal = Number(x.ProduitVariante.Produit.prix_normal);
      const prix = a.prix === undefined || a.prix === '' || a.prix === null ? normal : Math.max(0, Math.round(Number(a.prix)));
      return { ...a, prix, prix_normal: normal, nom: x.ProduitVariante.Produit.nom, taille: x.taille, image: x.ProduitVariante.image };
    });
    const total = lignes.reduce((s, l) => s + l.prix * l.quantite, 0);
    const nomClient = (client?.nom || client_nom || '').trim().slice(0, 150);

    const [resaId] = await sequelize.query(
      `INSERT INTO reservations (boutique_id, numero, client_id, client_nom, client_telephone, date_retrait_prevue, note, total, cree_par, date_expiration)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, DATE_ADD(GREATEST(NOW(), COALESCE(TIMESTAMP(?, '23:59:00'), NOW())), INTERVAL ${JOURS_RESERVATION} DAY))`,
      { replacements: [boutique_id, await numeroReservation(boutique_id, t), client?.id || null, nomClient,
        (client?.telephone || client_telephone || '').trim() || null, date_retrait_prevue || null, (note || '').trim().slice(0, 255) || null,
        total, req.utilisateur.id, date_retrait_prevue || null], type: sequelize.QueryTypes.INSERT, transaction: t });
    for (const l of lignes) {
      await sequelize.query(
        'INSERT INTO reservation_articles (reservation_id, produit_taille_id, produit_nom, taille, image, prix_normal, prix, quantite) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        { replacements: [resaId, l.produit_taille_id, l.nom, l.taille, l.image, l.prix_normal, l.prix, l.quantite], type: sequelize.QueryTypes.INSERT, transaction: t });
    }

    // Le stock est bloqué tout de suite : ces articles ne peuvent plus être vendus à quelqu'un d'autre
    const notifications = [];
    for (const [id, qte] of totalParTaille) {
      const x = parId.get(id);
      await x.decrement('quantite', { by: qte, transaction: t });
      const reste = x.quantite - qte;
      const nom = x.ProduitVariante.Produit.nom;
      if (reste === 0) notifications.push({ boutique_id, type: 'rupture_stock', message: `Le produit "${nom}" (taille ${x.taille}) est en rupture de stock (réservé).` });
      else if (reste <= x.seuil_alerte) notifications.push({ boutique_id, type: 'stock_faible', message: `Le stock du produit "${nom}" (taille ${x.taille}) est faible (${reste} restant(s)).` });
    }
    if (notifications.length) await Notification.bulkCreate(notifications, { transaction: t });
    await t.commit();

    const [resa] = await charger(boutique_id, { id: resaId });
    res.status(201).json(resa);
  } catch (e) {
    if (t) await t.rollback().catch(() => {});
    repondreErreur(res, e);
  }
};

// PUT /api/reservations/:id/retrait { moyen_paiement_id, prix: { [article_id]: prix } }
// Le client est passé chercher sa commande : vente enregistrée en caisse avec son reçu.
exports.retirer = async (req, res) => {
  let t;
  try {
    const boutique_id = req.utilisateur.boutique_id;
    t = await sequelize.transaction();
    const [resa] = await sequelize.query('SELECT * FROM reservations WHERE id = ? AND boutique_id = ? FOR UPDATE', { ...SELECT, replacements: [req.params.id, boutique_id], transaction: t });
    if (!resa) throw erreur(404, 'Réservation introuvable.');
    if (resa.statut === 'a_confirmer') throw erreur(400, "Confirmez d'abord la réservation (le stock sera mis de côté).");
    if (resa.statut !== 'en_attente') throw erreur(400, resa.statut === 'retiree' ? 'Cette réservation a déjà été retirée.' : 'Cette réservation est annulée.');
    const articles = await sequelize.query('SELECT * FROM reservation_articles WHERE reservation_id = ? ORDER BY id', { ...SELECT, replacements: [resa.id], transaction: t });

    // Prix final : celui de la réservation, ou corrigé au moment du retrait
    const nouveaux = req.body.prix || {};
    const lignes = articles.map((a) => {
      const p = nouveaux[a.id];
      return { ...a, prix: p === undefined || p === '' || p === null ? Number(a.prix) : Math.max(0, Math.round(Number(p))) };
    });
    const total = lignes.reduce((s, l) => s + l.prix * l.quantite, 0);

    const vente = await Vente.create({
      boutique_id,
      utilisateur_id: req.utilisateur.id,
      moyen_paiement_id: await moyenValide(req.body.moyen_paiement_id, t),
      client_id: resa.client_id,
      numero_recu: await numeroRecu(t),
      montant_total: total,
      observation: `Réservation ${resa.numero}${resa.note ? ` · ${resa.note}` : ''}`.slice(0, 255),
    }, { transaction: t });
    await DetailVente.bulkCreate(lignes.map((l) => ({
      vente_id: vente.id,
      produit_taille_id: l.produit_taille_id,
      produit_nom: l.produit_nom,
      taille_nom: l.taille,
      prix_normal: l.prix_normal,
      quantite: l.quantite,
      prix_applique: l.prix,
      sous_total: l.prix * l.quantite,
    })), { transaction: t });
    await Recu.create({ vente_id: vente.id }, { transaction: t });
    for (const l of lignes) {
      if (l.prix !== Number(articles.find((a) => a.id === l.id).prix)) {
        await sequelize.query('UPDATE reservation_articles SET prix = ? WHERE id = ?', { replacements: [l.prix, l.id], transaction: t });
      }
    }
    await sequelize.query(
      "UPDATE reservations SET statut = 'retiree', total = ?, vente_id = ?, traite_par = ?, date_traitement = NOW() WHERE id = ?",
      { replacements: [total, vente.id, req.utilisateur.id, resa.id], transaction: t });
    await t.commit();

    const [maj] = await charger(boutique_id, { id: resa.id });
    res.json(maj);
  } catch (e) {
    if (t) await t.rollback().catch(() => {});
    repondreErreur(res, e);
  }
};

// PUT /api/reservations/:id/annuler { motif } — le stock est remis en vente
// PUT /api/reservations/:id/confirmer — réservation faite en ligne : le vendeur confirme, le stock est mis de côté
exports.confirmer = async (req, res) => {
  let t;
  try {
    const boutique_id = req.utilisateur.boutique_id;
    t = await sequelize.transaction();
    const [resa] = await sequelize.query('SELECT * FROM reservations WHERE id = ? AND boutique_id = ? FOR UPDATE', { ...SELECT, replacements: [req.params.id, boutique_id], transaction: t });
    if (!resa) throw erreur(404, 'Réservation introuvable.');
    if (resa.statut !== 'a_confirmer') throw erreur(400, 'Cette réservation est déjà confirmée ou traitée.');
    const articles = await sequelize.query('SELECT * FROM reservation_articles WHERE reservation_id = ?', { ...SELECT, replacements: [resa.id], transaction: t });
    const total = new Map();
    for (const a of articles) if (a.produit_taille_id) total.set(a.produit_taille_id, (total.get(a.produit_taille_id) || 0) + a.quantite);
    await bloquerStock(boutique_id, total, t);
    await sequelize.query(`UPDATE reservations SET statut = 'en_attente', stock_bloque = 1, confirme_par = ?, date_confirmation = NOW(), rappel_envoye = 0, date_expiration = ${SQL_EXPIRATION} WHERE id = ?`,
      { replacements: [req.utilisateur.id, resa.id], transaction: t });
    await t.commit();
    const [maj] = await charger(boutique_id, { id: resa.id });
    if (resa.compte_client_id) require('../utils/chat').messageSysteme(resa.compte_client_id, `✅ Réservation ${resa.numero} confirmée : vos articles sont mis de côté. À venir chercher avant le ${new Date(maj.date_expiration).toLocaleDateString('fr-FR')}.`).catch(() => {});
    res.json(maj);
  } catch (e) {
    if (t) await t.rollback().catch(() => {});
    repondreErreur(res, e);
  }
};

// PUT /api/reservations/:id/prix { prix: { <id article>: nouveau prix unitaire } } — prix article par article, avant le retrait
// Le total suit tout seul ; le reçu de réservation et la discussion avec le client sont mis à jour.
exports.modifierPrix = async (req, res) => {
  let t;
  try {
    const boutique_id = req.utilisateur.boutique_id;
    t = await sequelize.transaction();
    const [resa] = await sequelize.query('SELECT * FROM reservations WHERE id = ? AND boutique_id = ? FOR UPDATE', { ...SELECT, replacements: [req.params.id, boutique_id], transaction: t });
    if (!resa) throw erreur(404, 'Réservation introuvable.');
    if (!['a_confirmer', 'en_attente'].includes(resa.statut)) throw erreur(400, 'Les prix ne changent plus : la réservation est déjà retirée ou annulée.');
    const articles = await sequelize.query('SELECT * FROM reservation_articles WHERE reservation_id = ?', { ...SELECT, replacements: [resa.id], transaction: t });
    const nouveaux = req.body.prix || {};
    let total = 0;
    for (const a of articles) {
      const v = nouveaux[a.id];
      const prix = v === undefined || v === '' || v === null ? Number(a.prix) : Math.round(Number(v));
      if (!(prix >= 0)) throw erreur(400, `Prix invalide pour « ${a.produit_nom} ».`);
      if (prix !== Number(a.prix)) await sequelize.query('UPDATE reservation_articles SET prix = ? WHERE id = ?', { replacements: [prix, a.id], transaction: t });
      total += prix * a.quantite;
    }
    const ancien = Math.round(Number(resa.total));
    await sequelize.query('UPDATE reservations SET total = ? WHERE id = ?', { replacements: [total, resa.id], transaction: t });
    await t.commit();
    const [maj] = await charger(boutique_id, { id: resa.id });
    if (resa.compte_client_id && total !== ancien) {
      require('../utils/chat').messageSysteme(resa.compte_client_id, `💰 Nouveau prix pour votre réservation ${resa.numero} : ${ancien.toLocaleString('fr-FR')} → ${total.toLocaleString('fr-FR')} GNF à payer au retrait.`).catch(() => {});
    }
    res.json(maj);
  } catch (e) {
    if (t) await t.rollback().catch(() => {});
    repondreErreur(res, e);
  }
};

// PUT /api/reservations/:id  — modifier une réservation pas encore retirée :
// { client_nom, client_telephone, note, date_retrait_prevue,
//   articles: [{ id (article déjà réservé) | produit_taille_id (nouvel article), quantite, prix }] }
// Les articles absents de la liste sont retirés. Si la réservation est déjà mise de côté, le stock suit :
// articles retirés ou quantités baissées → remis en vente ; articles ajoutés → retirés du stock (contrôle du stock disponible).
exports.modifier = async (req, res) => {
  let t;
  try {
    const boutique_id = req.utilisateur.boutique_id;
    t = await sequelize.transaction();
    const [resa] = await sequelize.query('SELECT * FROM reservations WHERE id = ? AND boutique_id = ? FOR UPDATE', { ...SELECT, replacements: [req.params.id, boutique_id], transaction: t });
    if (!resa) throw erreur(404, 'Réservation introuvable.');
    if (!['a_confirmer', 'en_attente'].includes(resa.statut)) throw erreur(400, 'Cette réservation est déjà retirée ou annulée : elle ne peut plus être modifiée.');
    const anciens = await sequelize.query('SELECT * FROM reservation_articles WHERE reservation_id = ?', { ...SELECT, replacements: [resa.id], transaction: t });
    const parAncienId = new Map(anciens.map((a) => [a.id, a]));
    const stockBloque = Number(resa.stock_bloque ?? 1) === 1;

    const demandes = Array.isArray(req.body.articles) ? req.body.articles : null;
    if (!demandes) throw erreur(400, 'Liste des articles manquante.');
    const prixValide = (v, defaut) => {
      if (v === undefined || v === null || v === '') return defaut;
      const n = Math.round(Number(v));
      if (!(n >= 0)) throw erreur(400, 'Un des prix est invalide.');
      return n;
    };

    // Nouveaux articles : on lit leurs infos dans les produits de la boutique
    const nouveauxIds = [...new Set(demandes.filter((d) => !d.id && d.produit_taille_id).map((d) => Number(d.produit_taille_id)))];
    const infos = new Map();
    if (nouveauxIds.length) {
      const tailles = await ProduitTaille.findAll({
        where: { id: nouveauxIds },
        include: [{ model: ProduitVariante, attributes: ['id', 'image'], include: [{ model: Produit, attributes: ['id', 'nom', 'prix_normal', 'boutique_id'] }] }],
        transaction: t,
      });
      for (const x of tailles) if (x.ProduitVariante?.Produit?.boutique_id === boutique_id) infos.set(x.id, x);
    }

    const lignes = [];
    for (const d of demandes) {
      const quantite = Math.min(50, Math.max(1, Math.floor(Number(d.quantite) || 1)));
      if (d.id) {
        const a = parAncienId.get(Number(d.id));
        if (!a) throw erreur(400, "Un des articles n'appartient pas à cette réservation. Rechargez la page.");
        lignes.push({ produit_taille_id: a.produit_taille_id, nom: a.produit_nom, taille: a.taille, image: a.image, prix_normal: Number(a.prix_normal), prix: prixValide(d.prix, Number(a.prix)), quantite });
      } else {
        const x = infos.get(Number(d.produit_taille_id));
        if (!x) throw erreur(409, "Un des articles ajoutés n'existe plus dans les produits.");
        const normal = Math.round(Number(x.ProduitVariante.Produit.prix_normal));
        lignes.push({ produit_taille_id: x.id, nom: x.ProduitVariante.Produit.nom, taille: x.taille, image: x.ProduitVariante.image, prix_normal: normal, prix: prixValide(d.prix, normal), quantite });
      }
    }
    if (!lignes.length) throw erreur(400, 'Gardez au moins un article. Pour tout enlever, annulez la réservation.');

    // Stock : on remet ce qui était mis de côté, puis on retire la nouvelle liste (avec contrôle)
    if (stockBloque) {
      for (const a of anciens) if (a.produit_taille_id) await ProduitTaille.increment('quantite', { by: a.quantite, where: { id: a.produit_taille_id }, transaction: t });
      const total = new Map();
      for (const l of lignes) if (l.produit_taille_id) total.set(l.produit_taille_id, (total.get(l.produit_taille_id) || 0) + l.quantite);
      if (total.size) await bloquerStock(boutique_id, total, t);
    }

    await sequelize.query('DELETE FROM reservation_articles WHERE reservation_id = ?', { replacements: [resa.id], transaction: t });
    for (const l of lignes) {
      await sequelize.query('INSERT INTO reservation_articles (reservation_id, produit_taille_id, produit_nom, taille, image, prix_normal, prix, quantite) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        { replacements: [resa.id, l.produit_taille_id, l.nom, l.taille, l.image, l.prix_normal, l.prix, l.quantite], transaction: t });
    }
    const total = lignes.reduce((s, l) => s + l.prix * l.quantite, 0);
    const champ = (cle, max) => (req.body[cle] === undefined ? resa[cle] : (String(req.body[cle] || '').trim().slice(0, max) || null));
    const nom = champ('client_nom', 150) || resa.client_nom;
    const date = req.body.date_retrait_prevue === undefined ? resa.date_retrait_prevue
      : (/^\d{4}-\d{2}-\d{2}$/.test(String(req.body.date_retrait_prevue || '')) ? req.body.date_retrait_prevue : null);
    await sequelize.query('UPDATE reservations SET total = ?, client_nom = ?, client_telephone = ?, note = ?, date_retrait_prevue = ? WHERE id = ?',
      { replacements: [total, nom, champ('client_telephone', 50), champ('note', 255), date, resa.id], transaction: t });
    await t.commit();

    const [maj] = await charger(boutique_id, { id: resa.id });
    if (resa.compte_client_id) {
      const liste = lignes.map((l) => `• ${l.nom} T.${l.taille}${l.quantite > 1 ? ` ×${l.quantite}` : ''}`).join('\n');
      require('../utils/chat').messageSysteme(resa.compte_client_id, `✏️ Réservation ${resa.numero} modifiée par la boutique :\n${liste}\nTotal à payer au retrait : ${total.toLocaleString('fr-FR')} GNF.`).catch(() => {});
    }
    res.json(maj);
  } catch (e) {
    if (t) await t.rollback().catch(() => {});
    repondreErreur(res, e);
  }
};

// POST /api/reservations/:id/livraison { adresse, date_livraison, montant_livraison, livreur, note }
// La réservation part dans « Livraisons » (du jour par défaut). Les articles déjà mis de côté passent tels quels
// dans la livraison (pas de double retrait du stock) ; une réservation « À confirmer » retire le stock maintenant.
// Ensuite tout se gère dans Livraisons : « Livrée » → vente + reçu (et la réservation passe « Retirée ») ;
// « Annulée » → le stock revient (et la réservation passe « Annulée »).
exports.versLivraison = async (req, res) => {
  let t;
  try {
    const boutique_id = req.utilisateur.boutique_id;
    const { Livraison, LivraisonArticle } = require('../models');
    const stockLivraison = require('../utils/livraisonStock');
    t = await sequelize.transaction();
    const [resa] = await sequelize.query('SELECT * FROM reservations WHERE id = ? AND boutique_id = ? FOR UPDATE', { ...SELECT, replacements: [req.params.id, boutique_id], transaction: t });
    if (!resa) throw erreur(404, 'Réservation introuvable.');
    if (!['a_confirmer', 'en_attente'].includes(resa.statut)) throw erreur(400, resa.statut === 'en_livraison' ? 'Cette réservation est déjà en livraison.' : 'Cette réservation est déjà retirée ou annulée.');
    const articles = await sequelize.query('SELECT * FROM reservation_articles WHERE reservation_id = ? ORDER BY id', { ...SELECT, replacements: [resa.id], transaction: t });
    if (!articles.length) throw erreur(400, 'Cette réservation ne contient aucun article.');

    const jour = /^\d{4}-\d{2}-\d{2}$/.test(String(req.body.date_livraison || '')) ? req.body.date_livraison : new Date().toISOString().slice(0, 10);
    const prefixe = `LIV-${jour.replace(/-/g, '')}-`;
    const nb = await Livraison.count({ where: { boutique_id, numero: { [Op.like]: `${prefixe}%` } }, transaction: t });
    const dejaRetire = resa.statut === 'en_attente' && Number(resa.stock_bloque ?? 1) === 1;
    const total = articles.reduce((s, a) => s + Number(a.prix) * a.quantite, 0);
    const texte = (v, n) => (String(v || '').trim().slice(0, n) || null);
    const livraison = await Livraison.create({
      boutique_id,
      numero: `${prefixe}${String(nb + 1).padStart(3, '0')}`,
      date_livraison: jour,
      client_nom: resa.client_nom || 'Client',
      client_telephone: resa.client_telephone || null,
      adresse: texte(req.body.adresse, 255),
      article: articles.map((a) => a.produit_nom).join(' + ').slice(0, 200),
      taille: articles.map((a) => a.taille).filter(Boolean).join(', ').slice(0, 30) || null,
      image: articles.find((a) => a.image)?.image || null,
      montant_livraison: Math.max(0, Math.round(Number(req.body.montant_livraison) || 0)),
      montant_a_encaisser: total,
      livreur: texte(req.body.livreur, 100),
      note: texte(req.body.note, 255) || `Réservation ${resa.numero}${resa.note ? ` · ${resa.note}` : ''}`.slice(0, 255),
      cree_par: req.utilisateur.id,
    }, { transaction: t });
    await LivraisonArticle.bulkCreate(articles.map((a) => ({
      livraison_id: livraison.id, designation: a.produit_nom, taille: a.taille, image: a.image, produit_taille_id: a.produit_taille_id,
      quantite: a.quantite, prix: a.prix, prix_normal: a.prix_normal, stock_retire: dejaRetire && !!a.produit_taille_id,
    })), { transaction: t });
    if (!dejaRetire) await stockLivraison.retirerStock(livraison, t); // « À confirmer » : le stock est retiré maintenant (contrôle)
    await sequelize.query("UPDATE reservations SET statut = 'en_livraison', livraison_id = ?, traite_par = ?, date_traitement = NOW() WHERE id = ?",
      { replacements: [livraison.id, req.utilisateur.id, resa.id], transaction: t });
    await t.commit(); t = null;

    Notification.create({ boutique_id, utilisateur_id: req.utilisateur.id, type: 'livraison_nouvelle',
      message: `Réservation ${resa.numero} envoyée en livraison ${livraison.numero} pour ${livraison.client_nom}${livraison.adresse ? ` (${livraison.adresse})` : ''}.`.slice(0, 255) }).catch(() => {});
    if (resa.compte_client_id) {
      require('../utils/chat').messageSysteme(resa.compte_client_id, `🚚 Votre réservation ${resa.numero} va vous être livrée${livraison.adresse ? ` à ${livraison.adresse}` : ''}. À payer à la livraison : ${(total + Number(livraison.montant_livraison)).toLocaleString('fr-FR')} GNF.`).catch(() => {});
    }
    const [maj] = await charger(boutique_id, { id: resa.id });
    res.status(201).json({ reservation: maj, livraison: { id: livraison.id, numero: livraison.numero, date_livraison: jour } });
  } catch (e) {
    if (t) await t.rollback().catch(() => {});
    repondreErreur(res, e);
  }
};

// PUT /api/reservations/:id/prolonger { jours } — le client a appelé : on lui laisse plus de temps
exports.prolonger = async (req, res) => {
  try {
    const boutique_id = req.utilisateur.boutique_id;
    const jours = Math.min(30, Math.max(1, Math.floor(Number(req.body.jours) || 3)));
    const [resa] = await sequelize.query('SELECT id, statut FROM reservations WHERE id = ? AND boutique_id = ?', { ...SELECT, replacements: [req.params.id, boutique_id] });
    if (!resa) throw erreur(404, 'Réservation introuvable.');
    if (resa.statut !== 'en_attente') throw erreur(400, 'Seule une réservation mise de côté peut être prolongée.');
    await sequelize.query('UPDATE reservations SET date_expiration = DATE_ADD(GREATEST(NOW(), COALESCE(date_expiration, NOW())), INTERVAL ? DAY), rappel_envoye = 0 WHERE id = ?', { replacements: [jours, resa.id] });
    const [maj] = await charger(boutique_id, { id: resa.id });
    res.json(maj);
  } catch (e) { repondreErreur(res, e); }
};

exports.annuler = async (req, res) => {
  let t;
  try {
    const boutique_id = req.utilisateur.boutique_id;
    t = await sequelize.transaction();
    const [resa] = await sequelize.query('SELECT * FROM reservations WHERE id = ? AND boutique_id = ? FOR UPDATE', { ...SELECT, replacements: [req.params.id, boutique_id], transaction: t });
    if (!resa) throw erreur(404, 'Réservation introuvable.');
    if (!['en_attente', 'a_confirmer'].includes(resa.statut)) throw erreur(400, 'Seule une réservation en attente peut être annulée.');
    const articles = await sequelize.query('SELECT * FROM reservation_articles WHERE reservation_id = ?', { ...SELECT, replacements: [resa.id], transaction: t });
    for (const a of articles) {
      // Le stock n'est remis que s'il avait été retiré (pas pour une réservation en ligne non confirmée)
      if (a.produit_taille_id && Number(resa.stock_bloque ?? 1) === 1) await ProduitTaille.increment('quantite', { by: a.quantite, where: { id: a.produit_taille_id }, transaction: t });
    }
    await sequelize.query(
      "UPDATE reservations SET statut = 'annulee', motif = ?, traite_par = ?, date_traitement = NOW() WHERE id = ?",
      { replacements: [(req.body.motif || '').trim().slice(0, 255) || null, req.utilisateur.id, resa.id], transaction: t });
    await t.commit();
    const [maj] = await charger(boutique_id, { id: resa.id });
    if (resa.compte_client_id) require('../utils/chat').messageSysteme(resa.compte_client_id, `❌ Réservation ${resa.numero} annulée${maj.motif ? ` : ${maj.motif}` : ''}.`).catch(() => {});
    res.json(maj);
  } catch (e) {
    if (t) await t.rollback().catch(() => {});
    repondreErreur(res, e);
  }
};

module.exports.numeroReservation = numeroReservation;
module.exports.charger = charger;
module.exports.JOURS_RESERVATION = JOURS_RESERVATION;

// ------------------------------------------------------------ Reçu de réservation (PDF, partageable par WhatsApp)
const crypto = require('crypto');
const { Boutique } = require('../models');
const { envoyerRecuReservation } = require('../services/recuService');
const urlBase = (req) => `${req.headers['x-forwarded-proto'] || req.protocol}://${req.get('host')}`;

// GET /api/reservations/:id/recu — prépare le lien public du reçu
exports.recu = async (req, res) => {
  try {
    const [r] = await sequelize.query('SELECT id, numero, total, client_telephone, recu_token FROM reservations WHERE id = ? AND boutique_id = ?',
      { ...SELECT, replacements: [req.params.id, req.utilisateur.boutique_id] });
    if (!r) throw erreur(404, 'Réservation introuvable.');
    let token = r.recu_token;
    if (!token) {
      token = crypto.randomBytes(16).toString('hex'); // impossible à deviner
      await sequelize.query('UPDATE reservations SET recu_token = ? WHERE id = ?', { replacements: [token, r.id] });
    }
    res.json({ lien_public: `${urlBase(req)}/api/reservations/recu/${token}`, numero: r.numero, total: Math.round(Number(r.total)), client_telephone: r.client_telephone });
  } catch (e) { repondreErreur(res, e); }
};

// GET /api/reservations/recu/:token — le reçu (sans connexion, grâce au jeton secret) ; toujours à jour
exports.recuPublic = async (req, res) => {
  try {
    const [r] = await sequelize.query('SELECT id, boutique_id FROM reservations WHERE recu_token = ?', { ...SELECT, replacements: [String(req.params.token)] });
    if (!r) return res.status(404).send('Reçu introuvable.');
    const [complete] = await charger(r.boutique_id, { id: r.id });
    const boutique = await Boutique.findByPk(r.boutique_id);
    envoyerRecuReservation(complete, boutique, res);
  } catch (e) { res.status(500).send('Erreur serveur.'); }
};
