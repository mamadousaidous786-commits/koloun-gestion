const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/reservationController');
const { verifierToken } = require('../middleware/auth');

// Reçu partagé par WhatsApp : ouvert sans connexion grâce à un jeton secret
router.get('/recu/:token', ctrl.recuPublic);

router.use(verifierToken); // tous les utilisateurs de Koloun Gestion
router.get('/', ctrl.lister);
router.post('/', ctrl.creer);
router.put('/:id/confirmer', ctrl.confirmer);
router.put('/:id/prolonger', ctrl.prolonger);   // plus de temps pour venir chercher // réservation faite en ligne → stock mis de côté
router.put('/:id/prix', ctrl.modifierPrix);
router.put('/:id', ctrl.modifier);
router.post('/:id/livraison', ctrl.versLivraison); // envoyer la réservation dans les livraisons du jour   // articles (ajouter, enlever, quantités), prix et infos du client   // prix article par article (avant le retrait)
router.put('/:id/retrait', ctrl.retirer);
router.put('/:id/annuler', ctrl.annuler);
router.get('/:id/recu', ctrl.recu);

module.exports = router;
