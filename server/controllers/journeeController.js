// ============================================================
// COMPTABILITÉ → « Valider la journée »
// Une fois l'argent du jour compté et rangé, l'admin valide la journée : on garde les montants validés,
// la date, la personne. Les journées non validées restent visibles pour ne rien oublier.
// Si une vente est ajoutée ou supprimée après la validation, la journée est signalée « modifiée ».
// ============================================================
const sequelize = require('../config/database');

const SELECT = { type: sequelize.QueryTypes.SELECT };
const sql = (t, r = []) => sequelize.query(t, { ...SELECT, replacements: r });
const n = (v) => Math.round(Number(v || 0));
const jourValide = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) ? d : null);

// Totaux des ventes par jour (et par moyen de paiement)
async function totauxParJour(boutique_id, du, au) {
  return sql(`SELECT DATE(v.date_vente) AS jour, COUNT(*) AS nombre_ventes, SUM(v.montant_total) AS total,
      SUM(CASE WHEN m.nom = 'Cash' THEN v.montant_total ELSE 0 END) AS cash,
      SUM(CASE WHEN m.nom = 'Orange Money' THEN v.montant_total ELSE 0 END) AS om,
      SUM(CASE WHEN m.nom = 'Paiement Marchand' THEN v.montant_total ELSE 0 END) AS pm
    FROM ventes v LEFT JOIN moyens_paiement m ON m.id = v.moyen_paiement_id
    WHERE v.boutique_id = ? AND DATE(v.date_vente) BETWEEN ? AND ?
    GROUP BY DATE(v.date_vente)`, [boutique_id, du, au]);
}
const cle = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));

// GET /api/journees?jours=60 — les journées avec des ventes, validées ou non (les plus récentes d'abord)
exports.lister = async (req, res) => {
  try {
    const b = req.utilisateur.boutique_id;
    const jours = Math.min(366, Math.max(7, Number(req.query.jours) || 60));
    const [{ du, au }] = await sql(`SELECT DATE_SUB(CURDATE(), INTERVAL ? DAY) AS du, CURDATE() AS au`, [jours]);
    const [totaux, validations] = await Promise.all([
      totauxParJour(b, cle(du), cle(au)),
      sql(`SELECT j.*, CONCAT_WS(' ', u.prenom, u.nom) AS valide_par_nom FROM journees_validees j LEFT JOIN utilisateurs u ON u.id = j.valide_par
        WHERE j.boutique_id = ? AND j.date_jour BETWEEN ? AND ?`, [b, cle(du), cle(au)]),
    ]);
    const parJour = new Map();
    for (const t of totaux) parJour.set(cle(t.jour), { date: cle(t.jour), nombre_ventes: Number(t.nombre_ventes), total: n(t.total), cash: n(t.cash), om: n(t.om), pm: n(t.pm), validation: null });
    for (const v of validations) {
      const d = cle(v.date_jour);
      if (!parJour.has(d)) parJour.set(d, { date: d, nombre_ventes: 0, total: 0, cash: 0, om: 0, pm: 0 });
      const j = parJour.get(d);
      j.validation = { total: n(v.total), nombre_ventes: v.nombre_ventes, cash: n(v.total_cash), om: n(v.total_om), pm: n(v.total_pm), note: v.note, par: v.valide_par_nom, le: v.created_at };
    }
    const liste = [...parJour.values()].map((j) => ({
      ...j,
      etat: !j.validation ? 'non_validee' : (j.validation.total !== j.total || j.validation.nombre_ventes !== j.nombre_ventes) ? 'modifiee' : 'validee',
    })).sort((a, b2) => (a.date < b2.date ? 1 : -1));
    res.json({
      journees: liste,
      resume: {
        non_validees: liste.filter((j) => j.etat === 'non_validee' && j.date !== cle(au)).length,
        modifiees: liste.filter((j) => j.etat === 'modifiee').length,
        montant_non_valide: liste.filter((j) => j.etat === 'non_validee').reduce((s, j) => s + j.total, 0),
      },
    });
  } catch (e) { res.status(500).json({ message: 'Impossible de charger les journées.', erreur: e.message }); }
};

// POST /api/journees/:date/valider { note? } — l'argent du jour est compté : on valide (ou re-valide) la journée
exports.valider = async (req, res) => {
  try {
    const b = req.utilisateur.boutique_id;
    const date = jourValide(req.params.date);
    if (!date) return res.status(400).json({ message: 'Date invalide.' });
    const [t] = await totauxParJour(b, date, date);
    await sequelize.query(`INSERT INTO journees_validees (boutique_id, date_jour, nombre_ventes, total, total_cash, total_om, total_pm, note, valide_par)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE nombre_ventes = VALUES(nombre_ventes), total = VALUES(total), total_cash = VALUES(total_cash), total_om = VALUES(total_om),
        total_pm = VALUES(total_pm), note = VALUES(note), valide_par = VALUES(valide_par), created_at = NOW()`,
    { replacements: [b, date, Number(t?.nombre_ventes || 0), n(t?.total), n(t?.cash), n(t?.om), n(t?.pm), String(req.body.note || '').trim().slice(0, 255) || null, req.utilisateur.id] });
    res.json({ ok: true, date, total: n(t?.total) });
  } catch (e) { res.status(500).json({ message: "La journée n'a pas pu être validée.", erreur: e.message }); }
};

// DELETE /api/journees/:date — annuler la validation (erreur de comptage…)
exports.annuler = async (req, res) => {
  try {
    const date = jourValide(req.params.date);
    if (!date) return res.status(400).json({ message: 'Date invalide.' });
    await sequelize.query('DELETE FROM journees_validees WHERE boutique_id = ? AND date_jour = ?', { replacements: [req.utilisateur.boutique_id, date] });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ message: "La validation n'a pas pu être annulée.", erreur: e.message }); }
};
