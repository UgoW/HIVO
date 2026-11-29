# Compte rendu — test E2E n°4 (2026-11-29)

Quatrième essai réel, le premier avec la trace complète des agents en échec (erreurs de format et résultats d'outils, ajoutés après le test n°3). Rapports bruts : `data/e2e/rapport-2026-11-29T12-31-18.md` et `.json` (non versionnés).

## 1. Résultat : échec à l'étape A (0,051 $, 97 s)

| Agent | Ce qu'il a fait |
|---|---|
| Récupération | Statut green, zone max 3 |
| Analyste | Charge et volume corrects. L'historique corrigé compte maintenant la sortie longue du dimanche : semaine en cours à 36,1 km, ACWR à 1,05. |
| Coach | 7 séances : du 30/11 au 08/12, **puis directement la course** du 07/02. Le brouillon était valide. |
| Stratège | **12 appels au modèle, dont 10 réponses finales refusées**, puis le plafond est atteint. |

Les étapes B à E n'ont pas été lancées, faute de programme : c'est le garde-fou prévu, qui évite de payer des étapes inutiles.

## 2. La cause, enfin visible

La trace donne le message exact des 10 refus :

```
Failed to parse structured output for tool 'StrategistDecision':
- Instance does not have required property "revisionInstructions".
- Instance does not have required property "sources".
```

Le Stratège écrit d'abord sa grille de critique (7 critères, chacun avec ses preuves), puis la décision et la justification. Il **omet ensuite systématiquement les deux derniers champs**, qui ont pourtant une valeur naturelle par défaut (`null` et `[]`). Renvoyer l'erreur au modèle ne corrige rien : il refait la même omission 10 fois.

C'est vraisemblablement aussi la cause de l'échec du Stratège à l'étape C du test n°3 (12 appels au modèle pour 4 appels d'outils).

## 3. Problèmes, causes et solutions

| # | Problème | Cause | Solution | État |
|---|---|---|---|---|
| 1 | Stratège bloqué par des réponses refusées | Champs à valeur par défaut déclarés obligatoires. Avec `.default()`, LangChain (`toolStrategy`) les garde obligatoires (vérifié). | Champs `.optional()` (`sources`, `revisionInstructions`, `tensions`, `responses`, `unavailableIndicators`), complétés par le serveur (`withDefaults`). Test de non-régression : une décision sans ces champs est acceptée du premier coup. | Corrigé |
| 2 | Programme troué : rien entre le 08/12 et la course | L'invariant D78 vérifiait la course mais pas la couverture des semaines. C'est la grille du Stratège (`coverage`) qui devait le voir, mais elle n'a jamais pu aboutir. | L'invariant de structure exige à la création **au moins une séance chaque semaine** jusqu'à la course. Sinon, renvoi automatique au Coach avec les semaines vides. | Corrigé |

## 4. Ce qu'on en retient pour l'oral

- **La trace a payé** : en un essai, elle a transformé un « plafond atteint » inexplicable en un message d'erreur précis, et la correction tient en quelques lignes.
- **Un schéma doit être facile à remplir pour le modèle** : un champ obligatoire en fin de longue réponse est oublié. Les valeurs par défaut doivent être complétées par le code, pas exigées du modèle.
- **Ce que le modèle ne vérifie pas, le code doit le vérifier** : même conclusion qu'au test n°2. La couverture du programme est désormais un invariant, et ne dépend plus d'une grille qui peut ne jamais aboutir.
