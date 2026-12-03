# Revue sécurité du correctif « finalize_purchase » (paiement contourné)

- Date : 30/10/2026
- Périmètre : worktree `adex-card-security-fix`, branche `fix/finalize-purchase-auth` (base `master` @ 8ba09e8), diff non commité livré par dev-backend-data.
- Méthode : revue statique du diff et des migrations antérieures ; relance des tests du développeur ; tests complémentaires sur PGlite (Postgres local, rôles et default privileges façon Supabase). Aucune connexion à Supabase, Stripe ou GeniusPay. Aucune migration appliquée.
- Légende : **[CONFIRMÉ]** = reproduit en local ou certain à la lecture du code ; **[À VÉRIFIER]** = hypothèse à confirmer sur l'environnement réel.

## 1. Verdict

| Question | Réponse |
|---|---|
| Exploitation initiale (anon/authenticated → `rpc/finalize_purchase`) fermée ? | **OUI**, une fois la migration appliquée et le code déployé (REVOKE effectif sur toutes les surcharges, PUBLIC compris ; garde interne durcie pendant la revue). |
| Contournements listés par le dev fermés ? | **OUI** (moyen de paiement inconnu, réduction fournie par le client, référence non liée, `checkout_reserve_codes` exposé, montant inférieur ou devise, rejeu). |
| Avis global | **OK avec réserves.** Le hotfix doit partir **en urgence**. La revue a trouvé une **seconde fuite critique de même nature** : la vue `available_gift_codes` exposait tous les codes non vendus. Elle est corrigée dans la même migration. Il reste des points d'un niveau élevé à traiter ensuite (section 5). |

## 2. Validation point par point

### 2.1 Fermeture de l'exploitation initiale
- `REVOKE ALL ... FROM PUBLIC, anon, authenticated` + `GRANT EXECUTE TO service_role` sur **toutes les surcharges** (boucle `pg_proc`) de `finalize_purchase`, `checkout_reserve_codes`, `cancel_purchase` et `process_refund`, puis auto-contrôle par `has_function_privilege` qui annule la migration en cas d'échec. Ce verrou couvre le GRANT implicite à PUBLIC, les GRANT explicites des migrations précédentes et les default privileges Supabase pour les fonctions **existantes**. `CREATE OR REPLACE` conserve l'ACL : la redéfinition ne rouvre rien. **[CONFIRMÉ]** (tests B1-B5).
- Une seule surcharge de `finalize_purchase` existe : `(uuid, text, text)`. Les anciennes signatures ont été supprimées en 20260522/20260525. **[CONFIRMÉ]** (B5).
- **Défaut trouvé dans la garde interne (corrigé).** La version livrée ne refusait l'appel que si un rôle JWT **non nul** différent de `service_role` était présent. Avec `request.jwt.claims = '{}'` (claims sans clé `role`) ou sans claims sous le rôle `anon`, la garde laissait passer l'appel, qui était alors traité comme une connexion directe. **[CONFIRMÉ]** en local (R1 : finalisation réussie sous `anon` avec claims `{}` quand le GRANT est rétabli). Ce n'était pas exploitable tant que le REVOKE tient, mais la défense en profondeur ne jouait pas son rôle. Sur Supabase, la passerelle injecte en pratique toujours un JWT (clé anon ou publishable) : ce cas reste donc **[À VÉRIFIER]**.
  - Correctif appliqué (`supabase/migrations/20261030120000_lock_finalize_purchase.sql:61-85`) : refus si `current_setting('role')` vaut `anon` ou `authenticated`. Ce GUC, positionné par PostgREST (`SET LOCAL ROLE`), **n'est pas modifié par SECURITY DEFINER** (vérifié sur PGlite : `role=anon` alors que `current_user=postgres`). Refus aussi si `session_user = 'authenticator'` sans JWT `service_role`, ou si des claims sont présents sans rôle `service_role`. La connexion directe (postgres, pg_cron, SQL editor : ni claims ni rôle client) reste autorisée (C8).
- Default privileges Supabase : les **futures** fonctions créées dans `public` (par exemple un `DROP` puis `CREATE` de `finalize_purchase` dans une migration ultérieure) redeviendront exécutables par anon et authenticated. Voir la recommandation R-8.

### 2.2 Contournements trouvés par le dev
| Contournement | État | Preuve |
|---|---|---|
| Moyen de paiement inconnu → repli « paiement local » qui finalisait sans paiement | Fermé : liste fermée (`checkout/route.ts:35-49, 75-80`), repli supprimé (l. 432-438) | statique |
| Réduction fournie par le client | Fermé : recalcul serveur via `validate_discount_code` (l. 215-245). **Mais voir F-9 : la fonction est en erreur pour tout code valide.** | statique + PGlite |
| Référence non liée à la commande (verify) | Fermé : `checkGeniusPayTransaction` (référence stockée, `metadata.purchase_id` relu chez GeniusPay, devise, montant) ; garde 3 en base | gp.test 8/8, C4, C9 |
| `checkout_reserve_codes` exposé (codes en clair avant paiement) | Fermé côté droits (B1). La fonction renvoie toujours `reserved_codes` avec les codes : la route ne les renvoie pas, mais il faut les retirer (R-10). | B1 |
| Montant payé inférieur / devise | GeniusPay : XOF exigé si la devise est fournie, montant ≥ total arrondi. Stripe : montant ≥ total×100 ; **contrôle `currency === "eur"` ajouté** (`webhooks/stripe/route.ts:91`). Voir F-11 sur l'incohérence EUR/XOF. | gp.test |
| Rejeu d'une référence | Fermé : idempotence par delivery id, statut `paid` vérifié avant traitement, `purchase_not_pending` sous verrou, contrainte UNIQUE sur `geniuspay_reference` et `stripe_session_id` | C7, C9 |

### 2.3 Parcours légitime (analyse statique)
- **Invité** : création implicite du compte puis réservation et écritures via le client admin. **Connecté** : identifié par la session, écritures via le client admin. Aucun appel RPC sensible ne passe plus par le client de session (vérifié par grep de tous les `.rpc(`). Aucun composant `.tsx` n'importe `createAdminClient`.
- **GeniusPay** : checkout, puis redirection, puis `verify` et/ou webhook, puis `finalize_purchase(service_role, référence)`. La page de succès lit les codes via `/api/purchases/[id]` (inchangé), ce qui reste compatible.
- **Stripe** : la session est créée au prix serveur, puis le webhook vérifie `payment_status`, la session, la devise et le montant. L'option `card` n'est pas proposée par l'interface : le front envoie la valeur par défaut `geniuspay`.
- **Webhook et verify concurrents** : un seul `finalize_purchase` aboutit (FOR UPDATE, `status='pending'`). Le perdant reçoit `purchase_not_pending`, relit le statut `paid` et n'envoie pas d'email. **L'email n'est envoyé qu'une fois.** Réserve : dans `verify` (l. 130) et dans la finalisation admin, l'envoi n'est pas attendu (`fire-and-forget`) et peut être perdu sur une plateforme serverless (F-14).
- **Annulation** : `cancel_purchase` (service_role) ne touche que les commandes `pending`. Elle est appelée en cas d'échec GeniusPay, d'échec de paiement vérifié ou d'événement signé.
- Compilation : `tsc --noEmit` passe (code 0) et `eslint` passe sur les fichiers modifiés (code 0). `next build` n'a **pas** été lancé.

### 2.4 Webhooks
- GeniusPay : la signature HMAC-SHA256 est vérifiée **avant** tout parsing ou accès à la base (l. 58), avec une comparaison `timingSafeEqual` à temps constant (l. 25). Une différence de longueur lève une exception, interceptée, ce qui renvoie false. L'horodatage fait partie du message signé, avec une fenêtre de 24 h ; le rejeu est neutralisé par l'idempotence. Stripe : `constructEvent` (tolérance de 300 s) avant tout traitement.
- Réponses : aucun code ni jeton. Logs :
  - **corrigé** : `webhooks/geniuspay/route.ts:141` journalisait le **payload complet** (nom, téléphone et email du client). Seuls `event`, `deliveryId` et `reference` sont désormais journalisés.
  - **corrigé** : `checkout/route.ts:442` renvoyait `error.message` au client (fuite d'information interne).
- **Défaut corrigé (intégrité des commandes payées)** : l'événement était inscrit dans `webhook_events` **avant** son traitement. Une réponse 500 (« pour que Stripe ou GeniusPay réessaie ») était donc suivie d'une relance absorbée par la garde d'idempotence, et le client avait payé sans recevoir ses codes. L'événement est désormais supprimé avant de renvoyer 500 (`webhooks/geniuspay/route.ts:118-127, 185, 236` ; `webhooks/stripe/route.ts:112-120`).

## 3. Corrections appliquées pendant la revue

| Fichier | Modification |
|---|---|
| `supabase/migrations/20261030120000_lock_finalize_purchase.sql` l. 57-85 | Garde 1 durcie (GUC `role`, `session_user`, claims sans rôle). |
| idem, section 2b | **REVOKE ALL** sur `available_gift_codes` et les vues `vw_*` pour PUBLIC, anon et authenticated ; SELECT conservé pour service_role ; contrôle `has_table_privilege` qui annule la migration en cas d'échec ; vues absentes ignorées (`to_regclass`). Aucune de ces vues n'est lue par l'application. |
| `src/app/api/webhooks/geniuspay/route.ts` | Suppression de l'événement sur 500 (relance effective) ; log sans données personnelles. |
| `src/app/api/webhooks/stripe/route.ts` | Contrôle de la devise `eur` ; suppression de l'événement sur 500. |
| `src/app/api/checkout/route.ts` l. 442 | Plus de `error.message` dans la réponse. |

`src/app/api/purchases/[id]/route.ts` n'a **pas** été modifié (modifications non commitées du PO sur l'autre branche).

## 4. Résultats bruts des tests relancés (30/10/2026, Node v26.12.1)

`node run.mjs` (tests du dev, sur la migration **après** corrections de la revue) :
```
PASS | A0 chaîne des migrations antérieures rejouée
PASS | A1 (avant) authenticated appelle checkout_reserve_codes et reçoit le code en clair
PASS | A2 (avant) authenticated finalise sans paiement : codes renvoyés + paid (faille reproduite) | status=paid
PASS | A3 (avant) anon peut exécuter cancel_purchase (PUBLIC / default privileges)
PASS | A4 (avant) anon peut exécuter process_refund | refund_request_not_found_or_not_approved
PASS | B0 chaîne complète + 20261030120000 appliquée (auto-contrôle inclus)
PASS | B1..B4 anon et authenticated : checkout_reserve_codes / finalize_purchase / cancel_purchase / process_refund refusés (permission denied) [8 lignes]
PASS | B5 une seule surcharge de finalize_purchase
PASS | C1 service_role : checkout_reserve_codes OK
PASS | C2 garde interne : authenticated refusé même si le GRANT était rétabli | forbidden
PASS | C3 service_role sans référence de paiement : refusé | payment_reference_required
PASS | C4 service_role avec une autre référence : refusé | payment_reference_mismatch
PASS | C5 commande toujours pending après les refus | pending
PASS | C6 service_role finalise une commande légitime (paid, code sold, réservations supprimées)
PASS | C7 double finalisation (webhook + verify) : purchase_not_pending
PASS | C8 connexion directe postgres (sans JWT) avec session Stripe : OK
PASS | C9 référence déjà utilisée par une autre commande : refusée (UNIQUE), commande reste pending
PASS | C10 migration ré-appliquée sans erreur (idempotente)
RESULTAT : tous les tests passent   (25/25, code de sortie 0)
```
`node --test --experimental-strip-types gp.test.mts` : `tests 8 / pass 8 / fail 0`. `gp-copy.mts` est identique à `src/lib/payments/geniuspay.ts` (hors `import "server-only"`), vérifié par diff.

Ce que ces tests prouvent : les droits sur les quatre RPC, les gardes en base et la logique de rapprochement GeniusPay. Ce qu'ils ne prouvent **pas** : le comportement réel de PostgREST et de la passerelle Supabase (les claims sont simulés), les routes Next.js (aucun test d'intégration HTTP), les webhooks et la RLS des autres tables. Le test C2 réactive volontairement le GRANT pour éprouver la garde, ce qui est correct. Le cas des claims sans rôle n'était pas couvert, d'où R1/R2 ci-dessous.

Tests complémentaires de la revue (`secreview/review.mjs`, après corrections) :
```
PASS | R0 chaîne + migration appliquées
PASS | R1 garde : anon avec request.jwt.claims='{}' (sans role) doit être refusé | forbidden     (AVANT correction : AUTORISÉ, commande passée en paid)
PASS | R2 garde : anon SANS aucun claim doit être refusé | forbidden
PASS | R3 la commande est restée pending | pending
PASS | R4 anon ne doit PAS lire available_gift_codes.code | permission denied for view    (AVANT correction : "codes lus par anon : 2")
PASS | R5 anon ne doit PAS lire vw_top_customers (emails) | permission denied for view   (AVANT correction : "lignes : 1")
FAIL | R6 authenticated ne doit PAS insérer une purchase 'paid' | inséré                  -> F-4 (non corrigé)
FAIL | R7 authenticated ne doit PAS réserver un code à durée infinie | code passé en reserved, expires_at=infinity -> F-3 (non corrigé)
PASS | R8 ... et ne lit pas le code réservé | []
INFO | increment_discount_uses(uuid) | anon=true authenticated=true
INFO | fn_profitability_report(date,date) | anon=false authenticated=true
INFO | validate_discount_code(text,uuid,numeric,uuid,uuid) | anon=true authenticated=true
INFO | purge_expired_reservations() | anon=true authenticated=true
FAIL | R9 code promo restreint à un produit refusé quand p_product_id est NULL | column reference "discount_code_id" is ambiguous -> F-9
```

## 5. Constats par gravité

### Critique
- **F-1 [CONFIRMÉ en local, corrigé] Fuite de tous les codes cadeaux non vendus via la vue `available_gift_codes`** (`supabase/migrations/20260515200000_atomic_checkout.sql:110`). La vue (`SELECT gc.*`) s'exécute avec les droits de son propriétaire, donc sans RLS. Les default privileges Supabase l'ouvrent à anon : `GET /rest/v1/available_gift_codes?select=code` avec la clé publique suffit. L'impact est équivalent à la faille initiale (codes obtenus sans payer). CVSS 3.1 estimé : 9.1 (AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:N/A:H si les codes sont consommés). **À VÉRIFIER en production** : `select has_table_privilege('anon','public.available_gift_codes','select');` et les logs PostgREST/API d'accès à cette route. Si l'exposition est avérée, **tous les codes « available » doivent être considérés comme compromis** (décision PO : rotation ou invalidation auprès des fournisseurs).
- **F-2 [CONFIRMÉ, corrigé par le dev] Faille initiale `finalize_purchase`** : fermée.

### Élevée
- **F-3 [CONFIRMÉ en local] RLS `cart_reservations_owner` en `FOR ALL`** (`20260513130247_cart_audit_notifications.sql:265`). Un utilisateur authentifié (inscription libre) peut insérer des réservations sur n'importe quel code disponible avec `expires_at = 'infinity'`. La purge ne les supprime jamais, d'où un **blocage du stock** sans limite. Il peut aussi modifier `purchase_id` ou `expires_at` de ses lignes, et rattacher une réservation expirée à la commande d'un tiers (si l'id est connu) pour faire échouer sa finalisation après paiement. Correctif : ne laisser que `SELECT` à authenticated (les écritures passent par les RPC service_role).
  ```sql
  DROP POLICY IF EXISTS "cart_reservations_owner" ON public.cart_reservations;
  CREATE POLICY "cart_reservations_read_own" ON public.cart_reservations
    FOR SELECT TO authenticated USING (auth.uid() = user_id OR public.is_admin());
  REVOKE INSERT, UPDATE, DELETE ON public.cart_reservations FROM anon, authenticated;
  ```
- **F-4 [CONFIRMÉ en local] RLS `purchases_insert_own`** (`20260513125828_rls_1.sql:98`). N'importe quel utilisateur peut insérer une commande `paid` avec un montant et un `customer_email` arbitraires. Conséquences : faux chiffre d'affaires dans les KPI et l'admin. Combiné à `/api/purchases/[id]/resend-email`, cela permet aussi d'**envoyer un email « Confirmation de commande » depuis notre domaine vers une adresse arbitraire** (relais de spam ou de phishing, avec `customer_name` injecté en HTML). Aucun code n'est exposé (`purchase_items` est en insertion admin uniquement). Correctif : supprimer la policy (le checkout passe par la RPC) et `REVOKE INSERT ON public.purchases FROM anon, authenticated`.
- **F-5 [CONFIRMÉ par lecture] `/api/purchases/[id]`** (non modifié, modifications du PO en cours) :
  - l. 38 : `console.log("Purchase lookup:", { id, error, purchase })` écrit **les codes en clair dans les logs** (y compris pour les commandes `pending`) ainsi que les emails clients ;
  - la route renvoie les codes, l'email et le nom à **quiconque connaît l'UUID**. Celui-ci circule dans l'URL de succès (historique, prestataire de paiement, outils d'analytics, Referer) : c'est un secret porteur.
  - Recommandation : supprimer le log ; lier la lecture à la session (utilisateur connecté propriétaire) ou à un jeton invité aléatoire (cookie httpOnly posé au checkout, comparé à un hash stocké) ; ne renvoyer les codes qu'une fois, ou les masquer partiellement après la première lecture. **Recommandation seulement, à intégrer par le PO ou le dev sur la branche concernée.**
- **F-6 [CONFIRMÉ, données personnelles, corrigé] Vues KPI `vw_*` lisibles par anon** (`20260513130534_kpi_views.sql:97` `vw_top_customers` : emails, LTV, statut bloqué ; `vw_recent_activity`, CA, marges). Corrigé dans la migration (section 2b). **À VÉRIFIER** : accès effectifs dans les logs, puis qualification en violation de données (section 6).

### Moyenne
- **F-7 `fn_profitability_report` exécutable par tout utilisateur authentifié** (`kpi_views.sql:300`) sans `is_admin()`, ce qui expose le rapport financier (CA, marges, remises). Correctif : ajouter `WHERE public.is_admin()` dans la fonction ou `REVOKE ... FROM authenticated`.
- **F-8 `increment_discount_uses` exécutable par anon et authenticated** (`20260515100000_add_discount_functions.sql:21` + PUBLIC) : n'importe qui peut épuiser le quota global d'un code promo. Correctif : `REVOKE ... FROM PUBLIC, anon, authenticated` et incrémenter côté serveur à la finalisation. La route `/api/discounts/use` qui l'appelle avec le client de session doit être retirée ou réécrite.
- **F-9 [CONFIRMÉ en local] `validate_discount_code` est cassée et la restriction produit est contournable** (`20260513130339_refunds_discounts_product_meta.sql:263-265`) : `where discount_code_id = v_dc.id` est ambigu avec la colonne OUT du même nom. **Tout code valide lève une erreur** : avec le correctif, le checkout répond « Code promo invalide » (fail-closed, sans risque sécurité ; c'était déjà cassé côté `/api/discounts/validate`). Une fois corrigée, l'appel du checkout avec `p_product_id = NULL` contournera les codes restreints à un produit ou une catégorie (`v_dc.product_id <> NULL` vaut NULL, donc le test ne rejette jamais). À corriger ensemble : qualifier `discount_code_uses.discount_code_id` et rejeter un code restreint quand le produit ou la catégorie n'est pas fourni (ou calculer la remise par ligne). **[À VÉRIFIER]** : la fonction en production est peut-être différente du dépôt.
- **F-10 Quota promo par utilisateur jamais consommé** : aucune écriture dans `discount_code_uses` ni incrément à la finalisation. Le même code est donc réutilisable sans limite par le même compte (et par une infinité de comptes invités). Correctif : insérer l'usage et incrémenter le compteur dans `finalize_purchase` à partir de `purchases.discount_code_id`, avec un verrou sur `discount_codes`.
- **F-11 Promo absente de Stripe et devise** : les `line_items` Stripe sont au prix plein (pas de remise) et en `eur` alors que les produits sont en XOF (`products.currency_code` par défaut 'XOF', minimum « 200 FCFA »). Le client paierait N EUR pour N FCFA, et la remise n'est pas appliquée. Pas de contournement de paiement (le contrôle `montant ≥ total` est en faveur du marchand), mais c'est un risque élevé de **surfacturation**. Recommandation : désactiver `card` (ne pas définir `STRIPE_SECRET_KEY`) tant que la conversion et la remise ne sont pas implémentées.
- **F-12 Création de comptes et réservations en masse en invité** : `/api/checkout` crée un compte (avec `email_confirm: true`) pour toute adresse et réserve du stock pendant 10 à 120 min, sans limitation de débit ni captcha. Un attaquant peut donc vider le stock disponible (3 sessions par compte, comptes illimités) et bloquer un client précis (`too_many_reservations` sur son compte via son email). Recommandation : limitation de débit par IP et par email, captcha (Turnstile), plafond global de réservations en attente.

### Faible / information
- **F-13** Contenu non échappé dans les emails HTML (`checkout/route.ts:467, 493, 497` : `customerName`, nom produit) : injection HTML dans des emails envoyés depuis notre domaine. Échapper les valeurs.
- **F-14** Emails `fire-and-forget` (`payment/verify/route.ts:130`, finalisation admin) : perte possible sur serverless. Les attendre (`await`) comme dans les webhooks.
- **F-15** `checkout_reserve_codes` renvoie encore les codes en clair (`20260525000002_dynamic_reservation_duration.sql:203-205`) : les retirer du `jsonb_build_object` (moindre exposition si un GRANT revient).
- **F-16** `purge_expired_reservations` et `validate_discount_code` exécutables par anon : sans impact direct (la seconde permet d'énumérer les codes promo et de tester l'usage d'un code par un `p_user_id` arbitraire). À réserver au service_role.
- **F-17** `import "server-only"` : le paquet n'est pas dans `package.json`. Next 16 l'aliase en interne (`webpack-config.js` / `create-compiler-aliases.js`), donc le build fonctionne, mais un outil hors Next (tests, scripts) échouera. Ajouter `server-only` aux dépendances.
- **F-18** Paiement confirmé après expiration de la réservation : `finalize_purchase` passe la commande en `failed`. Le client a payé sans recevoir de codes, et le webhook renvoie désormais 500 (relances) jusqu'à abandon. Prévoir une alerte et une procédure de remboursement ou de livraison manuelle.
- **F-19** Point à vérifier côté GeniusPay : le payload du webhook `payment.success` contient-il `amount` (et `currency`) ? Si `amount` est absent, `checkGeniusPayTransaction` refuse (fail-closed) et seule la route `verify` finalisera. **[À VÉRIFIER]** avec la documentation ou un événement de test.
- **F-20 [CONFIRMÉ] Jeton GitHub en clair dans l'URL du remote `origin`** (`.git/config` du dépôt, partagé par le worktree). Il n'est pas recopié ici. **Révoquer immédiatement le jeton** sur GitHub, puis remplacer l'URL par une URL sans identifiant (`git remote set-url origin https://github.com/<owner>/adex-card.git`) et utiliser Git Credential Manager ou SSH. Vérifier le journal de sécurité GitHub pour d'éventuels usages du jeton.

## 6. Points RGPD
- La faille initiale, F-1, F-5 et F-6 constituent des violations potentielles de données (codes cadeaux = valeur financière ; emails, noms, téléphones et historique d'achat des clients). Si les journaux montrent un accès par un tiers : documenter l'incident dans le registre des violations (art. 33.5), notifier l'autorité sous 72 h si le risque est avéré (CNIL si l'offre cible des résidents de l'UE, ce que suggèrent la tarification EUR et Stripe ; ARTCI pour la Côte d'Ivoire, loi 2013-450), et informer les personnes en cas de risque élevé (art. 34). La décision revient au PO, avec l'avis du DPO.
- Minimisation des logs : supprimer les données personnelles et les codes des logs (F-5 l. 38 ; le log du webhook a été corrigé) et fixer une durée de conservation des logs de la plateforme.
- `activation_link` (lien de récupération de mot de passe) est stocké en clair dans `purchases` : recommander une purge après envoi.

## 7. Ordre de déploiement recommandé
1. **Immédiat, indépendant** : révoquer le jeton GitHub (F-20).
2. **Avant toute modification** : sauvegarde ou point PITR ; sur la production, en lecture seule, lister les surcharges, l'existence des vues et les droits :
   ```sql
   select p.oid::regprocedure, has_function_privilege('anon',p.oid,'EXECUTE') anon, has_function_privilege('authenticated',p.oid,'EXECUTE') auth
   from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname in ('finalize_purchase','checkout_reserve_codes','cancel_purchase','process_refund');
   select c.relname, has_table_privilege('anon',c.oid,'SELECT') from pg_class c join pg_namespace n on n.oid=c.relnamespace
   where n.nspname='public' and c.relkind='v';
   ```
3. **Déployer le code applicatif** (routes avec client admin). Il fonctionne avec l'ancienne base, car service_role a déjà EXECUTE sur les quatre fonctions.
4. **Appliquer la migration aussitôt après** (`supabase db push`, après confirmation du PO). L'appliquer avant le code casserait le checkout des utilisateurs connectés de l'ancienne version, qui utilise le client de session.
5. **Contrôles après déploiement** avec la clé anon :
   - `POST /rest/v1/rpc/finalize_purchase` doit répondre 401/403 (42501) ;
   - `GET /rest/v1/available_gift_codes` doit renvoyer une erreur de permission ;
   - puis un achat GeniusPay réel de faible montant (≥ 200 FCFA) pour valider le parcours de bout en bout et l'unicité de l'email.
6. **Investigation rétroactive** :
   - commandes `paid` sans `geniuspay_reference` ni `stripe_session_id`, ou dont la référence est inconnue chez GeniusPay ;
   - commandes `paid` avec un `payment_method` hors liste ;
   - logs API Supabase des appels `rpc/finalize_purchase`, `rpc/checkout_reserve_codes` et `available_gift_codes` par anon ou authenticated.
   Selon le résultat : décision sur les codes compromis et procédure RGPD (section 6).
7. **Lot suivant (sous 1 à 2 sprints)** : F-3, F-4, F-5, F-7 à F-10, F-12, puis F-11 avant toute activation de Stripe ; ALTER DEFAULT PRIVILEGES (R-8 ci-dessous).

**R-8 Default privileges.** Supabase accorde par défaut EXECUTE et ALL aux rôles anon et authenticated sur tout nouvel objet de `public`. Deux options :
- Recommandé à terme : `ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;`, puis un GRANT explicite par RPC réellement destinée aux clients. Cela peut casser des RPC appelées côté navigateur : à faire après inventaire.
- À défaut : règle de revue obligatoire. Toute nouvelle fonction ou vue est accompagnée de son REVOKE/GRANT et d'un test de privilèges en CI (réutiliser `run.mjs`).

**R-10** : retirer les codes du retour de `checkout_reserve_codes` (F-15).

## 8. Bloquants pour la mise en production
- **Pour le hotfix** : aucun bloquant. Il doit au contraire partir au plus vite, car la production est exposée tant qu'il n'est pas appliqué. Conditions : déploiement code puis migration (ordre de la section 7), contrôles anon après déploiement, révocation du jeton GitHub.
- **Pour les prochaines mises en production fonctionnelles** (droit de veto sécurité) : F-3 (blocage de stock), F-4 (commandes fictives et relais d'email), F-5 (codes dans les logs et secret porteur) et l'investigation rétroactive sur F-1 et F-2 doivent être traités ou planifiés avec une date. F-11 bloque toute activation du paiement par carte.

## 9. Prochaines étapes / agent suivant
- **PO** : révoquer le jeton GitHub ; valider le déploiement (code puis migration) ; décider du sort des codes potentiellement exposés.
- **devops-sre** : sauvegarde, déploiement dans l'ordre, contrôles anon, extraction des logs API Supabase.
- **dev-backend-data** : F-3, F-4, F-7 à F-10, F-12, F-15 ; F-5 en coordination avec le PO (fichier modifié sur l'autre branche) ; tests d'intégration HTTP des routes de paiement.
- **qa-engineer** : recette du parcours invité et connecté GeniusPay, concurrence webhook/verify, annulation, email unique.
- **chef-de-projet-agile** : inscrire les constats Élevée au backlog avec échéance ; tenir le comité go/no-go.
- **securite-conformite** : revue de la migration du lot suivant et qualification RGPD après l'investigation des logs.
