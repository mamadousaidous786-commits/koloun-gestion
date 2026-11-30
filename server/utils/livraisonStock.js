// ============================================================
// LIVRAISONS SAISIES DANS KOLOUN GESTION avec des articles choisis dans le stock
// - Dès l'enregistrement, la taille est retirée du stock (elle ne peut plus être vendue ailleurs).
// - Livraison annulée ou supprimée → la taille revient en stock.
// - Livraison validée (« Livrée ») → la vente est créée automatiquement (reçu, caisse), au prix de chaque article.
// - Remise « à livrer » → la vente est supprimée (la taille reste réservée pour la livraison).
// ============================================================
const sequelize = require('../config/database');
const { Vente, DetailVente, ProduitTaille, ProduitVariante, Produit, Recu, Notification } = require('../models');
const { numeroRecu, moyenValide } = require('./venteEnLigne');

const SELECT = { type: sequelize.QueryTypes.SELECT };
const erreur = (code, message) => Object.assign(new Error(message), { code });

const lignesStock = (livraisonId, transaction) => sequelize.query(
  'SELECT * FROM livraison_articles WHERE livraison_id = ? AND produit_taille_id IS NOT NULL ORDER BY id',
  { ...SELECT, replacements: [livraisonId], transaction });

async function taillesVerrouillees(ids, transaction) {
  const tailles = await ProduitTaille.findAll({
    where: { id: [...new Set(ids.map(Number))] },
    include: [{ model: ProduitVariante, attributes: ['id'], include: [{ model: Produit, attributes: ['id', 'nom', 'prix_normal'] }] }],
    transaction, lock: transaction.LOCK.UPDATE,
  });
  return new Map(tailles.map((t) => [t.id, t]));
}

// Retire du stock les articles pas encore retirés (contrôle de disponibilité + alertes de stock)
async function retirerStock(livraison, transaction) {
  const lignes = (await lignesStock(livraison.id, transaction)).filter((l) => !Number(l.stock_retire));
  if (!lignes.length) return;
  const parId = await taillesVerrouillees(lignes.map((l) => l.produit_taille_id), transaction);
  const demande = new Map();
  for (const l of lignes) {
    const t = parId.get(Number(l.produit_taille_id));
    if (!t) throw erreur(409, `« ${l.designation} » (taille ${l.taille}) n'existe plus dans les produits.`);
    demande.set(t.id, (demande.get(t.id) || 0) + Number(l.quantite || 1));
  }
  for (const [id, qte] of demande) {
    const t = parId.get(id);
    if (t.quantite < qte) throw erreur(409, `Stock insuffisant pour « ${t.ProduitVariante.Produit.nom} » taille ${t.taille} : ${Math.max(0, t.quantite)} disponible${t.quantite > 1 ? 's' : ''}.`);
  }
  const notifications = [];
  for (const [id, qte] of demande) {
    const t = parId.get(id);
    await t.decrement('quantite', { by: qte, transaction });
    const reste = t.quantite - qte; const nom = t.ProduitVariante.Produit.nom;
    if (reste === 0) notifications.push({ boutique_id: livraison.boutique_id, type: 'rupture_stock', message: `Le produit "${nom}" (taille ${t.taille}) est en rupture de stock (livraison ${livraison.numero}).` });
    else if (reste <= t.seuil_alerte) notifications.push({ boutique_id: livraison.boutique_id, type: 'stock_faible', message: `Le stock du produit "${nom}" (taille ${t.taille}) est faible (${reste} restant(s)).` });
  }
  if (notifications.length) await Notification.bulkCreate(notifications, { transaction });
  await sequelize.query(`UPDATE livraison_articles SET stock_retire = 1 WHERE id IN (${lignes.map((l) => Number(l.id)).join(',')})`, { transaction });
}

// Remet en stock les articles retirés
async function rendreStock(livraisonId, transaction) {
  const lignes = (await lignesStock(livraisonId, transaction)).filter((l) => Number(l.stock_retire));
  for (const l of lignes) await ProduitTaille.increment('quantite', { by: Number(l.quantite || 1), where: { id: l.produit_taille_id }, transaction });
  if (lignes.length) await sequelize.query(`UPDATE livraison_articles SET stock_retire = 0 WHERE id IN (${lignes.map((l) => Number(l.id)).join(',')})`, { transaction });
}

// Crée la vente des articles du stock (le stock est déjà retiré). Renvoie la vente, ou null s'il n'y a pas d'article du stock.
async function creerVente(livraison, { utilisateur_id, moyen_paiement_id }, transaction) {
  if (livraison.vente_id) {
    const deja = await Vente.findByPk(livraison.vente_id, { transaction });
    if (deja) return deja; // jamais deux fois
  }
  const lignes = await lignesStock(livraison.id, transaction);
  if (!lignes.length) return null;
  const parId = await taillesVerrouillees(lignes.map((l) => l.produit_taille_id), transaction);
  let client_id = null;
  if (livraison.client_telephone) {
    const chiffres = String(livraison.client_telephone).replace(/\D/g, '').slice(-9);
    if (chiffres.length >= 8) {
      const [c] = await sequelize.query("SELECT id FROM clients WHERE boutique_id = ? AND REPLACE(REPLACE(telephone, ' ', ''), '+', '') LIKE ? LIMIT 1",
        { ...SELECT, replacements: [livraison.boutique_id, `%${chiffres}`], transaction }).catch(() => []);
      client_id = c?.id || null;
    }
  }
  const prixDe = (l) => Math.round(Number(l.prix ?? l.prix_normal ?? 0));
  const vente = await Vente.create({
    boutique_id: livraison.boutique_id,
    utilisateur_id,
    moyen_paiement_id: await moyenValide(moyen_paiement_id, transaction),
    client_id,
    numero_recu: await numeroRecu(transaction),
    montant_total: lignes.reduce((s, l) => s + prixDe(l) * Number(l.quantite || 1), 0),
    observation: `Livraison ${livraison.numero}${livraison.client_nom ? ` · ${livraison.client_nom}` : ''}`.slice(0, 255),
  }, { transaction });
  await DetailVente.bulkCreate(lignes.map((l) => {
    const t = parId.get(Number(l.produit_taille_id));
    const q = Number(l.quantite || 1);
    return {
      vente_id: vente.id,
      produit_taille_id: t ? t.id : null,
      produit_nom: t ? t.ProduitVariante.Produit.nom : l.designation,
      taille_nom: t ? t.taille : l.taille,
      prix_normal: l.prix_normal ?? t?.ProduitVariante.Produit.prix_normal ?? prixDe(l),
      quantite: q,
      prix_applique: prixDe(l),
      sous_total: prixDe(l) * q,
    };
  }), { transaction });
  await Recu.create({ vente_id: vente.id }, { transaction });
  await sequelize.query('UPDATE livraisons SET vente_id = ? WHERE id = ?', { replacements: [vente.id, livraison.id], transaction });
  return vente;
}

// Supprime la vente automatique de la livraison (sans toucher au stock : il suit l'état de la livraison)
async function supprimerVente(livraison, transaction) {
  if (!livraison.vente_id) return false;
  const vente = await Vente.findByPk(livraison.vente_id, { transaction });
  if (vente) await vente.destroy({ transaction }); // détails et reçu supprimés en cascade
  await sequelize.query('UPDATE livraisons SET vente_id = NULL WHERE id = ?', { replacements: [livraison.id], transaction });
  return true;
}

module.exports = { retirerStock, rendreStock, creerVente, supprimerVente, lignesStock };
