# EVO — backend

Backend d'un coach de course à pied multi-agents (Analyste, Récupération, Coach, Stratège) qui s'appuie sur les données Garmin d'un coureur.
Les décisions d'architecture (D1 à D53) sont dans [`docs/architecture.md`](docs/architecture.md).

## Prérequis

- Node.js ≥ 26 (LTS). Par exemple avec nvm : `nvm install --lts`
- Outils de compilation (`python3`, `make`, `g++`) en secours, si `better-sqlite3` ou `argon2` n'ont pas de binaire précompilé

## Installation

```bash
npm install
cp .env.example .env
openssl rand -base64 32        # copier le résultat dans ENCRYPTION_KEY
npm run dev
```

L'API écoute sur `http://localhost:3000/api/v1`, **uniquement sur 127.0.0.1**. Vérification : `curl localhost:3000/api/v1/health`.

## Scripts

| Commande | Rôle |
|---|---|
| `npm run dev` | Serveur en développement, rechargé à chaque modification |
| `npm run build` puis `npm start` | Compilation dans `dist/`, puis exécution |
| `npm test` | Tests Vitest |
| `npm run typecheck` | Vérification des types |
| `npm run migration:generate -- src/shared/db/migrations/<Nom>` | Génère une migration à partir des entités |
| `npm run migration:run` / `migration:revert` | Applique ou annule les migrations (elles s'appliquent aussi seules au démarrage) |

## Accès (pas d'authentification)

Il n'y a pas de connexion : l'application ne sert qu'à un coureur, et le serveur n'écoute que sur `127.0.0.1`, donc il n'est pas joignable depuis le réseau. Depuis une autre machine, on passe par un tunnel SSH :

```bash
ssh -N -L 3000:localhost:3000 utilisateur@vps   # puis http://localhost:3000
```

⚠️ Ne jamais exposer le port 3000 directement sur Internet : n'importe qui pourrait lancer les agents (à tes frais), lire et modifier les données.

## Routes (`/api/v1`)

Les erreurs suivent le format RFC 9457.

| Module | Routes |
|---|---|
| Système | `GET /health` |
| Profil | `GET /profile`, `PATCH /profile` (`sex`, `maxHr`, `restingHr`, `vo2Max`) |
| Objectif | `GET /goal`, `PUT /goal` (`name`, `raceDay`, `distanceKm`, `targetTimeSec`). Un objectif nouveau ou modifié renvoie 202 et lance la construction du programme par les agents (D40) |
| Import | `POST /imports/fit` (multipart `files`), `GET /imports/:id` |
| Garmin | `PUT` et `DELETE /garmin/credentials`, `GET /garmin/status`, `POST /garmin/sync` |
| Activités | `GET /activities?from&to&limit&offset` (90 derniers jours par défaut), `GET /activities/:id`, `GET /activities/:id/streams` |
| Santé | `GET /wellness?from&to` (30 derniers jours par défaut, 400 jours au maximum) |
| Métriques | `GET /metrics/load`, `GET /metrics/recovery`, `GET /metrics/progression`, avec `?day=` en option |
| Programme | `GET /plan`, `GET /plan/versions`, `GET /plan/versions/:version`, `GET /plan/changes` (lecture seule : seul l'orchestrateur écrit, après la décision du Stratège) |
| Agents | `POST /agent-runs` (demande libre du coureur : `{ message }`, 202), `GET /agent-runs?status=`, `GET /agent-runs/pending`, `GET /agent-runs/:id` (avec `plan.current` et `plan.proposed`, au même format que `GET /plan`), `POST /agent-runs/:id/approve`, `POST /agent-runs/:id/reject`, `GET /agent-runs/:id/events` (SSE) |
| Douleur | `GET /pain`, `POST /pain` (`bodyArea`, `intensity` de 0 à 10, `note`), `POST /pain/:id/resolve`. Déclarer ou résoudre une douleur relance les agents (D58) |
| Base documentaire (RAG) | `POST /knowledge/documents` (multipart : `file` en PDF, avec `title`, `authors`, `year` et `reference` en option), `GET /knowledge/documents`, `DELETE /knowledge/documents/:id` |
| Tâches | `GET /jobs?status&type&limit` |

## Données

- **Historique** : `POST /api/v1/imports/fit` (multipart, champ `files`) avec des fichiers `.fit` ou `.zip`. Limites : 100 Mo et 500 fichiers par requête, 10 Mo par `.fit`, et pour un zip 5 000 entrées et 500 Mo une fois décompressé.
- **Garmin** (API personnelle) :
  1. `PUT /api/v1/garmin/credentials` avec `{ "apiKey": "…" }`. La clé est vérifiée auprès de Garmin, puis stockée chiffrée.
  2. `POST /api/v1/garmin/sync` avec `{ "days": 365 }` (365 par défaut) importe les activités et les données quotidiennes.
  3. `GET /api/v1/garmin/status` indique si une clé est enregistrée, la date du dernier import et si une synchro est en cours.
- Une même sortie reçue par l'import FIT et par Garmin n'est enregistrée qu'une fois : départs à moins de 60 s et durées à moins de 5 % près. Toutes les données brutes sont conservées dans `raw_imports`.

## Tâches de fond

Elles tournent dans le même processus que l'API (D10). Les tâches sont stockées dans la table `jobs` et consultables avec `GET /api/v1/jobs?status=&type=&limit=`.

| Planification (fuseau `ATHLETE_TZ`) | Tâche | Effet |
|---|---|---|
| 7 h, 13 h, 20 h | `garmin_sync` | Synchro des jours écoulés depuis le dernier import, plus 2 jours de marge. Demande une exécution des agents si de nouvelles activités arrivent. Ignorée tant que l'import initial n'a pas été lancé à la main |
| 7 h, après la synchro | `daily_recovery` | Demande une exécution des agents (bilan du matin) |
| Dimanche 20 h | `weekly_planning` | Demande une exécution des agents (semaine suivante) |

- **Une tâche à la fois** : c'est ce qui garantit qu'une seule exécution des agents est active.
- **Regroupement** : une demande d'exécution des agents s'ajoute à celle qui attend déjà dans la file, au lieu d'en créer une seconde (correction 5).
- **Rattrapage au démarrage** : seule la dernière occurrence manquée de chaque planification est relancée (correction 4). Une tâche interrompue par un arrêt est remise en file.
- **Échecs** : une tâche qui échoue est relancée après 1 min, puis 2 min, et abandonnée après 3 tentatives.
- **Exécution des agents** (`agent_run`) : ces tâches restent en file jusqu'à l'étape 6 (orchestration).

## Agents

Il y a quatre agents LangChain, définis dans `src/modules/agents/` :

| Agent | Rôle |
|---|---|
| Analyste | Analyse les données et les performances |
| Récupération | Évalue l'état de récupération |
| Coach | Propose les modifications du programme |
| Stratège | Juge la proposition avec une grille de critique : l'accepte, la renvoie au Coach ou la rejette. Il n'écrit rien : l'orchestrateur enregistre la proposition acceptée |

Ils s'appuient sur une couche d'outils unique (`src/modules/tools/`) :
- les outils calculent ;
- les agents interprètent ;
- les réponses suivent un schéma Zod (`schemas.ts`), avec des prompts en français (`prompts.ts`).

## Orchestration (LangGraph)

```
START → load_context ─┬─► analyst ───┬─► coach ─► strategist ─┬─(revise, au plus 2 tours)─► coach
                      └─► recovery ──┘                        ├─(changement important)──► await_approval ⏸ ─► apply_approval ─► END
                                                              └─(sinon)──────────────────────────────────────────────────────► END
```

- Une exécution correspond à une tâche `agent_run` (déclencheurs D39 et D40) et à un `AgentRun`. Chaque agent laisse une `AgentContribution` : sa réponse, ses appels d'outils et ses tokens.
- **Pause** (D34) : un changement important met l'exécution au statut `awaiting_approval`. La tâche se termine, ce qui libère le verrou. Ensuite :
  - `POST /api/v1/agent-runs/:id/approve` enregistre le changement ;
  - `POST /api/v1/agent-runs/:id/reject` l'abandonne ;
  - si le programme a changé entre-temps, la validation répond 409 et l'exécution passe à `expired` (correction 1).
- **Reprise** (D43) : l'état du graphe est sauvegardé dans `CHECKPOINT_DB_PATH`. Une exécution interrompue reprend au dernier nœud terminé.
- **Suivi en direct** : `GET /api/v1/agent-runs/:id/events` (SSE). Le flux envoie un instantané, puis un événement par nœud, et se ferme à la fin ou à la pause.
- `SCHEDULER_ENABLED=false` désactive la planification automatique et le rattrapage : aucune exécution ne démarre toute seule.

**Essai avec le vrai modèle**, qui appelle l'API Anthropic et est facturé :

```bash
# Dans .env : ANTHROPIC_API_KEY=… (et ANTHROPIC_MODEL=claude-haiku-5-5 par défaut)
npm run agent:smoke -- recovery     # ou analyst, ou coach (le Stratège est exclu : il juge une proposition du Coach)
```

Le script affiche les outils appelés, la réponse structurée, les tokens consommés et le coût estimé.

Pour une **exécution complète du graphe** (les 4 agents) :

```bash
npm run agents:run                       # raison : bilan du matin
npm run agents:run -- weekly_planning    # ou new_activity, goal_changed
```

Elle se fait en une seule tentative, sans planification automatique. Le script affiche chaque nœud au fil de l'eau, la décision, les tokens et le coût.

## RAG (lot 2)

Les articles scientifiques (PDF) ajoutés à la base documentaire sont découpés page par page. Ils sont vectorisés **en local**, par le modèle `Xenova/multilingual-e5-small` exécuté avec transformers.js : environ 130 Mo téléchargés une fois dans `EMBEDDINGS_CACHE_DIR`, sans clé ni coût. Les vecteurs sont stockés dans SQLite.

Le Coach et le Stratège interrogent cette base avec `search_knowledge`, et citent leurs sources dans le champ `sources` de leur réponse. Le serveur retire toute source qui n'a pas réellement été renvoyée par la recherche.

Les règles bloquantes restent codées à la main, à partir de ces sources (D63).

## Documentation des agents

- [Les agents](docs/agents.md) : architecture, rôle, outils et réponse de chaque agent, ce que garantit le code, et les incohérences relevées.
- [L'orchestrateur](docs/orchestration.md) : droits de chaque acteur, causes de révision, perte de contexte entre les tours, cache de prompt, faiblesses de l'architecture (état des lieux, à reprendre).

## Comptes rendus de tests

- [Bilan de consommation et de stabilité](docs/tests/bilan-consommation.md) : coût et tokens par essai, par type d'exécution et par agent ; estimation mensuelle.

- [Test E2E n°1](docs/tests/e2e-01-compte-rendu.md) : protocole, bugs trouvés, problèmes de fond, et les solutions (D68 à D77).
- [Test E2E n°2](docs/tests/e2e-02-compte-rendu.md) : effet des décisions D69 à D77, premier débat réel entre agents, nouveaux problèmes (programme incomplet, jours de repos, plafond du Stratège).
- [Test E2E n°3](docs/tests/e2e-03-compte-rendu.md) : programme complet et allures justes, rejet critique du Stratège ; deux boucles diagnostiquées grâce à la trace (brouillons valides répétés, réponses hors schéma).
- [Test E2E n°4](docs/tests/e2e-04-compte-rendu.md) : cause exacte des refus du Stratège (champs obligatoires omis) et programme troué, corrigés.
- [Test E2E n°5](docs/tests/e2e-05-compte-rendu.md) : 30/31, les 5 étapes vont au bout, 5 révisions et 2 contestations du Coach acceptées ; tableau d'évolution des cinq essais.

## Outils de développement (à supprimer avant la livraison)

Ces scripts servent aux essais manuels du lot 1 : il faut les retirer avant de livrer.

| Commande npm | Fichier | Rôle |
|---|---|---|
| `npm run essais` | `scripts/essais.ts` | Menu numéroté. Il prépare `.env`, affiche l'état et lance les essais (💰 = appels réels au modèle, avec confirmation) |
| `npm run agent:smoke` | `scripts/agent-smoke.ts` | Un agent seul avec le vrai modèle |
| `npm run agents:run` | `scripts/agents-run.ts` | Une exécution complète du graphe avec le vrai modèle |
| `npm run e2e` (ou le choix 22 du menu) | `scripts/e2e.ts` et son test `src/e2e-scenario.test.ts` | Scénario E2E complet sur une base séparée, avec données synthétiques : 5 exécutions réelles (dont un désaccord forcé), contrôles automatiques de forme et de fond, plafond de 0,40 $, rapport Markdown et JSON dans `data/e2e/`. `--dry-run` : sans appel au modèle ; `--pdf chemin.pdf` : vrai article pour l'étape RAG |
| — | `scripts/lib/` | Code commun à ces scripts |

Pour les retirer : supprime ces fichiers et les quatre entrées de `scripts` dans `package.json` (`essais`, `e2e`, `agent:smoke`, `agents:run`). 

## Conventions

- Code organisé par domaine dans `src/modules/<module>/`, avec des couches route → service → accès aux données. Le code partagé est dans `src/shared/`.
- Erreurs au format RFC 9457 (`application/problem+json`) : lever une `HttpError`, ou laisser passer une `ZodError` pour obtenir un 400.
- Entités TypeORM :
  - toujours déclarer le type de colonne explicitement, pour ne pas dépendre des métadonnées de décorateurs (tsc, tsx et Vitest ne les émettent pas tous de la même façon) ;
  - typer les propriétés de relation avec `Relation<…>`, pour éviter les références circulaires à l'exécution en ESM ;
  - déclarer les entités dans `src/shared/db/entities.ts` et les migrations dans `src/shared/db/migrations/index.ts`. Le test `src/shared/db/migrations.test.ts` vérifie que les migrations correspondent aux entités et ne perdent pas de données.
- Dates stockées en UTC. Les jours sont découpés dans le fuseau `ATHLETE_TZ`.
- **Écritures en base** : toujours dans `dataSource.transaction(...)`, et jamais une transaction dans une autre (il faut utiliser le `manager` reçu). Avec better-sqlite3, TypeORM partage une seule connexion : `createDataSource` fait donc passer les transactions l'une après l'autre (voir `serializeTransactions`).
