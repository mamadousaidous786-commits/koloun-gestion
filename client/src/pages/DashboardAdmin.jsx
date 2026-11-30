import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Doughnut } from 'react-chartjs-2';
import { Chart as ChartJS, ArcElement, Tooltip, Legend } from 'chart.js';
import {
  FiDollarSign, FiShoppingBag, FiAlertTriangle, FiTrendingDown, FiBell, FiStar, FiCreditCard, FiGrid, FiBox,
} from 'react-icons/fi';
import EnTete from '../components/EnTete';
import Stat from '../components/Stat';
import { dashboardAdmin } from '../services/statistiqueService';
import { formaterGNF } from '../utils/format';

ChartJS.register(ArcElement, Tooltip, Legend);
ChartJS.defaults.animation = false; // les graphiques s'affichent directement, sans mouvement

export default function DashboardAdmin() {
  const [d, setD] = useState(null);

  useEffect(() => {
    dashboardAdmin().then(setD).catch(() => {});
  }, []);

  const graphique = d && d.ventes_par_moyen_paiement.length > 0 ? {
    labels: d.ventes_par_moyen_paiement.map((v) => v.MoyenPaiement.nom),
    datasets: [{
      data: d.ventes_par_moyen_paiement.map((v) => v.total),
      backgroundColor: ['#2563eb', '#60a5fa', '#1e3a8a'],
      borderColor: '#ffffff',
      borderWidth: 3,
    }],
  } : null;

  return (
    <div>
      <EnTete titre="Tableau de bord" sousTitre="Vue d'ensemble de votre boutique" icone={<FiGrid />} />

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 mb-4">
        <Stat icone={<FiDollarSign />} titre="Chiffre d'affaires du jour" valeur={formaterGNF(d?.chiffre_affaires_jour)} teinte="bleu" />
        <Stat icone={<FiDollarSign />} titre="Chiffre d'affaires du mois" valeur={formaterGNF(d?.chiffre_affaires_mois)} teinte="bleu" />
        <Stat icone={<FiShoppingBag />} titre="Ventes aujourd'hui" valeur={d?.nombre_ventes_jour ?? '—'} teinte="vert" />
        <Stat icone={<FiTrendingDown />} titre="Dépenses du mois" valeur={formaterGNF(d?.depenses_mois)} teinte="gris" />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 mb-6">
        <Link to="/dettes" className="block h-full rounded-2xl hover:ring-2 hover:ring-blue-200 transition-shadow">
          <Stat icone={<FiCreditCard />} titre="Dettes à récupérer" valeur={formaterGNF(d?.dettes_total_restant)}
            detail={d ? `${d.dettes_nombre} personne(s)${d.dettes_en_retard ? ` · ${d.dettes_en_retard} en retard` : ''}` : ''}
            teinte={d?.dettes_en_retard ? 'orange' : 'rouge'} />
        </Link>
        <Link to="/commandes-speciales" className="block h-full rounded-2xl hover:ring-2 hover:ring-blue-200 transition-shadow">
          <Stat icone={<FiStar />} titre="Commandes spéciales en cours" valeur={d?.commandes_speciales_en_cours ?? '—'}
            detail={d?.commandes_speciales_arrivees ? `${d.commandes_speciales_arrivees} arrivée(s) à remettre` : ''} teinte="violet" />
        </Link>
        <Link to="/produits" className="block h-full rounded-2xl hover:ring-2 hover:ring-blue-200 transition-shadow">
          <Stat icone={<FiAlertTriangle />} titre="Ruptures / stock faible" valeur={d ? `${d.produits_en_rupture} / ${d.produits_stock_faible}` : '—'} teinte={d?.produits_en_rupture ? 'rouge' : 'orange'} />
        </Link>
        <Link to="/notifications" className="block h-full rounded-2xl hover:ring-2 hover:ring-blue-200 transition-shadow">
          <Stat icone={<FiBell />} titre="Notifications non lues" valeur={d?.notifications_non_lues ?? '—'} teinte="violet" />
        </Link>
      </div>

      {/* Valeur du stock disponible (prix de vente) */}
      <Link to="/produits" className="block mb-6 rounded-2xl hover:ring-2 hover:ring-blue-200 transition-shadow">
        <div className="card flex flex-wrap items-center gap-4">
          <span className="w-12 h-12 rounded-xl bg-blue-50 text-blue-700 flex items-center justify-center shrink-0"><FiBox size={22} /></span>
          <div className="flex-1 min-w-0">
            <p className="text-sm text-slate-500">Valeur du stock disponible (au prix de vente)</p>
            <p className="text-2xl font-bold text-slate-900">{formaterGNF(d?.stock_valeur)}</p>
          </div>
          <p className="text-sm text-slate-600">{d ? <><b>{Number(d.stock_pieces).toLocaleString('fr-FR')}</b> pièce{d.stock_pieces > 1 ? 's' : ''} · <b>{d.stock_articles}</b> article{d.stock_articles > 1 ? 's' : ''} en stock</> : '—'}</p>
        </div>
      </Link>

      <div className="card max-w-md">
        <h2 className="font-semibold text-slate-900 mb-4">Ventes du mois par moyen de paiement</h2>
        <div className="h-72 flex items-center justify-center">
          {graphique ? <Doughnut data={graphique} options={{ responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } }, cutout: '65%' }} /> : (
            <p className="text-slate-400 text-sm">{d ? 'Aucune vente ce mois-ci.' : 'Chargement…'}</p>
          )}
        </div>
      </div>
    </div>
  );
}
