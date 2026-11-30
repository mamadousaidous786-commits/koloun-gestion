import React, { useMemo, useState } from 'react';
import { FiSearch, FiImage, FiX } from 'react-icons/fi';
import { urlFichier } from '../utils/fichiers';
import { formaterGNF } from '../utils/format';

/**
 * Choisir un article en stock : recherche, modèle (photo), puis taille disponible.
 * onChoisir({ produit_id, produit_taille_id, nom, taille, image, prix, stock })
 * Le prix proposé est le prix promo s'il y a une promotion en cours.
 */
const norme = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export default function ChoixStock({ produits, onChoisir, onFermer }) {
  const [recherche, setRecherche] = useState('');
  const [ouvert, setOuvert] = useState(null);
  const [variante, setVariante] = useState(0);

  const disponibles = useMemo(() => (produits || [])
    .filter((p) => (p.ProduitVariantes || []).some((v) => (v.ProduitTailles || []).some((t) => t.quantite > 0)))
    .filter((p) => {
      const mots = norme(recherche).split(/\s+/).filter(Boolean);
      if (!mots.length) return true;
      const texte = norme(`${p.nom} ${p.categorie || ''} ${(p.ProduitVariantes || []).flatMap((v) => (v.ProduitTailles || []).map((t) => t.taille)).join(' ')}`);
      return mots.every((m) => texte.includes(m));
    }), [produits, recherche]);

  return (
    <div className="rounded-xl border border-blue-200 bg-blue-50/40 p-3 space-y-3">
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <FiSearch className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input autoFocus className="input-champ !pl-9" placeholder="Rechercher un article en stock…" value={recherche} onChange={(e) => setRecherche(e.target.value)} />
        </div>
        <button type="button" onClick={onFermer} className="p-2 text-slate-500 hover:text-slate-800" aria-label="Fermer la liste"><FiX /></button>
      </div>

      {produits === null ? <p className="text-sm text-slate-400 py-4 text-center">Chargement…</p> : !disponibles.length ? (
        <p className="text-sm text-slate-500 py-4 text-center">{recherche ? `Aucun article en stock pour « ${recherche} ».` : 'Aucun article en stock.'}</p>
      ) : (
        <ul className="max-h-80 overflow-y-auto divide-y divide-slate-200/70 bg-white rounded-lg ring-1 ring-slate-200">
          {disponibles.map((p) => {
            const vs = (p.ProduitVariantes || []).filter((v) => (v.ProduitTailles || []).some((t) => t.quantite > 0));
            const estOuvert = ouvert === p.id;
            const v = vs[Math.min(variante, vs.length - 1)] || vs[0];
            const prix = Number(p.prix_promo ?? p.prix_normal);
            return (
              <li key={p.id}>
                <button type="button" onClick={() => { setOuvert(estOuvert ? null : p.id); setVariante(0); }} className="w-full flex items-center gap-3 px-3 py-2 text-left hover:bg-slate-50">
                  <span className="w-11 h-11 rounded-lg bg-slate-100 overflow-hidden shrink-0 flex items-center justify-center">
                    {vs[0]?.image ? <img src={urlFichier(vs[0].image, 150)} alt="" className="w-full h-full object-cover" /> : <FiImage className="text-slate-300" />}
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="block text-sm font-medium text-slate-900 truncate">{p.nom}</span>
                    <span className="block text-xs text-slate-500">
                      {p.promo ? <><span className="text-red-600 font-medium">{formaterGNF(prix)}</span> <s>{formaterGNF(p.prix_normal)}</s></> : formaterGNF(prix)}
                      {' · '}{vs.reduce((s, x) => s + x.ProduitTailles.reduce((a, t) => a + Math.max(0, t.quantite), 0), 0)} en stock
                    </span>
                  </span>
                </button>
                {estOuvert && v && (
                  <div className="px-3 pb-3 space-y-2">
                    {vs.length > 1 && (
                      <div className="flex gap-2 overflow-x-auto">
                        {vs.map((x, k) => (
                          <button key={x.id} type="button" onClick={() => setVariante(k)} className={`w-12 h-12 rounded-lg overflow-hidden shrink-0 ring-2 ${x === v ? 'ring-blue-600' : 'ring-transparent'}`} aria-label={`Modèle ${k + 1}`}>
                            {x.image ? <img src={urlFichier(x.image, 150)} alt="" className="w-full h-full object-cover" /> : <span className="block w-full h-full bg-slate-100" />}
                          </button>
                        ))}
                      </div>
                    )}
                    <p className="text-xs text-slate-500">Choisissez la taille :</p>
                    <div className="flex flex-wrap gap-2">
                      {v.ProduitTailles.filter((t) => t.quantite > 0).map((t) => (
                        <button key={t.id} type="button"
                          onClick={() => onChoisir({ produit_id: p.id, produit_taille_id: t.id, nom: p.nom, taille: t.taille, image: v.image || null, prix, stock: t.quantite })}
                          className="min-w-12 px-3 py-2 rounded-lg bg-white ring-1 ring-slate-300 hover:ring-blue-600 hover:text-blue-700 text-sm font-medium">
                          {t.taille} <span className="text-[11px] text-slate-400">({t.quantite})</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
