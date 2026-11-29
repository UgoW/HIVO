# L'orchestrateur — fonctionnement, droits, contexte, cache et faiblesses

État au 2026-11-29, après les décisions D1 à D90. Ce document est un état des lieux, **sans changement de code** ; les pistes listées sont à reprendre plus tard.
Voir aussi `docs/agents.md` (rôle et outils de chaque agent) et `docs/architecture.md` (décisions).

## 1. Le principe : le code orchestre, les agents ne se parlent jamais

C'est un **graphe LangGraph fixe** (`src/modules/orchestration/graph.ts`) : l'ordre des étapes, les embranchements et les limites sont écrits dans le code.
- **Les agents ne s'appellent pas entre eux.** Chacun reçoit une demande construite par le code (`requests.ts`) et rend une réponse structurée.
- **C'est le code qui transmet** cette réponse à l'agent suivant, via l'**état du graphe** (situation, rapport, évaluation, proposition, décision, nombre de révisions).

```
load_context (code) → Analyste ∥ Récupération → Coach → Stratège → [code : enregistre, révise ou s'arrête]
                                                  ▲          │
                                                  └─ révision┘  (2 au plus)
```

## 2. Ce que chacun a le droit de faire

| Acteur | Lit | Écrit | Peut décider |
|---|---|---|---|
| **Analyste** | activités, charge, progression, douleurs | profil, **borné et différé** (validé tout de suite, appliqué à la décision finale, D86) | rien |
| **Récupération** | santé, charge, activités, douleurs, prochaines séances | rien | sa limite (zone maximale et nombre de jours), **rendue bloquante par le code** (D84) |
| **Coach** | objectif, programme, règles, allures, volume, base documentaire, brouillon | rien | sa proposition ; il peut **contester** une consigne, mais pas refuser la révision |
| **Stratège** | objectif, programme, base documentaire, plus les vérifications du serveur | rien | `accepted`, `revise` ou `rejected` |
| **Code (orchestrateur)** | tout | **seul à enregistrer le programme** | règles, invariants, classement D38, allègement de sécurité, nombre de révisions |
| **Coureur** | tout | la validation | approuver ou refuser un changement important ; faire une demande libre (`POST /agent-runs`) |

## 3. Ce qui peut provoquer une révision (retour au Coach)

| Cause | Origine |
|---|---|
| Le Stratège répond `revise` | jugement du modèle |
| Le Stratège répond `accepted` alors qu'un critère de sa grille est en `problem` | **révision forcée par le code** (D72) |
| Règle enfreinte : douleur, zone maximale de la Récupération, structure du programme | **serveur**, à l'enregistrement |
| Proposition inapplicable (séance inconnue…) ou programme modifié entre-temps | **serveur** |

**Ne peuvent pas provoquer de révision :**
- **l'Analyste et la Récupération**, qui ne parlent qu'une fois par exécution : personne ne peut leur redemander leur avis ;
- **le coureur**, qui ne peut qu'approuver ou refuser une proposition en attente. Il n'existe pas de « refuser avec un commentaire ».

**Au bout de 2 révisions :**
- `revise` arrête l'exécution sans rien changer (`revision_limit`) ;
- `accepted` avec un problème restant est enregistré, et le problème est signalé (`openIssues`) ;
- une règle encore enfreinte arrête l'exécution sans rien changer (`rules_violation`).

## 4. Un agent perd-il son contexte à la fin d'une tâche ? Oui, complètement

Chaque appel d'agent est une conversation **neuve et sans état** (`createAgent`, `checkpointer: false`). Quand l'agent rend sa réponse :
- **Ce qui est perdu** : toute sa conversation (raisonnement, appels d'outils, résultats). Elle n'est gardée qu'en trace d'audit, dans `AgentContribution`, et aucun agent ne la relit.
- **Ce qui est transmis** : seulement sa réponse structurée, par l'état du graphe.

**En révision :**

| | Ce qu'il reçoit | Ce qu'il a perdu |
|---|---|---|
| Coach, tour n | sa proposition précédente (résumé, justification, modifications numérotées), les consignes du Stratège, les deux rapports | les résultats de ses outils et son raisonnement : il **relit** l'objectif, le programme, les allures et le volume (7 à 9 appels d'outils par tour lors des essais) |
| Stratège, tour n | ses consignes précédentes, les réponses du Coach | **sa propre grille précédente** : il ne sait plus quels critères il avait jugés « ok » |

**D'une exécution à l'autre**, il ne reste qu'une mémoire de quelques lignes (D75) : les 3 dernières exécutions (décision, justification, alertes de l'Analyste) et les refus parmi elles.

**L'état du graphe, lui, n'est jamais perdu.** Il est sauvegardé à chaque étape (`SqliteSaver`) : une pause peut durer plusieurs jours, et une exécution interrompue reprend sans rejouer les agents déjà passés.

## 5. Est-ce adapté aux allers-retours de décision ?

**Avantages :**
- **échanges explicites et traçables** : chaque consigne, réponse ou contestation est un champ du schéma, visible en base et à l'oral ;
- **coût borné** et résultats reproductibles : aucune conversation ne grossit sans fin ;
- **reprise fiable après une panne**, puisque rien ne dépend d'une mémoire cachée ;
- **le Stratège juge sur pièces**, sans être influencé par le raisonnement du Coach.

**Limites observées pendant les essais :**
- **coût et durée des révisions** : le Coach repart de zéro à chaque tour (essai n°5, étape A : 0,083 $ et 208 s pour 3 tours). Les corrections seules (D87) réduisent ce qu'il écrit, pas ce qu'il relit ;
- **le Stratège peut se contredire** : sans sa grille précédente, il peut accepter au tour 2 ce qu'il relevait au tour 1 ;
- **débat asymétrique** : le Coach peut contester le Stratège, mais personne ne revient vers l'Analyste ou la Récupération quand leurs avis se contredisent. Seul le Coach tranche, dans `tensions`.

**Conclusion** : c'est un bon compromis de robustesse, mais pas un vrai dialogue. Les échanges ressemblent à des notes de service.

**Pistes, non mises en œuvre :**
- transmettre au Stratège sa grille du tour précédent (coût faible) ;
- garder la conversation de chaque agent pendant une exécution, un fil par agent : plus fidèle, mais plus cher, et plus fragile lors d'une reprise.

## 6. Le cache de prompt

- **Mise en place** : `anthropicPromptCachingMiddleware` sur les 4 agents, avec une durée de 5 minutes. Le marqueur de cache porte sur **l'ensemble de la requête**, et seulement à partir du 3e message (`minMessagesToCache`).
- **Ce qu'il fait** : chaque appel au modèle **dans la boucle d'un même agent** relit le début de la conversation depuis le cache. Selon les essais, 52 à 76 % des tokens d'entrée ont été lus depuis le cache (Coach 55 %, Stratège 47 %).
- **Ce qu'il ne fait pas** :
  - **aucune réutilisation entre agents, entre tours ou entre exécutions** : chaque conversation repart d'un nouveau premier message, et le début fixe de la requête (consigne et outils) n'est pas marqué séparément. Cette conclusion vient de la lecture du code du middleware ; elle n'est pas mesurée ;
  - **la Récupération ne profite pas du cache (0 %)** : ses conversations sont trop courtes, et le seul appel marqué n'est relu par aucun autre. Elle paie sans doute l'écriture en cache sans jamais la relire.
- **Ce que le comptage ne prend pas en compte** :
  - les lectures en cache sont comptées au plein tarif ;
  - les écritures en cache, plus chères sur la grille d'Anthropic, ne sont pas comptées à part ;
  - les tarifs codés (0,10 $ et 0,50 $ par million de tokens, `scripts/lib/runs.ts`) ne sont pas vérifiés.

  Le coût affiché est donc une approximation.
- **Pistes** :
  - marquer séparément le début fixe de la requête, pour le réutiliser d'un tour à l'autre ;
  - ne pas mettre en cache les conversations de la Récupération ;
  - compter à part les lectures et les écritures en cache.

## 7. Faiblesses de l'architecture, par ordre d'importance

1. **Perte de contexte en révision** : relectures coûteuses, et un Stratège qui oublie sa propre grille (section 4).
2. **Un seul modèle pour tous les rôles** (Haiku) : le Stratège juge un travail produit par le même modèle, avec les mêmes angles morts. Les invariants vérifiés par le code compensent, mais seulement sur ce qui est codé.
3. **L'Analyste et la Récupération ne passent qu'une fois** : leurs contradictions ne leur reviennent jamais.
4. **Le coureur ne peut que valider ou refuser** une proposition en attente. Pour la faire évoluer, il doit passer par une nouvelle demande libre.
5. **Le cache ne sert qu'à l'intérieur d'un même agent**, et le coût affiché est approximatif (section 6).
6. **Échecs partiellement rattrapés** :
   - une branche parallèle qui échoue annule l'autre, qui est rejouée et payée une seconde fois ;
   - une exécution qui échoue après l'Analyste perd ses mises à jour du profil (D86).
7. **Une seule exécution à la fois** : c'est adapté à un coureur unique, mais une proposition en attente devient caduque (`expired`) dès qu'une autre exécution modifie le programme.
8. **Stabilité non mesurée** : le même scénario n'a jamais été lancé deux fois sans changement de code (voir `docs/tests/bilan-consommation.md`).

**Non vérifié** : la réutilisation du cache entre tours (déduite du code du middleware), et le coût réel des écritures en cache.
