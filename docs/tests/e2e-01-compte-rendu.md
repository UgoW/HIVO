# Compte rendu — test E2E n°1 (2026-11-29)

Premier test de bout en bout des 4 agents avec le vrai modèle (`claude-haiku-5-5`). Rapports bruts : `data/e2e/rapport-2026-11-29T11-31-42.md` et `.json` (non versionnés).

## 1. Objectif et protocole

**Objectif** : éprouver, avec le vrai modèle, la réflexion des agents, l'orchestration (parallèle, pause, validation, versions), les règles de prévention et la base documentaire (RAG).

**Protocole** (`npm run e2e`, `scripts/e2e.ts`) :

- **Base séparée**, recréée à chaque essai dans `data/e2e/<horodatage>/` : la base du coureur n'est jamais touchée.
- **Données synthétiques** :
  - profil : homme, FC max 188 bpm, FC au repos 50 bpm ;
  - 8 semaines de sorties, soit 32 fichiers FIT générés : footing le mardi, fractionné le jeudi, footing le samedi, sortie longue progressive le dimanche ;
  - 60 jours de santé (VFC, FC au repos, sommeil, stress, Body Battery) avec un léger bruit ;
  - objectif : 10 km en 50 min, 10 semaines plus tard ;
  - un document synthétique dans la base documentaire.
- **4 étapes**. Chacune est une exécution complète du graphe : `load_context`, puis l'Analyste et la Récupération en parallèle, puis le Coach, puis le Stratège, puis le classement D38 et, si besoin, la pause et la validation.
- **Contrôles déterministes** sur l'état de la base. La qualité du raisonnement est laissée à la lecture humaine.
- **Plafond de coût** : 0,25 $. Le scénario confirme avant de démarrer, puis n'ouvre pas une étape qui risquerait de dépasser le plafond.
- Les appels payants sont lancés par le développeur. Le code de test, lui, est vérifié sans appel au modèle (à blanc, et avec des modèles simulés).

## 2. Essai 0 : un échec utile (0,027 $)

Le premier lancement a échoué aux 4 étapes. Il a révélé **des bugs d'intégration de LangChain**, et non des erreurs de raisonnement des agents.

| Bug | Symptôme | Cause | Correctif |
|---|---|---|---|
| Double appel au modèle | `400 This model does not support assistant message prefill` (Stratège, Analyste) | Après une réponse structurée hors schéma, `createAgent` (langchain 1.6.8) la renvoie au modèle par un `Command(goto)` **et** par la route normale. Cette seconde route n'existe qu'à cause du hook `afterModel` de `modelCallLimitMiddleware`. La seconde branche rappelle le modèle sur une conversation qui finit par la réponse de l'assistant, ce qu'Anthropic refuse. | Le middleware maison `modelCallGuard` (`src/modules/agents/agents.ts`) compte les appels dans `wrapModelCall`, sans `afterModel`. |
| Limite de récursion | `Recursion limit of 25 reached` (Analyste, étape C) | Les nœuds de middleware faisaient passer chaque appel au modèle de 2 à 4 étapes LangGraph. L'Analyste atteignait la limite après environ 6 appels. | `recursionLimit` explicite ; c'est le plafond de 12 appels qui borne le coût. |
| *(latent)* Outil jamais exécuté | Aurait donné `tool_use` sans `tool_result` (400) | Quand le modèle appelle un outil **et** donne en même temps une réponse finale invalide, LangChain n'exécute pas l'outil. | `modelCallGuard` donne à tout appel resté sans réponse un résultat « non exécuté ». |

**Méthode** : chaque bug a d'abord été **reproduit localement** avec `fakeModel` (sans coût), puis corrigé et couvert par un test de non-régression (`agents.test.ts`).

**Ce qu'on en retient** : les modèles simulés ne produisent que les réponses qu'on leur écrit, et ne pouvaient donc pas révéler ces bugs. Il fallait un **test réel, peu cher et plafonné**. Le scénario a aussi été amélioré : une étape sans programme n'est plus lancée, pour ne pas payer pour rien.

## 3. Essai 1 : 20 contrôles sur 20 (0,118 $, environ 3 min 15 s)

| Étape | Échanges entre agents | Résultat | Coût | Durée |
|---|---|---|---|---|
| **A. Construction du programme** | Récupération **green**. L'Analyste relève une CTL de 34,6, une ACWR de 0,70 et prédit 48 min 06 s au 10 km. Le Coach fait 3 recherches documentaires et produit **38 séances**, validées du premier coup par `draft_plan_changes`. Le Stratège **accepte** et cite 2 sources. | Pause (création = changement important), validation, **version 1** | 0,031 $ | 77 s |
| **B. Séance trop intense + bilan** | L'Analyste lit la séance du jour comme très intense (100 % en Z5, TRIMP 161). Le serveur **refuse** sa mise à jour de la FC max (184 bpm, inférieure aux 188 déjà enregistrés). Récupération **orange**, Z2 pendant 2 jours. Le Coach plafonne un footing. Le Stratège dit « modified ». | Changement mineur, **version 2** enregistrée automatiquement | 0,026 $ | 32 s |
| **C. Récupération dégradée + douleur 5/10** | Récupération **red** (VFC −25 %, FC au repos +8 bpm, douleur). Le Coach applique la règle de douleur 4-6 à la lettre. Le Stratège raccourcit une séance et **conteste** le Coach : le statut rouge doit être revu avant toute séance intense. | Pause (sortie longue retirée, 3 séances touchées), **version 3**, aucune règle enfreinte | 0,033 $ | 53 s |
| **D. Planification + base documentaire** | Récupération **orange**. Le Stratège **refuse une partie** de la proposition (il garde une séance de faible charge) et remarque que la douleur a été « marquée résolue le jour même, à confirmer ». | Pause, **version 4**, citations vérifiées dans le texte | 0,029 $ | 33 s |

**Points forts observés :**

- **L'orchestration complète fonctionne** sur 4 exécutions : agents en parallèle, enchaînement, pause, validation, versions successives et traçabilité en base.
- **Les règles de prévention** (paliers de douleur) sont appliquées et citées précisément. `checkSafety` ne trouve aucune infraction.
- **Les écritures bornées** fonctionnent : la mise à jour de la FC max hors bornes a été refusée par le serveur.
- **Aucune source inventée** : chaque citation figure dans l'extrait cité, et le serveur n'a rien eu à retirer.
- **Le Stratège arbitre réellement** aux étapes C et D, et justifie ses désaccords.

## 4. Problèmes constatés, causes et solutions

Les contrôles étaient tous au vert. Ces problèmes viennent de **la lecture humaine du rapport**.

| # | Problème | Cause dans le code | Solution (décision) | État |
|---|---|---|---|---|
| 1 | **Allures inventées** : fractionné en Z4 à 5'30–5'50/km, alors que l'allure de course visée est 5'00/km | Aucun outil ne donne d'allure par zone : le Coach devine | **D69** : `get_pace_zones`, des allures mesurées zone par zone sur les sorties réelles | Fait, à confirmer par l'essai 2 |
| 2 | **Volume de départ sous-estimé** : 130 min la 1re semaine, contre environ 180 à 200 min réellement courues | Le Coach n'a que des ratios (ACWR de 0,70 lue comme « charge basse ») | **D70** : volume réel des 8 dernières semaines | Fait, à confirmer par l'essai 2 |
| 3 | **Aucun débat** : 0 révision sur 4 exécutions | Le Stratège a les outils pour corriger lui-même (`modified`), ce qui est plus court que de renvoyer au Coach | **D71** : le Stratège juge sans réécrire, et l'orchestrateur écrit. **D72** : grille de critique, avec révision forcée | Fait, à confirmer par l'essai 2 |
| 4 | **Le Coach ne confronte pas les avis** | Il obéit à la Récupération ; l'Analyste et la Récupération ne se voient pas | **D73** : `tensions`, et le droit de contester une consigne | Fait, à confirmer par l'essai 2 |
| 5 | **Coût dominé par les entrées** : 94 % des tokens | Les conversations sont renvoyées en entier à chaque appel, sans cache ; le Stratège relit le programme complet | **D76** : cache de prompt d'Anthropic | Fait, à confirmer par l'essai 2 |
| 6 | **L'Analyste tourne à vide** : 15 appels d'outils et 77 000 tokens à l'étape C, sans nouvelle activité | Pas de consigne pour ce cas | **D76** : consigne dans le prompt | Fait, à confirmer par l'essai 2 |
| 7 | **L'Analyste se contredit** : « pas d'alerte » en B, « hausse brutale de charge » en D, sur les mêmes données | Aucune mémoire d'une exécution à l'autre | **D75** : résumé des 3 dernières décisions et des refus du coureur | Fait, à confirmer par l'essai 2 |
| 8 | **Une baisse protectrice exige la validation** (étape C) | D38 ne fait pas la différence entre alléger et charger | **D74** : allègement de sécurité automatique, avec douleur active ou statut rouge | Fait, à confirmer par l'essai 2 |
| 9 | **Horizon incohérent** : la planification modifie une séance 11 jours plus tard pour une limite de 3 jours | La semaine à planifier n'est pas précisée | **D76** : semaine visée explicite | Fait, à confirmer par l'essai 2 |
| 10 | **Version créée sans aucun changement** (étape B : un footing déjà en Z2 « plafonné en Z2 ») | `unchanged` seulement si la liste de modifications est vide | **D76** : comparaison des séances avant et après | Fait, à confirmer par l'essai 2 |
| 11 | **Limites du scénario** : en B, aucune séance n'était prévue ce jour-là ; le RAG ne comptait que 2 extraits | Le programme commence le lendemain ; document synthétique | **D77** : horloge avancée, vrai PDF, étape E | Fait, à confirmer par l'essai 2 |

## 5. Ce que les contrôles ne voient pas

Le 20 sur 20 porte sur **la forme** : dates, une seule séance `race`, règles de douleur, citations présentes dans le texte. Il ne dit rien de **la qualité du coaching** : allures cohérentes avec l'objectif, volume cohérent avec l'historique, utilité réelle d'un changement.

Ce qui change dans le scénario v2 :

- des **contrôles de fond** : volume de la 1re semaine par rapport au volume récent, et allures par rapport aux allures mesurées ;
- une **étape E de désaccord forcé** : un Coach simulé propose volontairement une progression excessive et des allures incohérentes. On vérifie que **le vrai Stratège** la renvoie, et que le Coach corrige au tour suivant.

## 6. Chiffres

| Agent | Tokens en entrée | Tokens en sortie | Appels d'outils |
|---|---|---|---|
| Récupération | 33 049 | 5 410 | 17 |
| Analyste | 115 959 | 11 941 | 27 |
| Coach | 339 962 | 17 668 | 31 |
| Stratège | 414 706 | 20 249 | 23 |
| **Total** | **903 676** | **55 268** | **98** |

- **94 % des tokens sont des entrées**, ce qui justifie le cache de prompt (D76).
- **Le Stratège est l'agent le plus cher** (jusqu'à 140 000 tokens en entrée à l'étape B), bien qu'il produise peu.
- **Le coût affiché** (0,118 $) applique les tarifs codés dans `scripts/lib/runs.ts` (0,10 $ et 0,50 $ par million de tokens), à confirmer sur la grille tarifaire d'Anthropic.

## 7. Suite

**État au 2026-11-29** : les décisions D69 à D77 sont mises en œuvre et couvertes par des tests automatiques (266 tests, sans appel au modèle). Leur effet réel reste à mesurer par l'essai 2.

- Mise en œuvre des décisions D69 à D77 (voir `docs/architecture.md`).
- **Essai 2** avec le scénario v2 (5 étapes, plafond de 0,40 $, un vrai PDF pour le RAG). Son compte rendu ira dans `docs/tests/e2e-02-compte-rendu.md`, pour comparer avant et après.
