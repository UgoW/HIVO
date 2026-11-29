# Architecture backend — coach de course multi-agents (EVO / RUNNING AI)

## Contexte
Projet universitaire, développé seul, échéance de moins d'un mois, frontend compris. Il s'agit d'un backend autonome qui exploite les données Garmin d'un coureur unique. Quatre agents LangChain/LangGraph (Analyste, Récupération, Coach, Stratège) analysent les activités et la récupération, puis adaptent un programme d'entraînement construit à rebours depuis une course objectif.

Exigences imposées par l'école :
- au moins 3 agents ;
- une orchestration explicite ;
- des outils réels, sans action simulée ;
- frontend et backend qui communiquent ;
- bonus facultatifs : RAG et MCP.

Le dépôt `/home/openshell/git/Hivo` est vide. Toutes les décisions ci-dessous ont été validées explicitement par l'utilisateur, étape par étape.

## Décisions validées

**Cadrage**
- D1 : un seul coureur.
- D2 : LLM `claude-haiku-5-5` (Anthropic) via LangChain.js (`@langchain/anthropic`).
- D3, D15 : API officielle Garmin, palier **Personal**, en **pull uniquement**, sans renvoi de séances vers la montre.
  - **Mise à jour (étape 3)** : l'authentification suit le document d'intégration Garmin fourni par l'utilisateur. Une **clé d'API personnelle** est échangée contre un JWT (`POST /personalapitoken-service/personal-api/personal-api-key/token`), qui est renouvelé quand il reste moins d'une heure. Il n'y a **pas d'OAuth PKCE**. Les routes `garmin/connect` et `garmin/callback` sont remplacées par `PUT` et `DELETE /garmin/credentials`.
  - Les activités Garmin n'ont pas de séries seconde par seconde, faute d'endpoint dans le document : leur TRIMP sera calculé à partir de la FC moyenne.
- D4, D13 : lots de développement. Lot 1 : socle obligatoire. Lot 2 : RAG. Lot 3 : serveur MCP.
- D12, D14 : moins d'un mois, développeur seul.

**Stack et architecture**
- D6 : Express 5 + Zod.
- D7 : SQLite en mode WAL.
- D8 : TypeORM, avec le driver better-sqlite3.
- D9 : LangGraph.js.
- D10 : un seul processus Node découpé en modules (API, planificateur et tâches), avec des points d'entrée séparés dans le code.
- D11 : couche d'outils métier unique, transformée en outils LangChain pour les agents et publiée par le serveur MCP (lot 3).
- D17 : code organisé par domaine, avec des couches route → service → accès aux données dans chaque module.

**Garmin et données**
- D18, D21, D42 : synchro par pull à 7 h, 13 h et 20 h, plus `POST /garmin/sync`.
- D19, D22 : historique par import FIT uniquement (route d'upload de fichiers .fit ou zip).
- D16, D20 : on récupère les résumés et les détails des activités, la santé (sommeil, VFC, FC au repos, stress, Body Battery) et le profil.
- D23 : données brutes conservées (RawImport) en plus des données normalisées ; doublons détectés d'abord par identifiant externe (même source), puis **entre sources** (FIT et Garmin) : deux activités sont un doublon si elles démarrent à moins de 60 s d'écart et que leurs durées diffèrent de moins de 5 %. Raison : un fichier FIT ne porte pas l'identifiant d'activité de l'API Garmin. En cas de doublon, on garde l'activité existante et on rattache le nouveau RawImport. *(revue, point 7)*

**Modèle de données (D24 à D28)**
- Entités : AthleteProfile, GarminConnection, RawImport, Activity, ActivityStream (un bloc JSON par activité), DailyWellness, DailyLoad, Goal (une course précise), TrainingPlan (en versions) et PlannedSession, AgentRun, AgentContribution, PlanChange, Job ; Document et Chunk pour le lot 2.
- Aucune saisie subjective du coureur.
- Les checkpoints LangGraph sont stockés à part (checkpointer SQLite).

**Calculs déterministes (D29 à D31)**, exposés aux agents comme outils
- Charge d'une séance : TRIMP.
- Zones de FC : Karvonen.
- Indicateurs : ATL / CTL / TSB ; ACWR comme simple signal d'alerte ; écarts VFC, FC au repos et sommeil par rapport à la référence (7 j contre 60 j) ; progression (allure à FC donnée) et prédiction du temps de course.
- **Données insuffisantes** : chaque indicateur renvoie `{ value: null, reason: "insufficient_history", daysAvailable, daysRequired }` quand l'historique est trop court, au lieu d'un chiffre trompeur. Minimums par défaut : 42 jours pour la CTL et la TSB, 28 jours pour l'ACWR, 60 jours pour la référence de VFC, de FC au repos et de sommeil, 7 jours pour l'ATL. Les agents doivent signaler l'indicateur comme indisponible et ne pas s'en servir pour décider. *(revue, point 8)*

**Agents (D32 à D35)**, prompts et réponses en français, réponses structurées par Zod

| Agent | Outils | Réponse |
|---|---|---|
| Analyste | get_activities, get_activity_detail, get_load_metrics, get_progression, update_athlete_profile (écriture bornée) | Rapport d'analyse |
| Récupération | get_wellness_trends, get_load_metrics, get_recent_activities, get_pain_reports | Évaluation vert / orange / rouge et intensité maximale conseillée |
| Coach | get_goal, get_current_plan, get_upcoming_sessions, draft_plan_changes (brouillon), search_knowledge (lot 2) | Proposition de programme |
| Stratège | get_goal, get_current_plan, search_knowledge (lecture seule ; le reste lui est fourni par les vérifications du serveur, D81) | Décision justifiée et grille de critique |

**Orchestration (D36 à D40)**
- Graphe fixe avec embranchements conditionnels :
  1. chargement du contexte (code) ;
  2. Analyste et Récupération **en parallèle** ;
  3. Coach ;
  4. Stratège, qui peut renvoyer au Coach (**2 tours au maximum**) ;
  5. classement du changement (code) ;
  6. petit ajustement : enregistrement automatique ; changement important : **pause** en attente de validation (approve ou reject). La proposition retient la version du programme sur laquelle elle s'appuie ;
  7. enregistrement de l'exécution (AgentRun et AgentContribution).
- Est « important » tout changement qui modifie le volume de la semaine de plus de 15 %, supprime une séance clé (fractionné ou sortie longue) ou touche plus de 2 séances.
- **Référence de comparaison** : la règle D38 compare toujours la proposition à la **version déjà prévue** de la même semaine (PlannedSession de la version en cours), et non à une semaine vide. Pour la planification hebdomadaire, on compare donc la semaine affinée à la semaine prévue par le programme initial. Une planification qui reste dans les 15 % sans supprimer de séance clé s'applique automatiquement. *(revue, point 6, recommandation retenue à la demande de l'utilisateur)*
- Cas particulier : la création ou la recréation du programme (D40) n'a pas de version de référence. Elle est donc toujours classée « importante » et attend ta validation.
- Déclencheurs : nouvelle activité synchronisée, bilan de récupération après la synchro de 7 h, planification hebdomadaire le dimanche à 20 h, création ou recréation du programme quand l'objectif change. La demande libre de l'utilisateur n'est pas retenue.
- **Une seule exécution par synchro** : les déclencheurs issus d'une même synchro (nouvelles activités, bilan de 7 h, planification du dimanche à 20 h) sont regroupés en **une** exécution, qui reçoit la liste `triggers: ("new_activity" | "daily_recovery" | "weekly_planning")[]` et les identifiants des nouvelles activités. S'il y a déjà une exécution en file d'attente qui n'a pas démarré, on lui ajoute les raisons au lieu d'en créer une seconde. *(revue, point 5)*

**Tâches de fond (D41, D43)**
- `node-cron` et une table Job dans SQLite.
- Une seule exécution d'agents **active** à la fois. Une exécution **en pause libère le verrou** : les autres déclencheurs continuent de tourner pendant qu'elle attend ta validation. *(revue, point 1)*
- Validation d'une exécution en pause : on vérifie d'abord que la version du programme est toujours celle retenue par la proposition. Si le programme a changé entre-temps, la proposition passe au statut `expired` et n'est pas enregistrée (approve répond 409). *(revue, point 1)*
- Rattrapage au démarrage : **uniquement la dernière occurrence manquée** de chaque type de tâche (une synchro, un bilan, une planification au plus), jamais toutes les occurrences. *(revue, point 4)*
- Reprise des exécutions interrompues via le checkpointer.
- Fuseau horaire unique : `ATHLETE_TZ` (exemple : `Europe/Paris`), déclaré dans `.env` et vérifié par Zod. Il est passé à l'option `timezone` de node-cron et sert à découper **tous** les jours : DailyLoad, DailyWellness, semaines du programme, références 7 j / 60 j. Les dates sont stockées en UTC et converties seulement pour ce découpage. *(revue, point 3)*

**API (D44 à D46)** sous `/api/v1`
- Routes :
  - système et Garmin : health, garmin (credentials PUT/DELETE, status, sync) ;
  - imports et données : imports/fit, profile, goal, activities (et streams), wellness, metrics (load, recovery, progression) ;
  - programme et agents : plan (versions, changes), agent-runs (liste, détail, pending, approve, reject), jobs.
- Suivi en direct par SSE : `GET /agent-runs/:id/events`.
- Erreurs au format RFC 9457.

**Sécurité (D47 à D49)**
- Un seul compte, mot de passe haché avec argon2, JWT à durée de vie courte.
- Le JWT est transporté dans un **cookie `httpOnly`**, avec les attributs `Secure` et `SameSite=Strict`, et non dans un en-tête `Authorization`. Raison : `EventSource`, qui servira au SSE, ne permet pas d'ajouter un en-tête. Avec le cookie, un seul mécanisme couvre toute l'API, SSE compris. Le CORS doit autoriser l'envoi du cookie (`credentials`) depuis l'origine du frontend. *(revue, point 2)*
- `.env` vérifié par Zod au démarrage.
- Tokens Garmin chiffrés en AES-256-GCM.
- Garde-fous des agents : entrées validées par Zod, écritures bornées, refus du LLM géré.
- **Limites d'upload sur `POST /imports/fit`** *(revue, point 9, validé par l'utilisateur)* :
  - fichiers écrits sur disque au fil de l'envoi (`multer` en `diskStorage`), sans jamais charger le fichier entier en mémoire ;
  - requête limitée à 100 Mo et à 500 fichiers ;
  - chaque fichier `.fit` limité à 10 Mo ;
  - zip : 5 000 entrées au maximum et 500 Mo une fois décompressé, compté pendant la décompression et arrêté dès que la limite est dépassée (protection contre les archives piégées) ;
  - seules les entrées `.fit` sont traitées, et les chemins avec `..` ou absolus sont rejetés ;
  - en cas de dépassement : réponse 413 au format RFC 9457 et suppression des fichiers temporaires.
- Non retenus : protections HTTP (helmet, limitation du nombre de requêtes), mesures RGPD spécifiques.

**Qualité (D50 à D52)**
- Vitest, trois niveaux : calculs unitaires ; API avec supertest et SQLite en mémoire ; graphe avec un modèle factice de LangChain.
- Logs pino ; trace des agents dans les tables en base ; pas de LangSmith.
- Documentation : README et document d'architecture (ce récapitulatif).

**Étape 5 : profil, programme, outils et agents (D54 à D56)**
- D54 : un champ `sex` dans le profil, saisi une fois (`PATCH /profile`). Tant que `sex`, `maxHr` ou `restingHr` manque, la charge est « indisponible ».
- D55 : chaque séance est prescrite avec une zone de FC de Karvonen et une fourchette d'allure indicative.
- D56 : le profil est tenu à jour de façon mixte. Le coureur saisit les valeurs, et l'Analyste les met à jour avec `update_athlete_profile`, dans des bornes appliquées par le serveur :
  - FC max : seulement à la hausse, d'au plus 5 bpm, jamais au-delà de la FC max observée ;
  - FC au repos : à ±2 bpm de la moyenne Garmin sur 7 jours ;
  - VO2max : égale à la dernière valeur Garmin.
- ~~`commit_plan_version` (Stratège, D33)~~ : outil retiré après le test E2E n°1 (D71). L'enregistrement (`plans.commit`) applique la règle D38 et la vérification de version de la correction 1 ; il est appelé par l'orchestrateur, et par la validation avec `approved`.
- Garde-fous des agents :
  - `modelRefusalMiddleware` : un refus du modèle lève une `ModelRefusalError` (D48) ;
  - `modelCallGuard` (middleware maison, `wrapModelCall`) : au plus 12 appels au modèle par agent et par exécution, et un résultat « non exécuté » pour tout appel d'outil resté sans réponse. Il remplace `modelCallLimitMiddleware`, dont le hook `afterModel` déclenche dans langchain 1.6.8 un rappel du modèle en double après une réponse hors schéma (refusé par l'API : « assistant message prefill »).
- Tests : les agents sont testés avec `fakeModel` (aucun appel à l'API). Les essais avec le vrai modèle sont lancés par l'utilisateur, avec `npm run agent:smoke`.

**Étape 6 : orchestration (mise en œuvre)**
- Graphe LangGraph `StateGraph`, conforme à D36 :
  - l'Analyste et la Récupération tournent en parallèle, puis le Coach ;
  - le Stratège peut renvoyer au Coach, avec au plus 2 révisions (D37) ;
  - un nœud `await_approval` est réservé à `interrupt()`, parce qu'il est rejoué depuis le début à la reprise ;
  - le nœud `apply_approval` suit la validation.
- Depuis D71, c'est le **nœud `strategist` (le code)** qui enregistre la proposition acceptée : le statut est celui de `plans.commit`, jamais celui qu'un agent déclarerait.
- Les agents sont des sous-graphes **sans état** (`checkpointer: false`). Sinon, ils hériteraient de la sauvegarde du parent et ne se réexécuteraient pas à une reprise.
- Il y a un modèle par agent, injectable : les tests utilisent un `fakeModel` par agent.
- La sauvegarde de l'état du graphe se fait avec `SqliteSaver`, dans une base séparée (`CHECKPOINT_DB_PATH`).
- Un échec pendant l'étape parallèle annule l'autre agent, qui est rejoué à la tentative suivante : c'est un appel de plus au modèle.
- `SCHEDULER_ENABLED=false` pendant les essais, et `npm run agents:run` pour une exécution unique avec le vrai modèle.

**Étape 7 : routes restantes**
- `PUT /goal` lance une exécution `goal_changed` (D40) seulement si l'objectif change réellement. La demande est regroupée avec une exécution déjà en attente (correction 5). Une course passée ou du jour est refusée.
- Routes de lecture :
  - `activities` : 90 derniers jours par défaut, avec pagination ;
  - `wellness` : 30 derniers jours par défaut, 400 jours au maximum ;
  - `metrics` : les mêmes calculs que ceux des outils des agents ;
  - `plan` : version courante, historique des versions et journal des modifications.

**État du lot 1** : terminé et testé (226 tests, dont les agents et le graphe avec `fakeModel`, sans appel à l'API). Il reste les essais avec le vrai modèle, faits par l'utilisateur (`npm run agent:smoke`, `npm run agents:run`).

**Après les premiers essais : prévention des blessures et douleur (D57 à D59)**
- D57 (**révisée à la demande de l'utilisateur**) : le serveur dispose d'un **mécanisme** de règles de prévention (`training-plan/safety-rules.ts`). Une proposition qui enfreint une règle est **refusée et doit être corrigée** : `draft_plan_changes` liste les infractions, et `commit_plan_version` renvoie `violates_rules`. Le graphe renvoie alors automatiquement la proposition au Coach avec les règles enfreintes (dans la limite de D37), puis s'arrête avec `rules_violation`.
  - Principe : **aucun seuil sans données ni source**. Les règles d'intensité, de sortie longue, de cycles, d'affûtage et de statut « red » ont été retirées, faute de source. Elles reviendront à partir des recherches de l'utilisateur, via le RAG.
  - Seuls les paliers de douleur (D58) sont actifs.
- D58 (**retour sur D25**) : on peut déclarer une douleur avec `POST /pain` (zone, intensité de 0 à 10, note). La déclaration et la résolution relancent les agents (raison `pain_reported`). Les contraintes s'appliquent par palier :
  - **1-3** : aucune séance intense pendant 3 jours ;
  - **4-6** : sur 7 jours, seulement des séances easy ou recovery, en zone 2 au plus, de 45 min au plus ;
  - **7-10** : aucune séance de course sur 7 jours, avec la recommandation de consulter.
  - La douleur reste active jusqu'à `POST /pain/:id/resolve`.
- D59 : **pas de règle chiffrée de progression, d'intensité ou de volume** tant qu'elle n'est pas appuyée sur des données ou des recherches. Les documents du RAG (lot 2) les fourniront. D'ici là, l'ACWR reste un signal d'alerte.
- Données structurées : le détail d'une exécution renvoie `plan.current` et `plan.proposed`, au même format que `GET /plan`. Le frontend peut ainsi afficher le programme en vigueur et le programme proposé avec le même composant.
- Prompts : principes d'entraînement qualitatifs, **sans aucun chiffre**, communs au Coach et au Stratège (périodisation, équilibre de l'intensité, spécificité, prudence). Le Coach doit construire le programme s'il existe un objectif et aucun programme.

**Lot 2 : RAG (D60 à D67), mis en œuvre**
- D60 : le corpus est fait d'articles scientifiques en PDF. Le texte est extrait page par page avec `unpdf`, puis découpé par page avec `RecursiveCharacterTextSplitter`, en morceaux de 1 000 caractères avec 150 de chevauchement.
- D61, D67 : les embeddings sont calculés en local par `Xenova/multilingual-e5-small` (transformers.js v4, int8), avec les préfixes `passage:` et `query:`.
  - La classe `E5Embeddings` implémente l'interface `Embeddings` de `@langchain/core`, sans `@langchain/community`.
  - Vérifié avec le vrai modèle : 384 dimensions, et une question en anglais retrouve bien un document en français.
- D62 : les tables `knowledge_documents` et `knowledge_chunks` stockent les vecteurs en BLOB Float32, avec le nom du modèle. La recherche est un produit scalaire calculé en JavaScript.
  - `shortcut:` passer à sqlite-vec au-delà d'environ 50 000 morceaux.
- D63 : le RAG fournit des sources. Les règles bloquantes restent codées par l'utilisateur, chacune avec sa référence.
- D64 : l'outil `search_knowledge` est donné au Coach et au Stratège.
- D65 : le champ `sources` (`chunkId`, `documentId`, `title`, `page`, `quote`) figure dans `PlanProposal` et `StrategistDecision`.
  - `runAgent` ne garde que les `chunkId` réellement renvoyés par `search_knowledge` pendant l'appel.
  - Les sources retirées restent tracées dans la contribution (`rejectedSources`).
- D66 : `POST`, `GET` et `DELETE /knowledge/documents`, avec 30 Mo au plus par PDF et sans doublon (empreinte SHA-256). Deux choix dans le menu `npm run essais` (20 et 21).
- Tests : embeddings factices et déterministes, et un PDF fabriqué à la main. Aucun téléchargement pendant `npm test`.

**Outillage de développement (D53)**
- Serveur MCP de la documentation LangChain (`https://docs.langchain.com/mcp`), utilisé **uniquement comme outil de développement**, sans intégration à l'application.
- Rôle : vérifier chaque API LangChain.js et LangGraph.js dans la doc officielle avant de l'utiliser (checkpointer SQLite, pause et reprise, exécution en parallèle, sorties structurées avec `@langchain/anthropic`, outils, streaming des événements pour le SSE).

**Après le test E2E n°1 (D68 à D77, 2026-11-29)** — compte rendu : `docs/tests/e2e-01-compte-rendu.md`
- D68 : chaque essai E2E réel a son compte rendu dans `docs/tests/` (problèmes, causes, solutions), pour l'oral.
- D69 : `get_pace_zones` — allure médiane et quartiles réellement courus dans chaque zone de Karvonen (42 jours, relevés seconde par seconde, arrêts exclus), et allure de course visée. Moins de 10 min mesurées dans une zone : `insufficient_data`. Donné au Coach et au Stratège.
- D70 : `get_load_metrics` renvoie aussi le volume couru par semaine sur 8 semaines (minutes, km, sorties). Le Coach part de ce volume.
- D71 (**D33 révisée**) : **le Stratège juge, l'orchestrateur écrit.** Le Stratège n'a plus d'outil d'écriture ; ses décisions sont `accepted`, `revise` ou `rejected` (`modified` supprimé). Sur `accepted`, le nœud `strategist` enregistre exactement la proposition du Coach. Raison : au test n°1, le Stratège corrigeait lui-même et ne renvoyait jamais au Coach (0 révision sur 4 exécutions).
- D72 : grille de critique obligatoire (`paces`, `volume`, `recovery`, `key_sessions`, `pain_rules`, `sources`), chaque verdict appuyé sur des valeurs d'outils. `accepted` avec un `problem` → révision forcée par le code. Au dernier tour, les problèmes restants sont joints à la proposition (`pending.openIssues`).
- D73 : le Coach relève les contradictions entre l'Analyste et la Récupération (`tensions`) et, en révision, répond à chaque consigne (`responses` : `applied` ou `disputed`, avec preuves). Il reçoit sa proposition précédente ; le Stratège reçoit ses consignes précédentes et les réponses du Coach.
- D74 : allègement de sécurité — un changement important qui ne fait que **baisser** (aucun ajout ni déplacement, aucune hausse de durée, distance, zone ou intensité de type, aucune semaine en hausse) s'enregistre sans validation si une douleur est active ou si la Récupération est au rouge. La raison commence par « Allègement de sécurité ».
- D75 : mémoire — `load_context` transmet les 3 dernières exécutions terminées (décision, justification, alertes de l'Analyste) et signale les refus du coureur.
- D76 : réglages — cache de prompt Anthropic (`anthropicPromptCachingMiddleware`, hook `wrapModelCall` uniquement), tokens lus depuis le cache tracés (`cacheReadTokens`) ; l'Analyste ne rouvre pas les anciennes séances sans nouvelle activité ; `weekly_planning` indique la semaine visée ; des modifications sans effet renvoient `unchanged` ; la séance prévue du jour figure dans la situation.
- D77 : scénario E2E v2 — horloge avancée au 1er jour du programme pour B à E, contrôles de fond (volume de la 1re semaine, allures dans la fourchette mesurée), réponse du Coach après révision, étape E de désaccord forcé (Coach scripté, Stratège réel), plafond 0,40 $.

**Après le test E2E n°2 (D78 à D81, 2026-11-29)** — compte rendu : `docs/tests/e2e-02-compte-rendu.md`
- D78 : **invariants de structure vérifiés par le code** (`checkStructure`, `safety-rules.ts`), sur le même chemin que les règles de douleur (renvoi automatique au Coach). À la création : exactement une séance `race`, le jour de la course, et aucune séance après. Le programme couvre toute la période jusqu'à la course (pas d'horizon glissant). Raison : au test n°2, le Stratège a accepté un programme d'une semaine sans course tout en le remarquant.
- D79 : **un jour de repos est un jour sans séance.** Une séance intitulée « Repos » est refusée (elle gonflait le volume prévu).
- D80 : grille de critique — nouveau critère `coverage` (période jusqu'à la course ; semaine visée non vide) ; le critère `volume` signale aussi une chute injustifiée, pas seulement une hausse. La consigne « semaine visée » ne vaut que pour `weekly_planning`.
- D81 : **Stratège moins coûteux et traçable.** Sa demande contient les vérifications du serveur (brouillon de la proposition, programme qui en résulte, règles, allures mesurées, volume réel) : il n'appelle un outil que pour une information manquante. La trace d'un agent en échec (appels d'outils, tokens) est enregistrée comme contribution (`output.error`), et remplacée si une nouvelle tentative réussit.

**Après les tests E2E n°3 et n°4 (D82, D83, 2026-11-29)** — comptes rendus : `docs/tests/e2e-03-compte-rendu.md`, `e2e-04-compte-rendu.md`
- D82 : les champs de réponse à valeur naturelle par défaut (`sources`, `revisionInstructions`, `tensions`, `responses`, `unavailableIndicators`) sont **facultatifs** (`.optional()`, car `toolStrategy` garde obligatoire un champ avec `.default()`) et complétés par le serveur (`withDefaults`). Raison : le Stratège les omettait après sa grille de critique, et 10 réponses de suite étaient refusées. La trace d'un agent en échec contient aussi les erreurs de format et le début du résultat de chaque outil. Le Coach répond dès que son brouillon est valide (test n°3 : 10 brouillons valides réécrits jusqu'au plafond).
- D83 : invariant de couverture (complète D78) — à la création, **chaque semaine** jusqu'à la course contient au moins une séance.

**Scopage des incohérences de `docs/agents.md` (D84 à D90, 2026-11-29)**
- D84 : la zone maximale conseillée par la Récupération est **bloquante** pendant `forDays` jours (règle `recovery` de `checkSafety`) ; une séance intense sans zone compte comme Z4.
- D85 : l'Analyste reçoit `get_pain_reports`, et la Récupération `get_upcoming_sessions`. Ils restent en parallèle.
- D86 : dans une exécution, `update_athlete_profile` valide sans écrire (`ToolContext.deferWrites`). Le nœud `strategist` applique les valeurs retenues à sa décision finale.
- D87 : révision par corrections. Le Coach renvoie ses nouvelles modifications et `dropPrevious` (numéros à retirer), et `mergeRevision` fusionne. Si `dropPrevious` est omis, la proposition est complète et remplace la précédente. Le brouillon simule la fusion (`ToolContext.previousChanges`).
- D88 : `programSummary` (séances, dates, courses, minutes par semaine) est renvoyé par `plans.draft`, au Coach comme au Stratège.
- D89 : une citation doit figurer mot pour mot (espaces et casse ignorés) dans le texte de l'extrait renvoyé ; sinon, elle va dans `rejectedSources`, avec sa raison.
- D90 : **demande libre du coureur**.
  - Route `POST /api/v1/agent-runs` avec `{ message }` (1 à 1 000 caractères), qui répond 202.
  - Raison `user_request`, avec `userMessages` regroupés dans la file et enregistrés sur l'exécution (migration `UserMessages`, en `ADD COLUMN` pour ne pas reconstruire la table).
  - Le message est transmis aux 4 agents comme une donnée, qui ne change ni les règles ni les rôles.
  - Retour sur D36 : la demande libre n'était pas retenue au départ.
- Non retenu : la mémoire sélective (refus conservés à part).

**Frontend (2026-11-29, retiré)**
- Une première version (`web/`, « Handoff », F1 à F4) a été construite puis retirée à la demande de l'utilisateur, avec ses ajouts au backend (avatar du profil, `GET /agents`, demande et résultats d'outils enregistrés dans les contributions). Le frontend reste à refaire.

**Suppression de l'authentification (D91, 2026-11-29, à la demande de l'utilisateur)**
- D91 (**annule D47 et la correction 2**) : plus de mot de passe, de JWT ni de cookie de session. Le module `auth`, `npm run hash-password`, `AUTH_PASSWORD_HASH`, `JWT_SECRET`, `JWT_TTL_MINUTES` et `COOKIE_SECURE` sont supprimés.
- Compensation : le serveur n'écoute que sur `127.0.0.1` (`main.ts`). L'accès depuis une autre machine passe par un tunnel SSH (`ssh -L`). Exposer le port directement sur Internet donnerait un accès complet (agents payants, données de santé) : à ne jamais faire.
- `ENCRYPTION_KEY` est conservée : elle chiffre la clé Garmin en base, sans rapport avec la connexion.

## Restant à définir (n'empêche pas de démarrer le lot 1)
- Champs exacts des entités et des schémas Zod : définis au début de chaque module.
- À vérifier dans le portail Garmin : endpoints du palier Personal, limites de débit, champs disponibles (charge Garmin, zones).
- Lot 2 (RAG) : fournisseur d'embeddings (Anthropic n'en propose pas), stockage vectoriel (sqlite-vec chargé via `prepareDatabase` de TypeORM, à vérifier), corpus documentaire.
- Lot 3 (MCP) : transport (stdio ou HTTP) et outils publiés.
- D5 : lieu d'exécution. Le pull permet le local ; sans démo sur serveur, rien à faire de plus.

## Points d'attention
- Échéance très serrée pour un développeur seul : lancer RAG et MCP seulement si le lot 1 tourne de bout en bout.
- Vérifier que les déclencheurs automatiques suffisent à l'exigence « montrer comment une demande est distribuée ».
- Haiku 5.5 : pas de prefill, donc sorties structurées ; pas de bascule automatique côté serveur en cas de refus ; effort par défaut `medium`.

## Ordre de réalisation (lot 1)
0. **Outillage** : déclarer le serveur MCP de la doc LangChain dans la config Claude Code du projet (`claude mcp add --transport http langchain-docs https://docs.langchain.com/mcp --scope project`, ce qui crée `.mcp.json`). Il faudra peut-être relancer la session pour que ses outils soient chargés.
1. **Socle** : projet TypeScript, config `.env` + Zod (avec `ATHLETE_TZ`), Express 5, erreurs RFC 9457, pino, connexion TypeORM et SQLite (WAL), migrations, authentification JWT par cookie `httpOnly`.
2. **Calculs** (`metrics/`) : TRIMP, Karvonen, ATL/CTL/TSB, ACWR, écarts aux références, prédiction, avec la règle « données insuffisantes », et les tests unitaires Vitest **d'abord**.
3. **Données** : import FIT (limites d'upload et de zip, parseur FIT, normalisation, RawImport, doublons par identifiant puis entre sources à ±60 s et ±5 % de durée) pour avoir des données réelles sans attendre Garmin ; puis connexion OAuth PKCE à Garmin, pull des activités, de la santé et du profil, chiffrement des tokens.
4. **Tâches de fond** (`jobs/`) : table Job, node-cron aux horaires D42 dans le fuseau `ATHLETE_TZ`, verrou d'exécution unique libéré pendant les pauses, rattrapage au démarrage limité à la dernière occurrence manquée, regroupement des déclencheurs d'une même synchro en une exécution.
5. **Couche d'outils**, puis **agents** (`agents/`) : outils LangChain, schémas Zod de sortie, prompts en français.
6. **Orchestration** (`orchestration/`) : graphe LangGraph, checkpointer SQLite, règle D38, pause et reprise (approve / reject), SSE, enregistrement d'AgentRun et AgentContribution.
7. Routes restantes, tests d'intégration et du graphe, README et document d'architecture.

Modules : `src/modules/{auth,garmin,imports,athlete-profile,goal,activities,wellness,metrics,training-plan,agents,orchestration,jobs}` et `src/shared/` (config, base de données, erreurs, logger). `rag/` et `mcp/` viendront aux lots 2 et 3.

## Vérification
- `vitest run` : calculs (valeurs de référence calculées à la main), graphe avec modèle factice (exécution parallèle, au plus 2 révisions, pause sur changement important), API avec supertest.
- Bout en bout en local :
  1. importer un fichier FIT réel ;
  2. créer l'objectif (`PUT /goal`) et constater qu'un programme initial est créé ;
  3. lancer une synchro (`POST /garmin/sync`) ;
  4. suivre `GET /agent-runs/:id/events` ;
  5. vérifier PlanChange et la nouvelle version du programme, ou approuver une exécution en attente.
- Redémarrage pendant une exécution : elle reprend via le checkpointer.
- Tests ajoutés après la revue :
  - **Pause** : une exécution en pause n'empêche pas une nouvelle exécution de démarrer. Si une autre exécution enregistre une nouvelle version du programme pendant la pause, l'approbation renvoie 409 et l'exécution passe à `expired`.
  - **Rattrapage** : avec 4 jours de tâches manquées, le démarrage ne relance qu'une synchro, un bilan et au plus une planification.
  - **Fuseau horaire** : une activité à 23 h 30 heure de Paris (22 h 30 UTC en hiver) est comptée le bon jour dans DailyLoad ; le passage à l'heure d'été est couvert.
  - **SSE** : `GET /agent-runs/:id/events` répond 200 avec le cookie de session et 401 sans.
  - **Regroupement** : la synchro de 7 h qui apporte une nouvelle activité et le sommeil crée **une seule** exécution, avec `triggers = ["new_activity", "daily_recovery"]`. Un second déclencheur qui arrive avant le démarrage s'ajoute à l'exécution en file.
  - **Doublons** : une sortie importée en FIT puis synchronisée depuis Garmin (début à 20 s d'écart, durée à 1 % près) donne une seule Activity et deux RawImport. Deux sorties distinctes le même jour, à 2 h d'intervalle, restent deux activités.
  - **Règle D38** : une planification hebdomadaire qui change le volume de 10 % par rapport à la semaine déjà prévue, sans supprimer de séance clé, s'applique automatiquement. À 20 %, ou en supprimant la sortie longue, elle passe en pause. La création du programme passe toujours en pause.
  - **Upload** : un `.fit` de 11 Mo renvoie 413. Un zip de 1 Mo qui se décompresse en plus de 500 Mo est arrêté avec 413, sans saturer la mémoire. Une entrée `../x.fit` est rejetée. Les fichiers temporaires sont supprimés dans tous les cas.
  - **Données insuffisantes** : avec 10 jours d'historique, la CTL, l'ACWR et la référence de VFC renvoient `null` et `insufficient_history`, et l'ATL renvoie une valeur. Au-delà des minimums, elles renvoient une valeur.
