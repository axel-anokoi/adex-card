# Rapport de recette technique : anti-doublons des codes, recherche contextuelle, traçabilité des codes

| Version | Date | Objet |
|---|---|---|
| v1 | 30/10/2026 (matin) | Recette initiale. 1 bug majeur (B1, import CSV) et 6 anomalies mineures ou cosmétiques |
| **v2** | **30/10/2026 (après-midi)** | **Non-régression après corrections B1, B2, B3, B4, B5, B7 et après la décision PO « séparateurs ignorés dans la clé »** |

- **Branche** : `fix/gift-codes-dedup-search-dates` (modifications non commitées)
- **Auteur** : QA Engineer
- **Environnement** : Windows 11, Node v26.12.1, Next.js 16.2.6 (Turbopack), PGlite 0.2.17 (PostgreSQL 16 en WASM, en mémoire), papaparse 5.5.3
- **Contraintes respectées** : aucune commande git modifiant le dépôt, aucune modification du code applicatif ni des migrations, aucune base distante, aucune dépendance ajoutée. Les scripts de test sont hors dépôt (scratchpad `qa/`). `git status` est inchangé : 17 fichiers modifiés et 8 entrées non suivies, comme en v1.

## 1. Synthèse v2

| Bloc | Résultat v2 |
|---|---|
| A. `npm run typecheck` | OK : 0 erreur (code de sortie 0) |
| A. `npm run lint` | OK : 0 erreur, 65 avertissements (identique à la v1 ; 69 avant le chantier) |
| B. `npm run build` | OK : compilation, TypeScript et 56/56 pages (code de sortie 0) |
| C. Suite node --test complète (v1 adaptée + nouveaux cas v2) | **133 tests : 133 réussis, 0 échoué** |
| D. Migration v1 (`qa-migration.mjs`) + atomicité sans BEGIN | 33/33 + 1/1 réussis |
| D. Nouveaux cas SQL v2 (`qa-migration-v2.mjs`) | 22/22 réussis |
| D. Normalisation identique en SQL et en TS | 90 chaînes (50 de la v1 + 40 avec séparateurs), 0 écart |
| E. Revue statique de B2 et B7 | Conforme |
| F. Modifications non commitées du PO | 53 lignes sur 53 retrouvées ; `next.config.ts` et `purchases/[id]/route.ts` strictement identiques à la sauvegarde |

**Bugs de la v1 :** B1, B2, B3, B4, B5 et B7 sont **corrigés et vérifiés**. B6 (liste des codes non paginée) **reste ouvert**.

**Avis technique v2 : GO**, sous réserve d'appliquer la migration selon sa procédure (voir §6).

## 2. Revue critique des tests adaptés par le dev back

Les sauvegardes `*.bak-pre-separators` ont été comparées aux versions actuelles.

| Fichier | Changement | Avis QA |
|---|---|---|
| `lib.test.mts` | Clé attendue `ABCD1234` au lieu de `ABCD-1234` pour les 23 variantes ; le test « tiret conservé » devient « tiret ignoré » ; fixtures `code_normalized` recalculées (`ABC1`) | **Légitime** : cela découle directement de la décision PO. Aucune attente n'a été affaiblie |
| `qa-migration.mjs` | Clés attendues `LEGACY1`, `NEWCODE1`, `BRANDNEW` | **Légitime**, même raison |
| `routes.test.mts` | B3 : on attend désormais 201 + `code_too_long` ligne 2 (avant : 400 constaté) ; DELETE sold → 409 `status_locked` ; DELETE référencé → `code: "code_referenced"` en plus ; DELETE inexistant → 404 `not_found` strict (avant : 400 ou 404 toléré) | **Renforcé**, pas affaibli |
| Tests B1 (`BUG : …`) de la v1 | Non modifiés | Ils passent maintenant sans adaptation : la correction est réelle |

Point d'attention : le fichier simulé `fake-db.mjs` calcule `code_normalized` avec la fonction TS. L'équivalence avec la colonne SQL ne repose donc pas sur ce fichier : elle est prouvée à part, par le test de parité sur 90 chaînes.

## 3. Sorties brutes v2

```
> adex-card@0.1.0 typecheck
> tsc --noEmit
EXIT=0

✖ 65 problems (0 errors, 65 warnings)
EXIT=0

▲ Next.js 16.2.6 (Turbopack)
✓ Compiled successfully in 48s
  Finished TypeScript in 9.4s ...
✓ Generating static pages using 7 workers (56/56) in 594ms
EXIT=0

node --test lib.test.mts routes.test.mts parity.test.mts v2-new-cases.test.mts
ℹ tests 133
ℹ suites 17
ℹ pass 133
ℹ fail 0

node qa-migration.mjs        -> TOTAL 33 | PASS 33 | FAIL 0
node qa-migration-notx.mjs   -> PASS | D1e ... échec atomique | fonctions restantes: 0
node qa-migration-v2.mjs     -> TOTAL 22 | PASS 22 | FAIL 0

python pocheck.py            -> TOTAL 53 MANQUANTES 0 ; next.config + purchases : identique
```
Le build a tourné avec des variables Supabase et SMTP factices pointant vers 127.0.0.1, pour exclure tout appel distant. Le seul avertissement du lint dans `code-manager.tsx` (set-state-in-effect, l.257) existait déjà avant le chantier.

## 4. Tableau des tests v2 (nouveaux cas)

Preuves : journaux du scratchpad `qa/` (`v2-new.log`, `migration-v2-new.log`, `migration-v2.log`, `all-node-tests-v2.log`, `build-v2.log`, `lint-v2.log`, `typecheck-v2.log`).

| # | Cas | Lancé | Résultat |
|---|---|---|---|
| V1.1-9 | Clé `ABCD1234` pour : sans séparateur, tirets, underscores, points, mélange avec espaces, U+2010/U+2013, U+2212, U+FF0D, U+00B7 | oui | 9/9 OK |
| V1.10 | Caractères voisins **non** ignorés : `/ + : ~ ‖` | oui | OK |
| V1.11 | Le code stocké garde ses séparateurs tels que saisis | oui | OK |
| V1.12 | `in_batch` : AB-CD-1, abcd_1, AB.CD1 → 1 inséré, 2 doublons | oui | OK |
| V1.13 | `already_exists` : ABCD-1234 vendu en base, ab_cd.1234 importé → 409 avec statut `sold` | oui | OK |
| V1.14 | Clé vide : `---`, `_._`, ` - ` → `empty_code` | oui | OK |
| V1.15 | Tiret Unicode saisi dans un code → `invalid_characters` (seul l'ASCII est accepté) | oui | OK |
| V2 | Normalisation identique en SQL et en TS sur 90 chaînes, dont les ponctuations voisines des plages (`, ; : @ [ ^ \` / +`) pour vérifier qu'aucune plage involontaire n'apparaît dans la classe POSIX | oui | 0 écart |
| V3.1 | **B1 : CSV Excel FR `code;prix_achat` sur 2 colonnes, CRLF final** | oui | OK (`AAAA-1111` à 12,5 et `BBBB-2222` à 3) |
| V3.2-6 | `;` sans en-tête + BOM ; tabulation sur 2 colonnes ; `,` avec prix « 12,5 » entre guillemets ; 1 colonne ; lignes vides en tête | oui | OK |
| V3.7 | `detectCsvDelimiter` | oui | OK |
| V3.8 | 1re ligne sans `;` puis lignes en `;` → codes rejetés (`invalid_characters`), **jamais tronqués ni corrompus** | oui | OK |
| V4.1 | Route import, Excel FR avec 3 colonnes, BOM et doublon par séparateur → 201, en-tête non inséré, prix et date corrects, `in_batch` ligne 4 | oui | OK |
| V4.2 | Route import, `;` sur 2 colonnes, sans en-tête, CRLF final → 201, 2 codes corrects | oui | OK |
| V5.1 | **B3** : un code de 129 caractères dans un lot → 201 et `code_too_long` sur la ligne 2 | oui | OK |
| V5.2 | Un seul code de 10 000 caractères → 409, `code_too_long`, code renvoyé tronqué à 32 caractères au plus | oui | OK |
| V5.3 | Corps réel de 1 100 089 octets → 400 « Request body too large (max 1024 KB) », aucune insertion | oui | OK |
| V5.4 | `Content-Length` déclaré à 2 Mo → 400 avant la lecture du corps | oui | OK |
| V5.5 | Lot maximal légitime (5000 codes de 128 caractères, prix et date) : 930 087 octets → 201 | oui | OK (marge d'environ 11 %) |
| V6.1 | **DELETE** : 200 ; 404 `not_found` (code inexistant ou id mal formé) ; 409 `status_locked` (vendu) ; 409 `code_referenced` ; 500 `internal_error` sans fuite du message interne ; 403 `forbidden` | oui | OK |
| V6.2 | DELETE avec code réservé entre la lecture et la suppression → 409 `status_locked`, rien supprimé | oui | OK |
| V6.3 | **PUT** : `invalid_request` (id, JSON, zod, date, rien à modifier) ; `status_not_settable` ; `status_locked` ; `not_found` ; `forbidden`. Toutes les erreurs ont la forme `{ error: string, code }` | oui | OK |
| V7.1-3 | `compactCode`, **source réelle extraite de `code-manager.tsx`** : « abcd1234 » trouve « ABCD-1234 », « AB-CD-12 » trouve « abcd_1234 », sous-chaîne « cd-12 » trouvée, pas de faux positif, une requête faite uniquement de séparateurs ne déclenche pas de correspondance par code | oui | OK |
| V7.4 | (Info) `compactCode` ne retire pas les tirets Unicode alors que la clé serveur les retire | oui | constaté (R3) |
| S1a-c | SQL : AB-CD-12 / abcd_12 / AB.CD–12 déjà en base → détection d'un groupe de 3, migration refusée, rien appliqué | oui | OK |
| S2a-b | SQL : code existant `---` → remonté par la requête « clé vide » du script de détection, migration refusée | oui | OK |
| S3a-b | SQL : migration appliquée puis rejouée ; code stocké `ABCD-1234`, clé `ABCD1234` | oui | OK |
| S3c | SQL : unicité refusée (23505) pour abcd1234, AB_CD.12-34, U+2010, U+2212, U+FF0D, U+00B7, U+2015, U+FE63 | oui | 8/8 OK |
| S3d | SQL : clé vide refusée (23514) pour `---`, `_._`, ` -– ` | oui | 3/3 OK |
| S3e | SQL : `ABCD/1234`, `ABCD+1234`, `ABCD1234X` restent des codes distincts | oui | 3/3 OK |

Non-régression : les 95 tests de la v1 (lib, routes, parité) et les 34 vérifications SQL de la v1 (D0 à D7, D1e) passent tous, dont les 4 tests B1 qui échouaient en v1.

## 5. Revue statique de l'interface (B2, B7)

| Point | Constat |
|---|---|
| B2 : suppression en échec | Corrigé (`code-manager.tsx:306-327`). Message en français selon `code` : not_found, status_locked, code_referenced, forbidden, internal_error. Repli sur le statut HTTP 404 ou 403 si `code` est absent, message générique sinon, message dédié en cas d'erreur réseau. La liste est rechargée pour not_found et status_locked |
| B7 : filtres de statut | Corrigé : options « Remboursé » et « Expiré » ajoutées (l.369-370) |
| B7 : codes promo | Corrigé : la recherche porte sur tous les états, avec une mention explicite (même règle que l'onglet remboursements, `aria-pressed`) |
| Recherche de codes insensible aux séparateurs | `compactCode` (l.109) : recherche d'abord par code compacté, puis `matchesSearch` sur les autres champs |
| Points v1 déjà conformes (onglets, placeholders, remise à zéro, état vide, rapport 201/409, Ajouté le / par / Vendu le / acheteur) | Inchangés, toujours conformes |

## 6. Bugs et points restants (du plus grave au moins grave)

| Id | Gravité | Statut | Description |
|---|---|---|---|
| B1 | Majeur | **Corrigé, vérifié** | CSV Excel FR mal découpé → codes corrompus |
| B2 | Mineur | **Corrigé, vérifié** | Échec de suppression non signalé |
| B3 | Mineur | **Corrigé, vérifié** | Code de plus de 128 caractères → 400 sur tout le lot |
| B4 | Mineur | **Corrigé, vérifié** | Corps 409 du DELETE sans `code` |
| B5 | Mineur | **Corrigé, vérifié** | DELETE d'un code inexistant → 400 |
| B7 | Cosmétique | **Corrigé, vérifié** | Filtres Expiré/Remboursé absents ; filtre des codes promo qui masquait des résultats |
| **B6** | **Mineur (risque de volumétrie)** | **Ouvert** | `products/[id]/codes/route.ts:142-146` : pas de pagination. Au-delà de 1000 codes pour un produit (« Max rows » par défaut de Supabase), la liste et la recherche seraient tronquées sans avertissement. code-manager lance aussi une requête par produit |
| R1 | Cosmétique | Nouveau | Id mal formé : le DELETE répond 404 `not_found`, le PUT 400 `invalid_request`. Choix défendable, mais contrat asymétrique |
| R2 | Cosmétique | Nouveau | Corps trop gros : 400 au lieu de 413, et la réponse de la route manual n'a pas de champ `code` (le contrat `{ error, code }` ne couvre que PUT et DELETE) |
| R3 | Cosmétique | Nouveau | `compactCode` ne retire que `espace - _ .`, pas les tirets Unicode (U+2010-2015 etc.) que la clé serveur ignore. Effet limité : les codes stockés sont en ASCII ; seule une recherche tapée avec un tiret typographique ne trouve pas le code par la voie « compacte » |
| R4 | Opérationnel | À noter | Avec la nouvelle clé, des codes existants qui ne diffèrent que par leurs séparateurs (AB-CD vs ABCD) deviennent des doublons : la migration sera **refusée** tant qu'ils ne sont pas traités. Le script de détection les remonte bien (S1). Il faut le relancer sur la base réelle **avant** de planifier la mise en production |

Remarques de la v1 toujours valables :
- Sans la migration, le repli de dédoublonnage compare les codes exactement (casse et séparateurs compris).
- Les lignes d'audit écrites avant la migration gardent les codes en clair (décision PO et RGPD en attente).

## 7. Ce qui n'a PAS pu être testé

- **Intégration avec le vrai Supabase** : traduction de l'upsert `onConflict: "code_normalized"` par PostgREST, RLS avec un vrai JWT admin, `auth.uid()` réel, « Max rows », longueur d'URL des filtres `in.(...)`. Les routes sont testées avec un Supabase simulé ; le SQL équivalent l'est sur PGlite.
- **Migration sur la base réelle** : présence de doublons par séparateurs (R4), volumétrie, verrou ACCESS EXCLUSIVE, `lock_timeout`. La version de Postgres du projet n'a pas été vérifiée.
- **Navigateur** : aucun test E2E, visuel ni d'accessibilité réelle. B2 et B7 sont vérifiés par lecture du code ; `compactCode` est exécuté à partir de sa source extraite, pas dans un rendu React.
- **Charge et concurrence réelles** (import de 5000 lignes sur Supabase, deux admins simultanés).

## 8. Recommandation go / no-go (périmètre technique)

**GO.** Tous les bugs bloquants ou majeurs sont corrigés et couverts par des tests automatisés qui passent. Conditions de mise en production :
1. Lancer `supabase/sql/detect_duplicate_gift_codes.sql` sur la base réelle (**obligatoire** avec la nouvelle clé, voir R4), traiter les groupes selon la procédure, puis appliquer la migration en heure creuse, **avant** le déploiement du code ou en même temps.
2. B6 (pagination) et R1 à R3 peuvent être planifiés au backlog. B6 devient prioritaire si un produit approche les 1000 codes.

## 9. Reproduire la recette

Depuis le scratchpad `qa/` (hors dépôt) :
```
node qa-migration.mjs          # v1 : D0-D7 (écrit qa-sql-normalize.json)
node qa-migration-notx.mjs     # v1 : D1e
node qa-migration-v2.mjs       # v2 : S1-S3 (écrit qa-sql-normalize-v2.json, 90 chaînes)
node --import ./hooks.mjs --test lib.test.mts routes.test.mts parity.test.mts v2-new-cases.test.mts
python pocheck.py <scratchpad> # F
```
`hooks.mjs` fait correspondre l'alias `@/` à `src/` et remplace `@/lib/supabase/server` par un module simulé, sans rien modifier dans le dépôt.
