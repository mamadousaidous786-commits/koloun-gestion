// Comptabilité : valider la journée (argent compté)
const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/journeeController');
const { verifierToken, autoriserRoles } = require('../middleware/auth');

router.use(verifierToken, autoriserRoles('admin'));
router.get('/', ctrl.lister);
router.post('/:date/valider', ctrl.valider);
router.delete('/:date', ctrl.annuler);

module.exports = router;
