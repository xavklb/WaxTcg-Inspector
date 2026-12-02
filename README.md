# WAX Inspector

Extension Chrome **non officielle** d'aide à la décision pour le jeu de cartes [WAX](https://waxtcg.com) : quoi acheter, quoi vendre, à quel prix.

Elle n'achète et ne vend jamais à ta place. À ta demande, elle prépare la vente groupée et les échanges du site (c'est toi qui confirmes) et ajoute à ta liste de souhaits les cartes de tes artistes likés.

![Aperçu](store/screenshots/1-vendre.png)

## Fonctions

- **Acheter** : titres en vente sous leur prix de revente réaliste, avec gain net après taxe.
- **Enchères** : enchères Or et plus qui finissent bientôt sous leur valeur, avec mise max.
- **Vendre** : tes cartes classées de la plus intéressante à vendre à la moins intéressante, contrôle de tes annonces (dépassée, trop chère par rapport aux dernières ventes, ou trop basse, avec le prix à remettre), message pour le chat du label.
  Le bouton **Préremplir sur WAX** ouvre « Vendre / Enchères », coche les meilleures ventes jusqu'à remplir tes places libres (20 annonces au plus) et remplit leurs prix pour qu'elles partent : 1 ♫ sous l'annonce la moins chère des autres joueurs (relue juste avant), sans jamais dépasser le prix des dernières ventes (si les autres vendeurs sont trop chers, tu passes nettement devant), ou le prix des dernières ventes si personne d'autre ne la vend (+15 % au plus pour une carte demandée qui s'est vendue cette semaine). Vente de 72 h. Si l'analyse n'a pas trouvé assez de ventes, elle lit d'autres fiches du Marché pour compléter. Seuls les numéros en coup de cœur et les doublons qui rapporteraient moins que le recyclage à ce prix sont laissés de côté. Pour un dernier exemplaire, le site te demande de cocher « Je la vends quand même ». Tu vérifies, puis tu cliques toi-même sur « Tout mettre en vente ».
- **Échanges** : les joueurs qui cherchent tes cartes et ont des cartes de ta liste de souhaits, trouvés dans le chat de ton label, sur le mur WAX FM et parmi les possesseurs de tes souhaits (tu choisis les sources ; 40 profils lus par analyse, jusqu'à 100 dans les réglages). Pour couvrir beaucoup de joueurs sans multiplier les requêtes : les cartes de ta liste possédées par plus de 500 joueurs sont ignorées pour chercher des possesseurs, un possesseur doit avoir au moins 2 cartes de ta liste, et un profil lu sans échange possible n'est relu qu'après 24 h (les analyses suivantes lisent d'autres joueurs à sa place ; « Tout relire maintenant » efface cette mémoire). Ces trois valeurs se règlent. Le bouton **Ajouter les cartes de mes artistes likés** (ou la case « avant chaque analyse des échanges ») ajoute à ta liste de souhaits les titres de tes artistes likés que tu n'as pas, les plus rares d'abord, 30 par passage : l'extension ouvre la fiche de chaque carte et clique sur « Me prévenir si en vente » (2 à 4 s par carte), et s'arrête si le site demande « Es-tu humain ? ». Les échanges s'affichent par source : d'abord le chat, puis le mur WAX FM, puis les possesseurs. Les joueurs avec qui un échange est déjà en cours ne sont pas reproposés (d'autres sont lus à la place), et les cartes déjà promises ne sont pas redonnées. Pour chacun, l'échange équilibré où tu reçois le plus (5 cartes au plus de chaque côté). Un échange dont un côté vaudrait plus de 1,5 fois l'autre n'est jamais proposé : le site le refuserait. **Préparer l'échange** ouvre « Nouvel échange » déjà rempli sur WAX (la page se recharge) : tu vérifies et tu cliques toi-même sur « Envoyer la proposition ». Tu choisis ce qui peut être proposé : tes cartes en un seul exemplaire (oui par défaut, marquées « dernier »), les titres de tes artistes likés ♥ / protégés 🛡 et tes sons en coup de cœur ❤ (non par défaut). Un numéro en coup de cœur n'est jamais donné.
- **Deck** : meilleur deck Face to Face de ta collection.
- **SNEP** : singles certifiés dont la carte n'a pas encore monté.

## Disponibilité

L'extension sera bientôt publiée sur le **Chrome Web Store**. Ce dépôt reste public et à jour : tu peux toujours l'installer depuis les sources.

## Installation

1. `chrome://extensions` → active le **Mode développeur**.
2. **Charger l'extension non empaquetée** → dossier `extension/`.
3. Ouvre waxtcg.com connecté, clique sur l'icône, puis **Analyser**.

## Développement

Node 20+, aucune dépendance.

```bash
npm test
npm run preview      # aperçu sur http://127.0.0.1:5178
npm run package
```

## ⚠ Avertissement

Les règles de WAX interdisent les scripts (« pas d'auto-clic ni de navigateur piloté »). L'extension lit l'API avec ta session, le bouton **Préremplir sur WAX** clique dans la fenêtre de vente du site à ta place (sans jamais la valider), et l'ajout des cartes de tes artistes likés clique sur « Me prévenir si en vente » à ta place : possibilité de bannissement !!!

Confidentialité : [PRIVACY.md](PRIVACY.md) · Publication : [store/README.md](store/README.md)
