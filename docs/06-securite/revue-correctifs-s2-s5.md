# Revue sécurité des correctifs S2 à S5

- Date : 03/12/2026
- Auteur : securite-conformite
- Périmètre : worktree `adex-card-security-fix`, branche `fix/finalize-purchase-auth`, modifications **non commitées** décrites dans `docs/06-securite/correctifs-s2-s5.md`. Aucun commit, aucun push, **aucune migration appliquée** sur Supabase.
- Méthode : lecture du diff et des fichiers non suivis ; lecture des migrations antérieures (RLS, fonctions SECURITY DEFINER, droits) ; tests PGlite complémentaires (harnais du dev, rôles et default privileges façon Supabase) ; `tsc --noEmit`.
- Légende : **[CONFIRMÉ]** = reproduit en local ou certain à la lecture du code ; **[À VÉRIFIER]** = hypothèse à confirmer sur l'environnement réel.

## 1. Verdict

| Question | Réponse |
|---|---|
| S3 (lecture des codes par l'UUID) fermé ? | **Oui.** Preuve d'accès correcte, comparaison à temps constant, plus de codes dans les logs. Un oracle temporel mineur a été corrigé pendant la revue. |
| S4 (commandes fictives, relais d'email) fermé ? | **Oui** pour `purchases`, `cart_reservations`, `refund_requests` et `/api/mail/send`. Aucune RPC SECURITY DEFINER appelable par un client n'écrit dans `purchases`. |
| S5 (réservation abusive) fermé ? | **Oui** pour la durée et les quantités. Le plafond par compte reste contournable par la création de comptes invités (F-12, connu). |
| S2 (investigation) | Script en lecture seule, jamais de code complet. Une requête manquante a été ajoutée (13b). **L'investigation reste à mener.** |
| O-1 (`is_admin()` et RLS de `users`) | Risque de **disponibilité** réel mais dépendant du plan d'exécution, sans fuite (échec fermé). Correctif proposé en migration séparée, non appliquée. |
| Nouveau constat | **R-01 (élevée) : un client peut modifier `public.users.email` et détourner les commandes invitées d'une autre personne.** Il existait déjà avant la branche, qui ne l'aggrave pas. Correctif proposé en migration séparée, non appliquée. |
| **Avis global** | **GO sécurité pour cette branche**, sous les conditions de la section 7. La branche ferme S3, S4 et S5 sans régression de sécurité constatée. R-01 et O-1 doivent suivre rapidement, de préférence dans le même lot de déploiement après validation du PO. |

## 2. S3 : jeton d'accès invité

Fichiers : `src/lib/purchase-access.ts`, `src/app/api/purchases/[id]/route.ts`, `src/app/api/purchases/[id]/resend-email/route.ts`, `src/app/api/checkout/route.ts`, `supabase/migrations/20261203100000_purchase_access_token.sql`.

| Point | Constat | Statut |
|---|---|---|
| Génération | `crypto.randomBytes(32)` en base64url (256 bits) ; seul le SHA-256 hex est stocké (`purchase-access.ts:28-31`), avec une contrainte de format `^[0-9a-f]{64}$` en base (migration l. 28-38). Un hash simple sans sel suffit pour un secret aléatoire de 256 bits. | Conforme [CONFIRMÉ] |
| Comparaison en temps constant | `timingSafeEqual` sur deux condensés de 32 octets, avec un contrôle de longueur préalable (`purchase-access.ts:79-81`). Comparer des hash rend d'ailleurs l'attaque temporelle sans objet. | Conforme [CONFIRMÉ] |
| Cookie | `httpOnly`, `SameSite=Lax`, `Secure` si `NODE_ENV=production`, `Path=/api/purchases/<id>`, `maxAge` 24 h (`purchase-access.ts:38-45`). Le chemin limite l'envoi aux deux routes de la commande. `Lax` empêche l'envoi sur un POST intersite (`resend-email`). | Conforme. Améliorations faibles : voir S3-03. |
| Durée de 24 h | Contrôlée côté serveur à partir de `purchases.created_at` (l. 74-77), pas seulement par le `maxAge` du cookie. Les codes sont aussi envoyés par email, et le propriétaire connecté n'a pas de limite. **Avis : 24 h est acceptable.** On pourra la réduire (par exemple 2 à 6 h) si la recette montre que le retour de paiement se fait en quelques minutes. | Conforme |
| Énumération (404) | Même 404 pour « inexistant » et « non autorisé ». Les UUID v4 (`gen_random_uuid`) ne sont pas énumérables. | Conforme. Voir S3-01 (corrigé). |
| Fuite de codes | Le `console.log("Purchase lookup:", …)` est supprimé. Les logs ne contiennent plus que `error.code`. La réponse n'inclut plus l'email ni le nom, les codes ne sont renvoyés que pour `paid`, avec `Cache-Control: no-store, private`. `checkout_reserve_codes` ne renvoie plus les codes (F-15). | Conforme [CONFIRMÉ par lecture] |
| Renvoi d'email | Même preuve d'accès, commande `paid` uniquement, adresse enregistrée uniquement, une fois toutes les 5 min par une mise à jour atomique (`resend-email/route.ts:94-114`). Le filtre `.or()` n'interpole qu'une date générée par le serveur, sans injection possible. Le HTML est échappé. | Conforme |

### S3-01 — Oracle temporel sur l'existence d'une commande (Faible, corrigé)
- Preuve : dans `src/app/api/purchases/[id]/route.ts`, l'ancienne version renvoyait 404 **avant** l'appel `auth.getUser()` (aller-retour réseau vers Supabase Auth) quand l'UUID n'existait pas. Une commande existante répondait donc plus lentement qu'une commande inexistante. L'impact est faible, puisque les UUID ne sont pas devinables : l'oracle ne fait que confirmer un UUID déjà fuité.
- **Correctif appliqué** : la session est résolue dans tous les cas, puis un seul test `!purchase || !canAccessPurchase(...)` renvoie 404 (l. 58-66). `tsc --noEmit` : code 0.

### S3-02 — Statut de commande lisible via `/api/payment/verify` (Faible, recommandé)
- Preuve : `src/app/api/payment/verify/route.ts:65-69` répond « Purchase not found » (404) ou `{status:"paid"}` à quiconque connaît `pid` (et la référence GeniusPay). Aucun code n'est exposé. Cela donne un oracle d'existence et de statut pour un UUID fuité.
- Recommandation : exiger la même preuve d'accès (`canAccessPurchase`), ou ne renvoyer que `pending` quand la preuve manque. Cela demande de vérifier le parcours de la page de succès (le cookie est limité à `/api/purchases/<id>` et ne serait pas envoyé à `/api/payment/verify` : il faudrait élargir son `Path` ou déplacer la route). Non appliqué, car le parcours de paiement serait touché.

### S3-03 — Durcissements faibles du cookie (Faible, recommandé)
- `SameSite=Strict` fonctionnerait : les `fetch` de `/success` sont des requêtes de même site, même après une navigation depuis GeniusPay. Ce n'est pas indispensable, car `Lax` suffit contre le CSRF sur le POST. À tester dans les navigateurs intégrés de Wave et du mobile money avant de changer.
- `secure: true` en dur, plutôt que la dépendance à `NODE_ENV`, sauf en développement local HTTP.

## 3. S4 : écritures client et relais d'email

Fichier principal : `supabase/migrations/20261203100100_restrict_client_writes_purchases.sql`.

| Vérification | Résultat |
|---|---|
| Policies `purchases` | `purchases_insert_own` supprimée (l. 32) ; `REVOKE INSERT, DELETE…` pour PUBLIC, anon et authenticated (l. 34-37) ; seule `purchases_update_admin` reste pour UPDATE (admin). Un auto-contrôle refuse toute policy INSERT ou ALL résiduelle (l. 190-199). [CONFIRMÉ par lecture et par les tests du dev] |
| Trigger de garde | `fn_guard_purchases_client_writes` est en SECURITY INVOKER, donc `current_user` est le rôle réel (`anon` ou `authenticated` via PostgREST, `service_role` côté serveur, `postgres` dans les fonctions DEFINER). Il refuse INSERT et DELETE, les passages en `paid` ou `pending`, et toute colonne autre que `status` et `updated_at` (comparaison `to_jsonb(NEW) - cols`). `search_path` est fixé. Comme la fonction est un trigger, elle n'est pas appelable en RPC. Ordre des triggers BEFORE : `trg_guard_…` passe avant `trg_purchases_updated_at`, qui ne touche que `updated_at`, une colonne autorisée. [CONFIRMÉ] |
| Mise à jour d'autres colonnes | Bloquée pour authenticated, même admin (tests S4-6, S4-7, S4-7b du dev ; rejoué par la revue avec le **vrai** `is_admin()` corrigé : `pending → paid` refusé, `pending → failed` accepté). |
| Tables liées | `cart_reservations` : lecture seule (policy SELECT, REVOKE des écritures). `purchase_items` : écriture admin uniquement (RLS existante), plus rien pour anon. `gift_codes` : écriture admin uniquement (policy existante), lecture limitée aux codes de commandes `paid` du demandeur. `refund_requests` : insertion limitée à une commande `paid` du demandeur, champs d'administration vides. [CONFIRMÉ par lecture] |
| RPC SECURITY DEFINER appelables par `anon` ou `authenticated` | Inventaire des fonctions DEFINER du dépôt : `finalize_purchase`, `checkout_reserve_codes`, `cancel_purchase`, `process_refund`, `purge_expired_reservations` et `app_setting_int` sont réservées au `service_role`. Les fonctions `handle_*`, `fn_audit_log` et `fn_notify_low_stock` sont des triggers. Restent appelables : `increment_discount_uses` (écrit dans `discount_codes`, F-8), `validate_discount_code` (lecture), `fn_profitability_report` (F-7), et `fn_kpi_snapshot` / `fn_stock_status` (filtrées par `is_admin()`). **Aucune n'écrit dans `purchases`.** Toutes ont un `search_path` fixé. [CONFIRMÉ par lecture ; à recouper en production avec la requête 0 du script S2] |
| `/api/mail/send` | Réservée aux admins actifs (`role = admin` et `is_blocked = false`). Schéma `strict` : un destinataire, sujet et corps bornés, **pièces jointes refusées**, erreur non renvoyée au client. Le relais ouvert est fermé. [CONFIRMÉ par lecture] |
| Admin « Marquer payé » | Refusé en 409 côté route et en base. Le message d'erreur Postgres n'est plus renvoyé au client. |

### S4-01 — `/api/mail/send` reste un émetteur libre pour un admin (Faible, recommandé)
- Preuve : `src/app/api/mail/send/route.ts:31-38`. Un compte admin compromis peut envoyer un hameçonnage depuis le domaine de la boutique, avec du HTML libre. Aucune page ne l'appelle.
- Recommandation : **supprimer la route** (décision PO). À défaut, journaliser chaque envoi (auteur et destinataire, dans `audit_logs`) et limiter le débit.

### S4-02 — Audit : `activation_link` copié dans `audit_logs` (Faible, préexistant)
- `fn_audit_log` enregistre `to_jsonb(new)` de `purchases`, donc `activation_link` (lien de récupération de mot de passe) et `access_token_hash`. Le hash n'a pas d'impact. Le lien d'activation, en revanche, est un secret lisible par les admins dans le journal d'audit. Recommandation : exclure ces colonnes dans `fn_audit_log` pour `purchases`, et purger `activation_link` après envoi (recommandation déjà faite le 30/10).

## 4. S5 : limites, verrou, purge, quarantaine, pg_cron

Fichier : `supabase/migrations/20261203100200_reservation_limits_and_expiry.sql`.

| Vérification | Résultat |
|---|---|
| Limites | Validées **avant** toute écriture : tableau non vide, au plus `max_items_per_order` lignes, quantité entière de 1 à 9999 par expression régulière, puis bornée par `max_quantity_per_item` ; total par commande ; nombre de commandes actives et nombre de codes réservés par compte (l. 201-251). Paramètres lus par `app_setting_int`, bornés en base, avec valeur par défaut si la valeur stockée est invalide. `app_settings` est fermée aux clients (policy `app_settings_no_client_access`). [CONFIRMÉ] |
| Verrou | `pg_advisory_xact_lock(hashtextextended('checkout_reserve_codes:'||user_id))` sérialise les checkouts d'un même compte jusqu'à la fin de la transaction RPC. Une collision de hash entre deux comptes ne fait que sérialiser davantage, sans risque. [CONFIRMÉ] |
| Purge | `purge_expired_reservations` : `REVOKE` pour PUBLIC, anon et authenticated, `GRANT` au seul service_role (l. 148-149), avec auto-contrôle (l. 477-492). **Elle n'est pas exécutable par les clients.** Elle passe en `failed` les seules commandes `pending` sans réservation active. Les commandes `paid` ne sont pas touchées. [CONFIRMÉ] |
| Réattribution de codes | Un code `reserved` n'est réattribué que si sa réservation est expirée **et** s'il n'est rattaché à aucune commande `paid` (l. 289-305). Les codes `sold` ne sont jamais sélectionnés. [CONFIRMÉ] |
| Quarantaine | Copie des réservations à plus de 120 min dans `security_quarantine_cart_reservations` (RLS activée, `REVOKE ALL` aux clients, `SELECT` au seul service_role, policy admin sans GRANT donc inactive), puis expiration et purge. L'auto-contrôle refuse une réservation de plus de 120 min encore présente. [CONFIRMÉ par lecture] |
| pg_cron | `cron.schedule('purge-expired-reservations', '*/5 * * * *', …)` seulement si l'extension est présente. Le nom de tâche rend l'appel idempotent (pg_cron 1.3 et plus). La tâche s'exécute avec le rôle qui a appliqué la migration (`postgres`). **[À VÉRIFIER]** : version de pg_cron et présence de la tâche après application (`select * from cron.job`). Le harnais n'a testé que la branche « pg_cron absent ». |

### S5-01 — Paiement confirmé après expiration : commande `failed` sans alerte (Moyenne, connu F-18)
- La purge passe désormais **activement** en `failed` une commande abandonnée après 30 min. Si GeniusPay confirme le paiement après ce délai, `finalize_purchase` échoue (`purchase_not_pending`). Le webhook renvoie alors 500 jusqu'à l'abandon des relances (`webhooks/geniuspay/route.ts:184-185`), et `verify` renvoie `pending` : le client a payé sans recevoir ses codes, sans alerte. Ce n'est pas une régression (le comportement existait avec `reservation_expired`), mais le cas devient visible plus tôt.
- Recommandation : en cas d'échec de finalisation avec un paiement vérifié, enregistrer l'incident (table ou `audit_logs`) et notifier les admins, avec une procédure de livraison manuelle ou de remboursement.

### S5-02 — Plafond par compte contournable et blocage ciblé (Moyenne, connu F-12)
- Le checkout invité crée un compte pour toute adresse email : les plafonds par compte ne limitent pas un attaquant qui change d'adresse. Le blocage ciblé d'un client (épuiser son quota avec son email) dure au plus 30 min. Recommandation : limitation de débit par IP et par email, Turnstile, plafond global de codes réservés.

### S5-03 — `sold_to_user_id` conservé après libération d'un code (Info, préexistant)
- `handle_cart_reservation_delete` remet le code en `available` sans effacer `sold_to_user_id` (posé à la réservation). Il n'y a pas d'exposition, car `gift_codes_read_own` passe par une commande `paid`. Seule l'analyse (requêtes 9 et 10 du script S2) est faussée. À nettoyer dans le trigger.

## 5. S2 : script d'investigation

Fichier : `supabase/sql/investigation_s2_exposition_codes.sql`.

- **Lecture seule** : uniquement des `SELECT` dans `BEGIN TRANSACTION READ ONLY … ROLLBACK` ; aucune instruction d'écriture, de DDL ni de droits. [CONFIRMÉ par lecture complète] Attention : exécuté bloc par bloc dans le SQL Editor (comme le recommande l'en-tête), un `SELECT` isolé n'est plus dans la transaction READ ONLY. Cela reste sans risque, puisque toutes les requêtes sont des `SELECT`.
- **Jamais de code complet** : seulement `right(gc.code, 4)` (requêtes 7, 8, 9 et 10). `gc.code` n'apparaît en entier que dans un `GROUP BY` (requête 8), sans être affiché. [CONFIRMÉ] Pour des codes courts (8 caractères ou moins), 4 caractères en révèlent la moitié : réduire à 3 si les codes sont courts.
- Données personnelles : les emails apparaissent dans les requêtes 4, 6, 9, 11 et 14. L'en-tête le signale. Conserver les exports uniquement dans le dossier d'incident.
- **S2-01 — Périmètre d'exposition incomplet (Moyenne, corrigé)** : la requête 13 ne comptait que les codes encore `available` ou `reserved`. Or un code exposé via `available_gift_codes` avant le hotfix, puis **vendu après**, a pu être remis à un client légitime alors qu'il avait déjà été utilisé par un tiers. **Requête 13b ajoutée** (codes `sold` créés avant le hotfix et vendus après), en lecture seule. À croiser avec les réclamations « code déjà utilisé ».
- Remarque : la requête 4 annonce aussi « créées par un compte client identifié », mais elle ne filtre que sur le statut. C'est voulu : avant le hotfix, le checkout connecté renseignait aussi `actor_id`, donc ce critère ne distingue pas un client légitime d'un attaquant.

## 6. O-1 et nouveau constat R-01

### O-1 — Récursion RLS `users` ↔ `is_admin()` (Moyenne, disponibilité, correctif proposé)
- Preuve : `20260513125828_rls_1.sql:10-22` (`is_admin()` en SQL **SECURITY INVOKER**, qui lit `public.users`) et `:73-79` (`users_admin_all` sur `users` appelle `is_admin()`).
- Analyse : sous l'identité de l'appelant, `is_admin()` relit `users` en appliquant la RLS. Pour chaque ligne de `users` autre que celle de l'appelant, `auth.uid() = id` est faux et `is_admin()` est réévaluée. Avec un parcours d'index sur `id = auth.uid()`, seule la ligne de l'appelant est lue et la récursion s'arrête. Avec un parcours séquentiel (petite table, statistiques absentes), elle devient infinie : « stack depth limit exceeded ». **Le comportement dépend donc du plan d'exécution.** Il touche toutes les policies qui appellent `is_admin()` sous le rôle authenticated (`purchases`, `gift_codes`, `purchase_items`, `cart_reservations`, `users`…) et les routes admin qui utilisent le client de session (vérification `checkAdmin`, PATCH de commande). L'échec est **fermé** : erreur 500, aucun accès accordé. C'est donc un risque de disponibilité et de performance (une évaluation par ligne), pas de confidentialité.
- Tests de la revue (PGlite 0.3.14) : sur le schéma d'origine, un admin qui lit `users` **plante** (`unrecognized joinlist node type`, un plantage interne de PGlite et non l'erreur propre de Postgres). Cela confirme une anomalie, sans établir le comportement exact d'un vrai Postgres. **[À VÉRIFIER en production]** : `select prosecdef, proconfig from pg_proc where proname = 'is_admin';`. Si `prosecdef = true`, la production diffère déjà du dépôt.
- **Correctif proposé (non appliqué)** : `supabase/migrations/20261203100300_is_admin_security_definer.sql`. `is_admin()` passe en `SECURITY DEFINER SET search_path = ''`, avec des noms qualifiés, l'ACL conservée et un auto-contrôle. La fonction ne prend aucun paramètre et ne dépend que de `auth.uid()`, ce qui exclut toute élévation par RPC. Sur PGlite, avec cette migration et **sans** l'override du harnais : l'admin lit les 7 profils, le client n'en lit qu'un, `is_admin()` vaut vrai ou faux selon le cas, et le PATCH admin `pending → failed` fonctionne alors que `pending → paid` est refusé.

### R-01 — Détournement des commandes invitées par changement d'email du profil (Élevée, préexistant, correctif proposé)
- Preuve :
  - `20260513130120_rls_2_hardening.sql:8-17` : `users_update_self_safe` fige `role` et `is_blocked`, **mais pas `email`**. Les default privileges de Supabase donnent UPDATE à authenticated.
  - `src/app/api/checkout/route.ts:119-135` : le checkout invité rattache la commande au profil dont `public.users.email` est égal à l'email saisi (`checkoutUserId = existingProfile.id`).
  - Reproduit sur PGlite **[CONFIRMÉ en local]** : un client authentifié exécute `update public.users set email='victime@…' where id = <soi>`, et la requête réussit (1 ligne).
- Scénario : l'attaquant crée un compte, puis remplace l'email de son profil par celui d'une future cliente qui n'a pas encore de compte (la contrainte UNIQUE l'empêche seulement si l'adresse est déjà prise). La cliente achète en invité. La commande est attribuée à l'attaquant (`purchases.user_id`). Une fois la commande payée, l'attaquant lit les codes via la RLS `gift_codes_read_own` ou `/api/purchases/[id]` (chemin « propriétaire » de S3). La cliente les reçoit aussi par email, mais l'attaquant peut les utiliser le premier. Effet secondaire : blocage ciblé des quotas S5.
- CVSS 3.1 estimé : 6.8 (AV:N/AC:H/PR:L/UI:R/S:U/C:H/I:H/A:N). La gravité est classée élevée parce qu'il s'agit d'un vol de valeur financière.
- **Correctif proposé (non appliqué)** : `supabase/migrations/20261203100400_users_email_client_guard.sql`. Un trigger SECURITY INVOKER refuse aux rôles `anon` et `authenticated` toute modification de `id` et `email`. Les insertions et suppressions client sur `users` sont retirées. Aucune route de l'application ne modifie `users.email` (profil : nom et prénoms ; admin : nom, prénoms, téléphone et `is_blocked`). La synchronisation depuis `auth.users` passe par une fonction DEFINER et n'est donc pas concernée. Tests PGlite : changement d'email refusé, changement de nom accepté, changement de rôle refusé, blocage par un admin accepté, synchronisation `auth.users → users.email` intacte.
- Recommandation complémentaire (code, non appliquée) : dans le checkout invité, retrouver le compte par `auth.users` (API admin) et non par `public.users`, et normaliser l'email en minuscules. Aujourd'hui, « Client@x » ne retrouve pas « client@x » et `createUser` échoue en 500.
- **[À VÉRIFIER en production]** : `select count(*) from public.users pu join auth.users au on au.id = pu.id where pu.email is distinct from au.email;`. Toute ligne trouvée signale un profil dont l'email a été modifié, donc une exploitation possible. À ajouter au dossier S2.

### Autre constat hors périmètre (signalé, non traité)
- **R-02 — Bucket `images` : envoi et suppression ouverts à `anon` (Élevée, préexistant)** : `20260515000001_create_storage_bucket.sql:13-19` (`auth.role() in ('authenticated','anon')` pour INSERT et DELETE sur `storage.objects`). N'importe qui, avec la clé publique, peut supprimer les images produits (défiguration de la boutique) ou héberger des images dans le bucket public. Correctif : limiter INSERT et DELETE à `public.is_admin()` (après O-1), ou passer par une route serveur. **[À VÉRIFIER]** : les policies réellement en place dans Supabase Storage.

## 7. Conditions du GO et ordre de déploiement

Le GO vaut pour le code et les migrations S3, S4 et S5 de cette branche, dans l'ordre de la section 4 de `correctifs-s2-s5.md`, avec les conditions suivantes :
1. Point de sauvegarde (PITR) et **export des logs Supabase et Netlify avant tout déploiement** (S2 : preuves).
2. Exécution du script S2 (requêtes 0 à 13b) **avant** les migrations, puis de la requête 14 après.
3. Avant d'appliquer `20261203100300` : vérifier `is_admin` en production (O-1). L'appliquer **avant** ou avec les migrations S4 et S5, car elles ajoutent des policies qui appellent `is_admin()`.
4. `20261203100400` (R-01) : à valider par le PO et à appliquer dans le même lot. À défaut, dans la semaine.
5. Recette de la section 6 de `correctifs-s2-s5.md` (QA), en particulier le parcours invité dans le navigateur intégré de Wave et du mobile money, et un vrai paiement GeniusPay.

Aucune vulnérabilité **critique** n'est ouverte sur le périmètre de la branche. **Aucun veto de mise en production.** S1 (jeton GitHub) reste critique tant que le jeton n'est pas révoqué, mais il ne dépend pas de cette branche.

## 8. Ce qui a été vérifié, et ce qui ne l'a pas été

| Vérifié | Comment |
|---|---|
| Diff des 12 fichiers modifiés (lecture ciblée de checkout, purchases, resend-email, mail/send, admin purchases, success, admin.ts) et des fichiers non suivis S2 à S5 | Lecture |
| RLS, droits et fonctions DEFINER de toutes les migrations du dépôt | Lecture et grep |
| Typage et lint après correction | `npx tsc --noEmit` : code 0 ; `eslint src/app/api/purchases/[id]/route.ts` : code 0, sans avertissement |
| O-1 et R-01, avec et sans les migrations proposées ; admin sur `purchases` avec le vrai `is_admin()` corrigé | PGlite : `secrev.mjs` (11 PASS, 1 FAIL : le cas « avant » de R-01 plante PGlite à cause de la récursion O-1, puis il est rejoué avec succès dans `secrev2.mjs`) |

| Non vérifié | Pourquoi |
|---|---|
| Comportement réel de PostgREST, de Supabase Auth et de Storage, de pg_cron et de l'état des fonctions en production | Aucun accès à l'environnement (consigne) |
| Routes Next en HTTP réel, cookie dans un vrai navigateur, navigateurs intégrés Wave et mobile money | Pas d'environnement d'exécution ; recette QA |
| Comportement exact de la récursion O-1 sur un vrai Postgres | PGlite plante avant de lever l'erreur Postgres attendue |
| Harnais complet du dev (`run.mjs`, 52 tests) rejoué | Non relancé par la revue ; seuls des cas ciblés ont été exécutés |
| `next build` | Non lancé (problème connu de jonction `node_modules` dans le worktree) |

Scripts de test : `C:\Users\AxelA\AppData\Local\Temp\claude\847b305c1e38888e\9bd536d8-2914-4ad8-af38-8b54ddc49038\scratchpad\sqltest\secrev.mjs` et `secrev2.mjs` (sorties `secrev.out.txt` et `secrev2.out.txt`). Ce dossier est temporaire : le recopier si QA veut les rejouer.

## 9. Fichiers modifiés par la revue

| Fichier | Modification |
|---|---|
| `src/app/api/purchases/[id]/route.ts` | S3-01 : session résolue avant la décision ; même chemin pour « inexistant » et « non autorisé » |
| `supabase/sql/investigation_s2_exposition_codes.sql` | S2-01 : requête 13b ajoutée (lecture seule) |
| `supabase/migrations/20261203100300_is_admin_security_definer.sql` | Nouveau : proposition O-1, **non appliquée** |
| `supabase/migrations/20261203100400_users_email_client_guard.sql` | Nouveau : proposition R-01, **non appliquée** |
| `docs/06-securite/revue-correctifs-s2-s5.md` | Ce document |

## 10. Synthèse

**Vulnérabilités (par sévérité)**
- Critique : aucune sur la branche (S1 hors branche, toujours ouvert).
- Élevée : R-01 (détournement des commandes invitées via `users.email`, correctif proposé) ; R-02 (bucket `images` ouvert à anon, hors périmètre).
- Moyenne : O-1 (récursion `is_admin`, disponibilité, correctif proposé) ; S5-01 (paiement tardif sans alerte) ; S5-02 (plafonds contournables par comptes invités) ; S2-01 (corrigé).
- Faible : S3-01 (corrigé), S3-02, S3-03, S4-01, S4-02.
- Info : S5-03.

**Points de conformité RGPD**
- Les logs Netlify antérieurs contiennent des codes et des emails : restreindre l'accès, extraire les éléments utiles pour S2, puis purger. Fixer une durée de conservation des logs.
- R-01 : si la requête de contrôle en production révèle des emails de profil modifiés, il s'agit d'une violation potentielle de données (art. 33 et 34). La qualification revient au PO avec l'avis du DPO.
- `activation_link` en clair dans `purchases` et dans `audit_logs` : à purger après envoi (minimisation).
- La réponse de `/api/purchases/[id]` est minimisée (ni email ni nom) : conforme.

**Bloquants pour la mise en production**
- Aucun bloquant de sécurité pour cette branche. Conditions : section 7 (sauvegarde, export des logs, script S2, vérification de `is_admin` en production, recette).

**Prochaines étapes / agent suivant**
- PO : valider l'application de `20261203100300` et `20261203100400` ; décider de la suppression de `/api/mail/send` ; lancer l'investigation S2 (avec 13b et la requête de contrôle R-01).
- devops-sre : sauvegarde, export des logs, vérification de `is_admin` et de pg_cron en production, application des migrations dans l'ordre (après accord du PO).
- dev-backend-data : S5-01 (alerte paiement tardif), recherche du compte invité via `auth.users` et normalisation de l'email, S3-02, S4-02, R-02.
- qa-engineer : recette de la section 6 de `correctifs-s2-s5.md`, rejeu de `run.mjs` avec les deux nouvelles migrations, tests HTTP des routes.
- chef-de-projet-agile : intégrer R-01, R-02 et O-1 au backlog sécurité.

---

## 11. Second lot (revue du 03/12/2026, après-midi)

Périmètre : migrations `20261203100500` à `20261203100800`, `src/lib/rate-limit.ts`, `src/lib/payments/verify-purchase.ts`, `src/app/api/purchases/[id]/verify/route.ts`, la route historique `/api/payment/verify`, `src/app/api/admin/upload/route.ts`, les modifications du checkout et des webhooks. Description du dev : `correctifs-s2-s5.md`, section 2.5. Mêmes règles : aucun commit, aucun push, aucune migration appliquée.

### 11.1 Verdict du second lot

| Point | Avis |
|---|---|
| R-02 (Storage) | **Fermé.** Écriture du bucket `images` réservée aux admins actifs ; lecture publique conservée. |
| S5-01 (paiement tardif) | **Fermé, sans double vente identifiée** (analyse statique des verrous, section 11.2). Ce n'est pas un test de concurrence. |
| S5-02 (limitation de débit) | **Fermé après corrections de la revue** : IP de repli usurpable et fail-open (section 11.3). |
| Recherche invitée via `auth.users` | **Conforme** : fonction DEFINER réservée au `service_role`, avec `search_path` vide. |
| S3-02 (statut via verify) | **Fermé** : nouvelle route sous preuve d'accès ; l'ancienne route répond toujours 202 sans rien révéler. |
| S4-02 (secrets dans l'audit) | **Fermé** pour les nouvelles entrées et l'historique du lien d'activation. |
| S5-03 | **Fermé.** |

### 11.2 Migration `20261203100600` : `finalize_purchase` et réattribution

| Vérification | Résultat |
|---|---|
| Droits d'exécution | `REVOKE ALL … FROM PUBLIC, anon, authenticated` et `GRANT EXECUTE` au seul `service_role` (l. 370-371), avec un auto-contrôle (l. 378-390). La garde 1 (rôle et claims) est identique au hotfix. [CONFIRMÉ par lecture ; tests du dev rejoués, voir 11.6] |
| search_path | `SET search_path = public`, comme les versions précédentes. Les rôles clients n'ont pas `CREATE` sur `public` (PG15 et Supabase), donc pas de détournement par un objet homonyme. **L2-05 (info)** : passer à `search_path = ''` avec des noms qualifiés lors de la prochaine réécriture. |
| Verrous | `SELECT … FOR UPDATE` sur la commande (l. 133-136) : les finalisations concurrentes d'une même commande (webhook, verify, admin) sont sérialisées. Chaque code candidat est pris avec `FOR UPDATE SKIP LOCKED` (l. 204, 231) : un code en cours de réservation ou de finalisation par une autre transaction est ignoré, jamais partagé. |
| Double vente | Un code n'est retenu que s'il est `available`, ou `reserved` **sans réservation active d'une autre commande**, et s'il n'est rattaché à **aucune commande `paid` ou `refunded`** d'un tiers (l. 184-203, 213-229). Un code `sold` n'est jamais sélectionné. Le passage en `sold` précède la suppression des réservations, donc le trigger de suppression ne peut pas le remettre en `available` (l. 309-327). Scénarios déroulés : A tardif et B actif sur le même code ; A tardif après expiration de B ; puis B tardif. **Aucune double attribution trouvée** [CONFIRMÉ par lecture]. La concurrence réelle n'a **pas** été testée (PGlite n'a qu'une seule connexion). |
| Revue manuelle | En l'absence de stock : aucun code attribué, statut `pending_manual_review`, réservations libérées, un seul incident ouvert (index unique partiel), une seule notification par incident. Aucun code dans la valeur de retour. |
| `payment_incidents` | RLS activée ; `SELECT` pour authenticated, filtré par `is_admin()` ; aucune écriture client ; `ALL` pour `service_role`. [CONFIRMÉ par lecture et par les tests du dev] |

**L2-04 — Refinalisation d'une commande `failed` (Faible, à connaître).** Une commande passée en `failed` par un admin (doute ou fraude) est livrée si un paiement **confirmé par le prestataire** arrive ensuite (l. 139). C'est cohérent (le client a payé), mais l'admin doit le savoir : pour bloquer une livraison, il faut rembourser (`refunded` n'est jamais refinalisée). À mentionner dans la documentation admin.

**L2-06 — Fenêtre de déploiement (Moyenne, procédure).** Entre l'application de `100600` et le déploiement du code, l'ancien code traiterait `pending_manual_review` comme un succès sans codes (email vide). Le dev l'a documenté. Il faut **appliquer `100600` juste après le déploiement du code** (et non à l'étape 4) : le nouveau code gère l'ancien comme le nouveau retour.

### 11.3 Migration `20261203100700` et `src/lib/rate-limit.ts`

| Vérification | Résultat |
|---|---|
| `rate_limit_hit` | SECURITY DEFINER, `search_path = ''`, fonctions qualifiées `pg_catalog`, paramètres bornés, `service_role` seul, auto-contrôle. Le bucket est calculé par le serveur (préfixe + SHA-256 tronqué à 160 bits) : ni IP ni email en clair. La table `rate_limit_counters` a la RLS activée sans policy et est fermée aux clients. [CONFIRMÉ] |
| `find_auth_user_id_by_email` | SECURITY DEFINER, `search_path = ''`, `service_role` seul : pas d'oracle d'existence de compte via PostgREST. La comparaison `lower(email)` sans index se fait en parcours séquentiel sur `auth.users`, ce qui reste acceptable à ce volume. [CONFIRMÉ] |
| Fenêtre fixe | Une rafale à cheval sur deux fenêtres permet jusqu'à 2 × la limite. C'est acceptable. |

**L2-01 — IP de repli usurpable (Moyenne, corrigé).**
- Preuve : `rate-limit.ts` (version du dev, l. 45-53) lisait `x-real-ip`, puis la **première** entrée de `x-forwarded-for`, toutes deux fournies par le client. Sans `x-nf-client-connection-ip` (autre hébergeur, ou runtime Netlify qui ne le transmettrait pas), un attaquant change d'IP à chaque requête et contourne toutes les limites par IP (checkout, comptes invités, renvois, verify).
- **Correctif appliqué** : `x-nf-client-connection-ip` en priorité, puis l'entrée **la plus à droite** de `x-forwarded-for` (celle ajoutée par le proxy le plus proche), puis `x-real-ip`. Toute valeur qui n'est pas une IP (`net.isIP`) est ignorée. Un avertissement `rate_limit: no client ip header` est journalisé en cas de repli sur `unknown`, un seau partagé qui peut bloquer tout le monde.
- **[À VÉRIFIER en recette]** : sur Netlify, (1) `x-nf-client-connection-ip` est présent dans les fonctions Next ; (2) une valeur envoyée par le client pour cet en-tête est écrasée par Netlify (`curl -H "x-nf-client-connection-ip: 1.2.3.4"` × 11 → 429 attendu) ; (3) l'avertissement « no client ip » n'apparaît pas dans les logs.

**L2-02 — Fail-open quand la fonction manque (Faible, corrigé).**
- Preuve : `rate-limit.ts` (version du dev, l. 81-85) laissait passer l'appel sur `PGRST202` / `42883`. Si la migration n'était jamais appliquée, ou si elle était annulée, la limitation disparaissait sans bruit, avec un simple log. Or l'ordre de déploiement du dev applique déjà `100700` **avant** le code, puisque `find_auth_user_id_by_email` est indispensable au checkout invité : le fail-open n'a donc pas d'utilité.
- **Correctif appliqué** : échec fermé (503) par défaut pour toute erreur, y compris une fonction absente. Interrupteur d'urgence explicite : `RATE_LIMIT_FAIL_OPEN_IF_MISSING=true`, journalisé à chaque appel. À ne pas définir en production en temps normal.

**L2-03 — Limite « par email » pilotée par le client pour un compte connecté (Faible, corrigé).**
- Preuve : `checkout/route.ts` comptait `customer.email || user.email`. Or `customer.email` est saisi par le client, même connecté : il pouvait le faire varier pour échapper à la limite, ou saisir l'adresse d'une victime pour la bloquer.
- **Correctif appliqué** : pour un compte connecté, le seau est `checkout:user` (identifiant du compte) ; pour un invité, il reste `checkout:email`.
- Risque résiduel accepté : un tiers peut toujours épuiser le seau email d'un **invité** (5 checkouts / 10 min). L'effet est borné à 10 min ; Turnstile reste le complément recommandé.

### 11.4 Migration `20261203100500` et route d'upload (R-02)

- Policies : `images_admin_insert`, `images_admin_update` et `images_admin_delete`, `TO authenticated`, avec `bucket_id = 'images' AND public.is_admin()`. Les anciennes policies ouvertes à anon sont supprimées et la lecture publique est conservée. L'auto-contrôle refuse toute policy d'écriture ouverte à `anon` ou `public` qui mentionne `images`. [CONFIRMÉ par lecture ; le dev a testé sur une table `storage.objects` simulée]
- La migration dépend de `20261203100300` (`is_admin()` DEFINER), ce qui est documenté.
- Route `/api/admin/upload` : contrôle admin actif (`is_blocked`), extension déduite du type MIME parmi une liste fermée (jpeg, png, webp, gif : pas de SVG, donc pas de script), dossier limité à un segment `[a-z0-9_-]`, nom de fichier `uuid` généré par le serveur, `upsert: false`. La suppression est limitée au motif `<dossier>/<uuid>.<ext>`. Logs sans détail. [CONFIRMÉ]
- **L2-07 (Faible, recommandé)** : le type MIME vient de la requête (`file.type`), sans contrôle des octets. Un admin, ou un compte admin compromis, peut déposer un fichier non image étiqueté `image/png`. Il sera servi avec ce type, donc pas d'exécution dans le navigateur. Vérification des octets magiques recommandée (quelques octets d'en-tête), sans urgence.
- **L2-08 (Faible, à vérifier en production)** : l'auto-contrôle ne détecte pas une policy d'écriture ajoutée depuis le dashboard **sans** filtre de bucket. Contrôle : `select policyname, cmd, roles, qual, with_check from pg_policies where schemaname='storage' and tablename='objects';`. Par ailleurs, la policy de lecture publique permet aussi de **lister** les objets du bucket via l'API Storage (information sans enjeu, les images sont publiques).

### 11.5 Migration `20261203100800` (audit) et code associé

- `fn_audit_purchases` : SECURITY DEFINER, `search_path = ''`, noms qualifiés, `REVOKE` aux clients. `purchase_audit_payload` retire `activation_link` et `access_token_hash` et ne garde que deux booléens de présence. Le trigger `trg_audit_purchases` est remplacé et l'auto-contrôle vérifie la fonction liée. [CONFIRMÉ]
- Historique : les valeurs de `activation_link` sont remplacées par `[redacted]` ; l'auto-contrôle refuse tout lien restant en clair. Les anciens `access_token_hash` restent dans l'historique, ce qui est sans impact (condensé d'un jeton de 24 h). Le changement est irréversible, et c'est voulu.
- Le webhook GeniusPay remet `purchases.activation_link` à NULL après l'envoi. **L2-09 (Faible, recommandé)** : le lien reste en clair dans `purchases` pour les commandes jamais payées, celles finalisées par `verify` (où l'email d'activation n'est pas envoyé, P4) et celles en `pending_manual_review`. Le lien de récupération expire côté Supabase Auth (1 h par défaut, **[À VÉRIFIER]** dans les réglages Auth). Recommandation : ajouter à la purge planifiée `update purchases set activation_link = null where activation_link is not null and created_at < now() - interval '24 hours'`.
- S5-03 : `handle_cart_reservation_delete` remet `sold_to_user_id` à NULL quand un code `reserved` est libéré. Un code `sold` n'est pas touché. [CONFIRMÉ]

### 11.6 Vérifié, et non vérifié (second lot)

| Vérifié | Comment |
|---|---|
| Lecture complète des 4 migrations, de `rate-limit.ts`, de `verify-purchase.ts`, des routes verify (nouvelle et historique), de l'upload et des parties modifiées du checkout et du webhook GeniusPay | Lecture |
| Typage après les corrections de la revue | `npx tsc --noEmit` : code 0 |
| Lint des fichiers corrigés | `eslint src/lib/rate-limit.ts src/app/api/checkout/route.ts` : code 0 |
| Harnais PGlite du dev (`run.mjs`), rejoué par la revue sur toutes les migrations du dépôt | **107 PASS / 0 FAIL** (sortie : `scratchpad\sqltest\run.secrev.out.txt`) |

| Non vérifié | Pourquoi |
|---|---|
| Concurrence réelle de `finalize_purchase` et `checkout_reserve_codes` (deux connexions) | PGlite n'a qu'une connexion ; seule l'analyse des verrous a été faite |
| En-têtes IP réels de Netlify, limitation de débit de bout en bout | Pas d'environnement ; recette (section 11.3) |
| API Storage réelle et policies Storage en production | Pas d'accès ; contrôle L2-08 |
| Webhook Stripe (chemin `pending_manual_review`) | Stripe désactivé (F-11) ; lu en diagonale seulement |
| `next build` | Non lancé |

### 11.7 Synthèse et verdict mis à jour

**Vulnérabilités (par sévérité)**
- Critique : aucune sur la branche (S1, le jeton GitHub, reste ouvert hors branche).
- Élevée : aucune ouverte. R-01 est corrigée par `100400` + `100700` ; R-02 par `100500`.
- Moyenne : L2-01 (corrigé) ; L2-06 (ordre de déploiement) ; O-1, corrigé par `100300` sous réserve de la vérification en production.
- Faible : L2-02 (corrigé), L2-03 (corrigé), L2-04, L2-07, L2-08, L2-09 ; S3-03, S4-01 (journalisation ajoutée par le dev ; la suppression de la route reste recommandée).
- Info : L2-05.

**Points de conformité RGPD**
- Limitation de débit : seules des empreintes SHA-256 d'IP et d'email sont stockées, purgées au-delà de 2 jours. C'est conforme à la minimisation. L'IP reste une donnée personnelle, même hachée : à inscrire au registre (finalité : sécurité ; base légale : intérêt légitime ; durée : 2 jours).
- Expurgation des secrets de l'audit : conforme. Prévoir la purge de `activation_link` (L2-09).
- `payment_incidents` : la référence de paiement et le montant sont visibles des seuls admins. Fixer une durée de conservation alignée sur les obligations comptables.

**Bloquants pour la mise en production**
- **Aucun bloquant de sécurité. Verdict : GO pour la branche**, sous les conditions suivantes :
  1. Les conditions de la section 7 (sauvegarde, export des logs, script S2, vérification de `is_admin` en production, recette).
  2. L'ordre de déploiement ajusté :
     - `100300` d'abord ;
     - puis `100000` et `100700` **avant** le code (le rate limiting est désormais en échec fermé : sans `100700`, tous les checkouts répondent 503) ;
     - puis le code ;
     - puis **`100600` immédiatement après le code** (L2-06), suivie de `100100`, `100200`, `100400`, `100500` et `100800`.
  3. La recette des en-têtes IP sur Netlify (L2-01) et des points 10 à 14 de `correctifs-s2-s5.md`.
  4. Le contrôle des policies Storage en production (L2-08).

**Actions du PO**
1. Valider l'application de `100300` et `100400`, ainsi que l'ordre de déploiement ajusté ci-dessus (devops-sre).
2. Lancer l'investigation S2 (requêtes 0 à 13c, puis 14 et 15 après les migrations) et le contrôle R-01 en production.
3. Valider les seuils de `RATE_LIMITS` après la recette, et décider de l'ajout de Turnstile si des abus persistent.
4. Décider de la suppression de `/api/mail/send`.
5. Inscrire au registre des traitements la limitation de débit (empreintes d'IP et d'email, 2 jours) et `payment_incidents`.
6. Révoquer le jeton GitHub (S1), indépendamment de cette branche.

**Prochaines étapes / agent suivant**
- devops-sre : ordre de déploiement ajusté, vérification des en-têtes Netlify, des policies Storage, de pg_cron et de `is_admin`.
- qa-engineer : recette des points 10 à 14 et des en-têtes IP, rejeu des harnais.
- dev-backend-data : L2-07 (octets magiques), L2-09 (purge de `activation_link`), L2-05.
- dev-frontend-mobile : écran des incidents de paiement et bouton « Marquer payé ».
- chef-de-projet-agile : mise à jour du comité go / no-go.

### 11.8 Fichiers modifiés par la revue (second lot)

| Fichier | Modification |
|---|---|
| `src/lib/rate-limit.ts` | L2-01 : IP (Netlify, puis XFF le plus à droite, validation `net.isIP`, avertissement si aucune IP) ; L2-02 : échec fermé par défaut, interrupteur `RATE_LIMIT_FAIL_OPEN_IF_MISSING` |
| `src/app/api/checkout/route.ts` | L2-03 : seau `checkout:user` pour un compte connecté |
| `docs/06-securite/revue-correctifs-s2-s5.md` | Cette section |

Aucune migration du second lot n'a été modifiée.

---

## 12. Troisième lot (revue du 03/12/2026, soir)

Périmètre : migration `20261203100900_admin_decision_and_hardening.sql` (L2-04, L2-05, L2-09), `src/lib/admin-auth.ts`, `src/app/api/admin/payment-incidents/route.ts` et `[id]/route.ts`, `src/app/api/admin/upload/route.ts` (octets), `src/app/api/admin/geniuspay-payments/route.ts`. Côté front : `payment-incidents-tab.tsx`, `admin-api-error.ts`, `purchase-status.ts`, `payments-tab.tsx`, `src/app/(admin)/admin/page.tsx`. Mêmes règles : aucun commit, aucun push, aucune migration appliquée.

### 12.1 Réponse à la question : un client peut-il appeler `finalize_purchase` avec `p_admin_decision = true` ?

**Non**, pour trois raisons indépendantes :
1. **Droits** : la migration `100900` supprime l'ancienne signature, crée `finalize_purchase(uuid, text, text, boolean)`, puis applique `REVOKE ALL … FROM PUBLIC, anon, authenticated` et `GRANT EXECUTE TO service_role` (l. 446-447). Cela neutralise les default privileges Supabase, qui ouvrent toute nouvelle fonction aux clients. Un auto-contrôle vérifie qu'il n'existe qu'une seule surcharge, qu'aucun rôle client n'a EXECUTE et que le `search_path` est vide (l. 510-543).
2. **Garde interne** : même si un GRANT revenait, la garde 1 refuse les rôles `anon` et `authenticated` (l. 157-172).
3. **Côté serveur**, seule `PATCH /api/admin/geniuspay-payments` passe `p_admin_decision: true`. Il faut un admin **actif** (vérification corrigée par la revue, L3-01) et une transaction GeniusPay `completed` qui correspond à la commande (référence, `metadata.purchase_id`, devise, montant). La valeur ne vient jamais du corps de la requête.

Test PGlite de la revue (`lot3.mjs`, sur toutes les migrations) : anon refusé (`permission denied`), authenticated refusé (`permission denied`), authenticated avec GRANT rétabli refusé (`forbidden`), et une seule surcharge. La commande reste `failed`. **4 PASS / 0 FAIL.**

### 12.2 Migration `20261203100900`

| Vérification | Résultat |
|---|---|
| L2-04 : horodatage des décisions admin | Le trigger de garde (SECURITY INVOKER) pose `status_set_by_admin_at` et `status_set_by_admin_id` **après** le contrôle des colonnes protégées. Un client ne peut donc pas écrire ces colonnes : elles font partie du `to_jsonb(NEW) - ['status','updated_at']` comparé. Seules les mises à jour faites avec le rôle `authenticated` (admin connecté via le client de session, PATCH `/api/admin/purchases/[id]`) sont horodatées ; la purge, `cancel_purchase` et les webhooks ne le sont pas, ce qui est correct. [CONFIRMÉ par lecture] |
| L2-04 : effet dans `finalize_purchase` | Une commande `failed` ou `pending_manual_review` horodatée par un admin n'est pas livrée sans `p_admin_decision`. Elle passe en `pending_manual_review`, avec un incident `paid_after_admin_decision` et une notification. `refunded` reste refusée. [CONFIRMÉ par lecture ; tests du dev rejoués] |
| L2-05 | `SET search_path = ''`, tous les objets sont qualifiés, et les comparaisons d'enum passent par `::text`. [CONFIRMÉ] |
| L2-09 | `purge_expired_reservations` efface `activation_link` au-delà de 24 h. Elle reste réservée au `service_role` (auto-contrôle) et est appliquée une première fois par la migration. [CONFIRMÉ] |
| `payment_incidents` | Colonnes `resolved_by` (FK, `ON DELETE SET NULL`) et `admin_note` (2000 caractères au plus, `CHECK`). Contrainte `kind` étendue. Aucune nouvelle ouverture aux clients. |
| Double vente | La logique de réattribution est identique à `100600` (verrou de la commande, `SKIP LOCKED`, exclusion des codes de commandes `paid` ou `refunded`). L'analyse de la section 11.2 reste valable. |

### 12.3 Constats du troisième lot

**L3-01 — Admin bloqué accepté par `/api/admin/geniuspay-payments` (Moyenne, corrigé).**
- Preuve : `geniuspay-payments/route.ts`, version du dev, l. 15-21 : `checkAdmin()` ne vérifiait que `role = 'admin'`, sans `is_blocked`. Un admin bloqué pouvait donc lister les paiements enrichis (données clients **et codes cadeaux en clair**, l. 77-89) et forcer une livraison avec `p_admin_decision: true`, ce qui contourne précisément la protection L2-04.
- **Correctif appliqué** : `checkAdmin()` s'appuie sur `getActiveAdminId()` (`src/lib/admin-auth.ts`). Dans la même route :
  - `purchase_id` validé comme UUID ;
  - l'action `cancel` ne renvoie plus `error.message` au client (fuite d'erreur brute, l. 208) ;
  - l'email de la finalisation admin est attendu (F-14) ;
  - les logs ne contiennent plus le corps d'erreur GeniusPay ni l'objet d'erreur Supabase.
- `tsc` et `eslint` : code 0.

**L3-02 — Remboursement d'une commande non livrée : codes gelés (Moyenne, recommandé).**
- Preuve : une commande en `pending_manual_review` garde ses `purchase_items.gift_code_id` d'origine (100600 l. 245-256 et 100900 l. 304-312 : aucune ligne n'est modifiée). Le remboursement depuis l'onglet Incidents la passe en `refunded`. Or `checkout_reserve_codes` (code non rattaché à une commande `paid`) et `finalize_purchase` (aucune commande `paid` **ou `refunded`**, 100900 l. 250-256 et 277-282) excluent ensuite ces codes.
  - Conséquence 1 : un code redevenu `available` mais lié à cette commande remboursée devient **invendable par `finalize_purchase`** (fuite de stock dans les remplacements).
  - Conséquence 2 : si ce code a entre-temps été vendu à un autre client, la requête 8 du script S2 signale une fausse « double vente ».
  - Il n'y a ni exposition ni double vente réelle : la RLS `gift_codes_read_own` exige `paid`.
- Correctif recommandé (dev-backend-data) : rembourser via une RPC `service_role` qui, pour une commande **jamais livrée**, détache les codes (`gift_code_id = NULL`, si la colonne l'accepte, sinon une table d'historique), ou restreindre l'exclusion `refunded` aux codes `sold` à cet acheteur. À tester avec le harnais.

**L3-03 — Couverture partielle de L2-04 (Faible, à connaître).**
- Les décisions admin prises **avant** l'application de `100900` ne sont pas horodatées, donc pas protégées.
- L'action admin « Annuler » (`cancel_purchase` via le `service_role`) n'est pas horodatée. Elle ne concerne que des commandes `pending` déjà en échec chez GeniusPay, donc le risque est faible.
- Pour bloquer définitivement une livraison : rembourser.

**L3-04 — Codes cadeaux en clair dans la liste des paiements admin (Faible, recommandé).**
- `GET /api/admin/geniuspay-payments` renvoie `gift_code.code` pour chaque transaction listée (jusqu'à 50 par page), et l'onglet Paiements les affiche (`payments-tab.tsx:303, 743, 1250`). Cela reste réservé aux admins actifs (après L3-01), mais une session admin volée expose d'un coup tous les codes récents. Recommandation : masquer (4 derniers caractères) et afficher le code complet à la demande, avec une entrée d'audit.

**L3-05 — Clôture d'incident sans action (Info).** Un admin peut clore un incident sans livrer ni rembourser. C'est voulu, et tracé (`resolved_by`, `admin_note`). Il faut seulement surveiller la requête 15 du script S2.

### 12.4 Routes admin et upload

- `src/lib/admin-auth.ts` : session puis profil (`role = admin` et `is_blocked = false`) lu avec le client de session, donc soumis à la RLS de `users`. C'est fiable une fois `100300` appliquée (O-1). [CONFIRMÉ par lecture]
- `GET /api/admin/payment-incidents` : admin actif ; `status` dans une liste fermée ; `limit` de 1 à 100, `offset` positif ou nul ; `no-store` ; erreur journalisée par son seul code. Renvoie l'email et le téléphone client, ce qui est nécessaire au traitement (admin uniquement).
- `PATCH /api/admin/payment-incidents/[id]` : admin actif ; UUID ; schéma Zod `strict` (`status: "resolved"` seulement, note limitée à 2000 caractères) ; mise à jour conditionnée à `status = 'open'` (pas de double clôture) ; `resolved_by` fixé par le serveur ; 404 et 409 distincts, réservés aux admins. [CONFIRMÉ]
- Upload (L2-07) : contrôle des octets magiques JPEG, PNG, GIF et WebP sur les 16 premiers octets, **avant** l'envoi. Un fichier polyglotte reste possible, mais il est servi avec un type image, donc sans exécution. L2-07 est clos. [CONFIRMÉ]

### 12.5 Front (onglet Incidents, Paiements, page admin)

| Point demandé | Constat |
|---|---|
| Repli qui lit directement `payment_incidents` | `payment-incidents-tab.tsx:103-121` : lecture avec le client navigateur (clé anon et JWT de l'admin). Elle est couverte par `GRANT SELECT … TO authenticated` **et** la policy `payment_incidents_admin_read USING (public.is_admin())` (100600 l. 61-71). Un non-admin lit 0 ligne ; anon n'a aucun droit. Le repli ne s'active pas sur 401/403. **Conforme.** [CONFIRMÉ par lecture ; RLS testée par le dev] |
| XSS (notes admin, données client) | Aucun `dangerouslySetInnerHTML`, `innerHTML` ni `eval` dans les fichiers du lot. Notes, noms, emails et références sont rendus comme texte React (échappés). Aucun lien construit à partir d'une donnée client. **Conforme.** [CONFIRMÉ par grep et lecture] |
| Erreurs brutes | `admin-api-error.ts` remplace tout statut autre que 409 par un message fixe en français ; seuls les messages 409, rédigés par nos routes, sont affichés. Les anciens `e.message` et `data.error` de `payments-tab.tsx` sont supprimés. Côté serveur, l'action `cancel` divulguait `error.message` : corrigé (L3-01). **Conforme.** |
| Remboursement | `PATCH /api/admin/purchases/[id]` avec `status: "refunded"` (client de session : le trigger l'autorise et l'horodate), **puis** `PATCH /api/admin/payment-incidents/[id]`. L'état local n'est mis à jour qu'après la réponse de l'API, et l'échec de la clôture est signalé distinctement. Le bouton « Marquer payé » est supprimé. **Conforme**, sous réserve de L3-02. |
| CSRF | Routes admin en JSON (`Content-Type: application/json`, donc prévol CORS) et cookies de session Supabase `SameSite=Lax` : pas de requête intersite exploitable. |

### 12.6 L'ordre de déploiement (section 4 de `correctifs-s2-s5.md`) est-il sûr ?

**Oui, avec trois précisions.** J'ai vérifié chaque dépendance :
- `100000` et `100700` passent **avant** le code : le jeton invité et le rate limiting en échec fermé en ont besoin. ✔
- `100300` passe avant `100500` et `100600`, dont les policies appellent `is_admin()`. ✔
- `100600` passe juste après le code (L2-06), puis `100100` et `100200` passent **avant** `100900`, qui redéfinit leur trigger et leur purge. ✔
- Entre le code et `100900`, seul « Finaliser » (admin) répond en erreur. Les webhooks et `verify` appellent avec 3 arguments nommés, compatibles avec les deux signatures. ✔
- Retour arrière de `100900` : il impose de redéployer d'abord un code sans `p_admin_decision`. C'est documenté. ✔

Précisions à ajouter à la procédure :
1. **Ne jamais réappliquer `100600` après `100900`.** `CREATE OR REPLACE` recréerait une seconde surcharge `(uuid, text, text)`, sans L2-04 : appel ambigu pour PostgREST, et risque de livrer une commande clôturée par un admin. Si cela arrive, réappliquer `100900` (qui supprime l'ancienne signature).
2. **`supabase db push`** applique toutes les migrations en attente dans l'ordre des horodatages, en une fois. Il ne respecte donc pas « `100000`/`100700` avant le code, `100600` juste après ». Pour suivre la procédure, appliquer les fichiers un par un (SQL Editor ou `psql`). À défaut, un `db push` complet **juste après** le déploiement du code reste acceptable : le checkout répond 503 pendant quelques minutes, et la fenêtre L2-06 est minimale.
3. Avant `100900`, vérifier qu'aucune session admin n'est en train de « Finaliser » : l'appel répondrait 500, sans effet de bord.

### 12.7 Vérifié, et non vérifié (troisième lot)

| Vérifié | Comment |
|---|---|
| Migration `100900` lue en entier ; routes admin, `admin-auth.ts`, upload, et les 5 fichiers front du lot | Lecture et grep des sinks XSS et des erreurs brutes |
| Harnais PGlite du dev rejoué sur toutes les migrations (dont `100900`) | **124 PASS / 0 FAIL** (`run.lot3.out.txt`) |
| Question `p_admin_decision` côté client | `lot3.mjs` : **4 PASS / 0 FAIL** (`lot3.out.txt`) |
| Typage et lint après les corrections de la revue | `tsc --noEmit` : code 0 ; `eslint` sur `geniuspay-payments/route.ts` : code 0 |

| Non vérifié | Pourquoi |
|---|---|
| L3-02 reproduit en base | Analyse statique ; à couvrir dans le harnais avec le correctif |
| Rendu réel du front (navigateur), parcours admin de bout en bout | Pas d'environnement d'exécution ; recette QA |
| Concurrence réelle, Netlify, Storage et pg_cron en production | Inchangé depuis les sections 8 et 11.6 |

### 12.8 Verdict final pour la branche

**Vulnérabilités (par sévérité)**
- Critique : aucune sur la branche (S1, le jeton GitHub, reste ouvert hors branche).
- Élevée : aucune ouverte.
- Moyenne : L3-01 (corrigé) ; L3-02 (gel de codes sur remboursement, recommandé) ; O-1 (corrigé par `100300`, sous réserve de la vérification en production).
- Faible : L3-03, L3-04 ; résiduels des lots précédents (S3-03, S4-01, L2-08).
- Info : L3-05.

**Points de conformité RGPD**
- L'onglet Incidents affiche l'email et le téléphone client aux seuls admins actifs : la finalité (traitement d'un paiement) le justifie.
- `admin_note` peut contenir des données personnelles : à inclure dans la durée de conservation de `payment_incidents` (registre).
- L3-04 : masquer les codes dans les listes admin (minimisation).
- `activation_link` est désormais purgé à 24 h (L2-09) : conforme.

**Bloquants pour la mise en production**
- **Aucun. Verdict final : GO sécurité pour la branche `fix/finalize-purchase-auth`.** Conditions :
  1. Les conditions des sections 7 et 11.7.
  2. Les précisions de la section 12.6 (ne jamais réappliquer `100600` après `100900` ; `db push` seulement juste après le code).
  3. Recette du parcours admin : incident « paiement après décision admin », puis « Finaliser » ; remboursement puis clôture ; admin bloqué refusé sur Paiements et Incidents.
- L3-02 n'est pas bloquant (pas de fuite ni de double vente réelle). À traiter dans le sprint suivant.

**Actions du PO**
1. Valider l'ordre de déploiement avec les précisions de la section 12.6 (devops-sre).
2. Valider l'application de `100300` et `100400`, si ce n'est pas déjà fait.
3. Arbitrer L3-02 (procédure de remboursement des commandes non livrées) et L3-04 (masquage des codes dans l'admin).
4. Rappels : investigation S2, suppression de `/api/mail/send`, registre RGPD (limitation de débit, `payment_incidents` et `admin_note`), révocation du jeton GitHub (S1).

**Prochaines étapes / agent suivant**
- devops-sre : déploiement fichier par fichier selon les sections 4 et 12.6.
- qa-engineer : recette du parcours admin (12.8, condition 3) et rejeu des harnais.
- dev-backend-data : L3-02, L3-04 (côté API).
- dev-frontend-mobile : L3-04 (masquage et révélation à la demande).
- chef-de-projet-agile : comité go / no-go avec ce verdict.

### 12.9 Fichiers modifiés par la revue (troisième lot)

| Fichier | Modification |
|---|---|
| `src/app/api/admin/geniuspay-payments/route.ts` | L3-01 : admin actif via `getActiveAdminId()` ; `purchase_id` validé (UUID) ; plus de `error.message` renvoyé (action `cancel`) ; email de finalisation attendu ; logs sans corps d'erreur |
| `docs/06-securite/revue-correctifs-s2-s5.md` | Cette section |

Aucune migration n'a été modifiée. Scripts de test : `lot3.mjs` et `run.mjs` (sorties `lot3.out.txt` et `run.lot3.out.txt`), dans le dossier `sqltest` du scratchpad cité en section 8.

---

## 13. Quatrième lot (revue du 03/12/2026, nuit)

Périmètre : migration `20261203101000_admin_refund_purchase.sql` (avec sa réparation irréversible des données), `src/lib/admin-refund.ts`, `src/lib/gift-code-mask.ts`, les routes `admin/purchases/[id]/refund`, `admin/purchases/[id]/codes/reveal`, `admin/refunds` (liste, `approve`, `reject`, `process`), le masquage dans `admin/purchases`, `admin/purchases/[id]`, `admin/clients/[id]` et `geniuspay-payments`. Côté front : `reveal-codes.tsx`, `refund-manager.tsx`, `payment-incidents-tab.tsx`. Contrats : `correctifs-s2-s5.md`, section 2.7. Mêmes règles : aucun commit, aucun push, aucune migration appliquée.

### 13.1 Réponses aux quatre questions

**1. Reste-t-il une route qui renvoie des codes en clair ?**

| Route | Codes en clair ? | Avis |
|---|---|---|
| Client : `GET /api/purchases/[id]` | Oui, pour une commande `paid`, avec la preuve d'accès (S3) | Voulu |
| Client : `GET /api/user/purchases` et `[id]` | Oui, avec la session du client. La RLS `gift_codes_read_own` n'expose que les commandes `paid` du propriétaire | Voulu |
| Client et admin : renvois d'email | Codes envoyés par email au client | Voulu |
| Admin : `geniuspay-payments`, `purchases`, `purchases/[id]`, `clients/[id]` | **Non, masqués** (`maskGiftCodesDeep`) | Conforme |
| Admin : `POST …/codes/reveal` | Oui, avec audit préalable, 30 appels par heure, `no-store` | Conforme |
| Admin : `GET /api/admin/products/[id]/codes` (inventaire) | **Oui, tous les codes du produit**, y compris `sold` et `refunded` | **L4-03** (restant) |
| Admin : `codes/import`, `codes/manual`, `PUT codes/[id]` | Renvoient le code saisi ou modifié (écho de la saisie de l'admin) | Acceptable |
| PostgREST direct avec le JWT d'un admin (`/rest/v1/gift_codes`) | **Oui** : la policy `gift_codes_admin_all` laisse tout admin actif lire tous les codes | **L4-04** : le masquage applicatif est une mesure de minimisation, pas une barrière contre une session admin volée |

**2. Les transitions des remboursements résistent-elles aux appels concurrents ? Oui.** [CONFIRMÉ par lecture]
- `approve` : `UPDATE … WHERE status = 'pending'` ; `reject` : `WHERE status IN ('pending','approved')`. Une seule requête l'emporte ; l'autre reçoit 409.
- `process` : `admin_refund_purchase` verrouille la commande (`FOR UPDATE`), puis la demande (`FOR UPDATE`), et revérifie `approved` sous verrou. Deux `process` simultanés : le second attend, puis lit la commande `refunded` (409). `reject` pendant `process` : il attend le verrou de la demande, puis ne trouve plus de ligne `pending`/`approved` (409). `process` après un `reject` validé : `refund_request_not_approved` (409).
- Ordre des verrous : commande puis demande dans la fonction ; demande seule dans `reject` et `approve`. Pas d'interblocage possible.
- Le remboursement direct (`purchases/[id]/refund` ou `PATCH`) et le webhook sont sérialisés par le même verrou de commande.

**3. Un code livré peut-il être remis en vente ?**
- Par `admin_refund_purchase` : **non**. Les codes d'une commande `paid` passent en `refunded`. La revue y ajoute le cas `reserved` (L4-01).
- Par la purge et le trigger de suppression des réservations : **non** (ils ne touchent que `reserved`).
- Par la réparation de la migration : **plus maintenant**. Le défaut L4-02 est corrigé.
- Par l'admin, avec `PUT /api/admin/codes/[id]` (`status: "available"` sur un code `sold` ou `refunded`) : **oui, sur cette branche** (E1, déjà connu). La protection (`trg_gift_codes_guard_resale`) se trouve sur la branche `fix/gift-codes-dedup-search-dates` : **elle doit partir avec ce lot** (section 13.5). La revue a vérifié la compatibilité : `admin_refund_purchase` ne fait jamais passer un code `sold` ou `refunded` en `available`.

**4. Le masquage est-il robuste aux codes courts ? Il ne l'était pas : corrigé (L4-05).**

### 13.2 Constats et corrections

**L4-01 — Commande « payée » à la main : codes restés `reserved`, remis en vente après remboursement (Moyenne, corrigé).**
- Preuve : `admin_refund_purchase`, version du dev, l. 104-109 : seuls les codes `sold` d'une commande `paid` passaient en `refunded`. Avant le hotfix, « Marquer payé » laissait les codes en `reserved`. Le client pouvait pourtant les lire, puisque la RLS `gift_codes_read_own` exige seulement une commande `paid`. Après le remboursement, la commande n'était plus `paid`, et `checkout_reserve_codes` (qui n'exclut que les codes liés à une commande `paid`) pouvait **revendre ces codes**.
- **Correctif appliqué** : pour une commande livrée, les codes `sold` **et** `reserved` passent en `refunded`.

**L4-02 — Réparation irréversible : remise en vente possible de codes déjà visibles par le client (Moyenne, corrigé).**
- Preuve : migration du dev, section 3 : tout code `reserved` lié à une commande `refunded` repassait en `available` et était détaché, **y compris** pour une commande qui avait été `paid` (cas L4-01 dans l'historique).
- **Correctif appliqué** :
  - les commandes remboursées qui ont été `paid` à un moment (trace `status = 'paid'` dans `audit_logs`, présente depuis `20260513130247`) sont mises à part ;
  - leurs codes `reserved` passent en `refunded`, et le lien est conservé ;
  - elles sont exclues de la remise en stock et du détachement ;
  - la NOTICE compte ces codes.
- Si `audit_logs` a été purgé en production, la réparation retombe sur le comportement du dev pour ces commandes. **[À VÉRIFIER]** avant d'appliquer : `select count(*) from audit_logs where table_name='purchases';`.

**L4-03 — Inventaire admin en clair (Faible, recommandé).** `GET /api/admin/products/[id]/codes` renvoie tous les codes du produit, y compris vendus et remboursés. De plus, son `checkAdmin` ne contrôle pas `is_blocked` (la RLS `is_admin()` le fait, une fois `100300` appliquée). Recommandation : masquer les codes `sold` et `refunded`, et passer par `getActiveAdminId`. Le fichier est aussi touché par la branche du PO (`code-manager`) : à faire au moment de la fusion.

**L4-04 — Le masquage ne protège pas contre une session admin volée (Faible, à connaître).** Un admin, ou un attaquant muni de son JWT, peut lire `/rest/v1/gift_codes?select=code` sans limite ni audit. Pour que la limite de 30 affichages par heure et l'audit soient une vraie barrière, il faut retirer la lecture de la colonne `code` à `authenticated` (privilèges par colonne) et faire passer l'inventaire par le `service_role`. C'est un chantier, à planifier.

**L4-05 — Masquage trop révélateur sur les codes courts (Moyenne, corrigé).**
- Preuve : `gift-code-mask.ts`, version du dev, l. 19-21 : pour 8 caractères, 4 étaient visibles (`AB••••GH`), soit la moitié du code. Il ne restait que 4 caractères à deviner (environ 1,7 million de combinaisons en alphanumérique), ce qui se force rapidement.
- **Correctif appliqué** : au moins 8 caractères restent toujours cachés (4 + 4 visibles au plus) ; un code de 9 caractères ou moins est entièrement masqué. Exemples : 19 caractères → `ABCD••••MNOP` (11 cachés) ; 12 → `AB••••KL` ; 10 → `A••••J` ; 8 → `••••••••`.
- Les exemples de la section 2.7 de `correctifs-s2-s5.md` sont à mettre à jour (dev-backend-data).

**L4-06 — Webhook GeniusPay `payment.refunded` hors du chemin unique (Moyenne, corrigé).**
- Preuve : `webhooks/geniuspay/route.ts` (version du dev) faisait un `update({status:"refunded"})` avec le `service_role`, qui contourne le trigger. Les codes livrés restaient `sold`, les codes non livrés restaient liés (gel L3-02), et il n'y avait ni audit ni clôture d'incident.
- **Correctif appliqué** :
  - le webhook (signature déjà vérifiée en amont) retrouve la commande par `geniuspay_reference`, puis appelle `admin_refund_purchase` avec `p_admin_id = null` (remboursement signalé par le prestataire) ;
  - « déjà remboursée » est ignoré ; toute autre erreur renvoie 500, ce qui déclenche une nouvelle tentative de GeniusPay ;
  - dans la fonction, `p_admin_id` peut être nul, **sauf** pour traiter une demande client (`admin_required`). L'audit porte alors `actor_id` nul et le motif « Remboursement signalé par GeniusPay ».

**L4-07 — Défense en profondeur et cohérence (Faible, corrigé).**
- `admin_refund_purchase` reprend la garde d'appelant de `finalize_purchase` : elle refuse les rôles `anon` et `authenticated`, même si un GRANT revenait.
- Le montant remboursé est plafonné au total de la commande (`invalid_amount` → 400).
- Pour une commande livrée, l'acheteur (`sold_to_user_id`) et la date de vente sont **conservés** sur les codes `refunded`. La version du dev les effaçait, ce qui faisait perdre la preuve en cas d'utilisation d'un code après remboursement (fraude au remboursement).

**L4-08 — Trigger de garde : sortie d'un état final (Moyenne, corrigé).**
- Preuve : la garde (100900 puis 101000) autorisait un admin connecté à faire `paid → failed` ou `refunded → failed`. Or `finalize_purchase` accepte `failed`. Si l'admin choisissait ensuite « Finaliser », une commande déjà livrée recevait **de nouveaux codes** (double livraison), et une commande remboursée pouvait être relivrée.
- **Correctif appliqué** : un admin connecté ne peut plus changer le statut d'une commande `paid` ou `refunded`. Le remboursement passe par la fonction, et `failed` ou `pending_manual_review` restent possibles depuis `pending`.

### 13.3 Autres points vérifiés

- **Droits** : `admin_refund_purchase` est SECURITY DEFINER avec `search_path` vide, `REVOKE` aux clients, `service_role` seul, avec auto-contrôle. Les routes du lot exigent toutes `getActiveAdminId`, valident l'UUID et utilisent des schémas Zod `strict`. Leurs 500 sont fixes, et leurs 409 sont rédigés par nous. [CONFIRMÉ]
- **Reveal** : rate limit en échec fermé, audit **avant** le renvoi (en cas d'échec : 500 et aucun code), l'audit ne contient que les identifiants des codes, `no-store`. [CONFIRMÉ]
- **`GET /api/admin/refunds`** : colonnes explicites (ni jeton, ni lien d'activation, ni référence de paiement), `limit` de 1 à 200. [CONFIRMÉ]
- **Front** :
  - `reveal-codes.tsx` garde les codes dans l'état du composant seulement : aucun `localStorage`, `sessionStorage` ni IndexedDB, et les codes sont effacés à « Masquer » et au démontage. La réponse POST est en `no-store`.
  - La copie dans le presse-papiers est une action volontaire.
  - Aucun `dangerouslySetInnerHTML` dans les trois fichiers ; les erreurs passent par `adminRequest` (messages normalisés).
  - Le remboursement depuis l'onglet Incidents passe par `POST …/refund` (une seule requête : statut, codes et incident).
  - [CONFIRMÉ par lecture et grep]
- **Point d'exploitation (Info)** : rembourser une commande `pending` dont le client est en train de payer libère ses codes. Si le paiement aboutit ensuite, `finalize_purchase` refuse (`refunded`) et le webhook ne relance pas. Le client a payé sans codes : l'admin doit rembourser réellement chez GeniusPay. Éviter de rembourser une commande `pending` de moins de 30 minutes.

### 13.4 Tests

| Test | Résultat |
|---|---|
| Harnais du dev `supabase/tests/security/run.mjs`, avec les corrections de la revue | **151 PASS / 0 FAIL** (144 du dev + 7 ajoutés par la revue ; le test L302-15 est adapté au plafond du montant) |
| Tests ajoutés (REV4-1 à REV4-7) | Montant supérieur au total refusé ; réparation d'une commande remboursée déjà payée (code `refunded`, lien conservé) ; `paid → failed` refusé ; remboursement prestataire avec admin nul (acheteur et date de vente conservés) ; `refunded → failed` refusé ; demande client sans admin refusée ; garde interne (`forbidden`) avec GRANT rétabli |
| `s4admin.mjs` (mises à jour admin sur `purchases`) | **8 PASS / 0 FAIL** |
| `tsc --noEmit` ; `eslint` (webhook GeniusPay, `gift-code-mask.ts`) | code 0 ; code 0 |
| Non vérifié | Concurrence réelle (deux connexions) des transitions de remboursement : analysée, pas exécutée ; webhook `payment.refunded` en HTTP réel (format de l'événement GeniusPay, présence de `reference`) ; rendu du front. La copie `round4.block.mjs` du harnais n'a pas été resynchronisée : `run.mjs` fait foi. |

### 13.5 Verdict final pour la branche

**Vulnérabilités (par sévérité)**
- Critique : aucune sur la branche (S1, le jeton GitHub, reste ouvert hors branche).
- Élevée : aucune ouverte.
- Moyenne : L4-01, L4-02, L4-05, L4-06 et L4-08 (tous corrigés) ; **E1** (remise en vente par l'édition d'un code) : ouvert sur cette branche, couvert par la branche `fix/gift-codes-dedup-search-dates`.
- Faible : L4-03, L4-04 (restants) ; L4-07 (corrigé) ; les résiduels des lots précédents.

**Points de conformité RGPD**
- Les affichages de codes sont journalisés (admin, commande, date, identifiants) : bonne traçabilité. À inscrire dans la durée de conservation de `audit_logs`.
- La conservation de l'acheteur sur les codes remboursés est justifiée par la lutte contre la fraude (intérêt légitime) et doit suivre la même durée que les données de commande.
- Le motif de remboursement (`admin_note`) peut contenir des données personnelles : il relève du même registre que `payment_incidents`.

**Bloquants pour la mise en production**
- **Aucun bloquant de sécurité sur le code et les migrations de la branche. Verdict final : GO**, sous conditions :
  1. Les conditions des sections 7, 11.7 et 12.8 (ordre de déploiement, précisions de la section 12.6, recettes).
  2. **Ne pas exposer l'édition des codes sans le garde-fou de revente** : déployer `trg_gift_codes_guard_resale` (branche `fix/gift-codes-dedup-search-dates`) dans le même lot, ou au plus tôt. Sinon, interdire côté route `PUT /api/admin/codes/[id]` le passage `sold`/`refunded` → `available`/`reserved`.
  3. Avant `101000` : vérifier que `audit_logs` contient l'historique des statuts (L4-02) et faire la sauvegarde, car la réparation est irréversible.
  4. Recette : remboursement d'une commande livrée (code `refunded`, plus jamais proposé) ; remboursement d'une commande en revue manuelle (code de retour en stock) ; demande client approuvée puis traitée ; « Afficher les codes » (audit présent, 31e appel → 429) ; webhook GeniusPay `payment.refunded` sur une commande de test.

**Actions du PO**
1. Décider de l'ordre de fusion avec `fix/gift-codes-dedup-search-dates` (condition 2).
2. Valider l'application de `101000` après la vérification de `audit_logs` (condition 3).
3. Planifier L4-03 et L4-04 (inventaire masqué et retrait de la lecture directe de `gift_codes.code`).
4. Rappels : investigation S2, registre RGPD (`audit_logs`, `payment_incidents`, `admin_note`), suppression de `/api/mail/send`, révocation du jeton GitHub (S1).

**Prochaines étapes / agent suivant**
- dev-backend-data : mise à jour des exemples de masquage (2.7), L4-03, synchronisation de `round4.block.mjs`.
- architecte-tech-lead : plan de fusion avec la branche de déduplication (garde-fou de revente).
- devops-sre : vérification de `audit_logs`, déploiement selon les sections 4 et 12.6.
- qa-engineer : recette de la condition 4.
- chef-de-projet-agile : comité go / no-go final.

### 13.6 Fichiers modifiés par la revue (quatrième lot)

| Fichier | Modification |
|---|---|
| `supabase/migrations/20261203101000_admin_refund_purchase.sql` | L4-01 (codes `reserved` d'une commande livrée → `refunded`) ; L4-02 (réparation : commandes déjà payées exclues, leurs codes `reserved` → `refunded`) ; L4-06 (`p_admin_id` facultatif, sauf pour une demande client) ; L4-07 (garde d'appelant, montant plafonné, acheteur conservé) ; L4-08 (trigger : plus de sortie admin de `paid`/`refunded`) |
| `src/app/api/webhooks/geniuspay/route.ts` | L4-06 : `payment.refunded` passe par `admin_refund_purchase` |
| `src/lib/gift-code-mask.ts` | L4-05 : au moins 8 caractères cachés, masquage complet jusqu'à 9 caractères |
| `supabase/tests/security/run.mjs` | Fixture « commande payée à la main puis remboursée », tests REV4-1 à REV4-7, L302-15 adapté |
| `docs/06-securite/revue-correctifs-s2-s5.md` | Cette section |
