const { Op } = require('sequelize');
const { sequelize, Livraison, LivraisonArticle, Utilisateur, Notification } = require('../models');
const { enregistrerVenteEnLigne, annulerVenteEnLigne } = require('../utils/venteEnLigne');
const stock = require('../utils/livraisonStock'); // articles choisis dans le stock : stock retenu + vente à la validation

// Livraisons issues de Koloun Boutique : référence de la commande et vente enregistrée (pour l'affichage)
async function avecCommandesEnLigne(liste) {
  const ids = liste.map((l) => l.id);
  if (!ids.length) return liste;
  const lignes = await sequelize.query(
    `SELECT c.livraison_id, c.reference, c.total_final, c.vente_id, v.numero_recu
     FROM boutique_commandes c LEFT JOIN ventes v ON v.id = c.vente_id WHERE c.livraison_id IN (${ids.map(Number).join(',')})`,
    { type: sequelize.QueryTypes.SELECT }).catch(() => []);
  const parLivraison = new Map(lignes.map((c) => [c.livraison_id, c]));
  // Livraisons avec des articles du stock : montant des articles et vente créée à la validation
  const ventes = liste.some((l) => l.vente_id)
    ? new Map((await sequelize.query(`SELECT id, numero_recu FROM ventes WHERE id IN (${liste.filter((l) => l.vente_id).map((l) => Number(l.vente_id)).join(',')})`, { type: sequelize.QueryTypes.SELECT })).map((v) => [v.id, v.numero_recu]))
    : new Map();
  return liste.map((l) => {
    const c = parLivraison.get(l.id);
    if (c) return { ...l, commande_en_ligne: { reference: c.reference, montant_articles: Math.round(Number(c.total_final)), vente_id: c.vente_id, numero_recu: c.numero_recu } };
    const duStock = (l.articles || []).filter((a) => a.produit_taille_id);
    if (!duStock.length) return l;
    return { ...l, vente_stock: { montant_articles: duStock.reduce((s, a) => s + Math.round(Number(a.prix ?? 0)) * Number(a.quantite || 1), 0), vente_id: l.vente_id || null, numero_recu: ventes.get(l.vente_id) || null } };
  });
}

const nombre = (v) => { const n = Number(String(v ?? '').replace(/\s/g, '')); return Number.isFinite(n) ? n : 0; };
const jourValide = (j) => (/^\d{4}-\d{2}-\d{2}$/.test(j || '') ? j : new Date().toISOString().slice(0, 10));

// Lit les lignes d'articles envoyées par le formulaire : [{ designation, taille, image? }] ; la photo de la ligne i est le fichier « image_i »
function lignesArticles(req) {
  let lignes = [];
  try { lignes = JSON.parse(req.body.articles || '[]'); } catch { lignes = []; }
  const fichiers = {};
  (req.files || []).forEach((f) => { fichiers[f.fieldname] = f.path; });
  return lignes
    .map((l, i) => ({
      designation: String(l.designation || '').trim(),
      taille: String(l.taille || '').trim() || null,
      image: fichiers[`image_${i}`] || (l.image ? String(l.image) : null),
      produit_taille_id: Number(l.produit_taille_id) || null,
      quantite: Math.min(20, Math.max(1, Math.floor(Number(l.quantite) || 1))),
      prix: l.produit_taille_id && l.prix !== undefined && l.prix !== '' && l.prix !== null ? Math.max(0, Math.round(nombre(l.prix))) : null,
    }))
    .filter((l) => l.designation || l.taille || l.image) // une ligne vide est ignorée ; nom, taille et photo sont facultatifs
    .map((l) => ({ ...l, designation: l.designation || 'Article' }));
}

// Articles du stock : on vérifie qu'ils existent (dans cette boutique) et on garde leur prix normal
async function completerLignes(lignes, boutique_id, transaction) {
  const ids = lignes.filter((l) => l.produit_taille_id).map((l) => l.produit_taille_id);
  if (!ids.length) return lignes;
  const infos = await sequelize.query(`SELECT t.id, t.taille, p.nom, p.prix_normal FROM produit_tailles t JOIN produit_variantes v ON v.id = t.produit_variante_id
    JOIN produits p ON p.id = v.produit_id WHERE t.id IN (${ids.map(Number).join(',')}) AND p.boutique_id = ?`, { type: sequelize.QueryTypes.SELECT, replacements: [boutique_id], transaction });
  const parId = new Map(infos.map((x) => [x.id, x]));
  return lignes.map((l) => {
    if (!l.produit_taille_id) return { ...l, prix: null };
    const x = parId.get(l.produit_taille_id);
    if (!x) throw Object.assign(new Error(`« ${l.designation} » n'existe plus dans le stock.`), { code: 409 });
    const normal = Math.round(Number(x.prix_normal));
    return { ...l, designation: l.designation || x.nom, taille: l.taille || x.taille, prix_normal: normal, prix: l.prix ?? normal };
  });
}
// Montant à encaisser : la somme des prix des articles du stock (sinon le montant saisi)
const montantArticles = (lignes) => lignes.filter((l) => l.produit_taille_id).reduce((s, l) => s + Number(l.prix || 0) * l.quantite, 0);

// Anciennes livraisons (sans lignes) : on fabrique une ligne à partir des champs d'origine
function avecArticles(l) {
  const j = l.toJSON();
  if (!j.articles || j.articles.length === 0) j.articles = [{ id: 0, designation: j.article, taille: j.taille, image: j.image }];
  return j;
}

// Résumé stocké sur la livraison (recherches, anciennes pages)
const resume = (lignes) => ({
  article: lignes.map((l) => l.designation).join(' + ').slice(0, 200),
  taille: lignes.map((l) => l.taille).filter(Boolean).join(', ').slice(0, 30) || null,
  image: lignes.find((l) => l.image)?.image || null,
});

// Notification dans l'application + alerte sur les téléphones des autres utilisateurs (sans bloquer la réponse)
function prevenir(req, type, message) {
  Notification.create({ boutique_id: req.utilisateur.boutique_id, utilisateur_id: req.utilisateur.id, type, message: message.slice(0, 255) })
    .catch((e) => console.error('Notification livraison :', e.message));
}

const INCLUS = [
  { model: LivraisonArticle, as: 'articles', required: false },
  { model: Utilisateur, as: 'createur', attributes: ['id', 'nom', 'prenom'], required: false },
  { model: Utilisateur, as: 'validateur', attributes: ['id', 'nom', 'prenom'], required: false },
];

// GET /api/livraisons?jour=AAAA-MM-JJ -- toutes les livraisons du jour + celles encore « en cours » des jours passés
exports.lister = async (req, res) => {
  try {
    const boutique_id = req.utilisateur.boutique_id;
    const jour = jourValide(req.query.jour);
    const aujourdhui = new Date().toISOString().slice(0, 10);
    const where = { boutique_id, [Op.or]: [{ date_livraison: jour }] };
    if (jour >= aujourdhui) where[Op.or].push({ statut: 'en_cours', date_livraison: { [Op.lt]: jour } });
    const livraisons = await Livraison.findAll({ where, include: INCLUS, order: [['statut', 'ASC'], ['created_at', 'DESC'], [{ model: LivraisonArticle, as: 'articles' }, 'id', 'ASC']] });
    res.json(await avecCommandesEnLigne(livraisons.map(avecArticles)));
  } catch (error) {
    res.status(500).json({ message: 'Erreur serveur.', erreur: error.message });
  }
};

// POST /api/livraisons (multipart : articles = JSON [{designation, taille}], photos image_0, image_1…) -- tous les utilisateurs
exports.creer = async (req, res) => {
  let t;
  try {
    const boutique_id = req.utilisateur.boutique_id;
    const { client_nom, client_telephone, adresse, livreur, note } = req.body;
    t = await sequelize.transaction();
    const lignes = await completerLignes(lignesArticles(req), boutique_id, t);
    if (lignes.length === 0) return res.status(400).json({ message: "Ajoutez au moins un article (nom, taille ou photo)." });
    const date_livraison = jourValide(req.body.date_livraison);

    const prefixe = `LIV-${date_livraison.replace(/-/g, '')}-`;
    const nb = await Livraison.count({ where: { boutique_id, numero: { [Op.like]: `${prefixe}%` } } });
    const livraison = await Livraison.create({
      boutique_id,
      numero: `${prefixe}${String(nb + 1).padStart(3, '0')}`,
      date_livraison,
      client_nom: (client_nom || '').trim() || 'Client',
      client_telephone: client_telephone || null,
      adresse: adresse || null,
      ...resume(lignes),
      montant_livraison: Math.max(0, nombre(req.body.montant_livraison)),
      montant_a_encaisser: lignes.some((l) => l.produit_taille_id) ? montantArticles(lignes) : Math.max(0, nombre(req.body.montant_a_encaisser)),
      livreur: livreur || null,
      note: note || null,
      cree_par: req.utilisateur.id,
    }, { transaction: t });
    await LivraisonArticle.bulkCreate(lignes.map((l) => ({ ...l, livraison_id: livraison.id, stock_retire: false })), { transaction: t });
    await stock.retirerStock(livraison, t); // la taille n'est plus disponible ailleurs
    await t.commit(); t = null;
    prevenir(req, 'livraison_nouvelle', `Nouvelle livraison ${livraison.numero} : ${livraison.article} pour ${livraison.client_nom}${livraison.adresse ? ` (${livraison.adresse})` : ''}.`);
    res.status(201).json(avecArticles(await Livraison.findByPk(livraison.id, { include: INCLUS })));
  } catch (error) {
    if (t) await t.rollback().catch(() => {});
    if (error.code && error.code < 500) return res.status(error.code).json({ message: error.message });
    res.status(500).json({ message: 'Erreur serveur.', erreur: error.message });
  }
};

// PUT /api/livraisons/:id -- modifier une livraison encore en cours
exports.modifier = async (req, res) => {
  let t;
  try {
    const l = await Livraison.findOne({ where: { id: req.params.id, boutique_id: req.utilisateur.boutique_id } });
    if (!l) return res.status(404).json({ message: 'Livraison introuvable.' });
    if (l.statut !== 'en_cours' && req.utilisateur.role !== 'admin') return res.status(400).json({ message: 'Cette livraison est déjà clôturée.' });
    const b = req.body;
    t = await sequelize.transaction();
    const lignes = await completerLignes(lignesArticles(req), req.utilisateur.boutique_id, t);
    if (lignes.length === 0) { await t.rollback(); return res.status(400).json({ message: 'Ajoutez au moins un article (nom, taille ou photo).' }); }
    const avaitStock = (await stock.lignesStock(l.id, t)).length > 0;
    if (l.statut !== 'en_cours' && (avaitStock || lignes.some((x) => x.produit_taille_id))) {
      await t.rollback();
      return res.status(400).json({ message: 'Remettez d\'abord la livraison « à livrer » pour changer des articles du stock.' });
    }
    await stock.rendreStock(l.id, t); // l'ancien choix revient en stock, puis le nouveau est retiré
    await l.update({
      client_nom: (b.client_nom ?? l.client_nom ?? '').trim() || 'Client',
      client_telephone: b.client_telephone ?? l.client_telephone,
      adresse: b.adresse ?? l.adresse,
      ...resume(lignes),
      date_livraison: b.date_livraison ? jourValide(b.date_livraison) : l.date_livraison,
      montant_livraison: b.montant_livraison !== undefined ? Math.max(0, nombre(b.montant_livraison)) : l.montant_livraison,
      montant_a_encaisser: lignes.some((x) => x.produit_taille_id) ? montantArticles(lignes)
        : b.montant_a_encaisser !== undefined ? Math.max(0, nombre(b.montant_a_encaisser)) : l.montant_a_encaisser,
      livreur: b.livreur ?? l.livreur,
      note: b.note ?? l.note,
    }, { transaction: t });
    await LivraisonArticle.destroy({ where: { livraison_id: l.id }, transaction: t });
    await LivraisonArticle.bulkCreate(lignes.map((x) => ({ ...x, livraison_id: l.id, stock_retire: false })), { transaction: t });
    if (l.statut !== 'annulee') await stock.retirerStock(l, t);
    await t.commit(); t = null;
    const [maj] = await avecCommandesEnLigne([avecArticles(await Livraison.findByPk(l.id, { include: INCLUS }))]);
    res.json(maj);
  } catch (error) {
    if (t) await t.rollback().catch(() => {});
    if (error.code && error.code < 500) return res.status(error.code).json({ message: error.message });
    res.status(500).json({ message: 'Erreur serveur.', erreur: error.message });
  }
};

// Commande en ligne livrée et payée → événement « VenteConfirmee » envoyé à Meta (une seule fois)
async function venteConfirmeeMeta(livraisonId) {
  const metaCapi = require('../services/metaCapi');
  if (!metaCapi.actif()) return;
  const [c] = await sequelize.query(
    `SELECT c.id, c.reference, c.client_nom, c.client_telephone, c.total_final, c.compte_client_id, c.meta_suivi, cc.email
     FROM boutique_commandes c LEFT JOIN comptes_clients cc ON cc.id = c.compte_client_id WHERE c.livraison_id = ? LIMIT 1`,
    { replacements: [livraisonId], type: sequelize.QueryTypes.SELECT });
  if (!c) return; // livraison saisie à la main : pas une commande du site
  const lignes = await sequelize.query('SELECT produit_id, special_id, quantite FROM boutique_commande_lignes WHERE commande_id = ?',
    { replacements: [c.id], type: sequelize.QueryTypes.SELECT });
  let suivi = {};
  try { suivi = JSON.parse(c.meta_suivi || '{}') || {}; } catch { /* ancien format */ }
  await metaCapi.venteConfirmee({
    reference: c.reference, total: Number(c.total_final) || 0, suivi, lignes,
    client: { telephone: c.client_telephone, email: c.email, nom: c.client_nom, compteId: c.compte_client_id },
  });
}

// PUT /api/livraisons/:id/statut  { statut: 'livree' | 'annulee' | 'en_cours', motif, moyen_paiement_id }
// Commande en ligne marquée « Livrée » → la vente est enregistrée automatiquement (stock + caisse).
// Remise « à livrer » ou annulée après coup → cette vente est supprimée et le stock restauré.
exports.changerStatut = async (req, res) => {
  let t;
  try {
    const { statut, motif } = req.body;
    if (!['livree', 'annulee', 'en_cours'].includes(statut)) return res.status(400).json({ message: 'Statut invalide.' });
    const l = await Livraison.findOne({ where: { id: req.params.id, boutique_id: req.utilisateur.boutique_id } });
    if (!l) return res.status(404).json({ message: 'Livraison introuvable.' });
    // Seul l'administrateur peut rouvrir une livraison déjà validée
    if (statut === 'en_cours' && req.utilisateur.role !== 'admin') return res.status(403).json({ message: "Seul l'administrateur peut remettre une livraison en cours." });
    if (statut !== 'en_cours' && l.statut !== 'en_cours' && req.utilisateur.role !== 'admin') return res.status(400).json({ message: 'Cette livraison est déjà validée.' });
    if (statut === 'annulee' && !(motif || '').trim()) return res.status(400).json({ message: "Indiquez le motif de l'annulation." });

    const etaitLivree = l.statut === 'livree';
    t = await sequelize.transaction();
    let vente = null;
    // Articles du stock : retenus tant que la livraison n'est pas annulée
    if (l.statut === 'annulee' && statut !== 'annulee') await stock.retirerStock(l, t);
    if (statut === 'livree' && !etaitLivree) {
      vente = await enregistrerVenteEnLigne(l, { utilisateur_id: req.utilisateur.id, moyen_paiement_id: req.body.moyen_paiement_id }, t)
        || await stock.creerVente(l, { utilisateur_id: req.utilisateur.id, moyen_paiement_id: req.body.moyen_paiement_id }, t);
    }
    if (etaitLivree && statut !== 'livree') { await annulerVenteEnLigne(l, t); await stock.supprimerVente(l, t); }
    if (statut === 'annulee' && l.statut !== 'annulee') await stock.rendreStock(l.id, t); // la taille revient en stock
    await l.update({
      statut,
      motif: statut === 'annulee' ? motif.trim().slice(0, 255) : null,
      valide_par: statut === 'en_cours' ? null : req.utilisateur.id,
      date_validation: statut === 'en_cours' ? null : new Date(),
    }, { transaction: t });
    await t.commit();

    if (statut === 'livree' && !etaitLivree) venteConfirmeeMeta(l.id).catch(() => {}); // Meta API Conversions
    // Réservation envoyée en livraison : elle suit le statut de la livraison
    const statutResa = { livree: 'retiree', annulee: 'annulee', en_cours: 'en_livraison' }[statut];
    sequelize.query(`UPDATE reservations SET statut = ?, vente_id = ?, motif = ${statut === 'annulee' ? '?' : 'motif'}, date_traitement = NOW()
      WHERE livraison_id = ? AND statut IN ('en_livraison', 'retiree', 'annulee')`,
    { replacements: [statutResa, statut === 'livree' ? (vente?.id || l.vente_id || null) : null, ...(statut === 'annulee' ? [`Livraison annulée : ${l.motif || ''}`.slice(0, 255)] : []), l.id] }).catch(() => {});
    if (statut !== 'en_cours') {
      prevenir(req, statut === 'livree' ? 'livraison_livree' : 'livraison_annulee',
        statut === 'livree' ? `Livraison ${l.numero} effectuée : ${l.article} pour ${l.client_nom}.${vente ? ` Vente ${vente.numero_recu} enregistrée.` : ''}` : `Livraison ${l.numero} annulée (${l.motif}) : ${l.article} pour ${l.client_nom}.`);
    }
    const [maj] = await avecCommandesEnLigne([avecArticles(await Livraison.findByPk(l.id, { include: INCLUS }))]);
    res.json(maj);
  } catch (error) {
    if (t) await t.rollback().catch(() => {});
    if (error.code && error.code < 500) return res.status(error.code).json({ message: error.message });
    res.status(500).json({ message: 'Erreur serveur.', erreur: error.message });
  }
};

// DELETE /api/livraisons/:id -- administrateur
exports.supprimer = async (req, res) => {
  let t;
  try {
    const l = await Livraison.findOne({ where: { id: req.params.id, boutique_id: req.utilisateur.boutique_id } });
    if (!l) return res.status(404).json({ message: 'Livraison introuvable.' });
    t = await sequelize.transaction();
    // Pas encore livrée : les articles du stock reviennent en stock (une livraison livrée garde sa vente)
    if (l.statut !== 'livree') await stock.rendreStock(l.id, t);
    await LivraisonArticle.destroy({ where: { livraison_id: l.id }, transaction: t });
    await l.destroy({ transaction: t });
    await t.commit();
    res.json({ message: 'Livraison supprimée.' });
  } catch (error) {
    if (t) await t.rollback().catch(() => {});
    res.status(500).json({ message: 'Erreur serveur.', erreur: error.message });
  }
};
