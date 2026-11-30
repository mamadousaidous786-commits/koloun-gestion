const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

// Un article d'une livraison (une livraison peut en contenir plusieurs, chacun avec sa photo et sa taille)
const LivraisonArticle = sequelize.define('LivraisonArticle', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  livraison_id: { type: DataTypes.INTEGER, allowNull: false },
  designation: { type: DataTypes.STRING(200), allowNull: false },
  taille: DataTypes.STRING(30),
  image: DataTypes.STRING(500),
  // Article choisi dans le stock : la taille est retirée du stock tant que la livraison n'est pas annulée
  produit_taille_id: DataTypes.INTEGER,
  quantite: { type: DataTypes.INTEGER, defaultValue: 1 },
  prix: DataTypes.DECIMAL(12, 2),          // prix accordé pour cet article
  prix_normal: DataTypes.DECIMAL(12, 2),
  stock_retire: { type: DataTypes.BOOLEAN, defaultValue: false },
}, { tableName: 'livraison_articles', timestamps: false });

module.exports = LivraisonArticle;
