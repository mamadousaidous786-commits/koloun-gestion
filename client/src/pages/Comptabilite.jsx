import React, { useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import { FiDollarSign, FiCheckCircle, FiAlertTriangle, FiClock } from 'react-icons/fi';
import { comptabilite } from '../services/statistiqueService';
import api from '../services/api';
import Modal from '../components/Modal';

// « Valider la journée » : l'argent du jour a été compté et rangé
const FILTRES_JOURS = [['non_validee', 'Non validées'], ['validee', 'Validées'], ['toutes', 'Toutes']];
const jourLisible = (d) => { const t = new Date(`${d}T12:00:00`).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }); return t.charAt(0).toUpperCase() + t.slice(1); };

export default function Comptabilite() {
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [donnees, setDonnees] = useState(null);
  const [journees, setJournees] = useState(null);
  const [filtre, setFiltre] = useState('non_validee');
  const [validation, setValidation] = useState(null); // { note, verifie }
  const [envoi, setEnvoi] = useState(false);

  useEffect(() => {
    comptabilite(date).then(setDonnees).catch(() => {});
  }, [date]);
  const chargerJournees = () => api.get('/journees', { params: { jours: 90 } }).then((r) => setJournees(r.data)).catch(() => setJournees({ journees: [], resume: {} }));
  useEffect(() => { chargerJournees(); }, []);

  const jourChoisi = journees?.journees.find((j) => j.date === date) || null;
  const visibles = (journees?.journees || []).filter((j) => filtre === 'toutes' || (filtre === 'validee' ? j.etat === 'validee' : j.etat !== 'validee'));

  const valider = async () => {
    setEnvoi(true);
    try {
      await api.post(`/journees/${date}/valider`, { note: validation.note });
      toast.success(`Journée du ${jourLisible(date)} validée ✅`);
      setValidation(null); chargerJournees();
    } catch (e) { toast.error(e.response?.data?.message || 'Validation impossible.'); }
    setEnvoi(false);
  };
  const annulerValidation = async () => {
    if (!window.confirm(`Annuler la validation du ${jourLisible(date)} ?`)) return;
    try { await api.delete(`/journees/${date}`); toast.success('Validation annulée.'); chargerJournees(); } catch (e) { toast.error(e.response?.data?.message || 'Erreur.'); }
  };

  const formaterGNF = (val) => `${Number(val || 0).toLocaleString('fr-FR')} GNF`;

  return (
    <div>
      <div className="flex justify-between items-center mb-6 flex-wrap gap-3">
        <h1 className="titre-or text-2xl flex items-center gap-2"><FiDollarSign /> Comptabilité</h1>
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="input-champ w-auto" />
      </div>

      {/* État de la journée choisie : validée ou non */}
      {jourChoisi && jourChoisi.etat === 'validee' && (
        <div className="mb-6 flex flex-wrap items-center gap-3 rounded-2xl bg-emerald-50 ring-1 ring-emerald-200 px-4 py-3">
          <FiCheckCircle className="text-emerald-600 shrink-0" size={22} />
          <p className="flex-1 min-w-0 text-sm text-emerald-900"><b>Journée validée</b> : {formaterGNF(jourChoisi.validation.total)} compté{jourChoisi.validation.par ? ` par ${jourChoisi.validation.par}` : ''}, le {new Date(jourChoisi.validation.le).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}{jourChoisi.validation.note ? ` · « ${jourChoisi.validation.note} »` : ''}</p>
          <button onClick={annulerValidation} className="text-xs text-slate-600 underline">Annuler la validation</button>
        </div>
      )}
      {jourChoisi && jourChoisi.etat === 'modifiee' && (
        <div className="mb-6 flex flex-wrap items-center gap-3 rounded-2xl bg-amber-50 ring-1 ring-amber-200 px-4 py-3">
          <FiAlertTriangle className="text-amber-600 shrink-0" size={22} />
          <p className="flex-1 min-w-0 text-sm text-amber-900"><b>Ventes modifiées après la validation</b> : validé {formaterGNF(jourChoisi.validation.total)} ({jourChoisi.validation.nombre_ventes} ventes), maintenant {formaterGNF(jourChoisi.total)} ({jourChoisi.nombre_ventes} ventes). Recomptez puis validez à nouveau.</p>
          <button onClick={() => setValidation({ note: '', verifie: false })} className="btn-primary !py-2">Valider à nouveau</button>
        </div>
      )}
      {(!jourChoisi || jourChoisi.etat === 'non_validee') && (
        <div className="mb-6 flex flex-wrap items-center gap-3 rounded-2xl bg-white ring-1 ring-slate-200 px-4 py-3">
          <FiClock className="text-slate-500 shrink-0" size={22} />
          <p className="flex-1 min-w-0 text-sm text-slate-700">{jourChoisi ? <><b>Journée non validée.</b> Une fois l'argent compté et rangé, validez la journée.</> : 'Aucune vente ce jour-là.'}</p>
          {jourChoisi && <button onClick={() => setValidation({ note: '', verifie: false })} className="btn-primary !py-2 !bg-none !bg-emerald-600 hover:!bg-emerald-700"><FiCheckCircle /> Valider la journée</button>}
        </div>
      )}

      {/* Totaux généraux par moyen de paiement */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
        {donnees && Object.entries(donnees.total_par_moyen_paiement).map(([moyen, montant]) => (
          <div key={moyen} className="card">
            <p className="text-xs text-charbon-100/60">{moyen}</p>
            <p className="text-xl font-semibold text-or-300">{formaterGNF(montant)}</p>
          </div>
        ))}
        <div className="card">
          <p className="text-xs text-charbon-100/60">Total de la journée</p>
          <p className="text-xl font-semibold text-or-300">{formaterGNF(donnees?.total_general)}</p>
        </div>
      </div>

      {/* Détail par article */}
      <div className="card overflow-x-auto">
        <h2 className="text-or-300 font-medium mb-4">Détail par article — {new Date(date).toLocaleDateString('fr-FR')}</h2>
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-charbon-100/60 border-b border-charbon-800">
              <th className="pb-2">Article</th>
              <th className="pb-2">Orange Money</th>
              <th className="pb-2">Paiement Marchand</th>
              <th className="pb-2">Cash</th>
              <th className="pb-2">Total</th>
            </tr>
          </thead>
          <tbody>
            {donnees?.articles.map((a) => (
              <tr key={a.produit} className="border-b border-charbon-800/50">
                <td className="py-2">{a.produit}</td>
                <td className="py-2">{a['Orange Money'] ? formaterGNF(a['Orange Money']) : '—'}</td>
                <td className="py-2">{a['Paiement Marchand'] ? formaterGNF(a['Paiement Marchand']) : '—'}</td>
                <td className="py-2">{a['Cash'] ? formaterGNF(a['Cash']) : '—'}</td>
                <td className="py-2 text-or-300 font-medium">{formaterGNF(a.total)}</td>
              </tr>
            ))}
            {(!donnees || donnees.articles.length === 0) && (
              <tr><td colSpan={5} className="text-center py-6 text-charbon-100/40">Aucune vente ce jour-là.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Journées validées / non validées */}
      <div className="card mt-6">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div>
            <h2 className="font-semibold text-slate-900">Journées de vente</h2>
            {journees?.resume && <p className="text-xs text-slate-500">{journees.resume.non_validees ? `${journees.resume.non_validees} journée(s) passée(s) non validée(s) · ${formaterGNF(journees.resume.montant_non_valide)} à vérifier` : 'Toutes les journées passées sont validées ✅'}{journees.resume.modifiees ? ` · ${journees.resume.modifiees} modifiée(s) après validation` : ''}</p>}
          </div>
          <div className="flex gap-1 bg-slate-100 rounded-xl p-1">
            {FILTRES_JOURS.map(([k, lib]) => (
              <button key={k} onClick={() => setFiltre(k)} className={`px-3 py-1.5 rounded-lg text-sm font-medium ${filtre === k ? 'bg-white shadow text-slate-900' : 'text-slate-600'}`}>{lib}</button>
            ))}
          </div>
        </div>
        {journees === null ? <p className="text-sm text-slate-400">Chargement…</p> : !visibles.length ? (
          <p className="text-sm text-slate-500 py-4 text-center">{filtre === 'non_validee' ? 'Aucune journée à valider.' : 'Aucune journée.'}</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {visibles.map((j) => (
              <li key={j.date}>
                <button onClick={() => { setDate(j.date); window.scrollTo({ top: 0, behavior: 'smooth' }); }} className={`w-full flex flex-wrap items-center gap-x-4 gap-y-1 px-2 py-3 text-left hover:bg-slate-50 rounded-lg ${j.date === date ? 'bg-blue-50' : ''}`}>
                  <span className="w-44 text-sm font-medium text-slate-900">{jourLisible(j.date)}</span>
                  <span className="text-sm text-slate-500">{j.nombre_ventes} vente{j.nombre_ventes > 1 ? 's' : ''}</span>
                  <span className="text-sm font-semibold text-slate-900 ml-auto">{formaterGNF(j.total)}</span>
                  <span className={`badge whitespace-nowrap ${j.etat === 'validee' ? 'bg-emerald-50 text-emerald-700 ring-emerald-200' : j.etat === 'modifiee' ? 'bg-amber-50 text-amber-700 ring-amber-200' : 'bg-slate-100 text-slate-600 ring-slate-200'}`}>
                    {j.etat === 'validee' ? '✅ Validée' : j.etat === 'modifiee' ? '⚠️ Modifiée' : 'Non validée'}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {validation && jourChoisi && (
        <Modal titre={`Valider le ${jourLisible(date)}`} onClose={() => setValidation(null)}>
          <div className="space-y-4">
            <p className="text-sm text-slate-600">Vérifiez que l'argent compté correspond aux ventes enregistrées ({jourChoisi.nombre_ventes} vente{jourChoisi.nombre_ventes > 1 ? 's' : ''}) :</p>
            <div className="rounded-xl bg-slate-50 divide-y divide-slate-200 text-sm">
              {[['Cash (espèces)', jourChoisi.cash], ['Orange Money', jourChoisi.om], ['Paiement Marchand', jourChoisi.pm]].map(([lib, v]) => (
                <p key={lib} className="flex justify-between px-4 py-2.5"><span className="text-slate-600">{lib}</span><b>{formaterGNF(v)}</b></p>
              ))}
              <p className="flex justify-between px-4 py-3 text-base"><span className="font-semibold">Total de la journée</span><b>{formaterGNF(jourChoisi.total)}</b></p>
            </div>
            <label className="flex items-start gap-2 text-sm text-slate-700">
              <input type="checkbox" className="mt-1" checked={validation.verifie} onChange={(e) => setValidation({ ...validation, verifie: e.target.checked })} />
              J'ai compté l'argent : il correspond et il est bien rangé.
            </label>
            <div><label className="etiquette">Note (facultatif)</label><input className="input-champ" placeholder="Ex : déposé à la banque, manque 5 000 GNF…" value={validation.note} onChange={(e) => setValidation({ ...validation, note: e.target.value })} /></div>
            <div className="flex justify-end gap-2">
              <button onClick={() => setValidation(null)} className="btn-secondary">Annuler</button>
              <button onClick={valider} disabled={!validation.verifie || envoi} className="btn-primary !bg-none !bg-emerald-600 hover:!bg-emerald-700 disabled:opacity-50"><FiCheckCircle /> {envoi ? 'Validation…' : 'Valider la journée'}</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
