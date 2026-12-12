import api from './api';

export const listerReservations = (params) => api.get('/reservations', { params }).then((r) => r.data);
export const creerReservation = (donnees) => api.post('/reservations', donnees).then((r) => r.data);
// prix : { [article_id]: prix final } si le prix change au moment du retrait
export const retirerReservation = (id, moyen_paiement_id, prix) => api.put(`/reservations/${id}/retrait`, { moyen_paiement_id, prix }).then((r) => r.data);
export const annulerReservation = (id, motif) => api.put(`/reservations/${id}/annuler`, { motif }).then((r) => r.data);
// Réservation faite en ligne (Koloun Boutique) : le vendeur confirme → le stock est mis de côté
export const confirmerReservation = (id) => api.put(`/reservations/${id}/confirmer`).then((r) => r.data);
export const prolongerReservation = (id, jours) => api.put(`/reservations/${id}/prolonger`, { jours }).then((r) => r.data);
export const recuReservation = (id) => api.get(`/reservations/${id}/recu`).then((r) => r.data); // lien du reçu de réservation (PDF)
// Modifier une réservation : articles (ajouter, enlever, quantités), prix, infos du client
// Envoyer la réservation dans les livraisons (du jour par défaut)
export const envoyerEnLivraison = (id, donnees) => api.post(`/reservations/${id}/livraison`, donnees).then((r) => r.data);
export const modifierReservation = (id, donnees) => api.put(`/reservations/${id}`, donnees).then((r) => r.data);
export const modifierPrixReservation = (id, prix) => api.put(`/reservations/${id}/prix`, { prix }).then((r) => r.data); // prix article par article
