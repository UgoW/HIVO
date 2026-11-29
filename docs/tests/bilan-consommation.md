# Bilan de consommation et de stabilité — essais E2E réels (2026-11-29)

Source : les 6 rapports `data/e2e/rapport-*.json` (essais 0 à 5), modèle `claude-haiku-5-5`.

## Par essai

| Essai | Coût | Tokens en entrée | Tokens en sortie | Lus depuis le cache | Étapes réussies | Contrôles |
|---|---|---|---|---|---|---|
| 0 | 0,027 $ | 173 k | 20 k | 0 % | 0 / 4 | 4 / 8 |
| 1 | 0,118 $ | 904 k | 55 k | 0 % | 4 / 4 | 20 / 20 |
| 2 | 0,101 $ | 765 k | 48 k | 52 % | 4 / 5 | 23 / 25 |
| 3 | 0,152 $ | 1 189 k | 66 k | 64 % | 3 / 5 | 19 / 23 |
| 4 | 0,051 $ | 371 k | 28 k | 76 % | 0 / 5 | 4 / 5 |
| 5 | 0,211 $ | 1 620 k | 98 k | 57 % | 5 / 5 | 30 / 31 |
| **Total** | **≈ 0,66 $** | 5,0 M | 0,31 M | | | |

## Par type d'exécution (étapes réussies)

| Exécution | Réussies | Coût moyen | Fourchette | Durée moyenne |
|---|---|---|---|---|
| Construction du programme (`goal_changed`) | 4 / 6 | 0,039 $ | 0,021 – 0,083 $ | 93 s (jusqu'à 208 s) |
| Séance + bilan du matin (`new_activity`, `daily_recovery`) | 4 / 5 | 0,021 $ | 0,017 – 0,026 $ | 32 s |
| Douleur + récupération dégradée (`pain_reported`) | 3 / 5 | 0,040 $ | 0,033 – 0,044 $ | 63 s |
| Planification de la semaine (`weekly_planning`) | 3 / 5 | 0,031 $ | 0,015 – 0,049 $ | 38 s |
| Désaccord forcé (Coach simulé) | 2 / 3 | 0,023 $ | 0,019 – 0,028 $ | 38 s |

## Par agent (moyenne par contribution)

| Agent | Contributions | Tokens en entrée | Tokens en sortie | Lus depuis le cache |
|---|---|---|---|---|
| Récupération | 24 | 8 k | 1,3 k | 0 % |
| Analyste | 22 | 14 k | 2,0 k | 9 % |
| Coach | 30 | 78 k | 4,4 k | 55 % |
| Stratège | 26 | 84 k | 4,1 k | 47 % |

Le Coach et le Stratège font environ 90 % de la consommation.

## Estimation en usage réel

Hypothèse : une exécution par jour (synchro du matin, avec la séance et le bilan), plus la planification du dimanche.

- **Ordre de grandeur** : 0,02 à 0,04 $ par jour, soit **0,60 à 1,30 $ par mois** ;
- **en plus** : 0,04 à 0,08 $ à chaque nouvel objectif.

Réserves :
- **Tarifs non vérifiés** : le calcul utilise 0,10 $ et 0,50 $ par million de tokens (`scripts/lib/runs.ts`), à confirmer sur la grille d'Anthropic.
- **Coût surestimé** : les tokens lus depuis le cache sont comptés au plein tarif, donc le coût réel est plus bas.

## Stabilité : pas encore démontrée

- **Une seule réussite complète** : l'essai 5 (5 étapes sur 5). Le code a changé entre chaque essai, après chaque défaut trouvé : ce sont 6 versions, pas 6 répétitions.
- **Des réponses qui varient** : le modèle ne répond pas toujours pareil. Pour une même étape, le coût varie jusqu'à un facteur 4 selon le nombre de révisions (de 0,021 à 0,083 $ pour la construction).
- **Ce qui est solide** :
  - les garde-fous ont tous fonctionné : plafond d'appels, arrêt des étapes sans programme, invariants vérifiés par le code, règles de douleur ;
  - aucun échec n'a écrit de données incorrectes ;
  - chaque échec a été diagnostiqué grâce à la trace.
- **Pour conclure** : 3 essais identiques, sans modifier le code (environ 0,60 $), donneraient un taux de réussite et une fourchette de coût mesurés sur des essais comparables.
