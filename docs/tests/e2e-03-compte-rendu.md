# Compte rendu — test E2E n°3 (2026-11-29)

Troisième essai réel. Il mesure l'effet des décisions D78 à D81, prises après le test n°2 (`e2e-02-compte-rendu.md`). Rapports bruts : `data/e2e/rapport-2026-11-29T12-19-54.md` et `.json` (non versionnés).

## 1. Résultats : 19 contrôles sur 23 (0,152 $, environ 4 min)

| Étape | Échanges | Résultat | Coût | Durée |
|---|---|---|---|---|
| **A. Construction** | Le Coach construit **29 séances jusqu'à la course**, avec une séance race le 07/02. Le Stratège vérifie la couverture grâce aux vérifications du serveur, et n'appelle plus que 3 outils (au lieu de 7). | ✔ course le jour J ; ✔ 25 allures dans la fourchette mesurée ; ✖ volume de la 1re semaine à 79 % du volume récent (seuil du test : 80 %) | 0,021 $ | 49 s |
| **B. Séance trop intense** | L'Analyste compare la séance réalisée à la prescription. Le Coach retire le fractionné du 04/12 et ramène les deux jours suivants en zone 1-2. Le Stratège tranche explicitement pour la Récupération, contre une ACWR « optimale ». | Version 2, enregistrée automatiquement | 0,022 $ | 38 s |
| **C. Douleur 5/10** | Le Stratège fait 12 appels au modèle pour seulement 4 appels d'outils, et produit 13 600 tokens en sortie. | ✖ plafond de 12 appels atteint | 0,051 $ | 80 s |
| **D. Planification** | Le Coach appelle `draft_plan_changes` **10 fois** : les 10 brouillons sont valides (vérifié en rejouant les appels sur une copie de la base). | ✖ plafond de 12 appels atteint | 0,030 $ | 29 s |
| **E. Désaccord forcé** | Le Stratège relève 4 problèmes (allures, volume, récupération, séances clés) et renvoie la proposition **2 fois**. Il repère que le Coach dit avoir appliqué les consignes alors que sa proposition ne les applique pas, puis rejette. | ✔ problème relevé au tour 0 ; ✔ 2 révisions ; ✖ correction non acceptée | 0,028 $ | 48 s |

## 2. Ce qui s'est amélioré depuis le test n°2

- **Programme complet** : 29 séances jusqu'à la course, avec une seule séance race le jour J. L'invariant vérifié par le code (D78) n'a même pas eu à intervenir.
- **Allures** : 25 séances sur 25 sont dans la fourchette mesurée de leur zone.
- **Stratège plus économe en outils** : 3 à 4 appels d'outils au lieu de 6 à 7, grâce aux vérifications fournies par le serveur (D81).
- **Jugement critique réel (étape E)** : il a refusé deux fois une proposition fautive, et détecté une réponse « applied » qui ne correspondait pas aux modifications.
- **Cache** : 64 % des tokens d'entrée lus depuis le cache (52 % au test n°2).
- **Diagnostic possible** : grâce à la trace des agents en échec (D81), la cause des deux échecs a pu être cernée.

## 3. Problèmes constatés, causes et solutions

| # | Problème | Cause | Solution | État |
|---|---|---|---|---|
| 1 | **Le Coach réécrit une proposition déjà valide** (étape D, 10 brouillons valides) jusqu'au plafond | Le prompt disait « corrige jusqu'à ce que valid soit vrai », mais pas de s'arrêter ensuite | Consigne ajoutée : dès que le brouillon est valide, il répond | Corrigé |
| 2 | **Le Stratège dépasse le plafond (étape C)** : 4 outils pour 12 appels au modèle | Très probablement des réponses finales refusées car hors schéma (environ 8 tentatives, 13 600 tokens en sortie). Les messages d'erreur n'étaient pas encore tracés. | La trace garde désormais les **erreurs de format** et le début du **résultat de chaque outil**. Le prochain essai dira quel champ pose problème. | Instrumenté, cause à confirmer |
| 3 | **Étape E : correction refusée** | **Erreur du scénario, pas des agents** : la correction scriptée gardait un fractionné en zone 4 alors que la Récupération limitait à la zone 2. Le Stratège avait raison. | La correction scriptée devient un footing de 35 min en zone 2 | Corrigé |
| 4 | **Historique synthétique incomplet** : la dernière sortie longue du dimanche manquait, si bien que la semaine précédente semblait en chute (119 min) | La génération s'arrêtait la veille du jour de préparation | La sortie du jour est incluse si son heure est passée | Corrigé |
| 5 | **Plafond de 12 appels par agent** | Il borne le coût, mais une construction de 29 séances, ou une révision, en consomme une bonne part | **À décider** : garder 12, ou un plafond plus haut pour le Coach et le Stratège | À valider |
| 6 | **Volume de départ à 79 %** du volume récent | Le Coach part un peu en dessous du volume réel ; le Stratège l'a jugé « cohérent ». L'écart avec le seuil est faible, et le seuil (80 %) est un critère du test, pas une règle. | Aucune pour l'instant : à réévaluer avec l'historique corrigé (problème 4), qui change la moyenne | À observer |

## 4. Chiffres

| | Test n°1 | Test n°2 | Test n°3 |
|---|---|---|---|
| Contrôles réussis | 20 / 20 | 23 / 25 | 19 / 23 |
| Coût | 0,118 $ | 0,101 $ | 0,152 $ |
| Tokens en entrée | 903 676 | 765 414 | 1 189 389 |
| dont lus depuis le cache | 0 % | 52 % | 64 % |
| Tokens en sortie | 55 268 | 48 360 | 65 644 |
| Révisions Coach ↔ Stratège | 0 | 1 | 2 (étape E) |

Le coût monte, parce que le programme complet (29 séances) est plus long et que les deux échecs ont consommé jusqu'au plafond. Le coût affiché applique le plein tarif aux tokens lus depuis le cache.

## 5. Ce qu'on en retient pour l'oral

- **Le score de contrôles ne dit pas tout** : le n°3 a moins de contrôles réussis que le n°2, mais les agents y sont meilleurs (programme complet, allures justes, vrai rejet critique). Deux des quatre échecs viennent du scénario de test lui-même.
- **On ne corrige bien que ce qu'on mesure** : la trace des agents en échec, ajoutée après le n°2, a permis de distinguer deux causes différentes derrière le même message « plafond atteint ». L'une est corrigée ; l'autre est désormais instrumentée.
- **Un plafond de coût est aussi un révélateur** : les deux boucles (brouillons valides répétés, réponses hors schéma) auraient coûté bien plus cher sans lui.
