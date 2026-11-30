// ============================================================
// PDF « Commandes fournisseurs du mois » (au même style que les reçus : noir / or / crème)
// Groupes de commande avec chaque sous-commande (montant, transport, coût par pièce, objectif),
// commandes seules, puis les totaux du mois.
// ============================================================
const PDFDocument = require('pdfkit');

const NOIR = '#111111';
const OR = '#c9a24b';
const CREME = '#f7f3ea';
const GRIS = '#6b6b6b';
const nombre = (n) => String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const gnf = (n) => `${nombre(n)} GNF`;
const dateFR = (d) => { const x = new Date(d); const p = (v) => String(v).padStart(2, '0'); return `${p(x.getDate())}/${p(x.getMonth() + 1)}/${x.getFullYear()}`; };
const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const STATUT = { en_cours: 'En cours', amortie: 'Objectif atteint', annulee: 'Annulée' };

// Colonnes (A4 paysage : 842 × 595, marges 30)
const L = 30; const R = 812;
const COLS = [
  { cle: 'nom', titre: 'COMMANDE', l: 170 },
  { cle: 'fournisseur', titre: 'FOURNISSEUR', l: 110 },
  { cle: 'date', titre: 'DATE', l: 62 },
  { cle: 'qte', titre: 'QTÉ', l: 40, droite: true },
  { cle: 'montant', titre: 'MONTANT', l: 88, droite: true },
  { cle: 'transport', titre: 'TRANSPORT', l: 78, droite: true },
  { cle: 'cout', titre: 'COÛT / PIÈCE', l: 78, droite: true },
  { cle: 'objectif', titre: 'OBJECTIF', l: 90, droite: true },
  { cle: 'statut', titre: 'STATUT', l: 66, droite: true },
];

function ligneCommande(c) {
  return {
    nom: c.nom_commande || `Commande #${c.id}`,
    fournisseur: c.Fournisseur?.nom || '—',
    date: dateFR(c.date_commande),
    qte: String(c.quantite_totale),
    montant: gnf(c.montant_total),
    transport: Number(c.transport) ? gnf(c.transport) : '—',
    cout: gnf(c.cout_reel),
    objectif: gnf(c.objectif),
    statut: STATUT[c.statut] || c.statut,
  };
}

const totaux = (cmds) => cmds.reduce((t, c) => ({
  pieces: t.pieces + Number(c.quantite_totale || 0),
  montant: t.montant + Number(c.montant_total || 0),
  transport: t.transport + Number(c.transport || 0),
  objectif: t.objectif + Number(c.objectif || 0),
}), { pieces: 0, montant: 0, transport: 0, objectif: 0 });

/**
 * donnees = { boutique, annee, mois (1-12), groupes: [GroupeCommande + Commandes + Fournisseur], seules: [Commande + Fournisseur] }
 */
function ecrireRapportCommandes(res, d) {
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 0 });
  const H = doc.page.height; const W = doc.page.width;
  const titreMois = `${MOIS[d.mois - 1]} ${d.annee}`;
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="commandes-${d.annee}-${String(d.mois).padStart(2, '0')}.pdf"`);
  doc.pipe(res);

  const pied = () => {
    doc.rect(0, H - 34, W, 34).fill(NOIR);
    doc.rect(0, H - 34, W, 2).fill(OR);
    doc.fillColor('#ffffff').font('Helvetica').fontSize(7.5).text(`KOLOUN LUXURE  ·  Commandes fournisseurs de ${titreMois}  ·  édité le ${dateFR(new Date())}`, 0, H - 20, { width: W, align: 'center', lineBreak: false });
  };
  const entete = (premiere) => {
    const h = premiere ? 92 : 46;
    doc.rect(0, 0, W, h).fill(NOIR);
    doc.rect(0, h, W, 3).fill(OR);
    if (premiere) {
      doc.fillColor(OR).font('Times-Bold').fontSize(24).text((d.boutique?.nom || 'Koloun Luxure').toUpperCase(), L, 26, { lineBreak: false });
      doc.fillColor('#ffffff').font('Helvetica').fontSize(8.5).text('Qualité & Élégance', L, 56, { lineBreak: false });
      doc.fillColor(OR).font('Times-Bold').fontSize(20).text('COMMANDES FOURNISSEURS', L, 26, { width: R - L, align: 'right', lineBreak: false });
      doc.fillColor('#ffffff').font('Helvetica').fontSize(10).text(`Mois de ${titreMois}`, L, 54, { width: R - L, align: 'right', lineBreak: false });
      return h + 18;
    }
    doc.fillColor(OR).font('Times-Bold').fontSize(13).text(`Commandes fournisseurs · ${titreMois} (suite)`, L, 16, { lineBreak: false });
    return h + 14;
  };
  let y = entete(true);
  const place = (besoin) => { if (y + besoin > H - 44) { pied(); doc.addPage(); y = entete(false); return true; } return false; };

  const enTeteTableau = () => {
    doc.rect(L, y, R - L, 20).fill(NOIR);
    doc.fillColor(OR).font('Helvetica-Bold').fontSize(7);
    let x = L + 6;
    for (const c of COLS) { doc.text(c.titre, x, y + 7, { width: c.l - 10, align: c.droite ? 'right' : 'left', lineBreak: false }); x += c.l; }
    y += 20;
  };
  const ligne = (v, i, gras = false, fond = null) => {
    if (place(20)) enTeteTableau();
    if (fond) doc.rect(L, y, R - L, 20).fill(fond); else if (i % 2 === 0) doc.rect(L, y, R - L, 20).fill(CREME);
    doc.fillColor(NOIR).font(gras ? 'Helvetica-Bold' : 'Helvetica').fontSize(8);
    let x = L + 6;
    COLS.forEach((c, k) => {
      // Ligne de total : le libellé prend la place des colonnes Commande, Fournisseur et Date
      if (gras && k > 0 && k < 3) { x += c.l; return; }
      const largeur = gras && k === 0 ? COLS[0].l + COLS[1].l + COLS[2].l : c.l;
      doc.fillColor(c.cle === 'objectif' ? '#1d4ed8' : NOIR).font(gras || c.cle === 'objectif' ? 'Helvetica-Bold' : 'Helvetica')
        .text(v[c.cle] ?? '', x, y + 6, { width: largeur - 10, align: c.droite ? 'right' : 'left', height: 10, ellipsis: true, lineBreak: false });
      x += c.l;
    });
    y += 20;
  };
  const ligneTotal = (libelle, t) => ligne({ nom: libelle, qte: String(t.pieces), montant: gnf(t.montant), transport: t.transport ? gnf(t.transport) : '—', cout: t.pieces ? gnf(t.objectif / t.pieces) : '—', objectif: gnf(t.objectif) }, 1, true, '#ece4cf');

  // ----- Résumé du mois -----
  const toutes = [...d.groupes.flatMap((g) => g.Commandes || []), ...d.seules];
  const T = totaux(toutes);
  const cases = [
    ['Commandes', `${toutes.length}`], ['Pièces', nombre(T.pieces)], ['Montant des commandes', gnf(T.montant)],
    ['Transport', gnf(T.transport)], ['Objectif total (coût réel)', gnf(T.objectif)],
  ];
  const lc = (R - L - 4 * 10) / 5;
  cases.forEach(([lib, val], i) => {
    const x = L + i * (lc + 10);
    doc.roundedRect(x, y, lc, 46, 4).fill(i === 4 ? NOIR : CREME);
    doc.fillColor(i === 4 ? OR : GRIS).font('Helvetica').fontSize(7.5).text(lib.toUpperCase(), x + 10, y + 9, { width: lc - 20, lineBreak: false });
    doc.fillColor(i === 4 ? '#ffffff' : NOIR).font('Helvetica-Bold').fontSize(12).text(val, x + 10, y + 24, { width: lc - 20, lineBreak: false });
  });
  y += 62;

  if (!toutes.length) {
    doc.fillColor(GRIS).font('Helvetica').fontSize(11).text('Aucune commande fournisseur ce mois-ci.', L, y + 20, { width: R - L, align: 'center' });
  }

  // ----- Groupes -----
  for (const g of d.groupes) {
    const cmds = g.Commandes || [];
    place(70);
    doc.rect(L, y, 3, 16).fill(OR);
    doc.fillColor(NOIR).font('Helvetica-Bold').fontSize(10.5).text(`Groupe : ${g.nom}`, L + 10, y + 2, { lineBreak: false });
    doc.fillColor(GRIS).font('Helvetica').fontSize(8).text(`${dateFR(g.date_commande)} · ${cmds.length} commande(s) · transport ${g.transport_valide ? `${gnf(g.transport)} (validé)` : 'à valider'}`, L, y + 4, { width: R - L, align: 'right', lineBreak: false });
    y += 22;
    enTeteTableau();
    cmds.forEach((c, i) => ligne(ligneCommande(c), i));
    if (!cmds.length) ligne({ nom: 'Aucune commande dans ce groupe' }, 1);
    ligneTotal(`Total du groupe « ${g.nom} »`, totaux(cmds));
    y += 16;
  }

  // ----- Commandes seules -----
  if (d.seules.length) {
    place(70);
    doc.rect(L, y, 3, 16).fill(OR);
    doc.fillColor(NOIR).font('Helvetica-Bold').fontSize(10.5).text('Commandes seules', L + 10, y + 2, { lineBreak: false });
    y += 22;
    enTeteTableau();
    d.seules.forEach((c, i) => ligne(ligneCommande(c), i));
    ligneTotal('Total des commandes seules', totaux(d.seules));
    y += 16;
  }

  // ----- Total du mois -----
  if (toutes.length) {
    place(40);
    doc.rect(L, y, R - L, 30).fill(NOIR);
    doc.fillColor(OR).font('Helvetica-Bold').fontSize(10).text(`TOTAL DU MOIS · ${toutes.length} commande(s) · ${nombre(T.pieces)} pièce(s)`, L + 12, y + 10, { lineBreak: false });
    doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(10)
      .text(`Montant ${gnf(T.montant)}   ·   Transport ${gnf(T.transport)}   ·   Objectif ${gnf(T.objectif)}`, L, y + 10, { width: R - L - 12, align: 'right', lineBreak: false });
    y += 30;
  }

  pied();
  doc.end();
}

module.exports = { ecrireRapportCommandes };
