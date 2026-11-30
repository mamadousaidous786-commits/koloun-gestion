import React, { useMemo, useRef, useState } from 'react';
import { FiSearch, FiUserPlus, FiX } from 'react-icons/fi';

/**
 * Choix du client avec recherche : on tape quelques lettres du nom ou des chiffres du téléphone,
 * la liste se filtre aussitôt. Sinon « Nouveau client » (nom + téléphone), ajouté à la fiche clients
 * automatiquement à l'enregistrement.
 * valeur = { client_id, nom, telephone }
 */
const sansAccents = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const chiffres = (t) => String(t || '').replace(/\D/g, '');

export default function ChampClient({ clients, valeur, onChange, libelleNom = 'Nom du client' }) {
  const [recherche, setRecherche] = useState('');
  const [ouvert, setOuvert] = useState(false);
  const [nouveau, setNouveau] = useState(!!(valeur.nom && !valeur.client_id));
  const champ = useRef(null);

  const resultats = useMemo(() => {
    const q = sansAccents(recherche.trim());
    const n = chiffres(recherche);
    if (!q) return clients.slice(0, 8);
    return clients.filter((c) => sansAccents(c.nom).includes(q) || (n.length >= 3 && chiffres(c.telephone).includes(n))).slice(0, 12);
  }, [clients, recherche]);

  const choisir = (c) => { onChange({ client_id: c.id, nom: c.nom, telephone: c.telephone || '' }); setNouveau(false); setOuvert(false); setRecherche(''); };
  const creer = () => {
    // Ce qui a été tapé sert de point de départ : des chiffres → téléphone, sinon → nom
    const t = recherche.trim();
    onChange({ client_id: '', nom: chiffres(t).length >= 6 ? '' : t, telephone: chiffres(t).length >= 6 ? t : '' });
    setNouveau(true); setOuvert(false); setRecherche('');
  };
  const effacer = () => { onChange({ client_id: '', nom: '', telephone: '' }); setNouveau(false); setTimeout(() => champ.current?.focus(), 0); };

  if (valeur.client_id) {
    return (
      <div>
        <label className="etiquette">Client</label>
        <div className="flex items-center gap-3 rounded-xl bg-blue-50 ring-1 ring-blue-100 px-3 py-2.5">
          <span className="w-9 h-9 rounded-full bg-marine-800 text-white flex items-center justify-center font-semibold shrink-0">{String(valeur.nom).slice(0, 1).toUpperCase()}</span>
          <span className="flex-1 min-w-0"><span className="block font-medium text-slate-900 truncate">{valeur.nom}</span>{valeur.telephone && <span className="block text-xs text-slate-500">{valeur.telephone}</span>}</span>
          <button type="button" onClick={effacer} className="text-sm text-blue-700 font-medium px-2 py-1">Changer</button>
        </div>
      </div>
    );
  }

  if (nouveau) {
    return (
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <label className="etiquette !mb-0">Nouveau client</label>
          <button type="button" onClick={effacer} className="text-xs text-blue-700 font-medium inline-flex items-center gap-1"><FiSearch size={12} /> Chercher un client existant</button>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <div>
            <label className="etiquette">{libelleNom}</label>
            <input required autoFocus className="input-champ" placeholder="Ex : Aminata Diallo" value={valeur.nom}
              onChange={(e) => onChange({ ...valeur, nom: e.target.value })} />
          </div>
          <div>
            <label className="etiquette">Téléphone</label>
            <input className="input-champ" placeholder="Ex : 622 00 00 00" inputMode="tel" value={valeur.telephone}
              onChange={(e) => onChange({ ...valeur, telephone: e.target.value })} />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="relative">
      <label className="etiquette">Client</label>
      <div className="relative">
        <FiSearch className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
        <input ref={champ} className="input-champ !pl-9 !pr-9" placeholder="Rechercher : nom ou téléphone…" value={recherche}
          onChange={(e) => { setRecherche(e.target.value); setOuvert(true); }} onFocus={() => setOuvert(true)}
          onBlur={() => setTimeout(() => setOuvert(false), 150)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); if (resultats[0] && recherche.trim()) choisir(resultats[0]); else creer(); }
            if (e.key === 'Escape') setOuvert(false);
          }} />
        {recherche && <button type="button" onClick={() => setRecherche('')} className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400" aria-label="Effacer la recherche"><FiX /></button>}
      </div>
      {ouvert && (
        <ul className="absolute z-20 left-0 right-0 mt-1 bg-white rounded-xl shadow-lg ring-1 ring-slate-200 max-h-72 overflow-y-auto py-1">
          <li>
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={creer} className="w-full flex items-center gap-2 px-3 py-2.5 text-left text-sm font-medium text-blue-700 hover:bg-blue-50">
              <FiUserPlus /> Nouveau client{recherche.trim() ? ` : « ${recherche.trim()} »` : ''}
            </button>
          </li>
          {resultats.map((c) => (
            <li key={c.id}>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => choisir(c)} className="w-full flex items-center justify-between gap-3 px-3 py-2.5 text-left hover:bg-slate-50">
                <span className="text-sm text-slate-900 truncate">{c.nom}</span>
                {c.telephone && <span className="text-xs text-slate-500 shrink-0">{c.telephone}</span>}
              </button>
            </li>
          ))}
          {recherche.trim() && !resultats.length && <li className="px-3 py-2.5 text-sm text-slate-500">Aucun client trouvé.</li>}
        </ul>
      )}
    </div>
  );
}
