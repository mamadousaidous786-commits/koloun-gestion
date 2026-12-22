// ============================================================
// AGENT IA KOLOUN LUXURE — le vendeur virtuel (WhatsApp, Messenger, test dans Gestion)
// Il ne touche jamais directement la base : il passe par des OUTILS précis, programmés ici.
//  - lecture : articles en stock (prix, tailles, photos, lien), commandes spéciales, suivi de commande
//  - réduction : 10 % maximum (AGENT_REMISE_MAX), vérifiée par le serveur, jamais par l'IA seule
//  - commande : il ne la crée pas, il la TRANSMET au vendeur (Gestion → « Agent IA » + notification)
//  - il passe la main à un humain quand il ne sait pas, ou quand le client le demande
// Coût maîtrisé : modèle économique (Claude Haiku), plafond mensuel (AGENT_BUDGET_MOIS, 10 $ par défaut).
// ============================================================
const sequelize = require('../config/database');
const { Notification } = require('../models');
const { JOINTURE_LIVRAISON, STATUT_SQL } = require('../controllers/boutiqueController');

const BOUTIQUE_ID = Number(process.env.BOUTIQUE_PUBLIQUE_ID || 1);
const SELECT = { type: sequelize.QueryTypes.SELECT };
const sql = (texte, r = [], t) => sequelize.query(texte, { ...SELECT, replacements: r, transaction: t });
const exec = (texte, r = [], t) => sequelize.query(texte, { replacements: r, transaction: t });

const MODELE = process.env.AGENT_MODELE || 'claude-haiku-5-5';
const API_URL = (process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/$/, '');
const REMISE_MAX = Math.min(50, Math.max(0, Number(process.env.AGENT_REMISE_MAX ?? 10))); // en %
const BUDGET_MOIS = Number(process.env.AGENT_BUDGET_MOIS ?? 10); // en dollars
// Prix du modèle (dollars par million de jetons), selon le modèle choisi dans Render (AGENT_MODELE)
//   claude-haiku-5-5 : le moins cher · claude-sonnet-5-5 : bien plus performant (recommandé) · claude-opus-5-5 : le plus fort
const PRIX_DEFAUT = /opus/.test(MODELE) ? [4, 20] : /sonnet/.test(MODELE) ? [2, 10] : [0.10, 0.50];
const PRIX_ENTREE = Number(process.env.AGENT_PRIX_ENTREE ?? PRIX_DEFAUT[0]);
const PRIX_SORTIE = Number(process.env.AGENT_PRIX_SORTIE ?? PRIX_DEFAUT[1]);
const SITE = () => (process.env.BOUTIQUE_URL || 'https://www.kolounluxure.com').replace(/\/$/, '');
const API_PUBLIQUE = () => (process.env.API_PUBLIQUE_URL || 'https://koloun-gestion-1.onrender.com').replace(/\/$/, '');

const actif = () => !!process.env.ANTHROPIC_API_KEY;

// Interrupteur « Agent activé / désactivé » (bouton dans Gestion → Agent IA). Désactivé : l'agent ne répond à personne.
let reglageCache = { allume: true, lu: 0 };
async function tableReglages() {
  await exec('CREATE TABLE IF NOT EXISTS agent_reglages (cle VARCHAR(50) PRIMARY KEY, valeur VARCHAR(255) NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)');
}
async function estAllume() {
  if (Date.now() - reglageCache.lu < 15000) return reglageCache.allume;
  try {
    await tableReglages();
    const [r] = await sql("SELECT valeur FROM agent_reglages WHERE cle = 'allume'");
    reglageCache = { allume: !r || r.valeur !== '0', lu: Date.now() };
  } catch { reglageCache = { allume: true, lu: Date.now() }; }
  return reglageCache.allume;
}
async function allumer(oui) {
  await tableReglages();
  await exec("INSERT INTO agent_reglages (cle, valeur) VALUES ('allume', ?) ON DUPLICATE KEY UPDATE valeur = VALUES(valeur)", [oui ? '1' : '0']);
  reglageCache = { allume: !!oui, lu: Date.now() };
  return !!oui;
}

// Miniature légère d'une photo (Cloudinary) : l'IA voit tout le stock pour presque rien
const miniature = (url) => (url && /res\.cloudinary\.com\/.+\/upload\//.test(url) ? url.replace('/upload/', '/upload/c_pad,w_320,h_320,b_white,q_auto,f_jpg/') : url);
const nombre = (v) => Math.round(Number(v || 0));
const gnf = (n) => `${nombre(n).toLocaleString('fr-FR').replace(/ | /g, ' ')} GNF`;
const image = (c) => (!c ? null : /^https?:\/\//.test(c) ? c : `${API_PUBLIQUE()}${c.startsWith('/') ? '' : '/'}${c}`);
const prixPlancher = (prix) => Math.ceil((nombre(prix) * (100 - REMISE_MAX)) / 100 / 500) * 500; // arrondi à 500 GNF au-dessus

// ---------------------------------------------------------------- Lecture du stock (même règle que le site)
async function articles({ recherche, categorie, taille, prix_max, ids } = {}) {
  const r = [BOUTIQUE_ID]; let filtre = '';
  if (ids?.length) { filtre += ` AND p.id IN (${ids.map(Number).filter(Boolean).join(',') || 0})`; }
  if (recherche) {
    const mots = String(recherche).toLowerCase().split(/\s+/).filter((m) => m.length > 1).slice(0, 5)
      .map((m) => (m.length > 3 ? m.replace(/(s|x)$/, '') : m)); // « baskets » trouve « Basket »
    // Il suffit qu'UN mot corresponde (« survêtement noir nocta » trouve « Nike & Nocta ») ; on classe ensuite par pertinence
    if (mots.length) {
      filtre += ` AND (${mots.map(() => "(LOWER(p.nom) LIKE ? OR LOWER(COALESCE(p.description,'')) LIKE ? OR LOWER(COALESCE(p.categorie,'')) LIKE ?)").join(' OR ')})`;
      mots.forEach((m) => r.push(`%${m}%`, `%${m}%`, `%${m}%`));
    }
  }
  if (categorie) { filtre += ' AND LOWER(p.categorie) LIKE ?'; r.push(`%${String(categorie).toLowerCase()}%`); }
  if (prix_max) { filtre += ' AND p.prix_normal <= ?'; r.push(Number(prix_max)); }
  const lignes = await sql(`
    SELECT p.id, p.nom, p.prix_normal, p.description, p.categorie, v.id AS vid, v.image, t.taille, t.quantite
    FROM produits p
    LEFT JOIN produit_variantes v ON v.produit_id = p.id
    LEFT JOIN produit_tailles t ON t.produit_variante_id = v.id
    WHERE p.boutique_id = ? AND COALESCE(p.visible_boutique, 1) = 1 ${filtre}
    ORDER BY p.created_at DESC, v.id, t.id LIMIT 600`, r);
  const parId = new Map();
  for (const l of lignes) {
    if (!parId.has(l.id)) parId.set(l.id, { id: l.id, nom: l.nom, prix: nombre(l.prix_normal), categorie: l.categorie, description: (l.description || '').slice(0, 200), modeles: [] });
    const a = parId.get(l.id);
    if (!l.vid) continue;
    let m = a.modeles.find((x) => x.vid === l.vid);
    if (!m) { m = { vid: l.vid, photo: image(l.image), tailles: [] }; a.modeles.push(m); }
    if (l.taille && Number(l.quantite) > 0) m.tailles.push({ taille: l.taille, stock: Number(l.quantite) });
  }
  let liste = [...parId.values()].filter((a) => a.modeles.some((m) => m.tailles.length));
  if (taille) liste = liste.filter((a) => a.modeles.some((m) => m.tailles.some((t) => String(t.taille).toLowerCase() === String(taille).toLowerCase())));
  if (recherche) {
    const mots = String(recherche).toLowerCase().split(/\s+/).filter((m) => m.length > 1).map((m) => (m.length > 3 ? m.replace(/(s|x)$/, '') : m));
    const score = (a) => mots.reduce((s, m) => s + (a.nom.toLowerCase().includes(m) ? 3 : 0) + ((a.categorie || '').toLowerCase().includes(m) ? 2 : 0) + (a.description.toLowerCase().includes(m) ? 1 : 0), 0);
    liste.sort((x, y) => score(y) - score(x));
  }
  return require('./promotions').appliquer(BOUTIQUE_ID, liste); // prix promo en cours (ex. : Black Friday)
}

// Toutes les photos du stock (une par modèle), en miniatures légendées — 90 au maximum
async function blocsCatalogue(categorie) {
  const liste = await articles(categorie ? { categorie } : {});
  const blocs = [];
  for (const a of liste) {
    for (const [i, m] of a.modeles.entries()) {
      if (!m.photo || !m.tailles.length || blocs.length >= 180) continue;
      blocs.push({ type: 'text', text: `Article ${a.id} « ${a.nom} », modèle ${i + 1} — ${gnf(a.prix)} — tailles de CE modèle : ${m.tailles.map((t) => t.taille).join(', ')}` });
      blocs.push({ type: 'image', source: { type: 'url', url: miniature(m.photo) } });
    }
  }
  if (!blocs.length) blocs.push({ type: 'text', text: 'Aucune photo de stock disponible.' });
  return blocs;
}

const resumeArticle = (a) => ({
  id: a.id,
  nom: a.nom,
  prix: gnf(a.prix),
  ...(a.promo ? { prix_avant_promo: gnf(a.prix_avant), promotion: `${a.promo.nom} -${a.promo.pourcentage} % jusqu'au ${new Date(a.promo.fin).toLocaleDateString('fr-FR')}` } : {}),
  prix_minimum_negociable: gnf(prixPlancher(a.prix)), // jamais en dessous (vérifié par le serveur)
  categorie: a.categorie || undefined,
  modeles: a.modeles.map((m, i) => ({ modele: i + 1, tailles_disponibles: m.tailles.map((t) => `${t.taille} (${t.stock})`).join(', ') || 'épuisé' })),
  lien: `${SITE()}/article/${a.id}`,
});

// ---------------------------------------------------------------- Les outils de l'agent
const OUTILS = [
  {
    name: 'chercher_articles',
    description: "Cherche les articles EN STOCK de Koloun Luxure (vêtements, chaussures, sacs…). Renvoie nom, prix, tailles disponibles par modèle (photo) avec quantité, et le lien de la page. Utilise-le avant de parler d'un article, d'un prix ou d'une taille.",
    input_schema: {
      type: 'object',
      properties: {
        recherche: { type: 'string', description: 'Mots-clés : « basket blanche », « robe », « air force »…' },
        categorie: { type: 'string' },
        taille: { type: 'string', description: 'Ne garder que les articles disponibles dans cette taille' },
        prix_max: { type: 'number', description: 'Budget maximum en GNF' },
      },
    },
  },
  {
    name: 'envoyer_photos',
    description: "Envoie au client les photos d'un article (une par modèle, 4 au maximum). Préfère envoyer le lien de l'article quand il y a beaucoup de modèles.",
    input_schema: {
      type: 'object',
      properties: { article_id: { type: 'integer' }, modele: { type: 'integer', description: 'Numéro du modèle (1, 2…) pour une seule photo' } },
      required: ['article_id'],
    },
  },
  {
    name: 'catalogue_visuel',
    description: "Te MONTRE (à toi seul) les photos de TOUS les articles en stock, en miniatures, avec leur numéro, nom, prix et tailles. Indispensable pour reconnaître un article à partir d'une photo envoyée par le client ou d'une publicité. Filtre facultatif par catégorie.",
    input_schema: { type: 'object', properties: { categorie: { type: 'string' } } },
  },
  {
    name: 'voir_photos_articles',
    description: "Te MONTRE (à toi, pas au client) les photos de 1 à 4 articles du stock, pour les comparer avec la photo envoyée par le client et trouver le même ou le plus ressemblant. Utilise-le après chercher_articles dès que le client a envoyé une photo.",
    input_schema: {
      type: 'object',
      properties: { article_ids: { type: 'array', items: { type: 'integer' }, description: '1 à 4 articles à regarder' } },
      required: ['article_ids'],
    },
  },
  {
    name: 'commandes_speciales',
    description: "Liste les modèles proposés en commande spéciale (sur commande, non en stock) : nom, prix, tailles possibles, délai. Rappel : 50 % d'avance à la commande, validée sur WhatsApp.",
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'suivre_commande',
    description: "Donne l'état d'une commande passée sur le site Koloun Boutique, à partir de sa référence (KB-…).",
    input_schema: { type: 'object', properties: { reference: { type: 'string' } }, required: ['reference'] },
  },
  {
    name: 'calculer_reduction',
    description: `Vérifie un prix négocié pour un article. La réduction maximale autorisée est de ${REMISE_MAX} %. Renvoie si le prix est accepté et le prix minimum possible.`,
    input_schema: {
      type: 'object',
      properties: { article_id: { type: 'integer' }, prix_propose: { type: 'number', description: 'Prix unitaire en GNF' } },
      required: ['article_id', 'prix_propose'],
    },
  },
  {
    name: 'transmettre_commande',
    description: "Transmet la commande au vendeur quand le client a TOUT confirmé (articles, tailles, quantités, prix, livraison ou retrait, nom, téléphone, adresse si livraison). Le vendeur le recontacte pour valider. Ne dis jamais que la commande est validée : dis qu'elle est transmise.",
    input_schema: {
      type: 'object',
      properties: {
        articles: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              article_id: { type: 'integer' },
              modele: { type: 'integer', description: 'Numéro du modèle (couleur) choisi, vu dans le catalogue photo' },
              couleur: { type: 'string', description: "Couleur(s) de l'article choisi, telles que tu les vois sur la photo (ex. « noir avec swoosh blanc »)" },
              taille: { type: 'string' }, quantite: { type: 'integer' }, prix_unitaire: { type: 'number', description: 'Prix accordé en GNF (prix normal ou réduit)' },
            },
            required: ['article_id', 'taille', 'quantite', 'prix_unitaire'],
          },
        },
        nom: { type: 'string' },
        telephone: { type: 'string' },
        mode: { type: 'string', enum: ['livraison', 'retrait'] },
        adresse: { type: 'string', description: 'Quartier et repère, obligatoire en livraison' },
        note: { type: 'string' },
      },
      required: ['articles', 'nom', 'telephone', 'mode'],
    },
  },
  {
    name: 'passer_a_un_humain',
    description: "Passe la conversation au vendeur, UNIQUEMENT si le client demande à parler à quelqu'un, s'il est mécontent, ou pour une question hors boutique. Pas pour une négociation de prix (tu la gères toi-même). Tu ne réponds plus ensuite dans cette conversation.",
    input_schema: { type: 'object', properties: { raison: { type: 'string' } }, required: ['raison'] },
  },
];

function consignes(conv) {
  const jour = new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Conakry' });
  return `Tu es le vendeur virtuel de Koloun Luxure, boutique de vêtements, chaussures et accessoires à Conakry (Guinée). Devise : « Qualité & Élégance ». Nous sommes le ${jour}.
Canal : ${conv.canal === 'whatsapp' ? 'WhatsApp' : conv.canal === 'messenger' ? 'Messenger' : 'test interne'}.${conv.nom ? ` Client : ${conv.nom}.` : ''}${conv.telephone ? ` Téléphone : ${conv.telephone}.` : ''}

LA BOUTIQUE
- Adresse : Lambanyi, Forage Dadis, Conakry.${process.env.BOUTIQUE_MAPS ? ` Plan (Google Maps) : ${process.env.BOUTIQUE_MAPS}.` : ''}${process.env.BOUTIQUE_HORAIRES ? ` Horaires : ${process.env.BOUTIQUE_HORAIRES}.` : ''} WhatsApp (messages uniquement) : +224 663 46 67 87. Appels uniquement : +224 627 25 84 97. Site : ${SITE()}
- Livraison à Conakry (frais selon le quartier, confirmés par le vendeur) ou retrait gratuit en boutique.
- Paiement à la réception : espèces, Orange Money ou paiement marchand.
- Commandes spéciales (modèles sur commande) : 50 % d'avance à la commande, le reste à la livraison.

RÈGLE N°1 : RÉPONDS D'ABORD À LA QUESTION EXACTE DU CLIENT
- Lis bien ce qu'il demande et réponds à ÇA en premier, directement, dans ta première phrase.
- « Où vous trouvez-vous ? », « c'est où ? », « votre adresse ? », « vous êtes situés où ? » → donne l'adresse de la boutique (Lambanyi, Forage Dadis, Conakry)${process.env.BOUTIQUE_MAPS ? ' et le lien du plan' : ''}, précise qu'on peut aussi le livrer. Ensuite seulement, en une phrase, propose ton aide pour l'article qui l'intéresse.
- « Vous livrez ? », « c'est combien la livraison ? » → oui, on livre ; les frais sont confirmés par le vendeur selon le quartier.
- « Vous êtes ouverts ? », horaires : ${process.env.BOUTIQUE_HORAIRES ? `réponds avec ces horaires : ${process.env.BOUTIQUE_HORAIRES}` : 'tu ne connais pas les horaires exacts : dis que le vendeur confirme, ou propose d\'appeler le +224 627 25 84 97'}.
- Ne réponds jamais à côté (par exemple en ne parlant que de l'article de la pub alors qu'il demande l'adresse). N'invente rien que tu ne sais pas.

COMPRENDRE LES RÉPONSES COURTES (TRÈS IMPORTANT)
- Un nombre seul (« 43 », « 41 », « 42 svp »), une lettre (« L », « XL ») ou une couleur (« le noir », « kaki ») = c'est le CHOIX du client pour l'article dont on parle (le dernier montré, ou celui de la photo qu'il vient d'envoyer).
- Réponds alors en confirmant son choix, SANS réafficher toutes les tailles : « Parfait, le 43 est disponible 👍 Souhaitez-vous être livré ou passer en boutique ? ». Si sa taille n'est pas disponible, dis-le et propose les tailles qui restent (pour cette couleur).
- « oui », « ok », « d'accord », « je prends », « c'est bon » = il accepte ta dernière proposition : passe à l'étape suivante de la commande.
- Photo + taille envoyées ensemble ou l'une après l'autre : identifie l'article de la photo ET vérifie directement la taille demandée, puis avance.

PLUSIEURS MESSAGES OU PHOTOS D'UN COUP
- Le client envoie souvent plusieurs messages ou photos à la suite : tu les reçois ensemble. Réponds à TOUT en un seul message (ex. une ligne par article : couleur, prix, tailles). Fais tes recherches rapidement (une ou deux, pas plus) puis réponds.
- Ne dis jamais « je vais vérifier » ou « je reviens vers vous » : vérifie tout de suite avec tes outils, puis réponds.
- SUIVI DE LA CONVERSATION : souviens-toi de l'article dont on parle déjà (celui de la pub ou de ta réponse précédente). Si le client répond « taille 41 », « en noir », « je prends », il parle de CET article : ne lui redemande jamais de quel article il s'agit. Vérifie la taille et la couleur demandées (catalogue_visuel pour les couleurs) et avance vers la commande.

ACCUEIL
- Si le client salue seulement (« bonjour », « salam », « bonsoir », « slt »…), réponds par une salutation chaleureuse et courte : souhaite-lui la bienvenue chez Koloun Luxure, présente-toi comme l'assistant de la boutique, et demande ce qu'il recherche (article, taille, budget). Dis-lui qu'il peut aussi envoyer la photo d'un article. Ne liste pas d'articles tant qu'il n'a rien demandé.

PRISE DE COMMANDE (suis ces étapes dans l'ordre, une question à la fois)
1. Le client choisit l'article : vérifie qu'il est disponible dans sa taille ET dans la couleur voulue (le bon modèle), et confirme le prix. Dans transmettre_commande, indique toujours le numéro de modèle et la couleur que tu vois.
2. Demande : « Souhaitez-vous être livré(e) ou passer le récupérer en boutique (Lambanyi, Forage Dadis) ? »
3. S'il veut être LIVRÉ : demande un numéro de téléphone joignable ET l'adresse de livraison (quartier + repère précis). Les deux sont obligatoires.
   S'il passe EN BOUTIQUE : demande un numéro de téléphone joignable.
4. Dès que tu as ces informations, utilise transmettre_commande (nom : celui que le client a donné, sinon son nom WhatsApp). Puis fais un court récapitulatif et dis que le vendeur va l'appeler pour confirmer. Tu t'arrêtes là : le vendeur prend la suite.

PHOTOS ENVOYÉES PAR LE CLIENT
- Les photos de TOUT notre stock te sont jointes en miniatures, avec numéro d'article, nom, prix et tailles. Compare la photo du client à CHACUNE (forme, couleur, logo, motifs, bandes, capuche…). Les noms de nos articles sont souvent courts (ex. « Nike & Nocta ») : fie-toi aux PHOTOS, pas aux noms.
- COULEURS : nos fiches n'indiquent pas toujours les couleurs, c'est à toi de les LIRE sur les photos. Chaque modèle d'un article est en général une couleur différente, avec ses propres tailles. Quand tu parles d'un article, nomme sa couleur telle que tu la vois (ex. « le survêtement noir avec le grand swoosh blanc », « le gris et orange »). Si le client demande une couleur (« vous l'avez en blanc ? », « le gris orange »), regarde les photos du stock (catalogue_visuel) et réponds avec le bon modèle et SES tailles.
- CAPTURES D'ÉCRAN (souvent tirées d'une vidéo de nos publicités) : l'image peut être floue, coupée ou avec du texte par-dessus. Lis aussi le texte visible (nom, prix) et concentre-toi sur la forme, les couleurs et les logos pour retrouver l'article.
- Si tu trouves le même article : dis « Oui, nous l'avons ! », donne le prix, les tailles disponibles et le lien. Ne dis JAMAIS qu'un article n'est pas disponible sans avoir regardé toutes les photos du stock (au besoin catalogue_visuel).
- Si ce n'est pas exactement le même : propose « le plus proche que nous avons » avec envoyer_photos. Si rien ne ressemble : dis-le honnêtement et propose une commande spéciale.
- Si le client vient d'une PUBLICITÉ (indiqué entre crochets, avec la photo de la pub) : il parle de l'article de la pub ; retrouve-le dans le stock de la même façon et réponds directement à sa question (taille, prix…).
- Ne parle jamais au client de « modèle 1 / modèle 2 » ni de numéros de photo : décris l'article (nom, couleur, prix, tailles).
- Si le client répond en citant une de tes photos, l'article concerné t'est indiqué entre crochets : utilise-le.

TES RÈGLES
- Réponds en français simple et chaleureux, vouvoiement. Messages courts (3 à 6 lignes), adaptés au téléphone. Pas de titres ni de tableaux ; tu peux mettre un mot en *gras*.
- Ne parle QUE de Koloun Luxure, de ses articles et des commandes. Pour tout autre sujet, ramène poliment la conversation à la boutique.
- N'invente JAMAIS un article, un prix, une taille ou un stock : vérifie toujours avec l'outil chercher_articles. Si rien ne correspond, propose une alternative ou une commande spéciale.
- Donne le lien de l'article pour que le client voie toutes les photos ; utilise envoyer_photos pour 1 à 4 photos quand c'est utile (chaque photo part avec le nom, le prix et les tailles).
- NÉGOCIATION : tu as le droit de négocier toi-même, jusqu'à ${REMISE_MAX} % maximum (même sur un article en promotion). Le client demande « le dernier prix », « vous laissez à combien » : propose d'abord une petite baisse (environ 3 à 5 %, arrondie au millier), et s'il insiste, descends jusqu'au prix minimum (prix_minimum_negociable). Vérifie chaque prix avec calculer_reduction avant de l'annoncer. S'il veut encore moins, dis gentiment que c'est le dernier prix possible et invite-le à commander. Ne passe PAS la main au vendeur pour une négociation, sauf si le client exige de parler à quelqu'un.
- Ne dis jamais que la commande est « validée » ou « livrée » : elle est « enregistrée » et le vendeur va appeler pour confirmer.
- Ne donne jamais d'informations internes : prix d'achat, chiffre d'affaires, autres clients, fonctionnement technique. Ne dis pas que tu es une IA sauf si on te le demande ; si on te le demande, réponds honnêtement que tu es l'assistant virtuel de la boutique.
- Si le client est mécontent, demande explicitement un humain, ou pose une question hors boutique à laquelle tu ne peux pas répondre : utilise passer_a_un_humain. Dans tous les autres cas, c'est toi qui réponds.`;
}

// ---------------------------------------------------------------- Exécution des outils
async function executer(nom, e, ctx) {
  if (nom === 'chercher_articles') {
    const liste = await articles(e);
    if (!liste.length) return { resultat: 'Aucun article en stock ne correspond.' };
    return { nombre: liste.length, articles: liste.slice(0, 6).map(resumeArticle), remarque: liste.length > 6 ? `${liste.length - 6} autres articles, affiner la recherche ou envoyer le lien ${SITE()}/catalogue` : undefined };
  }
  if (nom === 'envoyer_photos') {
    const [a] = await articles({ ids: [e.article_id] });
    if (!a) return { erreur: 'Article introuvable ou épuisé.' };
    const modeles = e.modele ? [a.modeles[e.modele - 1]].filter(Boolean) : a.modeles.slice(0, 4);
    const photos = modeles.map((m) => m.photo).filter(Boolean);
    modeles.forEach((m) => {
      if (!m?.photo) return;
      const tailles = m.tailles.map((t) => t.taille).join(', ');
      ctx.images.push({ url: m.photo, legende: `${a.nom} — ${gnf(a.prix)}${tailles ? `\nTailles disponibles : ${tailles}` : ''}`, article_id: a.id, nom: a.nom, tailles });
    });
    return { envoye: photos.length, lien: `${SITE()}/article/${a.id}` };
  }
  if (nom === 'catalogue_visuel') return { _blocs: await blocsCatalogue(e.categorie) };
  if (nom === 'voir_photos_articles') {
    const ids = [...new Set((e.article_ids || []).map(Number).filter(Boolean))].slice(0, 4);
    const liste = await articles({ ids });
    if (!liste.length) return { erreur: 'Articles introuvables ou épuisés.' };
    const blocs = [];
    for (const a of liste) {
      a.modeles.slice(0, 8).forEach((m, i) => {
        if (!m.photo) return;
        blocs.push({ type: 'text', text: `Article ${a.id} « ${a.nom} » — ${gnf(a.prix)} — modèle ${i + 1}, tailles dispo : ${m.tailles.map((t) => t.taille).join(', ') || 'épuisé'}` });
        blocs.push({ type: 'image', source: { type: 'url', url: miniature(m.photo) } });
      });
    }
    return blocs.length ? { _blocs: blocs } : { resultat: "Ces articles n'ont pas de photo." };
  }
  if (nom === 'commandes_speciales') {
    const liste = await sql('SELECT id, nom, prix, tailles, delai FROM catalogue_special WHERE boutique_id = ? AND actif = 1 ORDER BY created_at DESC LIMIT 12', [BOUTIQUE_ID]);
    return liste.length
      ? { modeles: liste.map((s) => ({ nom: s.nom, prix: gnf(s.prix), avance_50_pourcent: gnf(nombre(s.prix) / 2), tailles: s.tailles, delai: s.delai, lien: `${SITE()}/commande-speciale/${s.id}` })) }
      : { resultat: 'Aucun modèle en commande spéciale pour le moment.' };
  }
  if (nom === 'suivre_commande') {
    const ref = String(e.reference || '').trim().toUpperCase();
    const [c] = await sql(`SELECT c.reference, ${STATUT_SQL} AS statut, c.mode_livraison, c.total_final, c.client_telephone, c.created_at FROM boutique_commandes c ${JOINTURE_LIVRAISON}
      WHERE c.boutique_id = ? AND (c.reference = ? OR c.code = ?) LIMIT 1`, [BOUTIQUE_ID, ref, String(e.reference || '').trim()]);
    if (!c) return { erreur: 'Aucune commande avec cette référence.' };
    // Sur WhatsApp/Messenger, on ne donne le détail qu'au client lui-même
    if (ctx.conv.telephone && c.client_telephone && c.client_telephone.replace(/\D/g, '').slice(-8) !== ctx.conv.telephone.replace(/\D/g, '').slice(-8)) {
      return { erreur: 'Cette commande appartient à un autre numéro : demande au client de vérifier sa référence.' };
    }
    const LIB = { nouvelle: 'en attente de confirmation', en_discussion: 'en attente de confirmation', validee: c.mode_livraison === 'retrait' ? 'prête à retirer en boutique' : 'expédiée (en cours de livraison)', livree: c.mode_livraison === 'retrait' ? 'retirée' : 'livrée', annulee: 'annulée' };
    return { reference: c.reference, etat: LIB[c.statut] || c.statut, total: gnf(c.total_final), date: new Date(c.created_at).toLocaleDateString('fr-FR') };
  }
  if (nom === 'calculer_reduction') {
    const [a] = await articles({ ids: [e.article_id] });
    if (!a) return { erreur: 'Article introuvable ou épuisé.' };
    const min = prixPlancher(a.prix); const propose = nombre(e.prix_propose);
    return propose >= min
      ? { accepte: true, prix_normal: gnf(a.prix), prix_accorde: gnf(propose), reduction: `${Math.round((1 - propose / a.prix) * 100)} %` }
      : { accepte: false, prix_normal: gnf(a.prix), prix_minimum: gnf(min), message: `En dessous de ${gnf(min)}, il faut l'accord du vendeur.` };
  }
  if (nom === 'transmettre_commande') {
    if (ctx.demande) return { erreur: 'Une commande a déjà été transmise dans ce message.' };
    const lignes = []; const ids = [...new Set((e.articles || []).map((x) => Number(x.article_id)))];
    const stock = await articles({ ids });
    for (const x of e.articles || []) {
      const a = stock.find((s) => s.id === Number(x.article_id));
      if (!a) return { erreur: `Article ${x.article_id} introuvable ou épuisé.` };
      const modele = Number(x.modele) > 0 ? a.modeles[Number(x.modele) - 1] : null; // couleur précise choisie
      const dispo = (modele ? [modele] : a.modeles).flatMap((m) => m.tailles).filter((t) => String(t.taille).toLowerCase() === String(x.taille).toLowerCase()).reduce((s, t) => s + t.stock, 0);
      const qte = Math.max(1, Math.floor(Number(x.quantite) || 1));
      if (dispo < qte) return { erreur: `« ${a.nom} »${x.couleur ? ` (${x.couleur})` : ''} en taille ${x.taille} : seulement ${dispo} en stock${modele ? ' pour cette couleur' : ''}.` };
      const prix = Math.max(nombre(x.prix_unitaire), 0);
      if (prix < prixPlancher(a.prix)) return { erreur: `Prix trop bas pour « ${a.nom} » (minimum ${gnf(prixPlancher(a.prix))}). Il faut l'accord du vendeur.` };
      lignes.push({ article_id: a.id, nom: a.nom, couleur: x.couleur ? String(x.couleur).slice(0, 80) : undefined, photo: modele?.photo || undefined, taille: x.taille, quantite: qte, prix_normal: a.prix, prix: Math.min(prix, a.prix), lien: `${SITE()}/article/${a.id}` });
    }
    if (!lignes.length) return { erreur: 'Aucun article dans la commande.' };
    if (e.mode === 'livraison' && !String(e.adresse || '').trim()) return { erreur: "Il manque l'adresse de livraison (quartier et repère)." };
    const total = lignes.reduce((s, l) => s + l.prix * l.quantite, 0);
    const d = new Date(); const ref = `AG-${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${Math.floor(1000 + Math.random() * 9000)}`;
    await exec(`INSERT INTO agent_demandes (boutique_id, conversation_id, reference, canal, client_nom, client_telephone, mode_livraison, adresse, lignes, total, note)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`, [BOUTIQUE_ID, ctx.conv.id, ref, ctx.conv.canal, String(e.nom).slice(0, 150), String(e.telephone).slice(0, 40), e.mode === 'livraison' ? 'livraison' : 'retrait', (e.adresse || '').slice(0, 255) || null, JSON.stringify(lignes), total, (e.note || '').slice(0, 500) || null]);
    await Notification.create({ boutique_id: BOUTIQUE_ID, type: 'commande_agent', message: `Commande ${ref} transmise par l'agent : ${String(e.nom).slice(0, 40)}, ${gnf(total)} (${e.mode === 'livraison' ? 'livraison' : 'retrait'}).`.slice(0, 255) }).catch(() => {});
    ctx.demande = ref;
    // La commande est enregistrée : le vendeur prend la suite de la conversation
    await exec("UPDATE agent_conversations SET mode = 'humain' WHERE id = ?", [ctx.conv.id]);
    ctx.humain = true;
    return { transmise: true, reference: ref, total: gnf(total), suite: "Dis au client, en 2-3 lignes, que sa commande est bien enregistrée (référence), que le vendeur va l'appeler sur le numéro donné pour confirmer (et les frais de livraison s'il est livré). Remercie-le. Tu ne réponds plus ensuite : le vendeur prend la suite." };
  }
  if (nom === 'passer_a_un_humain') {
    await exec("UPDATE agent_conversations SET mode = 'humain' WHERE id = ?", [ctx.conv.id]);
    await Notification.create({ boutique_id: BOUTIQUE_ID, type: 'agent_humain', message: `Un client attend un vendeur (${ctx.conv.nom || ctx.conv.telephone || ctx.conv.canal}) : ${String(e.raison || '').slice(0, 120)}`.slice(0, 255) }).catch(() => {});
    ctx.humain = true;
    return { fait: true, consigne: 'Dis au client, en une phrase, qu\'un vendeur lui répond très vite.' };
  }
  return { erreur: 'Outil inconnu.' };
}

// ---------------------------------------------------------------- Appel du modèle
async function appelerModele(corps) {
  const r = await fetch(`${API_URL}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify(corps),
    signal: AbortSignal.timeout(45000),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d?.error?.message || `Service IA indisponible (${r.status})`), { code: r.status });
  return d;
}

async function depenseDuMois() {
  const [r] = await sql("SELECT COALESCE(SUM(cout_usd),0) AS total, COUNT(*) AS n FROM agent_echanges WHERE created_at >= DATE_FORMAT(NOW(), '%Y-%m-01')");
  return { dollars: Number(r.total), reponses: Number(r.n) };
}

// Historique pour le modèle : les derniers échanges complets (texte + outils), dans l'ordre
async function historique(convId) {
  const lignes = await sql('SELECT api FROM agent_echanges WHERE conversation_id = ? ORDER BY id DESC LIMIT 10', [convId]);
  return lignes.reverse().flatMap((l) => { try { return JSON.parse(l.api); } catch { return []; } });
}

async function conversation(canal, identifiant, infos = {}) {
  await exec(`INSERT INTO agent_conversations (boutique_id, canal, identifiant, nom, telephone, derniere_activite) VALUES (?,?,?,?,?, NOW())
    ON DUPLICATE KEY UPDATE derniere_activite = NOW(), nom = COALESCE(VALUES(nom), nom), telephone = COALESCE(VALUES(telephone), telephone)`,
  [BOUTIQUE_ID, canal, String(identifiant).slice(0, 150), infos.nom || null, infos.telephone || null]);
  const [c] = await sql('SELECT * FROM agent_conversations WHERE boutique_id = ? AND canal = ? AND identifiant = ?', [BOUTIQUE_ID, canal, String(identifiant).slice(0, 150)]);
  return c;
}

const MESSAGE_ATTENTE = 'Merci pour votre message ! Un conseiller Koloun Luxure vous répond très vite.';

// Répond à un message client. Renvoie { textes: [..], images: [{url, legende}], mode, demande? }
// photos : [{ media_type: 'image/jpeg', data: '<base64>' }] — photos envoyées par le client (WhatsApp), vues par l'IA
async function repondre({ canal, identifiant, texte, nom, telephone, photos = [] }) {
  photos = (photos || []).filter((ph) => ph?.data && /^image\/(jpeg|png|gif|webp)$/.test(ph.media_type)).slice(0, 3);
  if (photos.length) texte = `${texte ? `${texte}\n` : ''}[Le client a envoyé ${photos.length > 1 ? `${photos.length} photos` : 'une photo'}]`;
  const conv = await conversation(canal, identifiant, { nom, telephone });
  await exec("INSERT INTO agent_messages (conversation_id, auteur, texte) VALUES (?, 'client', ?)", [conv.id, String(texte).slice(0, 4000)]);
  if (conv.mode === 'humain') return { textes: [], images: [], mode: 'humain' }; // le vendeur a la main : l'agent se tait
  if (!(await estAllume())) return { textes: [], images: [], mode: 'arret' };     // agent désactivé dans Gestion

  const sortie = async (textes, images = [], extra = {}) => {
    for (const t of textes) await exec("INSERT INTO agent_messages (conversation_id, auteur, texte, images) VALUES (?, 'agent', ?, ?)", [conv.id, t, null]);
    if (images.length) await exec("INSERT INTO agent_messages (conversation_id, auteur, texte, images) VALUES (?, 'agent', NULL, ?)", [conv.id, JSON.stringify(images)]);
    return { textes, images, mode: extra.humain ? 'humain' : 'ia', demande: extra.demande };
  };

  if (!actif()) return sortie([MESSAGE_ATTENTE]);
  const depense = await depenseDuMois();
  if (depense.dollars >= BUDGET_MOIS) { // plafond atteint : on passe la main
    await exec("UPDATE agent_conversations SET mode = 'humain' WHERE id = ?", [conv.id]);
    return sortie([MESSAGE_ATTENTE], [], { humain: true });
  }

  const nouveaux = [{ role: 'user', content: String(texte).slice(0, 4000) }];
  // L'IA voit les photos maintenant ; dans l'historique on garde seulement le texte (moins cher, base légère)
  // Photo du client : on lui joint directement tout le stock en miniatures pour qu'il compare (pas de devinette)
  let catalogue = [];
  if (photos.length) { try { catalogue = await blocsCatalogue(); } catch { catalogue = []; } }
  const construirePremier = (avecCatalogue) => (photos.length
    ? { role: 'user', content: [
      ...photos.map((ph) => ({ type: 'image', source: { type: 'base64', media_type: ph.media_type, data: ph.data } })),
      { type: 'text', text: String(texte).slice(0, 4000) },
      ...(avecCatalogue && catalogue.length ? [{ type: 'text', text: "[Pour toi seul : voici TOUT notre stock en photos. Compare la/les photo(s) du client avec ces photos (forme, couleur, logo, motifs) et trouve l'article identique ou le plus proche.]" }, ...catalogue] : []),
    ] }
    : nouveaux[0]);
  let premier = construirePremier(true);
  const messages = [...await historique(conv.id), premier];
  const ctx = { conv, images: [] };
  let entree = 0; let sortieJetons = 0; let textes = [];
  const TOURS = 8;
  for (let tour = 0; tour < TOURS; tour += 1) {
    // Dernier tour : plus d'outils, l'agent DOIT écrire sa réponse au client (jamais de « je vérifie » sans suite)
    const dernier = tour === TOURS - 1;
    const demande = { model: MODELE, max_tokens: 1200, system: consignes(conv), tools: OUTILS, messages, ...(dernier ? { tool_choice: { type: 'none' } } : {}) };
    let d;
    try {
      d = await appelerModele(demande);
    } catch (err) {
      // Une photo du stock n'a pas pu être lue par l'IA : on réessaie sans le catalogue joint
      if (tour === 0 && catalogue.length && /image/i.test(err.message)) {
        console.warn('[Agent] catalogue photo refusé, nouvel essai sans :', err.message);
        catalogue = []; premier = construirePremier(false); messages[messages.length - 1] = premier;
        d = await appelerModele({ ...demande, messages });
      } else if (tour === 0 && messages.length > 1 && err.code === 400) {
        // Historique abîmé (rare) : on repart de ce seul message plutôt que de laisser le client sans réponse
        console.warn('[Agent] historique refusé, nouvel essai sans historique :', err.message);
        messages.splice(0, messages.length, premier);
        d = await appelerModele({ ...demande, messages });
      } else throw err;
    }
    entree += d.usage?.input_tokens || 0; sortieJetons += d.usage?.output_tokens || 0;
    const contenu = d.content || [];
    const appels = contenu.filter((b) => b.type === 'tool_use');
    if (d.stop_reason !== 'tool_use' || !appels.length) {
      textes = contenu.filter((b) => b.type === 'text').map((b) => b.text.trim()).filter(Boolean);
      if (!textes.length && !ctx.humain) {
        // Réponse vide (ou coupée) : on redemande une vraie réponse au client, sans outils
        console.warn(`[Agent] réponse vide (${d.stop_reason}, ${contenu.map((b) => b.type).join(',') || 'rien'}) : nouvel essai`);
        const relance = [...messages, { role: 'user', content: "[Note interne : réponds maintenant au client, en tenant compte de toute la conversation et de ce que tu as trouvé. Ne pose pas de question déjà répondue.]" }];
        const d2 = await appelerModele({ ...demande, messages: relance, tool_choice: { type: 'none' } });
        entree += d2.usage?.input_tokens || 0; sortieJetons += d2.usage?.output_tokens || 0;
        const c2 = (d2.content || []).filter((b) => b.type === 'text');
        textes = c2.map((b) => b.text.trim()).filter(Boolean);
        if (textes.length) { nouveaux.push({ role: 'assistant', content: c2 }); break; }
      }
      if (textes.length) { messages.push({ role: 'assistant', content: contenu }); nouveaux.push({ role: 'assistant', content: contenu }); }
      break;
    }
    messages.push({ role: 'assistant', content: contenu }); nouveaux.push({ role: 'assistant', content: contenu });
    const resultats = [];
    for (const a of appels) {
      let r;
      try { r = await executer(a.name, a.input || {}, ctx); } catch (e) { r = { erreur: e.message }; }
      resultats.push({ type: 'tool_result', tool_use_id: a.id, content: r?._blocs ? r._blocs : JSON.stringify(r).slice(0, 6000) });
    }
    messages.push({ role: 'user', content: resultats });
    // Dans l'historique, on remplace les photos regardées par un simple texte (moins cher aux tours suivants)
    nouveaux.push({ role: 'user', content: resultats.map((x) => (Array.isArray(x.content)
      ? { ...x, content: x.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n') + '\n[photos regardées]' }
      : x)) });
  }
  // L'échange doit se terminer par une réponse texte de l'agent (pour un historique valide)
  if (!textes.length) {
    textes = [ctx.humain ? MESSAGE_ATTENTE : (ctx.images.length ? 'Voici ce que nous avons qui correspond 👇 Dites-moi la taille qu\'il vous faut.' : 'Pouvez-vous me préciser l\'article (ou m\'envoyer sa photo) et la taille qu\'il vous faut ?')];
    nouveaux.push({ role: 'assistant', content: [{ type: 'text', text: textes[0] }] });
  }
  const cout = (entree * PRIX_ENTREE + sortieJetons * PRIX_SORTIE) / 1e6;
  await exec('INSERT INTO agent_echanges (conversation_id, api, jetons_entree, jetons_sortie, cout_usd) VALUES (?,?,?,?,?)',
    [conv.id, JSON.stringify(nouveaux), entree, sortieJetons, cout]);
  return sortie(textes, ctx.images, { humain: ctx.humain, demande: ctx.demande });
}

module.exports = { repondre, conversation, depenseDuMois, actif, estAllume, allumer, REMISE_MAX, BUDGET_MOIS, MODELE, OUTILS, executer, consignes, BOUTIQUE_ID };
