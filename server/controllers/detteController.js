const { Dette, PaiementDette, ProduitTaille, ProduitVariante, Produit, Notification } = require('../models');
const sequelize = require('../config/database');
const { Op } = require('sequelize');
const { avecSoldeDette } = require('../utils/soldes');
const { trouverOuCreerClient } = require('../utils/clients');

const INCLUS = [{ model: PaiementDette, as: 'paiements' }];
const nombre = (v) => (v === undefined || v === null || v === '' ? 0 : Number(v));

async function charger(id, boutique_id) {
  return Dette.findOne({ where: { id, boutique_id }, include: INCLUS });
}

// ------------------------------------------------------------ Articles pris à crédit (choisis dans le stock)
const SELECT = { type: sequelize.QueryTypes.SELECT };
const erreur = (code, message) => Object.assign(new Error(message), { code });

// Ajoute à chaque dette la liste de ses articles
async function avecArticles(dettes) {
  const liste = Array.isArray(dettes) ? dettes : [dettes];
  const ids = liste.map((d) => d.id).filter(Boolean);
  if (!ids.length) return dettes;
  const articles = await sequelize.query(`SELECT id, dette_id, produit_taille_id, produit_nom, taille, image, quantite, prix_normal, prix, ajoute_le FROM dette_articles WHERE dette_id IN (${ids.map(Number).join(',')}) ORDER BY id`, SELECT).catch(() => []);
  const resultat = liste.map((d) => ({ ...d, articles: articles.filter((a) => a.dette_id === d.id).map((a) => ({ ...a, prix: Math.round(Number(a.prix)), prix_normal: a.prix_normal == null ? null : Math.round(Number(a.prix_normal)) })) }));
  return Array.isArray(dettes) ? resultat : resultat[0];
}

// Vérifie le stock, le retire et enregistre les articles de la dette (dans la transaction)
async function enregistrerArticles(dette, demandes, boutique_id, transaction, { ajout = false } = {}) {
  const tailles = await ProduitTaille.findAll({
    where: { id: [...new Set(demandes.map((a) => a.produit_taille_id))] },
    include: [{ model: ProduitVariante, attributes: ['id', 'image'], include: [{ model: Produit, attributes: ['id', 'nom', 'prix_normal', 'boutique_id'] }] }],
    transaction, lock: transaction.LOCK.UPDATE,
  });
  const parId = new Map(tailles.filter((t) => t.ProduitVariante?.Produit?.boutique_id === boutique_id).map((t) => [t.id, t]));
  const total = new Map();
  for (const a of demandes) {
    if (!parId.has(a.produit_taille_id)) throw erreur(409, "Un des articles choisis n'existe plus dans le stock.");
    total.set(a.produit_taille_id, (total.get(a.produit_taille_id) || 0) + a.quantite);
  }
  for (const [id, qte] of total) {
    const t = parId.get(id);
    if (t.quantite < qte) throw erreur(409, `Stock insuffisant pour « ${t.ProduitVariante.Produit.nom} » taille ${t.taille} : ${Math.max(0, t.quantite)} disponible${t.quantite > 1 ? 's' : ''}.`);
  }
  const notifications = [];
  for (const [id, qte] of total) {
    const t = parId.get(id);
    await t.decrement('quantite', { by: qte, transaction });
    const reste = t.quantite - qte; const nom = t.ProduitVariante.Produit.nom;
    if (reste === 0) notifications.push({ boutique_id, type: 'rupture_stock', message: `Le produit "${nom}" (taille ${t.taille}) est en rupture de stock (pris à crédit).` });
    else if (reste <= t.seuil_alerte) notifications.push({ boutique_id, type: 'stock_faible', message: `Le stock du produit "${nom}" (taille ${t.taille}) est faible (${reste} restant(s)).` });
  }
  if (notifications.length) await Notification.bulkCreate(notifications, { transaction });
  for (const a of demandes) {
    const t = parId.get(a.produit_taille_id);
    const normal = Math.round(Number(t.ProduitVariante.Produit.prix_normal));
    await sequelize.query(`INSERT INTO dette_articles (dette_id, produit_taille_id, produit_nom, taille, image, quantite, prix_normal, prix, stock_retire${ajout ? ', ajoute_le' : ''}) VALUES (?,?,?,?,?,?,?,?,1${ajout ? ', NOW()' : ''})`,
      { replacements: [dette.id, t.id, t.ProduitVariante.Produit.nom, t.taille, t.ProduitVariante.image, a.quantite, normal, a.prix ?? normal], transaction });
  }
}

// GET /api/dettes?statut=en_cours|soldee|toutes&q=&tri=reste|date
exports.lister = async (req, res) => {
  try {
    const boutique_id = req.utilisateur.boutique_id;
    const { statut = 'en_cours', tri = 'reste' } = req.query;
    const q = (req.query.q || '').trim();

    const where = { boutique_id };
    if (q) where[Op.or] = [{ personne_nom: { [Op.like]: `%${q}%` } }, { telephone: { [Op.like]: `%${q}%` } }];

    const toutes = await avecArticles((await Dette.findAll({ where, include: INCLUS, order: [['date_dette', 'DESC']] })).map(avecSoldeDette));

    let dettes = toutes;
    if (statut === 'en_cours') dettes = toutes.filter((d) => !d.soldee);
    else if (statut === 'soldee') dettes = toutes.filter((d) => d.soldee);

    dettes.sort(tri === 'date'
      ? (a, b) => String(a.date_dette).localeCompare(String(b.date_dette))   // les plus anciennes d'abord
      : (a, b) => b.reste - a.reste);                                         // les plus grosses d'abord

    const enCours = toutes.filter((d) => !d.soldee);
    res.json({
      dettes,
      resume: {
        total_restant: enCours.reduce((a, d) => a + d.reste, 0),
        nombre_en_cours: enCours.length,
        nombre_en_retard: enCours.filter((d) => d.en_retard).length,
      },
    });
  } catch (error) {
    res.status(500).json({ message: 'Erreur serveur.', erreur: error.message });
  }
};

// POST /api/dettes
exports.creer = async (req, res) => {
  let t;
  try {
    const boutique_id = req.utilisateur.boutique_id;
    const { client_id, personne_nom, telephone, date_dette, date_echeance, observation } = req.body;
    // Articles pris à crédit (choisis dans le stock) : le montant de la dette est la somme de leurs prix
    const articles = (Array.isArray(req.body.articles) ? req.body.articles : [])
      .map((a) => ({ produit_taille_id: Number(a.produit_taille_id), quantite: Math.min(20, Math.max(1, Math.floor(Number(a.quantite) || 1))), prix: a.prix === '' || a.prix == null ? null : Math.max(0, Math.round(Number(a.prix))), nom: a.nom, taille: a.taille }))
      .filter((a) => a.produit_taille_id);
    if (articles.some((a) => a.prix === null)) return res.status(400).json({ message: 'Indiquez le prix de chaque article.' });
    const montant_initial = articles.length ? articles.reduce((s, a) => s + a.prix * a.quantite, 0) : nombre(req.body.montant_initial);
    const motif = req.body.motif || (articles.length ? articles.map((a) => `${a.nom || 'Article'}${a.taille ? ` T.${a.taille}` : ''}${a.quantite > 1 ? ` ×${a.quantite}` : ''}`).join(', ').slice(0, 255) : null);

    if (!(montant_initial > 0)) return res.status(400).json({ message: 'Le montant doit être supérieur à 0.' });
    const client = await trouverOuCreerClient(boutique_id, { client_id, nom: personne_nom, telephone });
    if (!client) return res.status(400).json({ message: 'Indiquez le nom de la personne.' });

    t = await sequelize.transaction();
    const dette = await Dette.create({
      boutique_id,
      client_id: client.id,
      personne_nom: client.nom,
      telephone: telephone || client.telephone || null,
      motif,
      montant_initial,
      date_dette: date_dette || new Date().toISOString().slice(0, 10),
      date_echeance: date_echeance || null,
      observation,
    }, { transaction: t });
    if (articles.length) await enregistrerArticles(dette, articles, boutique_id, t); // le stock est retiré
    await t.commit(); t = null;
    res.status(201).json(await avecArticles(avecSoldeDette(await charger(dette.id, boutique_id))));
  } catch (error) {
    if (t) await t.rollback().catch(() => {});
    if (error.code && error.code < 500) return res.status(error.code).json({ message: error.message });
    res.status(500).json({ message: 'Erreur serveur.', erreur: error.message });
  }
};

// PUT /api/dettes/:id
exports.modifier = async (req, res) => {
  try {
    const boutique_id = req.utilisateur.boutique_id;
    const dette = await charger(req.params.id, boutique_id);
    if (!dette) return res.status(404).json({ message: 'Dette introuvable.' });

    const champs = {};
    ['personne_nom', 'telephone', 'motif', 'date_echeance', 'observation'].forEach((k) => {
      if (req.body[k] !== undefined) champs[k] = req.body[k] === '' ? null : req.body[k];
    });
    if (req.body.montant_initial !== undefined) {
      const montant = nombre(req.body.montant_initial);
      if (!(montant > 0)) return res.status(400).json({ message: 'Le montant doit être supérieur à 0.' });
      champs.montant_initial = montant;
    }
    await dette.update(champs);
    res.json(avecSoldeDette(await charger(dette.id, boutique_id)));
  } catch (error) {
    res.status(500).json({ message: 'Erreur serveur.', erreur: error.message });
  }
};

// PUT /api/dettes/:id/contenu — modifier ce que doit la personne :
// { montant_depart, articles: [{ id, quantite, prix }] (absents = retirés, remis en stock),
//   ajouts_stock: [{ produit_taille_id, quantite, prix }] (retirés du stock), ajouts_montant: [{ montant, motif }],
//   personne_nom, telephone, date_echeance, observation }
// Le montant de la dette = montant de départ (sans article) + somme des articles.
exports.modifierContenu = async (req, res) => {
  let t;
  try {
    const boutique_id = req.utilisateur.boutique_id;
    t = await sequelize.transaction();
    const dette = await Dette.findOne({ where: { id: req.params.id, boutique_id }, include: INCLUS, transaction: t, lock: t.LOCK.UPDATE });
    if (!dette) throw erreur(404, 'Dette introuvable.');
    const anciens = await sequelize.query('SELECT * FROM dette_articles WHERE dette_id = ?', { ...SELECT, replacements: [dette.id], transaction: t });
    const sommeAnciens = anciens.reduce((s, a) => s + Number(a.prix) * a.quantite, 0);
    const prix = (v, defaut) => {
      if (v === undefined || v === null || v === '') return defaut;
      const n = Math.round(Number(v));
      if (!(n >= 0)) throw erreur(400, 'Un des prix est invalide.');
      return n;
    };

    const depart = req.body.montant_depart === undefined ? Math.max(0, Number(dette.montant_initial) - sommeAnciens) : prix(req.body.montant_depart, 0);

    // Articles déjà dans la dette : retirés, quantité ou prix changés
    const gardes = new Map((Array.isArray(req.body.articles) ? req.body.articles : anciens).map((a) => [Number(a.id), a]));
    for (const a of anciens) {
      const g = gardes.get(a.id);
      const remettre = (qte) => (a.produit_taille_id && Number(a.stock_retire) === 1 && qte > 0
        ? ProduitTaille.increment('quantite', { by: qte, where: { id: a.produit_taille_id }, transaction: t }) : null);
      if (!g) { // retiré de la dette → remis en stock
        await remettre(a.quantite);
        await sequelize.query('DELETE FROM dette_articles WHERE id = ?', { replacements: [a.id], transaction: t });
        continue;
      }
      const quantite = Math.min(50, Math.max(1, Math.floor(Number(g.quantite) || a.quantite)));
      const delta = quantite - a.quantite;
      if (delta < 0) await remettre(-delta);
      if (delta > 0 && a.produit_taille_id && Number(a.stock_retire) === 1) {
        const taille = await ProduitTaille.findByPk(a.produit_taille_id, { transaction: t, lock: t.LOCK.UPDATE });
        if (!taille || taille.quantite < delta) throw erreur(409, `Stock insuffisant pour ajouter ${delta} « ${a.produit_nom} » taille ${a.taille} : ${Math.max(0, taille?.quantite || 0)} disponible(s).`);
        await taille.decrement('quantite', { by: delta, transaction: t });
      }
      await sequelize.query('UPDATE dette_articles SET quantite = ?, prix = ? WHERE id = ?', { replacements: [quantite, prix(g.prix, Number(a.prix)), a.id], transaction: t });
    }

    // Nouveaux articles pris à crédit (choisis dans le stock)
    const ajoutsStock = (Array.isArray(req.body.ajouts_stock) ? req.body.ajouts_stock : [])
      .map((a) => ({ produit_taille_id: Number(a.produit_taille_id), quantite: Math.min(20, Math.max(1, Math.floor(Number(a.quantite) || 1))), prix: a.prix === '' || a.prix == null ? null : prix(a.prix, 0) }))
      .filter((a) => a.produit_taille_id);
    if (ajoutsStock.some((a) => a.prix === null)) throw erreur(400, 'Indiquez le prix de chaque article ajouté.');
    if (ajoutsStock.length) await enregistrerArticles(dette, ajoutsStock, boutique_id, t, { ajout: true });

    // Montants ajoutés sans article (ex. : argent prêté, autre achat)
    for (const m of (Array.isArray(req.body.ajouts_montant) ? req.body.ajouts_montant : [])) {
      const montant = prix(m.montant, 0);
      if (!(montant > 0)) continue;
      await sequelize.query("INSERT INTO dette_articles (dette_id, produit_taille_id, produit_nom, taille, image, quantite, prix_normal, prix, stock_retire, ajoute_le) VALUES (?, NULL, ?, NULL, NULL, 1, NULL, ?, 0, NOW())",
        { replacements: [dette.id, String(m.motif || '').trim().slice(0, 200) || 'Ajout à la dette', montant], transaction: t });
    }

    const [{ somme }] = await sequelize.query('SELECT COALESCE(SUM(prix * quantite), 0) AS somme FROM dette_articles WHERE dette_id = ?', { ...SELECT, replacements: [dette.id], transaction: t });
    const montant = Math.round(depart + Number(somme));
    if (!(montant > 0)) throw erreur(400, 'La dette ne peut pas être à 0. Pour tout effacer, supprimez la dette.');
    const paye = (dette.paiements || []).reduce((s, p) => s + Number(p.montant), 0);
    if (montant < paye) throw erreur(400, `La personne a déjà versé ${paye.toLocaleString('fr-FR')} GNF : la dette ne peut pas être plus petite.`);

    const champs = { montant_initial: montant };
    ['personne_nom', 'telephone', 'date_echeance', 'observation', 'motif'].forEach((k) => {
      if (req.body[k] !== undefined) champs[k] = req.body[k] === '' ? null : String(req.body[k]).slice(0, 255);
    });
    if (champs.personne_nom === null) delete champs.personne_nom;
    await dette.update(champs, { transaction: t });
    await t.commit(); t = null;
    res.json(await avecArticles(avecSoldeDette(await charger(dette.id, boutique_id))));
  } catch (error) {
    if (t) await t.rollback().catch(() => {});
    if (error.code && error.code < 500) return res.status(error.code).json({ message: error.message });
    res.status(500).json({ message: 'Erreur serveur.', erreur: error.message });
  }
};

// POST /api/dettes/:id/paiements
exports.ajouterPaiement = async (req, res) => {
  try {
    const boutique_id = req.utilisateur.boutique_id;
    const dette = await charger(req.params.id, boutique_id);
    if (!dette) return res.status(404).json({ message: 'Dette introuvable.' });

    const montant = nombre(req.body.montant);
    if (!(montant > 0)) return res.status(400).json({ message: 'Le montant doit être supérieur à 0.' });
    const { reste } = avecSoldeDette(dette);
    if (montant > reste) return res.status(400).json({ message: `Le montant dépasse le reste dû (${reste.toLocaleString('fr-FR')} GNF).` });

    await PaiementDette.create({ dette_id: dette.id, montant, note: req.body.note || null });
    res.status(201).json(avecSoldeDette(await charger(dette.id, boutique_id)));
  } catch (error) {
    res.status(500).json({ message: 'Erreur serveur.', erreur: error.message });
  }
};

// DELETE /api/dettes/:id/paiements/:paiementId
exports.supprimerPaiement = async (req, res) => {
  try {
    const boutique_id = req.utilisateur.boutique_id;
    const dette = await charger(req.params.id, boutique_id);
    if (!dette) return res.status(404).json({ message: 'Dette introuvable.' });
    const paiement = await PaiementDette.findOne({ where: { id: req.params.paiementId, dette_id: dette.id } });
    if (!paiement) return res.status(404).json({ message: 'Paiement introuvable.' });
    await paiement.destroy();
    res.json(avecSoldeDette(await charger(dette.id, boutique_id)));
  } catch (error) {
    res.status(500).json({ message: 'Erreur serveur.', erreur: error.message });
  }
};

// DELETE /api/dettes/:id
exports.supprimer = async (req, res) => {
  let t;
  try {
    const dette = await Dette.findOne({ where: { id: req.params.id, boutique_id: req.utilisateur.boutique_id } });
    if (!dette) return res.status(404).json({ message: 'Dette introuvable.' });
    t = await sequelize.transaction();
    // Dette supprimée (erreur de saisie, articles rendus) : les articles reviennent en stock
    const articles = await sequelize.query('SELECT * FROM dette_articles WHERE dette_id = ? AND stock_retire = 1', { ...SELECT, replacements: [dette.id], transaction: t }).catch(() => []);
    for (const a of articles) if (a.produit_taille_id) await ProduitTaille.increment('quantite', { by: a.quantite, where: { id: a.produit_taille_id }, transaction: t });
    await sequelize.query('DELETE FROM dette_articles WHERE dette_id = ?', { replacements: [dette.id], transaction: t }).catch(() => {});
    await dette.destroy({ transaction: t });
    await t.commit();
    res.json({ message: articles.length ? 'Dette supprimée : les articles sont remis en stock.' : 'Dette supprimée.' });
  } catch (error) {
    if (t) await t.rollback().catch(() => {});
    res.status(500).json({ message: 'Erreur serveur.', erreur: error.message });
  }
};
