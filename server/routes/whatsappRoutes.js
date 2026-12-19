// Webhook WhatsApp (public : appelé par Meta / le prestataire, protégé par le jeton de vérification et la signature)
const express = require('express');
const router = express.Router();
const wa = require('../services/whatsapp');

router.get('/webhook', wa.verifier);
router.post('/webhook', wa.recevoir);

module.exports = router;
