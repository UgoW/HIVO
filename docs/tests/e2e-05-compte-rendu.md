# Compte rendu — test E2E n°5 (2026-11-29)

Cinquième essai réel, après les décisions D82 et D83 (champs facultatifs complétés par le serveur, couverture hebdomadaire obligatoire). Rapports bruts : `data/e2e/rapport-2026-11-29T12-40-18.md` et `.json` (non versionnés).

## 1. Résultat : 30 contrôles sur 31 (0,211 $, environ 6 min 20 s)

**C'est le premier essai où les 5 étapes vont au bout, et où toutes les révisions aboutissent.**

| Étape | Échanges Coach ↔ Stratège | Résultat | Coût | Durée |
|---|---|---|---|---|
| **A. Construction** | 31 séances jusqu'à la course. Le Stratège relève un problème de **volume** à 2 reprises : après un départ à 195 min, le volume baisse sans raison (165 puis 155 min), et l'allègement de Noël (−35 %) est trop fort. Le Coach maintient sa prudence. Au dernier tour, le Stratège accepte en **signalant les écarts restants au coureur**. | ✔ 9 contrôles sur 9 (course le jour J, allures, volume de départ à 195 min contre 196 min réels) | 0,083 $ | 208 s |
| **B. Séance trop intense** | L'Analyste compare la séance à la prescription du jour et signale une ACWR « elevated » (1,35). Le Coach allège la semaine (−7,7 %) sans toucher aux séances clés. Le Stratège accepte. | Version 2, enregistrée automatiquement | 0,017 $ | 29 s |
| **C. Douleur 5/10** | Le Stratège demande une révision (2 problèmes). Le Coach **conteste** un point : garder une sortie longue enfreindrait la règle de douleur, ce que le serveur a confirmé. Le Stratège **lui donne raison**. | Allègement de sécurité enregistré sans pause (D74), version 3 | 0,043 $ | 60 s |
| **D. Planification** | Révision, puis le Coach conteste à nouveau en s'appuyant sur l'ACWR et sur la Récupération ; le Stratège lui donne raison. | Pause (−39 % de volume, 2 séances clés retirées), version 4 ; ✖ **2 citations sur 4 ne sont pas mot pour mot** | 0,049 $ | 58 s |
| **E. Désaccord forcé** | Le Stratège relève 4 problèmes au tour 0 et renvoie la proposition ; il accepte la version corrigée au tour 1. Il relève même une inexactitude dans le résumé du Coach scripté (« 35 min » annoncé, 30 min prescrit). | ✔ 5 contrôles sur 5 | 0,019 $ | 27 s |

## 2. Le contrôle en échec : les citations

Les extraits indexés étaient **tronqués** : « … associated with more runni », « … reduce int ». Le modèle a « complété » la phrase dans ses citations (« reduce intensity », « more running injury »). La citation n'était donc plus mot pour mot, et le contrôle l'a détecté à juste titre.

**Cause** : une erreur du scénario de test. Les phrases du document synthétique étaient plus larges que la page PDF, et pdf.js ignore le texte qui sort de la page.

**Correctif** : le document est découpé en lignes de 70 caractères. Un test vérifie maintenant que chaque phrase est indexée en entière ; ce test échoue bien avec l'ancien document.

**Point ouvert** : le serveur vérifie que l'extrait cité a bien été renvoyé (D65), mais pas que la citation est mot pour mot. Le contrôle du scénario le fait, l'application non.

## 3. Évolution sur les cinq essais

| | n°1 | n°2 | n°3 | n°4 | n°5 |
|---|---|---|---|---|---|
| Contrôles réussis | 20 / 20 | 23 / 25 | 19 / 23 | 4 / 5 | **30 / 31** |
| Étapes allées au bout | 4 / 4 | 4 / 5 | 3 / 5 | 0 / 5 | **5 / 5** |
| Révisions Coach ↔ Stratège | 0 | 1 | 2 | 0 | **5** |
| Contestations du Coach acceptées | 0 | 1 | 0 | 0 | **2** |
| Allures dans la fourchette mesurée | non mesuré (inventées) | 4 / 4 | 25 / 25 | — | 30 / 30 |
| Part des entrées lue depuis le cache | 0 % | 52 % | 64 % | — | 57 % |
| Coût | 0,118 $ | 0,101 $ | 0,152 $ | 0,051 $ | 0,211 $ |

Le coût monte, et c'est attendu : le débat a un prix. L'étape A représente 0,083 $ à elle seule, avec 3 tours de 31 séances chacun.

## 4. Ce qu'on en retient pour l'oral

- **Le débat produit des décisions nuancées** : le Stratège n'accepte ni ne rejette en bloc. Il renvoie, écoute les contestations argumentées du Coach, et signale au coureur les écarts qu'il accepte à contrecœur (étape A).
- **Les contrôles vérifient aussi le test lui-même** : l'échec de ce test venait du document de test, pas des agents. Le même contrôle aurait détecté une vraie citation inventée.
- **Le plafond de 12 appels n'a plus été atteint** une fois les deux boucles corrigées (D82). La question de le relever est donc close.
