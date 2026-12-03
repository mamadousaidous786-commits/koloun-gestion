import React, { useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import { FiPlus, FiSearch, FiCreditCard, FiTrash2, FiUsers, FiAlertTriangle, FiChevronDown, FiChevronUp, FiBox, FiMinus, FiEdit3, FiX } from 'react-icons/fi';
import EnTete from '../components/EnTete';
import Modal from '../components/Modal';
import Stat from '../components/Stat';
import ChampClient from '../components/ChampClient';
import BoutonsContact from '../components/BoutonsContact';
import ChoixStock from '../components/ChoixStock';
import { listerProduits } from '../services/produitService';
import { urlFichier } from '../utils/fichiers';
import { listerDettes, creerDette, ajouterPaiementDette, supprimerPaiementDette, supprimerDette, modifierContenuDette } from '../services/detteService';
import { listerClients } from '../services/clientService';
import { formaterGNF, formaterDate, aujourdhui } from '../utils/format';

const formulaireVide = () => ({
  client: { client_id: '', nom: '', telephone: '' },
  montant_initial: '', motif: '', date_dette: aujourdhui(), date_echeance: '', observation: '',
  articles: [], // articles pris à crédit, choisis dans le stock : { produit_taille_id, nom, taille, image, prix, quantite, stock }
});

export default function Dettes() {
  const [donnees, setDonnees] = useState({ dettes: [], resume: { total_restant: 0, nombre_en_cours: 0, nombre_en_retard: 0 } });
  const [clients, setClients] = useState([]);
  const [statut, setStatut] = useState('en_cours');
  const [tri, setTri] = useState('reste');
  const [recherche, setRecherche] = useState('');
  const [chargement, setChargement] = useState(true);
  const [modalNouvelle, setModalNouvelle] = useState(false);
  const [formulaire, setFormulaire] = useState(formulaireVide());
  const [paiement, setPaiement] = useState(null);
  const [edition, setEdition] = useState(null); // dette à modifier (ajouter / retirer des articles ou un montant)
  const [ouvertes, setOuvertes] = useState({});
  const [choixStock, setChoixStock] = useState(false);
  const [produitsStock, setProduitsStock] = useState(null);
  const ouvrirStock = () => { setChoixStock(true); if (produitsStock === null) listerProduits().then(setProduitsStock).catch(() => setProduitsStock([])); };
  const articlesTotal = formulaire.articles.reduce((s, a) => s + (Number(a.prix) || 0) * a.quantite, 0);
  const ajouterArticle = (a) => setFormulaire((f) => {
    const deja = f.articles.find((x) => x.produit_taille_id === a.produit_taille_id);
    if (deja) {
      if (deja.quantite >= a.stock) { toast.warn(`Plus que ${a.stock} en stock.`); return f; }
      return { ...f, articles: f.articles.map((x) => (x === deja ? { ...x, quantite: x.quantite + 1 } : x)) };
    }
    return { ...f, articles: [...f.articles, { ...a, prix: String(a.prix), quantite: 1 }] };
  });
  const majArticle = (id, patch) => setFormulaire((f) => ({ ...f, articles: f.articles.map((x) => (x.produit_taille_id === id ? { ...x, ...patch } : x)) }));

  const charger = async () => {
    try {
      setDonnees(await listerDettes({ statut, tri, q: recherche || undefined }));
    } catch {
      toast.error('Impossible de charger les dettes.');
    } finally {
      setChargement(false);
    }
  };

  useEffect(() => { charger(); }, [statut, tri, recherche]);
  useEffect(() => { listerClients().then(setClients).catch(() => {}); }, []);

  const soumettre = async (e) => {
    e.preventDefault();
    try {
      await creerDette({
        client_id: formulaire.client.client_id || undefined,
        personne_nom: formulaire.client.nom,
        telephone: formulaire.client.telephone,
        montant_initial: formulaire.articles.length ? undefined : formulaire.montant_initial,
        articles: formulaire.articles.length ? formulaire.articles.map((a) => ({ produit_taille_id: a.produit_taille_id, quantite: a.quantite, prix: Number(a.prix), nom: a.nom, taille: a.taille })) : undefined,
        motif: formulaire.motif,
        date_dette: formulaire.date_dette,
        date_echeance: formulaire.date_echeance || undefined,
        observation: formulaire.observation,
      });
      toast.success(formulaire.articles.length ? 'Dette enregistrée : les articles sont retirés du stock.' : 'Dette enregistrée.');
      setModalNouvelle(false); setChoixStock(false);
      setFormulaire(formulaireVide());
      charger();
      listerClients().then(setClients).catch(() => {});
    } catch (err) {
      toast.error(err.response?.data?.message || 'Erreur.');
    }
  };

  const encaisser = async (e) => {
    e.preventDefault();
    try {
      await ajouterPaiementDette(paiement.dette.id, { montant: paiement.montant, note: paiement.note });
      setPaiement(null);
      toast.success('Versement enregistré.');
      charger();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Erreur.');
    }
  };

  const annulerVersement = async (dette, p) => {
    if (!confirm(`Annuler ce versement de ${formaterGNF(p.montant)} ?`)) return;
    await supprimerPaiementDette(dette.id, p.id);
    charger();
  };

  const supprimer = async (dette) => {
    if (!confirm(`Supprimer la dette de ${dette.personne_nom} ? Son historique de versements sera aussi supprimé.${dette.articles?.length ? ' Les articles seront remis en stock.' : ''}`)) return;
    const r = await supprimerDette(dette.id);
    toast.success(r?.message || 'Dette supprimée.');
    charger();
  };

  const { dettes, resume } = donnees;

  return (
    <div>
      <EnTete titre="Dettes clients" sousTitre="Les personnes qui doivent de l'argent à la boutique" icone={<FiCreditCard />}>
        <button onClick={() => setModalNouvelle(true)} className="btn-primary"><FiPlus /> Nouvelle dette</button>
      </EnTete>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6">
        <Stat icone={<FiCreditCard />} titre="Total à récupérer" valeur={formaterGNF(resume.total_restant)} teinte="rouge" />
        <Stat icone={<FiUsers />} titre="Personnes concernées" valeur={resume.nombre_en_cours} teinte="bleu" />
        <Stat icone={<FiAlertTriangle />} titre="En retard" valeur={resume.nombre_en_retard} detail="échéance dépassée" teinte={resume.nombre_en_retard ? 'orange' : 'gris'} />
      </div>

      <div className="flex flex-wrap items-center gap-2 mb-5">
        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <FiSearch className="absolute left-3.5 top-3.5 text-slate-400" />
          <input className="input-champ pl-10" placeholder="Rechercher une personne…" value={recherche} onChange={(e) => setRecherche(e.target.value)} />
        </div>
        <div className="flex gap-1.5">
          {[['en_cours', 'En cours'], ['soldee', 'Soldées'], ['toutes', 'Toutes']].map(([cle, label]) => (
            <button key={cle} onClick={() => setStatut(cle)}
              className={`text-xs font-medium px-3 py-2 rounded-full transition ${statut === cle ? 'bg-blue-600 text-white shadow-sm' : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'}`}>
              {label}
            </button>
          ))}
        </div>
        <select value={tri} onChange={(e) => setTri(e.target.value)} className="input-champ !w-auto !py-2 text-xs">
          <option value="reste">Trier : plus grosses d'abord</option>
          <option value="date">Trier : plus anciennes d'abord</option>
        </select>
      </div>

      {chargement ? (
        <p className="text-slate-400 text-sm py-10 text-center">Chargement…</p>
      ) : (
        <div className="space-y-3">
          {dettes.map((d) => (
            <div key={d.id} className="card">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-semibold text-slate-900 flex items-center gap-2">
                    {d.personne_nom}
                    {d.soldee && <span className="badge bg-emerald-50 text-emerald-700 ring-emerald-200">Soldée</span>}
                    {d.en_retard && <span className="badge bg-red-50 text-red-700 ring-red-200">En retard</span>}
                  </p>
                  <p className="text-sm text-slate-500">
                    {d.motif || 'Sans motif'} · depuis le {formaterDate(d.date_dette)}
                    {d.date_echeance ? ` · échéance le ${formaterDate(d.date_echeance)}` : ''}
                  </p>
                  {d.telephone && <p className="text-xs text-slate-400 mt-0.5">{d.telephone}</p>}
                  {d.articles?.length > 0 && (
                    <div className="flex flex-wrap gap-2 mt-2">
                      {d.articles.map((a) => (
                        <span key={a.id} className="inline-flex items-center gap-1.5 rounded-lg bg-slate-50 ring-1 ring-slate-200 pr-2 text-xs text-slate-700">
                          {a.image ? <img src={urlFichier(a.image, 100)} alt="" className="w-7 h-7 rounded-l-lg object-cover" /> : <span className="w-7 h-7" />}
                          {a.produit_nom}{a.taille ? ` · T.${a.taille}` : ''}{a.quantite > 1 ? ` ×${a.quantite}` : ''} · {formaterGNF(a.prix * a.quantite)}
                          {a.ajoute_le && <span className="text-blue-600">· ajouté le {formaterDate(a.ajoute_le)}</span>}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                <div className="text-right">
                  <p className="text-xs text-slate-500">Reste à payer</p>
                  <p className={`text-xl font-bold ${d.soldee ? 'text-emerald-600' : 'text-red-600'}`}>{formaterGNF(d.reste)}</p>
                  <p className="text-xs text-slate-400">sur {formaterGNF(d.montant_initial)}</p>
                </div>
              </div>

              {!d.soldee && (
                <div className="h-1.5 bg-slate-100 rounded-full mt-3 overflow-hidden">
                  <div className="h-full bg-emerald-500 rounded-full" style={{ width: `${Math.min(100, (d.total_paye / Number(d.montant_initial)) * 100)}%` }} />
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 mt-3">
                {!d.soldee && <button onClick={() => setPaiement({ dette: d, montant: d.reste, note: '' })} className="btn-primary !py-2 text-xs">Encaisser un versement</button>}
                <button onClick={() => setEdition(d)} className="btn-secondary !py-2 text-xs"><FiEdit3 /> Modifier / ajouter</button>
                <BoutonsContact telephone={d.telephone}
                  message={`Bonjour ${d.personne_nom}, un petit rappel de la boutique Koloun Luxure : il reste ${formaterGNF(d.reste)} à régler${d.motif ? ` (${d.motif})` : ''}. Merci !`} />
                <button onClick={() => supprimer(d)} className="ml-auto p-2 text-slate-400 hover:text-red-600" title="Supprimer"><FiTrash2 size={15} /></button>
              </div>

              {d.paiements?.length > 0 && (
                <div className="mt-3 border-t border-slate-100 pt-2">
                  <button onClick={() => setOuvertes({ ...ouvertes, [d.id]: !ouvertes[d.id] })} className="flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800">
                    {ouvertes[d.id] ? <FiChevronUp /> : <FiChevronDown />} {d.paiements.length} versement(s) — {formaterGNF(d.total_paye)} reçus
                  </button>
                  {ouvertes[d.id] && (
                    <ul className="mt-2 space-y-1">
                      {d.paiements.map((p) => (
                        <li key={p.id} className="flex items-center justify-between text-xs text-slate-600">
                          <span>{new Date(p.date_paiement).toLocaleDateString('fr-FR')}{p.note ? ` · ${p.note}` : ''}</span>
                          <span className="flex items-center gap-2 font-medium">
                            {formaterGNF(p.montant)}
                            <button onClick={() => annulerVersement(d, p)} className="text-slate-300 hover:text-red-600" title="Annuler ce versement"><FiTrash2 size={12} /></button>
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          ))}
          {dettes.length === 0 && (
            <div className="text-center py-14 text-slate-400">
              <FiCreditCard className="mx-auto mb-2" size={28} />
              <p className="text-sm">{statut === 'en_cours' ? 'Personne ne vous doit d\'argent. 🎉' : 'Aucune dette.'}</p>
            </div>
          )}
        </div>
      )}

      {modalNouvelle && (
        <Modal titre="Nouvelle dette" onClose={() => setModalNouvelle(false)}>
          <form onSubmit={soumettre} className="space-y-4">
            <ChampClient clients={clients} valeur={formulaire.client} onChange={(client) => setFormulaire({ ...formulaire, client })} libelleNom="Nom de la personne" />

            {/* Articles pris à crédit : choisis dans le stock, prix de chaque article ; le stock est retiré à l'enregistrement */}
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <label className="etiquette !mb-0">Articles pris à crédit (facultatif)</label>
                <button type="button" onClick={ouvrirStock} className="btn-secondary !py-1.5 text-sm"><FiBox /> Choisir dans le stock</button>
              </div>
              {choixStock && <div className="mb-3"><ChoixStock produits={produitsStock} onChoisir={ajouterArticle} onFermer={() => setChoixStock(false)} /></div>}
              {formulaire.articles.length > 0 && (
                <ul className="space-y-2">
                  {formulaire.articles.map((a) => (
                    <li key={a.produit_taille_id} className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 p-2">
                      {a.image ? <img src={urlFichier(a.image, 150)} alt="" className="w-11 h-11 rounded-lg object-cover bg-slate-100" /> : <span className="w-11 h-11 rounded-lg bg-slate-100" />}
                      <div className="flex-1 min-w-[8rem]">
                        <p className="text-sm font-medium text-slate-900 truncate">{a.nom}</p>
                        <p className="text-xs text-slate-500">Taille {a.taille}</p>
                      </div>
                      <div className="flex items-center rounded-lg ring-1 ring-slate-200">
                        <button type="button" className="p-2 text-slate-500" onClick={() => (a.quantite > 1 ? majArticle(a.produit_taille_id, { quantite: a.quantite - 1 }) : setFormulaire((f) => ({ ...f, articles: f.articles.filter((x) => x !== a) })))} aria-label="Moins"><FiMinus size={13} /></button>
                        <span className="w-6 text-center text-sm">{a.quantite}</span>
                        <button type="button" className="p-2 text-slate-500" onClick={() => (a.quantite < a.stock ? majArticle(a.produit_taille_id, { quantite: a.quantite + 1 }) : toast.warn(`Plus que ${a.stock} en stock.`))} aria-label="Plus"><FiPlus size={13} /></button>
                      </div>
                      <label className="flex items-center gap-1 text-xs text-slate-500">Prix
                        <input type="number" min="0" step="500" inputMode="numeric" className="input-champ !py-1.5 !w-28 text-right" value={a.prix}
                          onChange={(e) => majArticle(a.produit_taille_id, { prix: e.target.value })} aria-label={`Prix de ${a.nom}`} />
                      </label>
                      <button type="button" onClick={() => setFormulaire((f) => ({ ...f, articles: f.articles.filter((x) => x !== a) }))} className="p-1.5 text-slate-400 hover:text-red-500" aria-label={`Retirer ${a.nom}`}><FiTrash2 size={15} /></button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="etiquette">Montant dû (GNF)</label>
                {formulaire.articles.length ? (
                  <><p className="input-champ bg-slate-50 font-semibold text-slate-900">{formaterGNF(articlesTotal)}</p><p className="text-[11px] text-slate-500 mt-1">Somme des prix des articles.</p></>
                ) : (
                  <input required type="number" min="1" className="input-champ" value={formulaire.montant_initial} onChange={(e) => setFormulaire({ ...formulaire, montant_initial: e.target.value })} />
                )}
              </div>
              <div>
                <label className="etiquette">Motif</label>
                <input className="input-champ" placeholder={formulaire.articles.length ? 'Rempli avec les articles si vide' : 'Ex : 2 chemises prises à crédit'} value={formulaire.motif} onChange={(e) => setFormulaire({ ...formulaire, motif: e.target.value })} />
              </div>
              <div>
                <label className="etiquette">Date de la dette</label>
                <input required type="date" className="input-champ" value={formulaire.date_dette} onChange={(e) => setFormulaire({ ...formulaire, date_dette: e.target.value })} />
              </div>
              <div>
                <label className="etiquette">Échéance (facultatif)</label>
                <input type="date" className="input-champ" value={formulaire.date_echeance} onChange={(e) => setFormulaire({ ...formulaire, date_echeance: e.target.value })} />
              </div>
            </div>
            <div>
              <label className="etiquette">Observation (facultatif)</label>
              <input className="input-champ" value={formulaire.observation} onChange={(e) => setFormulaire({ ...formulaire, observation: e.target.value })} />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setModalNouvelle(false)} className="btn-secondary">Annuler</button>
              <button type="submit" className="btn-primary">Enregistrer</button>
            </div>
          </form>
        </Modal>
      )}

      {edition && <ModifierDette dette={edition} onClose={() => setEdition(null)} onFait={() => { setEdition(null); charger(); }} />}

      {paiement && (
        <Modal titre={`Versement — ${paiement.dette.personne_nom}`} onClose={() => setPaiement(null)}>
          <form onSubmit={encaisser} className="space-y-4">
            <p className="text-sm text-slate-600">Reste dû : <strong className="text-red-600">{formaterGNF(paiement.dette.reste)}</strong></p>
            <div>
              <label className="etiquette">Montant reçu (GNF)</label>
              <input required type="number" min="1" max={paiement.dette.reste} className="input-champ" value={paiement.montant} onChange={(e) => setPaiement({ ...paiement, montant: e.target.value })} />
            </div>
            <div>
              <label className="etiquette">Note (facultatif)</label>
              <input className="input-champ" value={paiement.note} onChange={(e) => setPaiement({ ...paiement, note: e.target.value })} />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setPaiement(null)} className="btn-secondary">Annuler</button>
              <button type="submit" className="btn-primary">Valider</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}

// Modifier une dette : la personne reprend des articles (stock) ou un montant, ou rend un article ; prix et infos modifiables.
function ModifierDette({ dette: d, onClose, onFait }) {
  const sommeArticles = (d.articles || []).reduce((s, a) => s + a.prix * a.quantite, 0);
  const [depart, setDepart] = useState(String(Math.max(0, Math.round(Number(d.montant_initial) - sommeArticles))));
  const [lignes, setLignes] = useState(() => (d.articles || []).map((a) => ({ ...a, prix: String(a.prix) })));
  const [ajouts, setAjouts] = useState([]);         // articles du stock ajoutés
  const [montants, setMontants] = useState([]);     // montants ajoutés sans article
  const [infos, setInfos] = useState({ personne_nom: d.personne_nom || '', telephone: d.telephone || '', date_echeance: d.date_echeance ? String(d.date_echeance).slice(0, 10) : '', observation: d.observation || '' });
  const [choix, setChoix] = useState(false);
  const [produits, setProduits] = useState(null);
  const [envoi, setEnvoi] = useState(false);

  const total = (Number(depart) || 0)
    + lignes.reduce((s, a) => s + (Number(a.prix) || 0) * a.quantite, 0)
    + ajouts.reduce((s, a) => s + (Number(a.prix) || 0) * a.quantite, 0)
    + montants.reduce((s, m) => s + (Number(m.montant) || 0), 0);
  const paye = Number(d.total_paye) || 0;

  const ouvrirStock = () => { setChoix(true); if (produits === null) listerProduits().then(setProduits).catch(() => setProduits([])); };
  const ajouterStock = (a) => setAjouts((ls) => {
    const deja = ls.find((x) => x.produit_taille_id === a.produit_taille_id);
    if (deja) {
      if (deja.quantite >= a.stock) { toast.warn(`Plus que ${a.stock} en stock.`); return ls; }
      return ls.map((x) => (x === deja ? { ...x, quantite: x.quantite + 1 } : x));
    }
    return [...ls, { ...a, prix: String(a.prix), quantite: 1 }];
  });

  const enregistrer = async () => {
    if ([...lignes, ...ajouts].some((a) => a.prix === '' || Number(a.prix) < 0)) return toast.error('Indiquez le prix de chaque article.');
    if (montants.some((m) => !(Number(m.montant) > 0))) return toast.error('Indiquez le montant ajouté, ou retirez la ligne.');
    if (!(total > 0)) return toast.error('La dette ne peut pas être à 0. Pour tout effacer, supprimez la dette.');
    if (total < paye) return toast.error(`La personne a déjà versé ${formaterGNF(paye)} : la dette ne peut pas être plus petite.`);
    setEnvoi(true);
    try {
      await modifierContenuDette(d.id, {
        ...infos,
        montant_depart: Number(depart) || 0,
        articles: lignes.map((a) => ({ id: a.id, quantite: a.quantite, prix: Number(a.prix) })),
        ajouts_stock: ajouts.map((a) => ({ produit_taille_id: a.produit_taille_id, quantite: a.quantite, prix: Number(a.prix) })),
        ajouts_montant: montants.map((m) => ({ montant: Number(m.montant), motif: m.motif })),
      });
      toast.success(`Dette de ${infos.personne_nom} mise à jour : ${formaterGNF(total - paye)} à payer.`);
      onFait();
    } catch (e) { toast.error(e.response?.data?.message || "La dette n'a pas pu être modifiée."); setEnvoi(false); }
  };

  const Quantite = ({ a, onMoins, onPlus }) => (
    <div className="flex items-center rounded-lg ring-1 ring-slate-200 bg-white">
      <button type="button" className="p-2 text-slate-500" onClick={onMoins} aria-label="Moins">{a.quantite === 1 ? <FiTrash2 size={13} /> : <FiMinus size={13} />}</button>
      <span className="w-6 text-center text-sm">{a.quantite}</span>
      <button type="button" className="p-2 text-slate-500" onClick={onPlus} aria-label="Plus"><FiPlus size={13} /></button>
    </div>
  );
  const Photo = ({ src }) => (src ? <img src={urlFichier(src, 150)} alt="" className="w-10 h-10 rounded-lg object-cover bg-slate-100 shrink-0" /> : <span className="w-10 h-10 rounded-lg bg-slate-100 shrink-0" />);

  return (
    <Modal titre={`Dette de ${d.personne_nom}`} onClose={onClose} large>
      <div className="space-y-5">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="etiquette">Nom</label>
            <input className="input-champ" value={infos.personne_nom} onChange={(e) => setInfos({ ...infos, personne_nom: e.target.value })} />
          </div>
          <div>
            <label className="etiquette">Téléphone</label>
            <input className="input-champ" inputMode="tel" value={infos.telephone} onChange={(e) => setInfos({ ...infos, telephone: e.target.value })} />
          </div>
        </div>

        <div>
          <p className="etiquette">Ce qu'elle doit déjà</p>
          <ul className="space-y-2">
            <li className="flex flex-wrap items-center gap-3 rounded-xl bg-slate-50 p-2.5">
              <div className="flex-1 min-w-[10rem]">
                <p className="text-sm font-medium text-slate-900">Montant sans article</p>
                <p className="text-xs text-slate-500">{d.motif || 'Dette de départ'} · depuis le {formaterDate(d.date_dette)}</p>
              </div>
              <input type="number" min="0" step="500" inputMode="numeric" className="input-champ !py-2 !w-36 text-right" value={depart} onChange={(e) => setDepart(e.target.value)} aria-label="Montant sans article" />
            </li>
            {lignes.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-3 rounded-xl bg-slate-50 p-2.5">
                <Photo src={a.image} />
                <div className="flex-1 min-w-[8rem]">
                  <p className="text-sm font-medium text-slate-900 truncate">{a.produit_nom}</p>
                  <p className="text-xs text-slate-500">{a.taille ? `Taille ${a.taille}` : 'Montant ajouté'}{a.ajoute_le ? ` · ajouté le ${formaterDate(a.ajoute_le)}` : ''}</p>
                </div>
                {a.produit_taille_id && <Quantite a={a}
                  onMoins={() => (a.quantite > 1 ? setLignes(lignes.map((x) => (x.id === a.id ? { ...x, quantite: x.quantite - 1 } : x))) : setLignes(lignes.filter((x) => x.id !== a.id)))}
                  onPlus={() => setLignes(lignes.map((x) => (x.id === a.id ? { ...x, quantite: x.quantite + 1 } : x)))} />}
                <input type="number" min="0" step="500" inputMode="numeric" className="input-champ !py-2 !w-32 text-right" value={a.prix}
                  onChange={(e) => setLignes(lignes.map((x) => (x.id === a.id ? { ...x, prix: e.target.value } : x)))} aria-label={`Prix de ${a.produit_nom}`} />
                <button type="button" onClick={() => setLignes(lignes.filter((x) => x.id !== a.id))} className="p-1.5 text-slate-400 hover:text-red-600" title={a.produit_taille_id ? 'Article rendu : remis en stock' : 'Retirer ce montant'} aria-label={`Retirer ${a.produit_nom}`}><FiX size={16} /></button>
              </li>
            ))}
          </ul>
        </div>

        <div>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <p className="etiquette !mb-0">Ajouter à sa dette</p>
            <div className="flex gap-2">
              <button type="button" onClick={ouvrirStock} className="btn-secondary !py-1.5 text-sm"><FiBox /> Article du stock</button>
              <button type="button" onClick={() => setMontants([...montants, { cle: Date.now(), montant: '', motif: '' }])} className="btn-secondary !py-1.5 text-sm"><FiPlus /> Montant</button>
            </div>
          </div>
          {choix && <div className="mb-3"><ChoixStock produits={produits} onChoisir={ajouterStock} onFermer={() => setChoix(false)} /></div>}
          {!ajouts.length && !montants.length && <p className="text-sm text-slate-500 bg-slate-50 rounded-xl px-3 py-3">Elle reprend quelque chose à crédit ? Choisissez un article du stock ou ajoutez un montant.</p>}
          <ul className="space-y-2">
            {ajouts.map((a) => (
              <li key={a.produit_taille_id} className="flex flex-wrap items-center gap-3 rounded-xl bg-blue-50 ring-1 ring-blue-200 p-2.5">
                <Photo src={a.image} />
                <div className="flex-1 min-w-[8rem]">
                  <p className="text-sm font-medium text-slate-900 truncate">{a.nom}</p>
                  <p className="text-xs text-slate-500">Taille {a.taille} · nouveau</p>
                </div>
                <Quantite a={a}
                  onMoins={() => (a.quantite > 1 ? setAjouts(ajouts.map((x) => (x === a ? { ...x, quantite: x.quantite - 1 } : x))) : setAjouts(ajouts.filter((x) => x !== a)))}
                  onPlus={() => (a.quantite < a.stock ? setAjouts(ajouts.map((x) => (x === a ? { ...x, quantite: x.quantite + 1 } : x))) : toast.warn(`Plus que ${a.stock} en stock.`))} />
                <input type="number" min="0" step="500" inputMode="numeric" className="input-champ !py-2 !w-32 text-right" value={a.prix}
                  onChange={(e) => setAjouts(ajouts.map((x) => (x === a ? { ...x, prix: e.target.value } : x)))} aria-label={`Prix de ${a.nom}`} />
                <button type="button" onClick={() => setAjouts(ajouts.filter((x) => x !== a))} className="p-1.5 text-slate-400 hover:text-red-600" aria-label={`Retirer ${a.nom}`}><FiX size={16} /></button>
              </li>
            ))}
            {montants.map((m) => (
              <li key={m.cle} className="flex flex-wrap items-center gap-3 rounded-xl bg-blue-50 ring-1 ring-blue-200 p-2.5">
                <input autoFocus className="input-champ !py-2 flex-1 min-w-[10rem]" placeholder="Motif (ex. : argent prêté)" value={m.motif}
                  onChange={(e) => setMontants(montants.map((x) => (x === m ? { ...x, motif: e.target.value } : x)))} aria-label="Motif du montant ajouté" />
                <input type="number" min="1" step="500" inputMode="numeric" className="input-champ !py-2 !w-36 text-right" placeholder="Montant" value={m.montant}
                  onChange={(e) => setMontants(montants.map((x) => (x === m ? { ...x, montant: e.target.value } : x)))} aria-label="Montant ajouté" />
                <button type="button" onClick={() => setMontants(montants.filter((x) => x !== m))} className="p-1.5 text-slate-400 hover:text-red-600" aria-label="Retirer ce montant"><FiX size={16} /></button>
              </li>
            ))}
          </ul>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="etiquette">Échéance (facultatif)</label>
            <input type="date" className="input-champ" value={infos.date_echeance} onChange={(e) => setInfos({ ...infos, date_echeance: e.target.value })} />
          </div>
          <div>
            <label className="etiquette">Observation (facultatif)</label>
            <input className="input-champ" value={infos.observation} onChange={(e) => setInfos({ ...infos, observation: e.target.value })} />
          </div>
        </div>

        <div className="sticky bottom-0 -mx-5 -mb-5 px-5 py-3 bg-white border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
          <div className="text-sm">
            <p className="text-slate-500">Total {formaterGNF(total)}{paye > 0 ? ` · déjà versé ${formaterGNF(paye)}` : ''}</p>
            <p className="text-lg font-bold text-red-600 whitespace-nowrap">Reste {formaterGNF(Math.max(0, total - paye))}
              {total !== Number(d.montant_initial) && <span className="ml-2 text-xs font-normal text-slate-400 line-through">{formaterGNF(d.reste)}</span>}</p>
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="btn-secondary">Annuler</button>
            <button type="button" onClick={enregistrer} disabled={envoi} className="btn-primary">{envoi ? 'Enregistrement…' : 'Enregistrer'}</button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
