# Rapport de tests : correctif de sécurité « finalize_purchase »

- Date : 30/10/2026
- Auteur : qa-engineer
- Périmètre : worktree `E:\Dev\Next_Js_Project\adex-card-security-fix`, branche `fix/finalize-purchase-auth` (base `master` @ 8ba09e8). Le diff n'est pas commité : 6 fichiers modifiés, plus `src/lib/payments/geniuspay.ts` et la migration `supabase/migrations/20261030120000_lock_finalize_purchase.sql`.
- Environnement : Windows 11, Node v26.12.1, Next.js 16.2.6. `node_modules` est une jonction vers le dépôt principal. Postgres local PGlite pour les tests SQL.
- Limites : aucune base distante, aucun appel réel à Stripe ou GeniusPay, aucune modification du code ni des migrations, aucune commande git qui modifie le dépôt.
- Scripts et sorties brutes : `C:\Users\AxelA\AppData\Local\Temp\claude\e--Dev-Equipe\fd751bf4-601e-4e0c-85b9-4d961700091d\scratchpad\qa-secfix\` (fichiers `typecheck.txt`, `lint.txt`, `lint-changed.txt`, `build.txt`, `build-webpack.txt`, `run.out.txt`, `gp.out.txt`, `review.out.txt`, `gp-edge.test.mts`).

## 1. Synthèse

| # | Test | Lancé | Résultat | Preuve |
|---|---|---|---|---|
| T1 | `npm run typecheck` (tsc --noEmit) | Oui | **OK**, code 0, 0 erreur | `typecheck.txt` |
| T2 | `npm run lint` (projet entier) | Oui | **OK**, code 0 : 0 erreur, 70 avertissements, tous dans des fichiers **non modifiés** (préexistants) | `lint.txt` |
| T3 | `eslint` sur les 7 fichiers modifiés ou ajoutés (branche) | Oui | **OK**, code 0, 0 problème | `lint-changed.txt` |
| T3b | `eslint --stdin` sur les versions `master` des 6 fichiers modifiés (`git show master:<f>`, lecture seule) | Oui | 0 problème (pas de dette introduite ni supprimée) | sortie console |
| T4 | `npm run build` (Turbopack, bundler par défaut) | Oui | **ÉCHEC d'environnement** : `TurbopackInternalError: Symlink [project]/node_modules is invalid, it points out of the filesystem root` (la jonction `node_modules` sort de la racine du projet). L'échec ne vient pas du code. | `build.txt` |
| T5 | `next build --webpack` (même code, mêmes variables factices) | Oui | **OK**, code 0 : compilation, TypeScript, 53 pages statiques, toutes les routes de paiement générées. `import "server-only"` ne casse pas le build. | `build-webpack.txt` |
| T6 | `node run.mjs` (secfix, droits et gardes SQL) | Oui | **25/25 PASS**, code 0 | `run.out.txt` |
| T7 | `node --test gp.test.mts` (rapprochement GeniusPay) | Oui | **8/8 PASS** ; `gp-copy.mts` identique à `src/lib/payments/geniuspay.ts` (hors `server-only`, vérifié par `diff`) | `gp.out.txt` |
| T8 | `node review.mjs` (secreview) | Oui | 6 PASS, **3 FAIL attendus** (R6 = F-4, R7 = F-3, R9 = F-9), code 0 | `review.out.txt` |
| T9 | Nouveaux cas limites QA sur `checkGeniusPayTransaction` | Oui | **10/10 PASS** (le comportement constaté est documenté, voir QA5) | `gp-edge.test.mts` |
| T10 | Revue statique du parcours d'achat légitime | Oui (lecture) | Aucune régression bloquante. 1 risque fonctionnel à vérifier et 2 défauts préexistants (section 5). | section 5 |
| T11 | Build Turbopack réel, tests HTTP des routes, PostgREST réel, E2E navigateur | **Non** | Non testé (section 6) | — |

## 2. Typecheck et lint

### T1 `npm run typecheck`
```
> adex-card@0.1.0 typecheck
> tsc --noEmit

EXIT=0
```

### T2 `npm run lint` (projet entier)
```
✖ 70 problems (0 errors, 70 warnings)
EXIT=0
```
Répartition par règle (relevé partiel sur une ligne) : `no-unused-vars` 25, `no-img-element` 18, `no-explicit-any` 13, `exhaustive-deps` 2, `no-unused-expressions` 1, plus `react-hooks/set-state-in-effect` (message sur plusieurs lignes).
Les 30 fichiers concernés sont **tous hors du diff** : pages `(public)` et `(admin)`, composants `admin/*`, `checkout/ReservationTimerModal.tsx`, `CartContext.tsx`, `lib/supabase/middleware.ts`, les routes `admin/profile|purchases|stats`, `products`, `user/purchases`. Ces avertissements sont donc préexistants.

### T3 eslint ciblé sur le diff (`git diff --name-only master` + `src/lib/payments/geniuspay.ts`)
```
== branche
EXIT=0          (aucune sortie : 0 erreur, 0 avertissement)
```
T3b : les versions `master` de ces 6 fichiers, passées à `eslint --stdin --stdin-filename`, ne donnent aucun problème non plus. J'ai vérifié que le mode stdin applique bien la configuration : un `any` de contrôle remonte `@typescript-eslint/no-explicit-any`.

## 3. Build

Variables factices : `NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321`, clés `fake-*`, `NEXT_PUBLIC_APP_URL`/`SITE_URL=http://127.0.0.1:3000`, GeniusPay et Stripe `*_fake`, `MAIL_HOST=127.0.0.1`, `NEXT_TELEMETRY_DISABLED=1`.

### T4 `npm run build` (Turbopack)
```
▲ Next.js 16.2.6 (Turbopack)
  Creating an optimized production build ...
FATAL: An unexpected Turbopack error occurred.
> Build error occurred
Error [TurbopackInternalError]: Symlink [project]/node_modules is invalid, it points out of the filesystem root
...
- Execution of find_package failed
EXIT=1
```
Cause : Turbopack refuse un `node_modules` qui pointe hors de la racine du projet. Le dépôt `master` échouerait de la même façon avec cette jonction. Pour le contourner, il faudrait modifier `next.config.ts` (`turbopack.root`) ou installer un vrai `node_modules` dans le worktree, deux options exclues par le cadre de la mission.

### T5 `next build --webpack`
```
▲ Next.js 16.2.6 (webpack)
✓ Compiled successfully in 28.6s
  Finished TypeScript in 8.1s ...
✓ Generating static pages using 7 workers (53/53) in 1867ms
...
├ ƒ /api/admin/geniuspay-payments
├ ƒ /api/checkout
├ ƒ /api/payment/verify
├ ƒ /api/payment/webhook
├ ƒ /api/webhooks/geniuspay
├ ƒ /api/webhooks/stripe
...
EXIT=0
```
- Le paquet `server-only` **n'est pas installé** (`node_modules/server-only` est absent et il ne figure pas dans `package.json`). Next le résout par un alias interne, d'où un build OK. Cela confirme F-17 : il faut l'ajouter aux dépendances, sinon tout outil hors Next qui importe `admin.ts` ou `geniuspay.ts` échouera.
- Aucun fichier `"use client"` n'importe `lib/supabase/admin`, `lib/payments/geniuspay` ou `api/checkout/route` (grep).
- Le build a créé `.next/`, qui est ignoré par git (`/.next/` dans `.gitignore`). `git status` est inchangé.

## 4. Tests de sécurité relancés

### T6 `node run.mjs` (secfix)
```
PASS | A0 chaîne des migrations antérieures rejouée
PASS | A1 (avant) authenticated appelle checkout_reserve_codes et reçoit le code en clair
PASS | A2 (avant) authenticated finalise sans paiement : codes renvoyés + paid (faille reproduite) | status=paid
PASS | A3 (avant) anon peut exécuter cancel_purchase (PUBLIC / default privileges)
PASS | A4 (avant) anon peut exécuter process_refund | refund_request_not_found_or_not_approved
PASS | B0 chaîne complète + 20261030120000 appliquée (auto-contrôle inclus)
PASS | B1 anon : checkout_reserve_codes refusé | permission denied for function checkout_reserve_codes
PASS | B2 anon : finalize_purchase refusé | permission denied for function finalize_purchase
PASS | B3 anon : cancel_purchase refusé | permission denied for function cancel_purchase
PASS | B4 anon : process_refund refusé | permission denied for function process_refund
PASS | B1 authenticated : checkout_reserve_codes refusé | permission denied for function checkout_reserve_codes
PASS | B2 authenticated : finalize_purchase refusé | permission denied for function finalize_purchase
PASS | B3 authenticated : cancel_purchase refusé | permission denied for function cancel_purchase
PASS | B4 authenticated : process_refund refusé | permission denied for function process_refund
     privilèges : [{"sig":"cancel_purchase(uuid)","anon":false,"auth":false,"svc":true},{"sig":"checkout_reserve_codes(jsonb,jsonb,text,numeric,numeric,numeric,uuid)","anon":false,"auth":false,"svc":true},{"sig":"finalize_purchase(uuid,text,text)","anon":false,"auth":false,"svc":true},{"sig":"process_refund(uuid,text,numeric)","anon":false,"auth":false,"svc":true}]
PASS | B5 une seule surcharge de finalize_purchase
PASS | C1 service_role : checkout_reserve_codes OK
PASS | C2 garde interne : authenticated refusé même si le GRANT était rétabli | forbidden
PASS | C3 service_role sans référence de paiement : refusé | payment_reference_required
PASS | C4 service_role avec une autre référence : refusé | payment_reference_mismatch
PASS | C5 commande toujours pending après les refus | pending
PASS | C6 service_role finalise une commande légitime (paid, code sold, réservations supprimées) | {"status":"paid","codes":"sold","resa":0}
PASS | C7 double finalisation (webhook + verify) : purchase_not_pending | purchase_not_pending
PASS | C8 connexion directe postgres (sans JWT) avec session Stripe : OK
PASS | C9 référence déjà utilisée par une autre commande : refusée (UNIQUE), commande reste pending | duplicate key value violates unique constraint "purchases_geniuspay_reference_key" status=pending
PASS | C10 migration ré-appliquée sans erreur (idempotente)

RESULTAT : tous les tests passent
EXIT=0
```

### T7 `node --test --experimental-strip-types gp.test.mts`
```
✔ ok
✔ reference of another order
✔ query ref differs from tx ref
✔ amount too low
✔ amount missing
✔ currency
✔ no stored ref, metadata links
✔ no stored ref, no metadata
ℹ tests 8  ℹ pass 8  ℹ fail 0
EXIT=0
```

### T8 `node review.mjs` (secreview)
```
PASS | R0 chaîne + migration appliquées
PASS | R1 garde : anon avec request.jwt.claims='{}' (sans role) doit être refusé | forbidden
PASS | R2 garde : anon SANS aucun claim doit être refusé | forbidden
PASS | R3 la commande est restée pending | pending
PASS | R4 anon ne doit PAS lire available_gift_codes.code | permission denied for view available_gift_codes
PASS | R5 anon ne doit PAS lire vw_top_customers (emails) | permission denied for view vw_top_customers
FAIL | R6 authenticated ne doit PAS insérer une purchase 'paid' | inséré
FAIL | R7 authenticated ne doit PAS réserver un code à durée infinie (blocage de stock) | code passé en reserved, expires_at=infinity
PASS | R8 ... et ne lit pas le code réservé | []
INFO | increment_discount_uses(uuid) | anon=true authenticated=true
INFO | fn_profitability_report(date,date) | anon=false authenticated=true
INFO | validate_discount_code(text,uuid,numeric,uuid,uuid) | anon=true authenticated=true
INFO | purge_expired_reservations() | anon=true authenticated=true
FAIL | R9 code promo restreint à un produit refusé quand p_product_id est NULL | {"err":"column reference \"discount_code_id\" is ambiguous"}

RESULTAT : 3 constat(s)
EXIT=0
```
**Confirmation** : les 3 FAIL correspondent exactement aux points ouverts connus de la revue sécurité, et le hotfix ne les traite pas :
- R6 = **F-4** (policy RLS `purchases_insert_own` : insertion d'une commande `paid` par un utilisateur authentifié) ;
- R7 = **F-3** (policy `cart_reservations_owner` en `FOR ALL` : réservation à `expires_at = infinity`) ;
- R9 = **F-9** (`validate_discount_code` lève une erreur de colonne ambiguë pour tout code valide).
Les lignes INFO correspondent à F-7, F-8 et F-16. Aucune régression par rapport au résultat publié dans `docs/06-securite/revue-correctif-finalize-purchase.md` (section 4).

### T9 Cas limites QA (`gp-edge.test.mts`, nouveau)
```
✔ QA1 montant en chaine '5000' accepte
✔ QA2 devise en minuscules 'xof' acceptee
✔ QA3 total decimal 4999.6 -> attendu 5000, paye 5000 ok
✔ QA4 total decimal 4999.4 -> paye 4999 ok (arrondi)
✔ QA5 transaction echouee SANS montant -> refusee (verify ne pourra pas annuler)
✔ QA6 reference stockee absente + metadata absente -> refus
✔ QA7 montant superieur accepte (en faveur du marchand)
✔ QA8 montant 'abc' refuse
✔ QA9 montant '' (chaine vide) -> Number('')=0 refuse
✔ QA10 total 0 et montant absent -> refuse
ℹ tests 10  ℹ pass 10  ℹ fail 0
```
QA4 : l'arrondi accepte un écart inférieur à 1 FCFA. C'est cohérent avec le checkout, qui envoie `Math.round(finalAmount)` à GeniusPay. QA5 alimente la remarque O-2 ci-dessous.

## 5. Revue statique du parcours d'achat légitime

| Parcours | Constat | Régression ? |
|---|---|---|
| Invité | Compte implicite créé par le client admin, puis `checkout_reserve_codes` appelée avec `p_user_id` explicite. La fonction n'utilise pas `auth.uid()` (vérifié dans `20260525000002`, l. 52-175), donc le passage au client admin ne change rien. | Non |
| Connecté | Utilisateur identifié par la session (`auth.getUser()`), écritures par le client admin, avec le même `p_user_id`. Le comportement est identique à celui de l'invité. | Non |
| Moyen de paiement | Le front n'envoie pas `paymentMethod` : la valeur par défaut du schéma est `geniuspay`, qui est accepté. Les valeurs `wave`, `moov`, `orange_money`, `mtn_money` et `djamo` restent acceptées. Les valeurs inconnues renvoient 400 au lieu de finaliser sans paiement. La branche `statut: "success"` du front devient inatteignable, ce qui est voulu. | Non (comportement voulu) |
| GeniusPay | `metadata.purchase_id` est envoyé, `geniuspay_reference` est stocké après création, puis `verify` et le webhook rapprochent référence, commande, devise et montant avant `finalize_purchase` (service_role). Sur un 409 de `verify`, la page de succès passe en polling sur `/api/purchases/[id]` jusqu'à expiration, sans plantage. La page de succès lisait déjà les codes via `/api/purchases/[id]` et non via `verify` : la suppression de `codes` dans la réponse de `verify` ne casse rien. | Non |
| Stripe | `unit_amount` est désormais calculé à partir du prix en base (`sell_price*100`) au lieu de `item.eur*100` (écart d'au plus 0,5 déjà contrôlé). Le webhook contrôle `payment_status`, la session, la devise `eur` et le montant. Le moyen `card` n'est pas proposé par l'interface. F-11 (EUR/XOF, remise absente) est préexistant. | Non |
| Annulation | Les échecs GeniusPay (clés absentes, montant < 200, réponse non JSON, `success=false`) appellent désormais `cancel_purchase`, qui libère la réservation, au lieu d'un `update status='failed'` qui laissait les réservations en place. | Non (amélioration) |
| verify et webhook concurrents | Un seul `finalize_purchase` aboutit (C7). Le perdant relit le statut `paid` et n'envoie pas d'email. Dans le webhook, `status === 'paid'` provoque une sortie immédiate. Dans Stripe et GeniusPay, l'événement est supprimé sur 500 pour permettre la relance. | Non |
| Codes promo | Le front n'envoie `promo` qu'après un succès de `/api/discounts/validate`, qui appelle la même fonction `validate_discount_code`. Si la fonction est cassée (F-9), aucun code n'est appliqué, ni avant ni après le correctif. Si elle fonctionne en production, le checkout la rappelle avec les mêmes règles : pas de nouveau refus. | Non (dépend de F-9) |
| Autres consommateurs des objets verrouillés | Aucun `.rpc("process_refund")` dans `src`. Aucune lecture de `available_gift_codes` ou des vues `vw_*` dans `src`. Aucune fonction SQL n'appelle les 4 RPC en interne. Le job pg_cron documenté appelle `purge_expired_reservations`, qui n'est pas verrouillée. L'ancienne route `/api/payment/webhook` réexporte le webhook GeniusPay corrigé. | Non |
| Ordre de déploiement | Le code doit être déployé **avant** la migration (section 7 de la revue sécurité). Dans l'ordre inverse, le checkout de l'ancienne version, qui appelle les RPC avec le client de session, échouerait. | Point d'attention opérationnel |

### Observations (aucune ne bloque le hotfix)
- **O-1 Risque fonctionnel à vérifier (lié à F-19), sévérité majeure si confirmé.** Le webhook `payment.success` exige désormais `amount` dans le payload signé. S'il est absent, le webhook répond **400** : l'événement reste enregistré dans `webhook_events` et GeniusPay ne relance probablement pas. La finalisation repose alors uniquement sur `verify`, c'est-à-dire sur le retour du client vers la page de succès. Un client qui ferme l'onglet après avoir payé ne reçoit pas ses codes avant une remédiation admin (`PATCH /api/admin/geniuspay-payments`, qui relit la transaction chez GeniusPay et reste fonctionnelle). Avant le correctif, ce cas était finalisé sans contrôle. À valider en recette avec un vrai événement GeniusPay de test.
- **O-2 Mineur.** `verify` applique le rapprochement complet avant de lire le statut. Une transaction `failed` ou `cancelled` sans `amount` (QA5) renvoie 409 au lieu d'annuler. La réservation est alors libérée par l'expiration ou la purge, et non immédiatement. Impact : stock bloqué pendant 10 à 120 min.
- **O-3 Bug préexistant (majeur, non introduit par le hotfix).** Pour un invité, l'email d'activation du compte implicite n'est envoyé **que par le webhook GeniusPay**. Si `verify` finalise en premier, ce qui est le cas courant puisque le client est redirigé immédiatement, le webhook voit la commande `paid` et sort sans envoyer l'email d'activation. Sur `master`, le perdant de la course renvoyait 500 et n'envoyait pas non plus cet email. À router vers dev-backend-data.
- **O-4** F-14 est confirmé : dans `verify`, l'email de confirmation n'est pas attendu (`.catch` sans `await`, l. 130) et risque d'être perdu en serverless.

## 6. Non testé
- **Build Turbopack** (bundler de production par défaut, probablement utilisé par Netlify) : bloqué par la jonction `node_modules`. Le build webpack passe. Le build Turbopack doit être vérifié en CI ou sur un clone avec un vrai `npm ci`.
- **Tests d'intégration HTTP** des routes Next (checkout, verify, webhooks signés, admin) : aucun harnais n'existe et l'environnement interdit une base distante ou un Supabase local en marche.
- **Comportement réel de PostgREST et de la passerelle Supabase** (claims injectés, GUC `role`) : il est simulé dans PGlite.
- **Parcours E2E navigateur** (Playwright) invité et connecté, page de succès, minuteur de réservation.
- **Payload réel du webhook GeniusPay** (présence de `amount` et `currency`, voir O-1).
- **Non-régression des autres fonctionnalités** (admin, remboursements, stats) : couverte uniquement par le typecheck, le build et le grep.

## 7. Avis technique go / no-go pour le hotfix

**GO technique**, sous conditions :
1. Le build Turbopack passe en CI ou sur l'environnement de build réel (ici, seul le build webpack a été vérifié, à cause de la jonction).
2. L'ordre de déploiement est respecté : le code d'abord, puis la migration.
3. Les contrôles après déploiement se font avec la clé anon (`rpc/finalize_purchase` refusé, `available_gift_codes` refusé), puis un achat GeniusPay réel d'au moins 200 FCFA, en vérifiant la réception d'un seul email de confirmation.
4. Pendant ce même achat, on regarde si le webhook répond 200 ou 400 (O-1). En cas de 400, ouvrir immédiatement un correctif sur le contrôle du montant dans le webhook, ou s'appuyer sur la remédiation admin.

Aucune régression bloquante n'a été trouvée. Les FAIL R6, R7 et R9 sont des points ouverts connus (F-4, F-3, F-9), hors du périmètre du hotfix. Ils doivent être planifiés au lot suivant, conformément au veto sécurité.

## 8. Prochaines étapes
- **devops-sre** : build Turbopack en CI, sauvegarde ou PITR, déploiement du code puis de la migration (après confirmation du PO), contrôles anon.
- **dev-backend-data** : O-3 (email d'activation quand `verify` gagne la course), O-2, F-17 (`server-only` dans `package.json`), puis F-3, F-4 et F-9 ; tests d'intégration HTTP des routes de paiement.
- **qa-engineer** : recette réelle après déploiement (achat GeniusPay invité et connecté, concurrence verify et webhook, email unique, annulation), puis E2E Playwright.
- **chef-de-projet-agile** : comité go / no-go du hotfix avec cet avis et celui de securite-conformite.
