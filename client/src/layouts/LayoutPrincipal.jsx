import React, { Suspense, useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  FiGrid, FiBox, FiShoppingCart, FiBookmark, FiUsers, FiTruck, FiBarChart2, FiBell, FiLogOut, FiDollarSign,
  FiMenu, FiX, FiStar, FiUser, FiCreditCard, FiFileText, FiLock, FiDatabase, FiTrendingDown, FiMessageCircle, FiMessageSquare, FiPercent,
} from 'react-icons/fi';
import { useAuth } from '../context/AuthContext';
import logo from '../assets/logo.jpeg';
import ErreurLimite from '../components/ErreurLimite';
import BoutonInstaller from '../components/BoutonInstaller';
import BoutonAlertes from '../components/BoutonAlertes';
import { resynchroniserAlertes } from '../utils/pwa';
import api, { prechargerDonnees } from '../services/api';
import { toast } from 'react-toastify';

export default function LayoutPrincipal() {
  const { utilisateur, deconnexion, estAdmin } = useAuth();
  const [menuOuvert, setMenuOuvert] = useState(false);
  const location = useLocation();
  const [versionPage, setVersionPage] = useState(0);

  // Au démarrage : on charge les données principales en arrière-plan
  useEffect(() => { prechargerDonnees(); resynchroniserAlertes(); }, []);

  // Téléphone : quand le clavier s'ouvre sur un champ d'une fenêtre et le cache, on fait remonter ce champ.
  // Rien ne bouge si le champ est déjà visible.
  useEffect(() => {
    const surFocus = (e) => {
      const el = e.target;
      if (!/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) || !el.closest('.fenetre-modal')) return;
      setTimeout(() => {
        const visible = window.visualViewport?.height || window.innerHeight;
        const r = el.getBoundingClientRect();
        if (r.bottom > visible - 12 || r.top < 0) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }, 350);
    };
    document.addEventListener('focusin', surFocus);
    return () => document.removeEventListener('focusin', surFocus);
  }, []);

  // Téléphone : chaque cellule de tableau reçoit le nom de sa colonne (affiché par index.css en mode « carte »)
  const zone = useRef(null);
  useEffect(() => {
    const etiqueter = () => zone.current?.querySelectorAll('table:not(.table-fixe)').forEach((t) => {
      const titres = [...t.querySelectorAll('thead th')].map((th) => th.textContent.trim());
      if (!titres.length) return;
      t.querySelectorAll('tbody tr').forEach((tr) => [...tr.children].forEach((td, i) => {
        if (td.hasAttribute('colspan')) return;
        if (titres[i]) { if (td.dataset.label !== titres[i]) td.dataset.label = titres[i]; } else if (td.dataset.label) delete td.dataset.label;
      }));
    });
    etiqueter();
    const obs = new MutationObserver(etiqueter);
    if (zone.current) obs.observe(zone.current, { childList: true, subtree: true });
    return () => obs.disconnect();
  }, []);

  // Données rafraîchies en silence : on remet à jour uniquement les pages de consultation (jamais un formulaire en cours)
  useEffect(() => {
    const pagesLectureSeule = ['/tableau-de-bord', '/statistiques', '/comptabilite', '/rapport'];
    const surMaj = () => { if (pagesLectureSeule.includes(window.location.pathname)) setVersionPage((v) => v + 1); };
    window.addEventListener('kl-donnees-maj', surMaj);
    return () => window.removeEventListener('kl-donnees-maj', surMaj);
  }, []);
  const navigate = useNavigate();
  const seDeconnecter = () => { deconnexion(); navigate('/connexion', { replace: true }); };
  const fermerMenu = () => setMenuOuvert(false);

  // Messages des clients non lus (pastille rouge dans le menu et sur l'en-tête mobile)
  const [messagesNonLus, setMessagesNonLus] = useState(0);
  useEffect(() => {
    const lire = () => { if (document.visibilityState === 'visible') api.get('/chat/non-lus').then((r) => setMessagesNonLus(r.data.n)).catch(() => {}); };
    lire();
    const minuteur = setInterval(lire, 60000);
    // Direct : chaque message client est signalé dès qu'il arrive (une seule connexion pour toute l'application)
    let flux = null;
    const token = localStorage.getItem('koloun_token');
    if (token && typeof EventSource !== 'undefined') {
      const base = import.meta.env.VITE_API_URL ? `${import.meta.env.VITE_API_URL}/api` : '/api';
      flux = new EventSource(`${base}/chat/flux?token=${encodeURIComponent(token)}`);
      flux.onmessage = (ev) => {
        let detail = {}; try { detail = JSON.parse(ev.data); } catch { /* ignoré */ }
        window.dispatchEvent(new CustomEvent('kl-chat-message', { detail }));
        if (detail.auteur === 'client') lire();
      };
    }
    window.addEventListener('kl-messages-lus', lire);
    document.addEventListener('visibilitychange', lire);
    return () => { flux?.close(); clearInterval(minuteur); window.removeEventListener('kl-messages-lus', lire); document.removeEventListener('visibilitychange', lire); };
  }, []);

  // Notifications : pastille du nombre non lues + fenêtre et son quand une commande arrive
  const [notifsNonLues, setNotifsNonLues] = useState(0);
  useEffect(() => {
    const IMPORTANTES = { commande_agent: '/agent', commande_boutique: '/messages', reservation_en_ligne: '/reservations', agent_humain: '/agent' };
    const bip = () => {
      try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        [0, 0.18].forEach((t, i) => {
          const o = ctx.createOscillator(); const g = ctx.createGain();
          o.frequency.value = i ? 1046 : 784; o.connect(g); g.connect(ctx.destination);
          g.gain.setValueAtTime(0.0001, ctx.currentTime + t);
          g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + t + 0.02);
          g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t + 0.16);
          o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.18);
        });
      } catch { /* son impossible : la fenêtre suffit */ }
    };
    const lire = () => {
      if (document.visibilityState !== 'visible') return;
      api.get('/notifications').then(({ data }) => {
        const liste = Array.isArray(data) ? data : [];
        const nonLues = liste.filter((n) => !n.lue);
        setNotifsNonLues(nonLues.length);
        // Alerte une seule fois par notification (mémorisé sur cet appareil)
        const dejaVu = Number(localStorage.getItem('kl_notif_alertee') || 0);
        const nouvelles = nonLues.filter((n) => IMPORTANTES[n.type] && n.id > dejaVu && Date.now() - new Date(n.created_at).getTime() < 6 * 3600000);
        const maxId = Math.max(dejaVu, ...liste.map((n) => n.id || 0));
        if (!dejaVu) { localStorage.setItem('kl_notif_alertee', String(maxId)); return; } // premier passage : pas d'alerte sur l'historique
        localStorage.setItem('kl_notif_alertee', String(maxId));
        if (!nouvelles.length) return;
        bip();
        nouvelles.slice(0, 3).forEach((n) => toast.info(n.message, {
          icon: n.type === 'agent_humain' ? '💬' : '🛍️', autoClose: 20000,
          onClick: () => navigate(IMPORTANTES[n.type]),
        }));
      }).catch(() => {});
    };
    lire();
    const minuteur = setInterval(lire, 30000);
    window.addEventListener('kl-notifs-maj', lire);
    document.addEventListener('visibilitychange', lire);
    return () => { clearInterval(minuteur); window.removeEventListener('kl-notifs-maj', lire); document.removeEventListener('visibilitychange', lire); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const lien = ({ isActive }) =>
    `group flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition ${
      isActive
        ? 'bg-white/15 text-white shadow-sm'
        : 'text-blue-100/70 hover:bg-white/10 hover:text-white'
    }`;

  const Section = ({ titre, children }) => (
    <div className="mb-5">
      <p className="px-3.5 mb-1.5 text-[10px] font-semibold uppercase tracking-widest text-blue-200/40">{titre}</p>
      <div className="space-y-0.5">{children}</div>
    </div>
  );

  const Lien = ({ to, icone, children, pastille = 0 }) => (
    <NavLink to={to} className={lien} onClick={fermerMenu}>
      <span className="text-base opacity-90">{icone}</span> {children}
      {pastille > 0 && <span className="ml-auto min-w-5 h-5 px-1.5 rounded-full bg-red-500 text-white text-[11px] font-bold flex items-center justify-center">{pastille}</span>}
    </NavLink>
  );

  return (
    <div className="flex min-h-screen bg-charbon-950">
      {menuOuvert && <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-40 md:hidden" onClick={fermerMenu} />}

      {/* Barre latérale bleu marine : cachée sur mobile (bouton ☰), toujours visible dès md */}
      <aside
        className={`fixed md:sticky md:top-0 md:h-screen inset-y-0 left-0 z-50 w-64 shrink-0 bg-gradient-to-b from-marine-800 to-marine-900 flex flex-col transition-transform duration-200
        ${menuOuvert ? 'translate-x-0' : '-translate-x-full'} md:translate-x-0`}
      >
        <div className="flex items-center justify-between px-5 pt-6 pb-5">
          <div className="flex items-center gap-3">
            <img src={logo} alt="Koloun Luxure" className="w-11 h-11 object-cover rounded-full ring-2 ring-white/20" />
            <div className="leading-tight">
              <p className="text-white font-bold text-sm">Koloun Luxure</p>
              <p className="text-[11px] text-blue-200/60">Gestion commerciale</p>
            </div>
          </div>
          <button onClick={fermerMenu} className="md:hidden text-blue-100/70"><FiX size={22} /></button>
        </div>

        <nav className="flex-1 px-3 pt-2 overflow-y-auto">
          <Section titre="Boutique">
            <Lien to="/tableau-de-bord" icone={<FiGrid />}>Tableau de bord</Lien>
            <Lien to="/ventes" icone={<FiShoppingCart />}>Ventes</Lien>
            <Lien to="/messages" icone={<FiMessageSquare />} pastille={messagesNonLus}>Messages clients</Lien>
            <Lien to="/livraisons" icone={<FiTruck />}>Livraisons du jour</Lien>
            <Lien to="/reservations" icone={<FiBookmark />}>Réservations</Lien>
            <Lien to="/agent" icone={<FiMessageCircle />}>Agent IA</Lien>
            <Lien to="/produits" icone={<FiBox />}>Produits</Lien>
            {estAdmin && <Lien to="/commandes-speciales" icone={<FiStar />}>Commandes spéciales</Lien>}
            {estAdmin && <Lien to="/promotions" icone={<FiPercent />}>Promotions</Lien>}
            <Lien to="/clients" icone={<FiUser />}>Clients</Lien>
          </Section>

          {estAdmin && (
            <Section titre="Finances">
              <Lien to="/dettes" icone={<FiCreditCard />}>Dettes clients</Lien>
              <Lien to="/depenses" icone={<FiTrendingDown />}>Dépenses</Lien>
              <Lien to="/comptabilite" icone={<FiDollarSign />}>Comptabilité</Lien>
              <Lien to="/cloture" icone={<FiLock />}>Clôture de caisse</Lien>
              <Lien to="/rapport" icone={<FiFileText />}>Rapport mensuel</Lien>
            </Section>
          )}

          {estAdmin && (
            <Section titre="Gestion">
              <Lien to="/commandes" icone={<FiTruck />}>Commandes fournisseurs</Lien>
              <Lien to="/statistiques" icone={<FiBarChart2 />}>Statistiques</Lien>
              <Lien to="/utilisateurs" icone={<FiUsers />}>Utilisateurs</Lien>
              <Lien to="/sauvegarde" icone={<FiDatabase />}>Sauvegarde</Lien>
            </Section>
          )}

          <Section titre="Suivi">
            <Lien to="/notifications" icone={<FiBell />} pastille={notifsNonLues}>Notifications</Lien>
          </Section>
        </nav>

        <BoutonAlertes className="px-3 mb-2" />
        <BoutonInstaller className="px-3" />

        <div className="p-4 m-3 rounded-2xl bg-white/10">
          <p className="text-sm text-white font-semibold truncate">{utilisateur?.nom} {utilisateur?.prenom}</p>
          <p className="text-xs text-blue-200/60 mb-3 capitalize truncate">{utilisateur?.role} · {utilisateur?.boutique}</p>
          <button onClick={seDeconnecter} className="w-full flex items-center justify-center gap-2 text-sm font-medium text-white bg-white/10 hover:bg-white/20 rounded-xl py-2 transition">
            <FiLogOut /> Déconnexion
          </button>
        </div>
      </aside>

      <div className="flex-1 flex flex-col min-w-0">
        {/* Barre du haut sur mobile */}
        <header className="md:hidden flex items-center justify-between px-4 py-3 bg-marine-800 sticky top-0 z-30 shadow-md">
          <button onClick={() => setMenuOuvert(true)} className="relative text-white p-1" aria-label="Menu"><FiMenu size={22} />{(messagesNonLus > 0 || notifsNonLues > 0) && <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-red-500 ring-2 ring-marine-800" />}</button>
          <span className="text-white font-semibold text-sm">Koloun Luxure</span>
          <img src={logo} alt="" className="w-8 h-8 object-cover rounded-full ring-2 ring-white/20" />
        </header>

        <main ref={zone} className="flex-1 p-4 sm:p-6 lg:p-8 overflow-x-hidden">
          <div className="max-w-7xl mx-auto">
            <Suspense fallback={<div className="flex justify-center py-24"><div className="w-8 h-8 border-4 border-blue-200 border-t-blue-600 rounded-full animate-spin" /></div>}>
              <ErreurLimite cle={location.pathname}><React.Fragment key={versionPage}><Outlet /></React.Fragment></ErreurLimite>
            </Suspense>
          </div>
        </main>
      </div>
    </div>
  );
}
