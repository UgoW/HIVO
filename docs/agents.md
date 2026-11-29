# Les agents — architecture, rôles, outils et incohérences

État du code au 2026-11-29 (après les décisions D1 à D83 et cinq essais E2E réels).
- Code : `src/modules/agents/` (agents, prompts, schémas), `src/modules/orchestration/` (graphe), `src/modules/tools/` (outils), `src/modules/training-plan/` (règles et enregistrement).
- Historique des choix : `docs/architecture.md`.
- Comptes rendus des essais : `docs/tests/`.

## 1. Le principe

> **Les outils calculent, les agents interprètent, le code tranche les invariants.**

- **Les outils calculent.** Tous les chiffres viennent d'outils déterministes : TRIMP, ATL, CTL, TSB, ACWR, zones de Karvonen, allures mesurées, volume réel. Le prompt commun interdit aux agents de calculer ou d'inventer un chiffre.
- **Les agents interprètent.** Ils lisent ces chiffres, les confrontent et proposent ou décident.
- **Le code tranche ce qui ne doit pas dépendre d'un modèle** : les règles de douleur ; la structure du programme (une course le jour J, chaque semaine couverte, pas de séance « Repos ») ; la classification d'un changement (D38) ; l'enregistrement ; la validation du coureur.

Un agent est fait de quatre éléments. Il n'y a pas de « skill » au sens d'un module chargé à la demande : ce sont ces quatre éléments qui le définissent.

| Élément | Rôle | Fichier |
|---|---|---|
| un **prompt** | rôle, consignes et principes d'entraînement | `prompts.ts` |
| une **liste d'outils** | ce qu'il peut lire, ou faire | `agents.ts`, `AGENT_TOOLS` |
| un **schéma de réponse** | la forme, validée par Zod, de sa réponse finale | `schemas.ts` |
| des **garde-fous** | refus du modèle, plafond de 12 appels, cache de prompt, trace en cas d'échec | `agents.ts` |

Chaque agent est un `createAgent` de LangChain : une boucle où le modèle appelle des outils, puis rend une réponse structurée (`toolStrategy`). Il est sans état (`checkpointer: false`) et n'a pas de mémoire propre. Le contexte lui est fourni à chaque demande par l'orchestrateur.

## 2. L'orchestration (LangGraph)

```
            ┌──────────────┐
            │ load_context │  code : objectif, programme, profil, séance prévue du jour,
            └──────┬───────┘         mémoire des 3 dernières exécutions (D75)
          ┌────────┴────────┐
    ┌─────▼─────┐     ┌─────▼────────┐
    │ Analyste  │     │ Récupération │   en parallèle, sans se voir
    └─────┬─────┘     └─────┬────────┘
          └────────┬────────┘
             ┌─────▼─────┐
             │   Coach   │◄────────────────────────────┐ révision (au plus 2)
             └─────┬─────┘                             │ consignes du Stratège,
             ┌─────▼─────┐   vérifications du serveur  │ problèmes de la grille,
             │ Stratège  │◄─ (brouillon, programme,    │ règles enfreintes,
             └─────┬─────┘    allures, volume)         │ invariants de structure
                   │ accepted ──► le code enregistre ──┘ (si refus du serveur)
                   │               (plans.commit)
         ┌─────────┼───────────────┬─────────────────────┐
     changement  changement     allègement de       rejected / unchanged
     mineur      important      sécurité (D74)             │
         │       ⏸ pause            │                      ▼
         ▼       (interrupt)        ▼                     fin
     version N+1  → validation   version N+1
                    du coureur
```

- **Déclencheurs** :
  - `new_activity` et `daily_recovery`, regroupés en une seule exécution par synchro ;
  - `weekly_planning`, le dimanche à 20 h ;
  - `goal_changed` et `pain_reported`, à chaque déclaration ;
  - `user_request` : **demande libre du coureur** (`POST /api/v1/agent-runs` avec un `message`, D90). Elle passe par le même circuit, avec les mêmes règles et la même validation. Le message est transmis aux 4 agents comme une donnée, qui ne change ni les règles ni les rôles.
- **Une exécution à la fois.** Une pause libère le verrou. L'état est sauvegardé (`SqliteSaver`), et l'exécution reprend là où elle s'est arrêtée.
- **Suivi** : chaque agent laisse une contribution en base (réponse, appels d'outils, tokens, durée), même en cas d'échec. Le suivi en direct passe par SSE.

## 3. Les quatre agents

### Analyste — « que disent les données ? »
- **Rôle** : il analyse chaque nouvelle séance (intensité réelle et respect de la prescription du jour), situe la charge et la progression, et signale les risques. Il ne propose rien sur le programme.
- **Outils** :
  - `get_activities` et `get_activity_detail` ;
  - `get_load_metrics` (charge et volume hebdomadaire réel) ;
  - `get_progression` (facteur d'efficacité et prédiction de Riegel) ;
  - `get_pain_reports` (douleurs déclarées, pour nuancer sa lecture, D85) ;
  - `update_athlete_profile`, une **écriture bornée par le serveur** : FC max seulement à la hausse, de 5 bpm au plus et jamais au-delà de la FC observée. Dans une exécution, la mise à jour est validée tout de suite mais **appliquée à la décision finale** (D86), pour que toute l'exécution voie le même profil.
- **Réponse** (`AnalysisReport`) : synthèse, une analyse par séance, tendances, signaux (`info` ou `warning`), mises à jour du profil, indicateurs indisponibles.
- **Consignes ajoutées après les essais** :
  - ne pas rouvrir les anciennes séances quand il n'y a pas de nouvelle activité (essai n°1 : 15 appels pour rien) ;
  - justifier tout changement de lecture par rapport aux décisions récentes.

### Récupération — « le coureur est-il prêt ? »
- **Rôle** : elle évalue la récupération et le risque de blessure. Elle donne un statut (`green`, `orange` ou `red`), une zone de FC maximale et une durée.
- **Outils** :
  - `get_wellness_trends` (VFC, FC au repos et sommeil, comparés à la référence de 60 jours) ;
  - `get_load_metrics` (charge et volume hebdomadaire réel) ;
  - `get_recent_activities` ;
  - `get_pain_reports` ;
  - `get_upcoming_sessions` (prochaines séances, pour signaler celles qui dépassent sa limite, D85).
- **Sa limite est bloquante** (D84) : pendant `forDays` jours, le serveur refuse toute séance au-dessus de `maxIntensityZone` (une séance intense sans zone compte comme Z4), et renvoie la proposition au Coach.
- **Réponse** (`RecoveryAssessment`) : statut, facteurs examinés, `maxIntensityZone`, `forDays`, justification, indicateurs indisponibles.
- **Consigne sur la douleur** : de 7 à 10, `red` ; de 4 à 6, au moins `orange` et zone 2 ; de 1 à 3, vigilance.

### Coach — « que faut-il prescrire ? »
- **Rôle** : il construit le programme jusqu'à la course, ou l'adapte en touchant le moins possible de séances. Il confronte l'Analyste et la Récupération (`tensions`) et, en révision, répond à chaque consigne : `applied`, ou `disputed` avec des preuves.
- **Outils** :
  - `get_goal`, `get_current_plan`, `get_upcoming_sessions` ;
  - `get_training_rules` (règles et invariants actifs) ;
  - `get_load_metrics` et `get_pace_zones` (allures réellement courues dans chaque zone) ;
  - `draft_plan_changes`, une simulation qui donne la validité, le classement D38, les violations et le **résumé du programme obtenu** (minutes par semaine, couverture, course ; D88), sans rien écrire ;
  - `search_knowledge` (base documentaire).
- **Réponse** (`PlanProposal`) : version de base, résumé, modifications (ajouter, modifier ou supprimer une séance), justification, tensions, réponses, sources.
- **Il n'écrit rien.** Sa proposition est enregistrée **telle quelle** si le Stratège l'accepte.
- **En révision, il n'envoie que ses corrections** (D87) : ses modifications précédentes sont numérotées, il en retire certaines (`dropPrevious`) et en ajoute de nouvelles. Le code fusionne, et le Stratège juge la version complète.

### Stratège — « la proposition tient-elle ? »
- **Rôle** : il juge la proposition sans la réécrire (D71). Il remplit une **grille de critique en 7 critères**, chacun avec ses preuves : `coverage`, `paces`, `volume`, `recovery`, `key_sessions`, `pain_rules`, `sources`. Ensuite, il décide : `accepted`, `revise` ou `rejected`.
- **Ce qu'il reçoit déjà dans sa demande** (D81) :
  - le brouillon de la proposition, calculé par le serveur ;
  - le programme qui en résulterait (séances, première et dernière date, course, minutes par semaine) ;
  - les règles, les allures mesurées et le volume réel ;
  - ses consignes précédentes et les réponses du Coach.
- **Outils** : `get_goal`, `get_current_plan` et `search_knowledge`, en lecture seule. Le reste lui est fourni par les vérifications du serveur.
- **Ce que le code impose** :
  - `accepted` avec un critère en `problem` force une révision (D72) ;
  - au dernier tour, les problèmes restants sont joints à la proposition présentée au coureur.

## 4. La couche d'outils (15 outils)

Les outils sont définis une seule fois (`tool-registry.ts`). Ils sont exposés aux agents, et le seront au serveur MCP (lot 3).

| Outil | Ce qu'il renvoie | Analyste | Récupération | Coach | Stratège |
|---|---|---|---|---|---|
| `get_activities` | activités sur une période | ✔ | | | |
| `get_recent_activities` | dernières activités | | ✔ | | |
| `get_activity_detail` | TRIMP, temps par zone, facteur d'efficacité | ✔ | | | |
| `get_load_metrics` | ATL, CTL, TSB, ACWR, charges sur 14 jours, **volume par semaine** | ✔ | ✔ | ✔ | |
| `get_progression` | facteur d'efficacité, prédiction du temps de course | ✔ | | | |
| `get_pace_zones` | allure médiane et quartiles par zone, allure de course visée | | | ✔ | |
| `get_wellness_trends` | écarts de VFC, de FC au repos et de sommeil | | ✔ | | |
| `get_pain_reports` | douleurs actives et récentes | ✔ | ✔ | | |
| `update_athlete_profile` | **écriture bornée** du profil | ✔ | | | |
| `get_goal` | course, date, temps visé, jours restants | | | ✔ | ✔ |
| `get_current_plan` | programme en cours, avec les références des séances | | | ✔ | ✔ |
| `get_upcoming_sessions` | prochaines séances | | ✔ | ✔ | |
| `get_training_rules` | règles de douleur et invariants actifs | | | ✔ | |
| `draft_plan_changes` | simulation : validité, classement D38, violations, résumé du programme | | | ✔ | |
| `search_knowledge` | extraits de la base documentaire (RAG) | | | ✔ | ✔ |

Aucun agent ne peut écrire le programme. Seul l'orchestrateur le fait, après la décision du Stratège. Le Stratège reçoit le résultat de `draft_plan_changes`, `get_training_rules`, `get_pace_zones` et du volume réel dans ses vérifications du serveur (D81), calculé une fois par le code.

## 5. Ce qui est garanti par le code, et ce qui dépend du modèle

| Garanti par le code (déterministe) | Dépend du jugement du modèle |
|---|---|
| Règles de douleur (paliers 1-3, 4-6, 7-10) | Évaluation de la récupération (statut, zone maximale, durée) |
| Zone maximale de la Récupération pendant `forDays` jours (D84) | Lecture des signaux par l'Analyste |
| Une séance race le jour J, chaque semaine couverte, rien après la course | Qualité de la progression (volume, semaines allégées) |
| Pas de séance « Repos » | Cohérence des allures (vérifiée par la grille, pas par le code) |
| Classement D38, validation du coureur, allègement de sécurité | Choix des séances clés |
| Version de base (conflit si le programme a changé) | Pertinence des sources citées |
| Sources : le `chunkId` cité doit avoir été renvoyé, et la citation figurer mot pour mot dans l'extrait (D89) | Choix des sources citées |
| Bornes de mise à jour du profil, appliquées en fin d'exécution (D86) | Interprétation de la demande libre du coureur |
| Plafond de 12 appels par agent, 2 révisions au plus | Décision finale du Stratège |

## 6. Ce que le travail a produit (essais 1 à 5)

| Constat d'un essai | Cause | Réponse |
|---|---|---|
| Allures inventées (n°1) | Aucune allure mesurée disponible | `get_pace_zones` (D69) |
| Volume de départ sous-estimé (n°1) | Seulement des ratios | volume hebdomadaire réel (D70) |
| Aucun débat (n°1) | Le Stratège corrigeait lui-même | il juge sans réécrire (D71), grille de critique (D72), le Coach peut contester (D73) |
| Programme sans course, puis troué (n°2, n°4) | Jugement du modèle insuffisant | invariants de structure vérifiés par le code (D78, D83) |
| Stratège bloqué au plafond (n°3, n°4) | Champs obligatoires omis en fin de réponse | champs facultatifs complétés par le serveur (D82) |
| Coach qui réécrit des brouillons valides (n°3) | Pas de consigne d'arrêt | il répond dès que le brouillon est valide |
| **30 / 31, 5 étapes sur 5, 5 révisions, 2 contestations acceptées (n°5)** | | |

## 7. Incohérences relevées, et leur traitement

Les 12 incohérences relevées le 2026-11-29 ont été tranchées en séance de scopage (décisions D84 à D90, `docs/architecture.md`).

| # | Incohérence | Traitement |
|---|---|---|
| 1 | La limite de la Récupération n'était qu'un avis, alors que la douleur est bloquante | ✅ **D84** : règle de code `recovery`, aucune séance au-dessus de `maxIntensityZone` pendant `forDays` jours |
| 2 | L'Analyste et la Récupération travaillaient à l'aveugle l'un de l'autre | ✅ **D85** : `get_pain_reports` pour l'Analyste, `get_upcoming_sessions` pour la Récupération ; ils restent en parallèle |
| 3 | Le profil pouvait changer pendant la phase parallèle | ✅ **D86** : mise à jour validée tout de suite, appliquée à la décision finale |
| 4 | Chaque révision recopiait tout le programme (31 séances) | ✅ **D87** : le Coach n'envoie que ses corrections (`dropPrevious` et nouvelles modifications), le code fusionne |
| 5 | Deux outils pour un même calcul (`get_load_metrics`, `get_load_status`) | ✅ `get_load_status` supprimé |
| 6 | Le Stratège gardait des outils redondants avec ses vérifications du serveur | ✅ il ne garde que `get_goal`, `get_current_plan` et `search_knowledge` |
| 7 | Le Coach n'avait pas le résumé du programme du Stratège | ✅ **D88** : `draft_plan_changes` renvoie le même résumé (calcul unique, `programSummary`) |
| 8 | Une citation n'était vérifiée que par son identifiant | ✅ **D89** : une citation qui n'est pas mot pour mot est retirée et signalée |
| 9 | La mémoire n'est pas sélective (un refus peut en sortir au bout de 3 exécutions) | ⚠️ **Non retenu** : limite connue et assumée |
| 10 | Documentation d'architecture en retard sur le code | ✅ tableau des agents mis à jour |
| 11 | Aucune demande libre de l'utilisateur | ✅ **D90** : `POST /agent-runs` (`user_request`), même circuit et mêmes garde-fous |
| 12 | Stabilité non mesurée | ⏳ 3 essais E2E identiques à lancer (`docs/tests/bilan-consommation.md`) |

**Défaut trouvé en chemin** : le test d'upload échouait parfois, parce que les fichiers de test qui s'exécutent en parallèle partageaient le même dossier temporaire. Chaque processus a désormais son dossier (`UPLOAD_DIR`, `upload.ts`).
