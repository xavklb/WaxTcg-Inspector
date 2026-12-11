# WAX Inspector

Extension Chrome (non officielle) pour [WAX](https://waxtcg.com) : quoi acheter, quoi vendre, à quel prix, avec qui échanger.

Elle n'achète et ne vend rien toute seule, c'est toujours toi qui valides sur le site.

![Aperçu](store/screenshots/1-vendre.png)

## Onglets

- **Acheter** : cartes en vente sous leur prix de revente, avec le gain après taxe.
- **Enchères** : enchères qui finissent bientôt sous leur valeur, avec une mise max.
- **Vendre** : tes cartes à vendre en premier et tes annonces à corriger (dépassée, trop chère, trop basse).
  "Préremplir sur WAX" remplit la vente groupée du site : jusqu'à 20 cartes, 1 ♫ sous le moins cher mais jamais au-dessus des dernières ventes, 72 h.
- **Échanges** : joueurs du chat du label, du mur WAX FM ou qui ont des cartes de ta liste de souhaits, et qui cherchent les tiennes. En plus de tes souhaits, l'extension demande les cartes qui te manquent chez tes artistes commencés (les plus proches d'être débloqués d'abord).
  "Préparer l'échange" ouvre "Nouvel échange" déjà rempli. Pas d'échange à plus de 1,5x d'un côté (refusé par le site), pas de joueur avec qui un échange est déjà en cours.
  Un bouton ajoute à ta liste de souhaits les cartes de tes artistes likés que tu n'as pas (30 par passage).
- **Deck** : meilleur deck Face to Face avec ta collection.
- **SNEP** : singles certifiés dont la carte n'est pas encore montée.

La plupart des seuils se changent dans les réglages (⚙).

## Installation

1. `chrome://extensions`, activer le mode développeur
2. "Charger l'extension non empaquetée", dossier `extension/`
3. Ouvrir waxtcg.com (connecté), cliquer sur l'icône, puis Analyser

## Dev

Node 20+, pas de dépendances.

```bash
npm test
npm run preview   # http://127.0.0.1:5178
npm run package
```

## Attention

Les règles de WAX interdisent les scripts. L'extension lit l'API avec ta session et clique à ta place pour préremplir les ventes et ajouter des souhaits. Risque de ban, à utiliser avec modération.

[Confidentialité](PRIVACY.md) - [Publication](store/README.md)
