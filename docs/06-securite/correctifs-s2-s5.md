# Correctifs de sécurité S2 à S5

- Date : 03/12/2026
- Auteur : dev-backend-data
- Périmètre : worktree `adex-card-security-fix`, branche `fix/finalize-purchase-auth`, construit par-dessus le hotfix `finalize_purchase` (non commité). Aucun commit, aucun push. **Aucune migration appliquée sur Supabase.**
- Références : `PROBLEMES_CONNUS.md` (S2 à S5), `docs/06-securite/revue-correctif-finalize-purchase.md` (F-1 à F-20), `docs/05-qualite/rapport-tests-correctif-finalize-purchase.md`, `docs/06-securite/revue-correctifs-s2-s5.md` (revue de ce lot, second lot de correctifs en section 2.5).

## 1. Synthèse

| # | Problème | Correctif | Statut |
|---|---|---|---|
| S3 | `/api/purchases/[id]` renvoyait les codes à quiconque connaissait l'UUID et les écrivait dans les logs | Preuve d'accès obligatoire : session du propriétaire **ou** jeton invité aléatoire en cookie httpOnly. Plus aucun log de codes. | Corrigé (code + migration) |
| S4 | Un client pouvait insérer une commande `paid`, puis déclencher un email depuis notre domaine | Plus d'insertion ni de suppression client sur `purchases`. Trigger de garde en base. RLS `cart_reservations` en lecture seule. RLS `refund_requests` resserrée. Renvoi d'email protégé et limité. `/api/mail/send` (relais ouvert) réservé aux admins. | Corrigé (code + migration) |
| S5 | Réservation de stock sans limite de quantité ni de durée | Plafonds par commande et par compte, configurables. Durée bornée à 30 min. Purge qui libère les codes **et** clôt les commandes. Purge appelée à chaque checkout et par pg_cron. Quarantaine des réservations illégitimes existantes. | Corrigé (migration + code) |
| S2 | Codes peut-être déjà exposés en production | Script d'investigation en lecture seule et procédure de recherche dans les logs | Outillé. **L'investigation reste à mener** (PO / devops). |
| O-1 | `is_admin()` peut boucler sur la RLS de `users` | Migration `20261203100300` (proposée par la revue) : `is_admin()` en SECURITY DEFINER | Prête, non appliquée |
| R-01 | Un client pouvait changer l'email de son profil et capter des commandes invitées | Migration `20261203100400` (revue) + checkout qui cherche le compte dans `auth.users` | Corrigé (migration + code) |
| R-02 | Bucket `images` : envoi et suppression ouverts à tous | Écriture réservée aux admins actifs, lecture publique conservée ; route d'upload durcie | Corrigé (migration + code) |
| S5-01 | Paiement confirmé après expiration : commande `failed` sans alerte | Réattribution automatique de codes ; à défaut, statut `pending_manual_review`, incident et notification admin | Corrigé (migration + code) |
| S5-02 | Plafonds par compte contournables par comptes invités | Limitation de débit par IP et par email (checkout, création de compte, renvois d'email, vérification) dans Postgres | Corrigé (migration + code) |
| S3-02 | Statut de commande lisible via `/api/payment/verify` | Nouvelle route `/api/purchases/[id]/verify` sous preuve d'accès ; l'ancienne ne révèle plus rien | Corrigé (code) |
| S4-02 | Lien d'activation (secret) copié dans `audit_logs` | Audit dédié de `purchases` sans secrets, historique expurgé, lien purgé après envoi | Corrigé (migration + code) |
| L2-01 à L2-03 | IP usurpable, fail-open, seau « email » piloté par le client | Corrigés par la revue dans `rate-limit.ts` et le checkout (conservés) | Corrigé (revue) |
| L2-04 | Une commande clôturée par un admin était livrée si un paiement arrivait ensuite | Décision admin horodatée ; sans décision explicite, revue manuelle + incident | Corrigé (migration + code) |
| L2-05 | `finalize_purchase` avec `search_path = public` | `search_path` vide, noms qualifiés | Corrigé (migration) |
| L2-07 | Type MIME de l'upload non vérifié | Contrôle des octets de signature (JPEG, PNG, WebP, GIF) | Corrigé (code) |
| L2-09 | `activation_link` conservé indéfiniment dans `purchases` | Effacé après 24 h par la purge (checkout + pg_cron) | Corrigé (migration) |
| L3-01 | Admin bloqué accepté par `/api/admin/geniuspay-payments` | Corrigé par la revue (admin actif), conservé | Corrigé (revue) |
| L3-02 | Rembourser une commande jamais livrée gelait ses codes | Fonction unique `admin_refund_purchase` (codes non livrés détachés et remis en vente, codes livrés jamais revendus), route `POST /api/admin/purchases/[id]/refund`, PATCH `refunded` redirigé, passage direct en `refunded` refusé en base, données existantes réparées | Corrigé (migration + code) |
| L3-04 | Codes cadeaux en clair dans les listes admin | Codes masqués (`ABCD••••WXYZ`) ; affichage complet via `POST /api/admin/purchases/[id]/codes/reveal`, audité et limité à 30/h | Corrigé (code) |
| Remb. | Routes de remboursement appelées par l'interface inexistantes (`approve`, `reject`, `process`) | Routes créées, transitions validées ; `process` passe par `admin_refund_purchase` | Corrigé (code) |

## 2. Détail des correctifs

### 2.1 S3 : lecture des codes par l'UUID

**Conception retenue (hypothèse H1).** Aucune preuve n'existait pour les invités : la page `/success?pid=…` interrogeait `/api/purchases/<pid>` sans authentification. J'ai retenu la solution la plus simple qui ne casse pas le parcours :

1. Au checkout (`POST /api/checkout`), le serveur génère un jeton aléatoire de 256 bits. Il stocke uniquement son SHA-256 dans `purchases.access_token_hash`.
2. La réponse du checkout pose un cookie `adex_order_access` : `httpOnly`, `SameSite=Lax`, `Secure` en production, durée 24 h, **chemin limité à `/api/purchases/<id>`**. Le cookie n'est donc envoyé qu'aux deux routes de cette commande.
3. `GET /api/purchases/[id]` et `POST /api/purchases/[id]/resend-email` acceptent l'appel si :
   - l'utilisateur connecté est le propriétaire (`purchases.user_id`), ou
   - le cookie correspond au hash (comparaison à temps constant) et la commande a moins de 24 h.
   Sinon, la route répond **404**, sans distinguer « inexistant » et « non autorisé ».
4. La réponse ne contient plus `customer_email` ni `customer_name` (minimisation : la page ne les utilisait pas). L'en-tête `Cache-Control: no-store, private` est ajouté.
5. Le `console.log("Purchase lookup:", …)` qui écrivait les codes et les emails est supprimé. Les erreurs ne journalisent que le code d'erreur Postgres.

**Effet sur le parcours.** Dans le même navigateur, le parcours est inchangé (checkout, GeniusPay, retour sur `/success`). Si le client revient dans un autre navigateur (application Wave ou mobile money qui ouvre un navigateur intégré, changement d'appareil, domaine `www` différent de `NEXT_PUBLIC_SITE_URL`), la page affiche un nouvel état « Vos codes sont protégés ». Elle invite à consulter l'email ou l'espace client, au lieu de boucler jusqu'au délai d'attente. Les codes restent envoyés par email (webhook, `verify`).

**Renvoi d'email client** (`/api/purchases/[id]/resend-email`) :
- même preuve d'accès que ci-dessus ;
- commande `paid` uniquement, envoi uniquement à l'adresse enregistrée ;
- limite d'un renvoi toutes les 5 minutes par commande (mise à jour atomique de `purchases.codes_email_last_sent_at`), sinon 429 ;
- contenu HTML échappé (F-13).

### 2.2 S4 : commandes fictives et écritures client

**En base** (migration `20261203100100`) :
- suppression de la policy `purchases_insert_own` ; `REVOKE INSERT, DELETE, TRUNCATE…` sur `purchases` pour `anon` et `authenticated` ; `REVOKE UPDATE` pour `anon` ;
- trigger `trg_guard_purchases_client_writes` (fonction **sans** SECURITY DEFINER, qui lit `current_user`). Pour les rôles `anon` et `authenticated`, il refuse toute insertion et toute suppression. Il refuse aussi tout passage en `paid` ou en `pending`, et toute modification d'une colonne autre que `status` et `updated_at` (montants, `user_id`, `customer_email`, références de paiement, remise, jeton d'accès). Le `service_role` (routes serveur) et les fonctions SECURITY DEFINER (`finalize_purchase`, `checkout_reserve_codes`, `cancel_purchase`, `process_refund`, purge) ne sont pas concernés ;
- `cart_reservations` : la policy `FOR ALL` est remplacée par une policy `SELECT` seule (revue F-3), et les droits d'écriture sont retirés à `anon` et `authenticated` ;
- `refund_requests` : une demande ne peut porter que sur une commande **payée du demandeur**, au statut `pending`, sans champ d'administration prérempli ;
- `purchase_items` : plus aucun droit d'écriture pour `anon`.
- Un auto-contrôle annule la migration si un droit interdit subsiste.

**Dans le code :**
- `PATCH /api/admin/purchases/[id]` refuse désormais `paid` et `pending` (409, avec un message qui renvoie vers « Finaliser » dans l'onglet Paiements GeniusPay, où le paiement est vérifié chez le prestataire). Un passage manuel en `paid` laissait les codes en `reserved` : la purge les libérait ensuite et ils pouvaient être **revendus**. Le message d'erreur Postgres n'est plus renvoyé au client.
- Renvoi d'email admin : contrôle `is_blocked`, validation de l'UUID, HTML échappé, log sans détail.
- **`/api/mail/send` était un relais d'email ouvert** (constat nouveau). Sans authentification, il envoyait n'importe quel email depuis le domaine de la boutique. Il acceptait aussi des `attachments` nodemailer, capables de lire un fichier du serveur ou de récupérer une URL. Aucune page ne l'appelle. Il est désormais réservé aux admins actifs : un seul destinataire, sujet et corps bornés, **pièces jointes refusées** (schéma `strict`). Le PO peut aussi décider de le supprimer.

### 2.3 S5 : réservation de stock abusive

**Paramètres** (`public.app_settings`, modifiables à chaud par SQL, bornés en base) :

| Clé | Défaut | Bornes | Rôle |
|---|---|---|---|
| `reservation_duration_minutes` | 30 (l'ancien 32 est ramené à 30) | 10 à 30 | Durée de réservation exclusive |
| `max_quantity_per_item` | 10 | 1 à 100 | Codes d'un même produit par commande |
| `max_items_per_order` | 10 | 1 à 100 | Codes au total par commande |
| `max_active_checkouts_per_user` | 3 | 1 à 20 | Commandes en attente de paiement par compte |
| `max_active_reserved_codes_per_user` | 10 | 1 à 200 | Codes réservés simultanément par compte |

Exemple : `UPDATE public.app_settings SET value = '5' WHERE key = 'max_quantity_per_item';`. Une valeur non numérique donne la valeur par défaut, une valeur hors bornes est ramenée dans les bornes.

**`checkout_reserve_codes`** (signature inchangée, `service_role` uniquement) :
- les articles et les quantités (entiers de 1 à N) sont validés **avant** toute écriture (erreurs `invalid_items`, `quantity_limit_exceeded`) ;
- un verrou consultatif par utilisateur (`pg_advisory_xact_lock`) empêche de dépasser les plafonds avec des requêtes concurrentes ;
- les plafonds par compte sont vérifiés (`too_many_reservations`, `reservation_quota_exceeded`) ;
- un code rattaché à une commande payée n'est jamais réattribué ;
- les codes en clair ne figurent plus dans la valeur de retour (F-15 / R-10).

**`purge_expired_reservations`** :
- supprime les réservations expirées ; le trigger existant remet alors les codes en `available` ;
- passe en `failed` les commandes `pending` qui n'ont plus aucune réservation active (elles ne pouvaient plus être finalisées de toute façon) ;
- est réservée au `service_role` (elle était ouverte à `anon`, F-16) ;
- est appelée : au début de chaque checkout (dans la RPC **et** dans la route, avant le contrôle de `stock_available`, ce qui évite un stock affiché à 0 à cause de réservations abandonnées) et toutes les 5 minutes par pg_cron, si l'extension est active (planification créée par la migration).

**Quarantaine.** Les réservations existantes dont `expires_at` dépasse maintenant + 120 min (ancien maximum, donc forcément écrites par un client via l'ancienne policy) sont copiées dans `public.security_quarantine_cart_reservations`. Cette table est fermée aux rôles clients. Ces réservations sont ensuite expirées pour libérer le stock.

**Route `/api/checkout`** : bornes de cohérence côté Zod (quantité ≤ 100, ≤ 100 lignes). Les nouvelles erreurs SQL sont traduites en messages clairs (400 / 429). L'écriture du jeton, du lien d'activation et de la remise se fait désormais en une seule mise à jour. Si elle échoue, la réservation est annulée au lieu d'être ignorée silencieusement.

### 2.4 S2 : investigation

`supabase/sql/investigation_s2_exposition_codes.sql` (lecture seule, `BEGIN TRANSACTION READ ONLY … ROLLBACK`) :
0. état actuel des droits (RPC, vues, policies) ;
1. commandes `paid` sans référence GeniusPay ni Stripe ;
2. commandes `paid` avec un moyen de paiement hors liste ;
3. commandes `paid` incohérentes (aucune ligne, montant ≠ somme des lignes − remise, montant < 200) ;
4. audit : commandes **créées** avec un statut autre que `pending` ou par un JWT client ;
5. audit : passages en `paid` faits avec le JWT d'un compte non admin ;
6. audit : passages en `paid` manuels par un admin (risque de double attribution) ;
7. codes `sold` sans commande payée ;
8. un même code dans plusieurs commandes payées (double vente) ;
9. codes vendus à un autre compte que l'acheteur ;
10. réservations suspectes et codes `reserved` orphelins ;
11. comptes qui accumulent des commandes non payées ;
12. demandes de remboursement sur la commande d'un autre ;
13. périmètre des codes `available` antérieurs au hotfix (potentiellement lus via `available_gift_codes`) ;
14. (après migration) contenu de la quarantaine.

Le script n'affiche jamais un code complet (4 derniers caractères seulement). La fin du fichier indique où chercher dans les logs : API Gateway et Log Explorer (`/rest/v1/available_gift_codes`, `/rest/v1/rpc/finalize_purchase`, `/rest/v1/rpc/checkout_reserve_codes`, `/rest/v1/vw_*`, `POST /rest/v1/purchases`, `POST|PATCH /rest/v1/cart_reservations`), logs Postgres et logs Netlify. **Les logs Netlify antérieurs à ce correctif contiennent des codes en clair** (ancien `console.log`) : il faut en restreindre l'accès, puis les purger après extraction.

### 2.5 Second lot (suite de la revue du 03/12/2026)

**R-02 : bucket Storage `images`** (migration `20261203100500`). Les policies « Allow authenticated uploads » et « Allow authenticated deletes » acceptaient `anon`. Elles sont remplacées par `images_admin_insert`, `images_admin_update` et `images_admin_delete`, limitées à `public.is_admin()` (admin non bloqué). La lecture publique (« Allow public read access ») est conservée : le site affiche les images des produits et des catégories. L'upload de l'application passe par `/api/admin/upload` avec la session de l'admin, il continue donc de fonctionner. Cette route est aussi durcie : contrôle `is_blocked` ; extension déduite du type MIME (et non du nom de fichier fourni) ; dossier limité à un segment sûr (`categories`, `products`…, pas de `..`) ; suppression limitée aux chemins `<dossier>/<uuid>.<ext>` ; plus aucun détail d'erreur dans les logs. Cette migration dépend de `20261203100300` (`is_admin()`).

**S5-01 : paiement après expiration de la réservation** (migration `20261203100600`). `finalize_purchase` (toujours réservée au `service_role`, gardes 1 à 3 inchangées) accepte désormais une commande `pending`, `failed` ou `pending_manual_review`, puisqu'elle n'est appelée qu'après vérification du paiement chez le prestataire :
1. pour chaque ligne, elle reprend le code initial s'il est encore libre, sinon elle prend un autre code disponible du même produit (`FOR UPDATE SKIP LOCKED`, jamais un code d'une commande payée ou remboursée) ;
2. si tous les codes sont trouvés : la commande passe en `paid` et les codes en `sold`, la ligne `purchase_items` est mise à jour en cas de remplacement, et un incident résolu est tracé (`late_payment_same_codes` ou `late_payment_reallocated`) ;
3. sinon, aucun code n'est attribué. La commande passe en `pending_manual_review` (statut existant, visible dans l'admin) et la référence de paiement est enregistrée. Un incident `late_payment_no_stock` est ouvert dans `public.payment_incidents` (un seul par commande) et chaque admin reçoit une notification `manual_review_required` (une seule par incident). La fonction **retourne** `{status: "pending_manual_review", codes: []}` sans lever d'exception, pour que l'incident soit bien enregistré.

L'admin réapprovisionne puis relance « Finaliser » (onglet Paiements GeniusPay), ce qui livre les codes, envoie l'email et clôt l'incident. Il peut aussi rembourser. Les appelants ont été adaptés : webhooks GeniusPay et Stripe (réponse 200, plus de boucle de relances, pas d'email de codes), vérification de paiement (`pending_manual_review`), remédiation admin (409 « Stock insuffisant »). La page `/success` affiche « Paiement reçu, commande en cours de traitement ». Une commande `refunded` n'est jamais refinalisée et ne provoque plus de boucle de relances du webhook.

**S5-02 : limitation de débit** (migration `20261203100700`, `src/lib/rate-limit.ts`). Il s'agit de compteurs à fenêtre fixe dans Postgres (`public.rate_limit_counters`, fonction `rate_limit_hit`, `service_role` seul), sans service payant. Les identifiants sont hachés (SHA-256) avant d'être stockés : ni IP ni email en clair. L'IP est lue dans `x-nf-client-connection-ip` (Netlify), avec `x-real-ip` puis `x-forwarded-for` en repli.

| Seuil (modifiable dans `RATE_LIMITS`) | Valeur |
|---|---|
| Checkouts par IP | 10 / 10 min |
| Checkouts par email client | 5 / 10 min |
| Comptes invités créés par IP | 3 / heure |
| Renvois d'email client par IP | 10 / heure (en plus d'un renvoi / 5 min par commande) |
| Renvois d'email admin par admin | 30 / heure |
| `/api/mail/send` par admin | 20 / heure (avec journalisation de l'auteur et du domaine destinataire, S4-01) |
| Vérifications de paiement par IP | 30 / 10 min |

En cas de dépassement, la route répond 429. Si la base répond une autre erreur, elle répond 503 (échec fermé). Si la fonction n'existe pas encore (code déployé avant la migration), l'appel passe et l'événement est journalisé : cela évite de bloquer les ventes pendant le déploiement.

**Recherche du compte invité** (recommandation R-01). Le checkout invité retrouve le compte existant via `public.find_auth_user_id_by_email()` (SECURITY DEFINER, `service_role` seul), qui lit `auth.users`, insensible à la casse et aux espaces, au lieu de `public.users.email`. L'email saisi est normalisé (minuscules, sans espaces) : « Client@x » retrouve « client@x », et `createUser` ne tombe plus en 500.

**S3-02 : statut via la vérification de paiement.** La logique est factorisée dans `src/lib/payments/verify-purchase.ts` (l'email de confirmation y est désormais attendu, F-14). La nouvelle route `GET /api/purchases/[id]/verify?reference=…` est couverte par le cookie invité (chemin `/api/purchases/<id>`) et exige la même preuve d'accès, avec un 404 uniforme. L'ancienne route `/api/payment/verify` est gardée pour les pages chargées avant le déploiement : elle vérifie et finalise toujours, mais répond systématiquement `202 {status: "processing"}`, sans rien révéler. La page `/success` appelle la nouvelle route. **S3-03** (cookie `Strict` / `secure` en dur) n'est pas appliqué, conformément à la revue : à tester d'abord dans les navigateurs intégrés.

**S4-02 : secrets dans l'audit** (migration `20261203100800`). Le trigger `trg_audit_purchases` utilise désormais `fn_audit_purchases()`, qui retire `activation_link` et `access_token_hash` et les remplace par les booléens `activation_link_present` et `access_token_present`. `fn_audit_log` n'est pas modifiée : même principe que l'audit dédié de `gift_codes` sur la branche du PO, donc sans conflit. Dans l'historique, la valeur des liens existants est remplacée par `[redacted]`. Ce changement est irréversible, et c'est voulu. Les webhooks remettent `purchases.activation_link` à NULL après l'envoi de l'email d'activation.

**S5-03 (hygiène, même migration)** : quand une réservation est libérée, `sold_to_user_id` est remis à NULL.

### 2.6 Troisième lot (revue du 03/12/2026, section 11)

Les corrections de la revue (L2-01 : IP lue dans l'en-tête Netlify puis dans l'entrée la plus à droite de `x-forwarded-for`, validée par `net.isIP` ; L2-02 : échec fermé, avec l'interrupteur d'urgence `RATE_LIMIT_FAIL_OPEN_IF_MISSING` ; L2-03 : seau `checkout:user` pour un compte connecté) sont conservées telles quelles dans `src/lib/rate-limit.ts` et `src/app/api/checkout/route.ts`.

**L2-04 : décision admin avant livraison** (migration `20261203100900`). Le trigger de garde horodate désormais chaque changement de statut fait par un admin connecté : `purchases.status_set_by_admin_at` et `status_set_by_admin_id`. Ces colonnes sont posées par le trigger après le contrôle des colonnes protégées ; l'admin ne peut ni les écrire ni les effacer. `finalize_purchase` reçoit un 4e paramètre `p_admin_decision boolean DEFAULT false` :

| Statut au moment du paiement confirmé | Webhook / vérification (`p_admin_decision = false`) | « Finaliser » admin (`p_admin_decision = true`) |
|---|---|---|
| `pending` | livraison (ou réattribution, ou revue si pas de stock) | idem |
| `failed` posé par la purge, `cancel_purchase` ou Stripe | livraison automatique (S5-01) | idem |
| `failed` ou `pending_manual_review` **posé par un admin** | **pas de livraison** : `pending_manual_review`, incident `paid_after_admin_decision`, notification | livraison, incident clos |
| `pending_manual_review` posé par `finalize_purchase` (pas de stock) | nouvelle tentative de livraison | idem |
| `refunded` ou `paid` | refus (`purchase_not_pending`) | refus |

Seule la remédiation admin (`PATCH /api/admin/geniuspay-payments`, action `finalize`) passe `p_admin_decision: true`. Pour empêcher définitivement une livraison, l'admin rembourse (`refunded`).

**L2-05.** `finalize_purchase` a désormais `SET search_path = ''`. Tous les objets sont qualifiés (`public.…`), et les fonctions natives sont résolues par `pg_catalog`, qui est toujours consulté en premier. L'ancienne signature `(uuid, text, text)` est supprimée : il ne reste qu'**une seule surcharge** `(uuid, text, text, boolean)`, réservée au `service_role`, ce que vérifie l'auto-contrôle. Les appels existants (arguments nommés, sans le 4e) restent valides.

**L2-07 : octets des images.** `/api/admin/upload` lit les 16 premiers octets et refuse (400 « File content does not match its type ») tout fichier dont la signature ne correspond pas au type déclaré : JPEG `FF D8 FF`, PNG `89 50 4E 47 0D 0A 1A 0A`, GIF `GIF87a`/`GIF89a`, WebP `RIFF….WEBP`. Un HTML ou un SVG étiqueté `image/png` est donc refusé.

**L2-09.** `purge_expired_reservations` efface aussi `purchases.activation_link` sur les commandes de plus de 24 h. Elle s'exécute au début de chaque checkout et toutes les 5 min avec pg_cron, et une fois à l'application de la migration.

**Incidents : colonnes de clôture.** `payment_incidents` reçoit `resolved_by` (admin) et `admin_note` (2 000 caractères au plus), ainsi que le nouveau type `paid_after_admin_decision`.

#### Contrat des routes admin des incidents de paiement

Les deux routes sont réservées aux **admins actifs** : session Supabase, `role = admin`, `is_blocked = false`. Sinon, la réponse est `403 {"error":"Forbidden"}`. Toutes les réponses portent `Cache-Control: no-store, private`. Les lectures et écritures passent par le `service_role`, car la table n'accorde aucune écriture aux rôles clients.

`GET /api/admin/payment-incidents?status=open|resolved|all&limit=50&offset=0`
- Paramètres : `status` vaut `open` par défaut ; `limit` est compris entre 1 et 100 (50 par défaut) ; `offset` vaut au moins 0. Une valeur invalide donne `400`.
- Réponse `200` :
  ```json
  {
    "data": [{
      "id": "uuid", "purchase_id": "uuid",
      "kind": "late_payment_no_stock | paid_after_admin_decision | late_payment_reallocated | late_payment_same_codes",
      "status": "open | resolved", "payment_reference": "string|null", "missing_codes": 0,
      "details": { "previous_status": "…", "…": "…" }, "admin_note": "string|null",
      "resolved_at": "iso|null", "resolved_by": "uuid|null", "created_at": "iso",
      "purchase": { "id": "uuid", "status": "pending_manual_review", "total_amount": 5000,
                    "payment_method": "…", "customer_name": "…", "customer_email": "…",
                    "customer_phone": "…", "geniuspay_reference": "…", "created_at": "iso" }
    }],
    "count": 1
  }
  ```
  Le tri est du plus récent au plus ancien. `count` est le total pour le filtre, ce qui sert à la pagination.
- Erreurs : `400` (paramètres), `403`, `500` (`{"error":"Internal error"}`, sans détail).

`PATCH /api/admin/payment-incidents/{id}`
- Corps (schéma strict) : `{"status":"resolved","admin_note":"texte facultatif (≤ 2000)"}`.
- Effet : clôt un incident **ouvert** (`resolved_at = now`, `resolved_by =` l'admin). **La commande n'est pas modifiée** : pour livrer, utiliser « Finaliser » (qui clôt aussi l'incident) ; pour rembourser, passer par le flux de remboursement ou le statut `refunded`. Clore sert à classer un incident traité hors application, par exemple un remboursement fait chez GeniusPay.
- Réponse `200` : `{"data":{"id","purchase_id","kind","status":"resolved","admin_note","resolved_at","resolved_by"}}`.
- Erreurs : `400` (identifiant, JSON ou corps invalide), `403`, `404` (incident inconnu), `409` (`{"error":"Incident déjà clos"}`), `500`.

Le front (onglet incidents, développé en parallèle) affiche les incidents ouverts. Il propose « Finaliser » (route GeniusPay existante, qui répond `409` « Stock insuffisant » tant que le stock manque) et « Clore avec note ».

### 2.7 Quatrième lot (revue du 03/12/2026, section 12)

La correction de la revue L3-01 (`/api/admin/geniuspay-payments` réservé aux admins actifs, erreurs non divulguées) est conservée. Seul le masquage des codes y a été ajouté.

**L3-02 : un seul chemin de remboursement** (migration `20261203101000`, `src/lib/admin-refund.ts`). La fonction `public.admin_refund_purchase(p_purchase_id, p_admin_id, p_reason, p_refund_request_id, p_amount)` est SECURITY DEFINER, avec un `search_path` vide, réservée au `service_role`, et verrouille la commande (`FOR UPDATE`).

| Statut avant | Effet sur les codes | `released_codes` |
|---|---|---|
| `paid` (livrée) | codes `sold` → `refunded`, **jamais remis en vente** ; les liens `purchase_items` sont conservés (historique) | 0 |
| `pending`, `failed`, `pending_manual_review` (jamais livrée) | réservations supprimées ; chaque code lié est **détaché** (`purchase_items.gift_code_id = NULL`) et remis `available` s'il était réservé pour cette commande. Un code déjà vendu à un autre client est seulement détaché. | nombre de lignes détachées |
| `refunded` | refus (`purchase_already_refunded` → 409) | — |

Dans tous les cas :
- la commande passe en `refunded`, horodatée comme décision admin ;
- les incidents ouverts sont clos (`resolved_by` = l'admin, `admin_note` = le motif, ou « Commande remboursée ») ;
- les demandes de remboursement `pending` ou `approved` de la commande passent en `processed` ;
- le client reçoit une notification `purchase_refunded` ;
- une entrée `audit_logs` (`table_name = 'admin_refund'`, `actor_id` = l'admin) trace le statut précédent, si la commande était livrée, les codes libérés ou remboursés et le motif.

Le trigger de garde refuse désormais aussi le passage **direct** en `refunded` par un admin connecté. `PATCH /api/admin/purchases/[id]` avec `status: "refunded"` appelle donc la même fonction : il n'y a qu'un seul comportement. La migration **répare l'existant** : les codes non livrés encore liés à des commandes déjà remboursées sont détachés, et remis en stock s'ils étaient réservés. Un code livré puis remboursé (statut `refunded`) n'est pas touché. La requête 8 du script S2 ne compte plus une commande remboursée jamais livrée comme une vente : la colonne `nature` distingue `double_vente` (au moins 2 commandes payées) de `a_verifier`.

**L3-04 : masquage des codes** (`src/lib/gift-code-mask.ts`). Le masquage s'applique dans le **même champ** (`purchase_items[].gift_code.code`) des réponses de :
- `GET /api/admin/geniuspay-payments` (`db_purchase`) ;
- `GET /api/admin/purchases` ;
- `GET /api/admin/purchases/[id]` ;
- `GET /api/admin/clients/[id]`.

Règle : au plus 4 caractères au début et 4 à la fin, jamais plus de la moitié du code ; un code de moins de 8 caractères est entièrement masqué. Exemples : `ABCD-EFGH-IJKL-MNOP` → `ABCD••••MNOP`, `ABCDEFGHIJKL` → `ABC••••JKL`, `ABCDEFGH` → `AB••••GH`, `ABC123` → `••••••`. Les emails envoyés aux clients ne changent pas. Ces trois routes `purchases` et `clients` exigent aussi désormais un admin **actif**, et ne renvoient plus `error.message`.

#### Contrat des routes du quatrième lot

Toutes les routes ci-dessous sont réservées aux **admins actifs** (`getActiveAdminId` : session, `role = admin`, `is_blocked = false`). Sinon, la réponse est `403 {"error":"Forbidden"}`. Un identifiant non UUID donne `400 {"error":"Invalid id"}`. Les erreurs 500 renvoient un message fixe, sans détail technique. Les messages 409 sont rédigés en français et peuvent être affichés tels quels.

`POST /api/admin/purchases/{id}/refund`
- Corps : `{}`, vide, ou `{"reason": "…"}` (texte de 2000 caractères au plus, schéma strict).
- `200` : `{"purchase_id":"uuid","status":"refunded","released_codes":0}`.
- `404` `{"error":"Commande introuvable"}` ; `409` `{"error":"Commande déjà remboursée"}` ; `400` `{"error":"Requête invalide"}`.

`PATCH /api/admin/purchases/{id}` avec `{"status":"refunded","reason"?: "…"}`
- Même fonction et mêmes erreurs (404, 409, 400).
- `200` : `{"success":true,"purchase_id":"uuid","status":"refunded","released_codes":0,"refunded_codes":0,"delivered":false}`.
- Les autres statuts sont inchangés : `failed` et `pending_manual_review` → `{"success":true}` ; `paid` et `pending` → 409.

`POST /api/admin/purchases/{id}/codes/reveal` (sans corps)
- `200` : `{"codes":[{"id":"uuid du code","code":"ABCD-EFGH-IJKL-MNOP","product_name":"Google Play 5000 FCFA"}]}`. La liste est vide si la commande n'a plus de code lié (remboursée jamais livrée).
- Limite : **30 appels par heure et par admin**. Au-delà, `429` `{"error":"Trop d'affichages de codes. Réessayez plus tard."}` ; `503` si la base de limitation est indisponible (échec fermé).
- Audit : chaque appel crée une entrée `audit_logs` **avant** le renvoi des codes (`table_name = 'gift_code_reveal'`, `record_id` = commande, `actor_id` = admin, date, nombre et identifiants des codes, **jamais les codes**). Si l'audit échoue, la réponse est 500 et aucun code n'est renvoyé.
- `404` `{"error":"Commande introuvable"}`.
- Réponse en `Cache-Control: no-store, private`. Le front ne doit pas garder ces codes en cache au-delà de l'affichage.

Remboursements à la demande du client (table `refund_requests` : statuts `pending` → `approved` → `processed`, ou `rejected`). Les routes correspondent aux appels de `src/app/(admin)/admin/page.tsx` et `refund-manager.tsx`, qui ne testent que `res.ok` :

| Route | Corps | Transition | Succès | Erreurs |
|---|---|---|---|---|
| `GET /api/admin/refunds?status=&limit=` | — | — | `200 {"data":[{id, purchase_id, user_id, reason, status, admin_note, amount, created_at, reviewed_at, reviewed_by, user:{email, nom, prenoms}\|null, purchase:{status, total_amount, customer_name, customer_email}\|null}]}` (colonnes explicites, aucun `select("*")`), du plus récent au plus ancien ; `status` facultatif (`pending`, `approved`, `rejected`, `processed`) ; `limit` de 1 à 200 (100 par défaut) | 400 (paramètres) |
| `POST /api/admin/refunds/{id}/approve` | aucun | `pending` → `approved` | `200 {"data":{id, status:"approved", reviewed_at, reviewed_by}}` | 404 demande inconnue ; 409 si elle n'est pas `pending`, ou si la commande est déjà remboursée |
| `POST /api/admin/refunds/{id}/reject` | `{"admin_note": "…"}` (1 à 2000 caractères, **obligatoire**) | `pending` ou `approved` → `rejected` | `200 {"data":{id, status:"rejected", admin_note, reviewed_at, reviewed_by}}` | 400 note absente ; 404 ; 409 si déjà rejetée ou traitée |
| `POST /api/admin/refunds/{id}/process` | aucun, ou `{"amount": number > 0}` (montant remboursé ; le total de la commande par défaut) | `approved` → `processed`, **commande → `refunded` via `admin_refund_purchase`** | `200 {"data":{id, status:"processed", purchase_id, released_codes}}` | 404 ; 409 « La demande doit être approuvée avant d'être traitée » ou « Commande déjà remboursée » |

Toutes les transitions sont conditionnées en base (`UPDATE … WHERE status = …`), ce qui garantit l'absence de double traitement concurrent. `process` revérifie le statut de la demande sous verrou, dans la fonction SQL. Le versement de l'argent se fait **hors application** (GeniusPay ou mobile money) : ces routes enregistrent le remboursement, elles ne déclenchent pas de virement.

## 3. Fichiers touchés

| Fichier | Nature |
|---|---|
| `supabase/migrations/20261203100000_purchase_access_token.sql` | Nouveau (S3) |
| `supabase/migrations/20261203100100_restrict_client_writes_purchases.sql` | Nouveau (S4) |
| `supabase/migrations/20261203100200_reservation_limits_and_expiry.sql` | Nouveau (S5) |
| `supabase/migrations/20261203100300_is_admin_security_definer.sql` | Nouveau, écrit par la revue (O-1), inchangé |
| `supabase/migrations/20261203100400_users_email_client_guard.sql` | Nouveau, écrit par la revue (R-01), inchangé |
| `supabase/migrations/20261203100500_storage_images_admin_only.sql` | Nouveau (R-02) |
| `supabase/migrations/20261203100600_late_payment_reallocation.sql` | Nouveau (S5-01) |
| `supabase/migrations/20261203100700_rate_limit_and_guest_lookup.sql` | Nouveau (S5-02, recherche du compte invité) |
| `supabase/migrations/20261203100800_audit_purchases_redaction.sql` | Nouveau (S4-02, S5-03) |
| `supabase/migrations/20261203100900_admin_decision_and_hardening.sql` | Nouveau (L2-04, L2-05, L2-09, colonnes de clôture des incidents) |
| `supabase/migrations/20261203101000_admin_refund_purchase.sql` | Nouveau (L3-02 : fonction de remboursement, trigger de garde, réparation des données) |
| `src/lib/admin-refund.ts` | Nouveau : appel unique de `admin_refund_purchase` et traduction des erreurs |
| `src/lib/gift-code-mask.ts` | Nouveau : masquage des codes (L3-04) |
| `src/app/api/admin/purchases/[id]/refund/route.ts` | Nouveau : remboursement admin |
| `src/app/api/admin/purchases/[id]/codes/reveal/route.ts` | Nouveau : affichage audité des codes |
| `src/app/api/admin/refunds/route.ts` | Réécrit : admin actif, email du demandeur, filtre, plus de `error.message` |
| `src/app/api/admin/refunds/[id]/approve/route.ts`, `…/reject/route.ts`, `…/process/route.ts` | Nouveaux : flux des demandes de remboursement |
| `src/app/api/admin/purchases/route.ts`, `src/app/api/admin/clients/[id]/route.ts` | Admin actif, codes masqués, plus de `error.message` |
| `supabase/tests/security/round4.block.mjs` | Nouveau : tests du quatrième lot (inclus dans `run.mjs`) ; `run.mjs`, `round3.block.mjs` (L204-8) et `s4admin.mjs` (S4-8) adaptés au passage en `refunded` désormais réservé à la fonction |
| `supabase/sql/investigation_s2_exposition_codes.sql` | Nouveau (S2) ; requête 13b ajoutée par la revue ; requêtes 13c (R-01) et 15 (incidents) ajoutées |
| `src/lib/purchase-access.ts` | Nouveau : jeton, cookie, contrôle d'accès, `escapeHtml` |
| `src/lib/rate-limit.ts` | Nouveau : limitation de débit (S5-02) ; L2-01 et L2-02 corrigés par la revue ; ajout de `adminRevealPerAdmin` (30/h) |
| `src/lib/admin-auth.ts` | Nouveau : contrôle « admin actif » |
| `src/app/api/admin/payment-incidents/route.ts` | Nouveau : liste des incidents (GET) |
| `src/app/api/admin/payment-incidents/[id]/route.ts` | Nouveau : clôture d'un incident (PATCH) |
| `src/lib/payments/verify-purchase.ts` | Nouveau : vérification GeniusPay partagée (S3-02, S5-01) |
| `src/app/api/purchases/[id]/route.ts` | Preuve d'accès, plus de log, réponse minimisée ; S3-01 corrigé par la revue (inchangé depuis) |
| `src/app/api/purchases/[id]/verify/route.ts` | Nouveau : vérification sous preuve d'accès (S3-02) |
| `src/app/api/payment/verify/route.ts` | Route historique : réponse neutre 202, limitation de débit |
| `src/app/api/purchases/[id]/resend-email/route.ts` | Preuve d'accès, cooldown, limitation par IP, HTML échappé |
| `src/app/api/admin/purchases/[id]/resend-email/route.ts` | `is_blocked`, UUID, HTML échappé, limitation par admin |
| `src/app/api/admin/purchases/[id]/route.ts` | Refus de `paid` / `pending`, pas de fuite d'erreur ; admin actif ; `refunded` via `admin_refund_purchase` ; codes masqués (GET) |
| `src/app/api/admin/geniuspay-payments/route.ts` | Gestion de `pending_manual_review` (409), pas de fuite d'erreur, `p_admin_decision: true` (L2-04) ; L3-01 par la revue ; codes masqués (L3-04) |
| `src/app/api/admin/upload/route.ts` | `is_blocked`, extension par MIME, dossier et chemin validés (R-02), signature des octets (L2-07) |
| `src/app/api/mail/send/route.ts` | Admin uniquement, sans pièces jointes, limitation et journalisation |
| `src/app/api/checkout/route.ts` | Jeton et cookie, purge préalable, bornes, erreurs S5, limitation de débit, email normalisé, recherche via `auth.users` ; L2-03 corrigé par la revue (inchangé depuis) |
| `src/app/api/webhooks/geniuspay/route.ts` | `pending_manual_review`, commande remboursée, purge de `activation_link` |
| `src/app/api/webhooks/stripe/route.ts` | Idem |
| `src/app/(public)/success/page.tsx` | États « codes protégés » et « commande en cours de traitement » ; appel de la nouvelle route de vérification |
| `docs/06-securite/correctifs-s2-s5.md` | Ce document |

## 4. Déploiement : ordre à respecter

Ordre ajusté selon la revue (section 11.7, L2-02 et L2-06) et complété pour `20261203100900`. Préalable : le hotfix `20261030120000_lock_finalize_purchase.sql` et son code sont déployés, ou partent dans le même lot (code puis migration).

1. **Sauvegarde / point PITR.**
2. **Exporter les logs** Supabase (API Gateway, Postgres) et Netlify, puis **exécuter `investigation_s2_exposition_codes.sql`** en production, requête par requête (0 à 13c).
3. **Vérifier `is_admin` en production** (`select prosecdef, proconfig from pg_proc where proname = 'is_admin'`), puis appliquer **`20261203100300`** (validation du PO).
4. **Avant le code**, appliquer les migrations additives indispensables au nouveau code :
   - `20261203100000_purchase_access_token.sql`,
   - `20261203100700_rate_limit_and_guest_lookup.sql`. La limitation de débit est en **échec fermé** : sans cette migration, tous les checkouts répondraient 503. Le checkout invité appelle aussi `find_auth_user_id_by_email`.
5. **Déployer le code** de cette branche.
6. **Immédiatement après**, dans la même fenêtre et dans cet ordre :
   - `20261203100600_late_payment_reallocation.sql` (L2-06 : avant le nouveau code, l'ancien code traiterait `pending_manual_review` comme un succès sans codes) ;
   - `20261203100100_restrict_client_writes_purchases.sql` (avant 100900, qui redéfinit son trigger de garde) ;
   - `20261203100200_reservation_limits_and_expiry.sql` (avant 100900, qui redéfinit sa fonction de purge) ;
   - `20261203100900_admin_decision_and_hardening.sql` (le nouveau code envoie `p_admin_decision` depuis la remédiation admin : entre l'étape 5 et cette migration, le bouton « Finaliser » répond 500, faute de fonction à 4 paramètres ; webhooks et vérification ne sont pas touchés) ;
   - `20261203101000_admin_refund_purchase.sql` (**après** 100900, dont il redéfinit le trigger de garde ; le nouveau code appelle `admin_refund_purchase` pour tout remboursement admin : entre l'étape 5 et cette migration, « Rembourser » et `process` répondent 500, sans effet de bord).
7. Puis, dans l'ordre :
   - `20261203100400_users_email_client_guard.sql` (validation du PO),
   - `20261203100500_storage_images_admin_only.sql`,
   - `20261203100800_audit_purchases_redaction.sql`.

   Toutes sont idempotentes et s'annulent si leur auto-contrôle échoue.

   **Redéfinitions successives : ne jamais réappliquer une migration ancienne après une plus récente.**
   - Le trigger de garde de `purchases` est défini par `100100`, redéfini par `100900` (L2-04) puis par `101000` (`refunded` réservé au serveur).
   - `purge_expired_reservations` est définie par `100200` et redéfinie par `100900` (L2-09).
   - `finalize_purchase` est définie par `100600` et redéfinie par `100900`. Réappliquer `100600` après `100900` recréerait une seconde surcharge `(uuid, text, text)` sans L2-04 (revue 12.6) : réappliquer alors `100900` puis `101000`.

   La version finale attendue est toujours celle de la migration la plus récente : en cas de doute, réappliquer `100900` puis `101000`.

   **`supabase db push`** applique tout dans l'ordre des horodatages, en une fois. Il ne respecte donc pas « 100000 et 100700 avant le code, 100600 juste après » (revue 12.6). Pour suivre cette procédure, appliquer les fichiers un par un (SQL Editor ou `psql`). À défaut, un `db push` complet **juste après** le déploiement du code reste acceptable : le checkout répond 503 pendant quelques minutes et la fenêtre L2-06 est minimale. Avant 100900 et 101000, vérifier qu'aucun admin n'est en train de « Finaliser » ou de « Rembourser ».
8. Relancer les requêtes 14 (quarantaine) et 15 (incidents) du script S2. Contrôle des policies Storage (revue L2-08) : `select policyname, cmd, roles, qual, with_check from pg_policies where schemaname='storage' and tablename='objects';`.
9. Si pg_cron n'est pas activé : l'activer, puis lancer `SELECT cron.schedule('purge-expired-reservations', '*/5 * * * *', 'SELECT public.purge_expired_reservations();');` et vérifier avec `select * from cron.job`.
10. Contrôles avec la clé anon :
    - `POST /rest/v1/purchases` → 401/403 ;
    - `rpc/finalize_purchase` et `rpc/rate_limit_hit` → refusés ;
    - envoi d'un fichier dans le bucket `images` → refusé ;
    - `GET` d'une image publique → 200 ;
    - `curl -H "x-nf-client-connection-ip: 1.2.3.4"` × 11 sur le checkout → 429 (l'en-tête doit être écrasé par Netlify, L2-01).

Chaque migration contient en commentaire son plan de retour arrière. Revenir sur S4, S5, R-01, R-02 ou L2-04 rouvre la faille correspondante : préférer ajuster les paramètres (`app_settings`, `RATE_LIMITS`).

## 5. Tests exécutés (03/12/2026, Node v26.12.1)

| Test | Résultat |
|---|---|
| `npx tsc --noEmit` | OK, code 0 (quatrième lot ; `supabase/tests` exclu de `tsconfig.json` par un autre agent : ces scripts s'exécutent avec `node --experimental-strip-types`) |
| `eslint` sur les 15 fichiers TS modifiés ou ajoutés (second lot), puis sur les fichiers du troisième lot (`admin-auth.ts`, routes `payment-incidents`, upload, geniuspay-payments, `rate-limit.ts`, checkout) | 0 erreur ; seuls 2 avertissements antérieurs (`success/page.tsx` : `totalAmount`, `accentHex`) |
| `npx eslint .` (projet) | 0 erreur, 78 avertissements au quatrième lot (70 avant). Les 8 nouveaux sont dans des fichiers front modifiés en parallèle par un autre agent ; mes fichiers n'en ajoutent aucun (seuls 2 `any` préexistants dans `admin/purchases/route.ts`) |
| `next build --webpack` (variables factices) | OK, code 0, 53 pages, nouvelle route `/api/purchases/[id]/verify` générée |
| `npm run build` (Turbopack) | Non relancé au second lot. Au premier lot : **échec d'environnement** (jonction `node_modules` du worktree), sans lien avec le code |
| Harnais PGlite `supabase/tests/security/run.mjs` : 21 migrations antérieures, puis **les 11 migrations du lot (100000 à 101000)**, rôles et default privileges façon Supabase | **144 PASS / 0 FAIL** (quatrième lot ; 124/124 au troisième, 107/107 au second) |
| Harnais PGlite `s4admin.mjs` (toutes migrations jusqu'à 101000, instance neuve par cas) | **8 PASS / 0 FAIL** (S4-8 attend désormais un refus du passage direct en `refunded`) |
| Tests unitaires du masquage (`node --test`, copie de `gift-code-mask.ts`) | **7 PASS / 0 FAIL** (4+4, 3+3, 2+2, code court entièrement masqué, `null`, masquage profond limité à `gift_code.code` sans mutation, aucun code complet restant) |
| Tests unitaires de la signature des images (`node --test`, copie de `matchesImageSignature`) | **7 PASS / 0 FAIL** (JPEG, PNG, GIF 87a/89a, WebP ; HTML/SVG étiquetés image refusés ; type croisé refusé ; fichier trop court) |
| Script d'investigation rejoué avant et après toutes les migrations, sur des traces simulées | 20 requêtes exécutées ; détection de la commande fictive et de la réservation infinie, puis de la quarantaine ; lecture seule vérifiée |
| Tests unitaires `purchase-access` (premier lot, module inchangé) | 12 PASS / 0 FAIL (non relancés au second lot) |

**Le second lot ne dépend plus d'aucune redéfinition propre au harnais** : la redéfinition de `is_admin()` utilisée au premier lot a été retirée, et c'est la vraie fonction de la migration `20261203100300` qui est testée (O1, O2, S4-4 à S4-10).

Couverture ajoutée au quatrième lot (`round4.block.mjs`, intégré à `run.mjs`) :
- réparation par la migration d'une commande déjà remboursée et jamais livrée (code détaché et remis en stock) ;
- remboursement d'une commande jamais livrée : code détaché, `available`, sans acheteur pressenti, puis revendu normalement ; la requête S2 n°8 ne signale aucune fausse double vente ;
- second remboursement (409) et commande inconnue (404) ;
- revue manuelle remboursée : incident clos avec la note et l'admin ; un code vendu à un autre client est seulement détaché ;
- commande livrée remboursée : code `refunded`, jamais remis en vente, lien conservé ;
- audit avec l'admin et notification client ;
- fonction fermée à anon et à authenticated ; passage direct en `refunded` refusé, `failed` toujours possible ;
- flux des demandes : création client, refus de traiter une demande non approuvée, traitement d'une demande approuvée (`processed`, montant, commande remboursée) ; un remboursement direct traite aussi la demande en attente.

Non testé en HTTP : les nouvelles routes (`refund`, `reveal`, `refunds/*`) et le masquage dans les réponses réelles. Couverture par typage, lint, build et tests SQL ou unitaires.

Couverture ajoutée au troisième lot :
- L2-05 : une seule surcharge, `search_path=""`, fermée à anon et authenticated ;
- L2-04 :
  - décision admin horodatée par le trigger, et non effaçable par l'admin ;
  - paiement confirmé après un `failed` posé par un admin : revue manuelle, incident `paid_after_admin_decision`, notification, aucun doublon après une relance ;
  - « Finaliser » avec décision admin : livraison et incident clos ;
  - `pending_manual_review` posé par un admin : pas de livraison automatique ;
  - `refunded` : jamais livrée, même sur décision admin ;
  - `failed` posé par la purge : toujours livrée automatiquement ;
  - clôture directe d'un incident via PostgREST refusée ;
- L2-09 : lien effacé après 24 h, conservé avant ; aucun lien dans l'audit.

Les routes `payment-incidents` et la vérification des octets à l'upload ne sont **pas** testées en HTTP (pas d'environnement) : couverture par typage, lint, build et, pour les octets, test unitaire.

Couverture ajoutée au second lot (extraits de `run.mjs`) :
- reproduction avant correctif de S4-02 (lien en clair dans l'audit, A3) et de R-02 (dépôt anonyme, A4) ;
- O-1 : `is_admin()` vrai pour l'admin, qui lit tous les profils sans récursion ; faux pour un client, qui ne lit que son profil ;
- R-01 : changement d'email refusé ;
- R-02 : dépôt refusé à anon, au client et à l'admin bloqué ; dépôt et suppression permis à l'admin actif ; lecture publique conservée ; suppression anonyme sans effet ;
- S4-02 : historique expurgé, nouvel audit sans lien ni hash ;
- S5-03 : code libéré sans acheteur pressenti ;
- S5-01 :
  - paiement tardif avec les mêmes codes ;
  - code initial revendu à un autre client, puis code de remplacement livré (`replaced_codes = 1`, ligne mise à jour, incident `late_payment_reallocated`, aucune double vente) ;
  - stock épuisé : `pending_manual_review`, aucun code, référence conservée, un incident et une notification, aucun doublon après une relance ;
  - lecture des incidents par l'admin et non par le client, aucune écriture côté client ;
  - réapprovisionnement puis « Finaliser » : livraison et incident clos ;
  - idempotence, commande remboursée jamais refinalisée, fonction toujours fermée aux clients ;
- S5-02 : 3 appels autorisés puis refus ; compteurs indépendants ; fonction et table fermées aux clients ; paramètres bornés ;
- recherche invité : insensible à la casse et aux espaces, `null` si inconnu, fermée aux clients ;
- idempotence des 9 migrations.

**Limites (non testé) :**
- PostgREST, Supabase Auth et Storage réels (le Storage est simulé par une table `storage.objects` sous RLS, sans l'API Storage) ;
- routes Next en HTTP réel (limitation de débit de bout en bout, cookie, en-têtes IP Netlify) ;
- webhooks réels, pg_cron ;
- `getClientIp` et `hitRateLimit` n'ont pas de test unitaire (dépendance au client Supabase) ;
- PGlite 0.3.14 reste instable sur certaines séquences : le harnais recrée l'instance après chaque erreur attendue.
- Scripts : dans le dépôt, `supabase/tests/security/` (`run.mjs`, blocs `round2`, `round3` et `round4`, `s4admin.mjs`, `inv.mjs`, tests unitaires). PGlite 0.3.14 n'est pas une dépendance du projet : pour rejouer, installer `@electric-sql/pglite@0.3.14` dans un dossier de travail, y copier les scripts et lancer `node run.mjs <chemin>/supabase/migrations` (`s4admin.mjs` et `inv.mjs` lisent `setup.sql`, fourni dans le même dossier, depuis le répertoire courant).

## 6. Points à tester manuellement (recette)

1. **Invité, même navigateur** : achat GeniusPay ≥ 200 FCFA. Les codes s'affichent sur `/success`. « Renvoyer » fonctionne une fois, puis répond 429 pendant 5 minutes.
2. **Invité, autre navigateur** : ouvrir l'URL `/success?pid=…&status=success&reference=…` en navigation privée. Attendu : état « Vos codes sont protégés », aucun code. `curl /api/purchases/<pid>` et `curl /api/purchases/<pid>/verify?reference=…` répondent 404 ; `curl /api/payment/verify?pid=…&reference=…` répond 202 `processing`.
3. **Client connecté** : codes visibles sur `/success`, y compris depuis un autre navigateur où il est connecté.
4. **Paiement dans l'application Wave / mobile money** : vérifier dans quel navigateur l'utilisateur revient et juger si le repli « email + espace client » suffit (point UX à valider).
5. **Domaine** : le domaine utilisé par les clients est identique à `NEXT_PUBLIC_SITE_URL`.
6. **Commande fictive** : avec la clé anon et le JWT d'un client, `POST /rest/v1/purchases` et `POST /rest/v1/cart_reservations` sont refusés, tout comme `rpc/purge_expired_reservations` et `rpc/rate_limit_hit`.
7. **Admin** : « Marquer payé » répond 409 ; « Rembourser » ou « Échec » fonctionnent ; la finalisation GeniusPay fonctionne.
8. **Plafonds** : 11 codes d'un même produit refusés ; 4e commande en attente refusée (429).
9. **Expiration** : abandonner un paiement, attendre 30 min (ou baisser `reservation_duration_minutes` à 10 en recette). Le stock remonte et la commande passe en `failed`.
10. **Paiement tardif (S5-01)** : en recette, payer **après** l'expiration (durée à 10 min).
    - Avec du stock : codes livrés et email reçu.
    - Sans stock (épuiser le produit avant) : page « commande en cours de traitement », statut `pending_manual_review`, notification admin, incident visible (requête 15). Après réapprovisionnement, « Finaliser » livre et envoie l'email.
11. **Limitation de débit (S5-02)** : 11 checkouts en 10 min depuis la même IP → 429 ; 4 créations de compte invité en une heure depuis la même IP → 429. Vérifier que Netlify transmet bien `x-nf-client-connection-ip` (sinon toutes les requêtes partagent le seau `unknown`).
12. **Bucket `images` (R-02)** : un admin peut téléverser une image produit depuis l'interface ; un appel Storage avec la clé anon (upload ou suppression) est refusé ; les images restent visibles sur la boutique.
13. **Checkout invité avec un email en majuscules** d'un client existant : la commande est rattachée au compte existant, sans erreur 500.
14. **Audit** : après un achat invité payé, `purchases.activation_link` est vide et l'entrée d'audit ne contient ni le lien ni le hash.
15. **`/api/mail/send`** : 401 sans session, 403 pour un client.
16. **Logs Netlify** : plus aucune ligne `Purchase lookup:`.
17. **Décision admin (L2-04)** : passer une commande en attente à « Échec » depuis l'admin, puis payer cette commande chez GeniusPay. Attendu : pas de codes, statut `pending_manual_review`, incident `paid_after_admin_decision` dans l'écran des incidents. « Finaliser » livre et envoie l'email.
18. **Routes incidents** : `GET /api/admin/payment-incidents` → 403 pour un client, liste pour un admin ; `PATCH …/{id}` `{"status":"resolved","admin_note":"…"}` → 200, puis 409 au second appel.
19. **Upload (L2-07)** : un fichier texte renommé `x.png` est refusé (400) ; une vraie image JPEG, PNG, WebP ou GIF est acceptée.
20. **Activation (L2-09)** : 24 h après un achat invité non payé, `purchases.activation_link` est vide.
21. **Remboursement d'une commande en revue manuelle (L3-02)** : depuis l'onglet Incidents, « Rembourser ». Attendu : commande `refunded`, incident clos, codes de la commande remis en stock (le stock du produit remonte), entrée d'audit `admin_refund`.
22. **Remboursement d'une commande livrée** : les codes passent en `refunded` et ne réapparaissent jamais en stock ; un second remboursement répond 409.
23. **Demandes de remboursement** : un client demande un remboursement depuis son tableau de bord. L'admin approuve, puis « Traiter » : demande `processed`, commande `refunded`. « Rejeter » sans note est refusé ; avec une note, le rejet est accepté.
24. **Masquage (L3-04)** : les onglets Paiements, Commandes et la fiche client affichent `ABCD••••WXYZ`. « Afficher les codes » révèle les codes ; au-delà de 30 affichages en une heure → 429 ; chaque affichage figure dans `audit_logs` (`gift_code_reveal`), sans le code.
25. **Admin bloqué** : refusé (403) sur `refund`, `reveal`, `refunds/*`, la liste des commandes et la fiche client.

## 7. Risques résiduels et observations

- **Seuils de limitation de débit à valider** : une IP partagée (NAT d'opérateur mobile, cybercafé) peut atteindre 10 checkouts en 10 min. Ajuster `RATE_LIMITS` après la recette. Aucun captcha (Turnstile) n'a été ajouté, car cela demande une clé et une intégration front : c'est le complément recommandé si des abus persistent. Il n'y a pas non plus de plafond global de codes réservés.
- **Blocage ciblé par email** : un tiers peut toujours consommer le quota d'un client (5 checkouts en 10 min, 10 codes réservés) en saisissant son email. L'effet est limité à 10 à 30 min.
- **Paiement tardif sans stock** : le client a payé et attend une action manuelle. Aucun email automatique « paiement reçu, en attente » n'est envoyé (seule la page `/success` l'indique). À ajouter si le cas se présente souvent (suivi avec la requête 15).
- **Interface admin** : le bouton « Marquer payé » et l'écran des incidents sont en cours côté front (autre agent, `src/components/admin/*`, non touchés ici). Les routes `GET/PATCH /api/admin/payment-incidents` sont prêtes (contrat en section 2.6).
- **L2-08 (revue)** : l'auto-contrôle Storage ne détecte pas une policy ajoutée depuis le dashboard sans filtre de bucket. Contrôle à faire en production (section 4, étape 8).
- **Remboursement signalé par GeniusPay** (`payment.refunded` dans le webhook) : la commande passe en `refunded` par le `service_role`, **sans** passer par `admin_refund_purchase`. Les codes livrés restent donc `sold`, et une commande non livrée garde ses liens. Le cas est rare (remboursement fait chez le prestataire). À aligner dans un prochain lot : appeler la fonction avec un admin système, ou créer un incident.
- **L2-06 / L2-04 (fenêtre de déploiement)** : entre le déploiement du code et l'application de 100600 et 100900, la remédiation admin « Finaliser » est indisponible (500). Appliquer ces migrations immédiatement après le code.
- **Conflit avec la branche `fix/gift-codes-dedup-search-dates`** :
  - `src/app/api/admin/purchases/[id]/route.ts` y appelle `finalize_purchase` avec le client de session : garder la version de ce worktree ;
  - le trigger `trg_gift_codes_guard_resale` de cette branche est compatible avec la réattribution, qui ne fait jamais passer un code `sold` à `available` ;
  - l'audit dédié de `gift_codes` et celui de `purchases` n'entrent pas en conflit.
- **Stripe (F-11)** : désactivé ; le webhook gère le nouveau retour, mais n'a pas été testé.
- Non traités : F-7 (`fn_profitability_report`), F-8 (`increment_discount_uses` ouvert), F-9 et F-10 (codes promo), F-11 (Stripe EUR/XOF), F-17 (`server-only` absent de `package.json`), E1 (autre branche), S3-03 (cookie `Strict`), `discount_codes_read_active` (tout compte peut lister les codes promo actifs), P4/O-3 (email d'activation non envoyé quand `verify` finalise avant le webhook).

## 8. Prochaines étapes

- **securite-conformite** : revue du quatrième lot (`20261203101000`, routes `refund`, `reveal` et `refunds/*`, masquage).
- **dev-frontend-mobile** : brancher « Afficher les codes » (`reveal`), le remboursement (`POST …/refund` ou PATCH `refunded`, réponse 409 affichable) et le traitement des réponses 409 des routes `refunds/*` (section 2.7).
- **qa-engineer** : recette de la section 6 (points 10 à 14 nouveaux), rejeu des harnais, tests HTTP des routes.
- **dev-frontend-mobile** : bouton « Marquer payé », écran des incidents de paiement.
- **devops-sre** : sauvegarde, export des logs, vérifications en production (`is_admin`, policies Storage, pg_cron, en-tête IP Netlify), application des migrations dans l'ordre de la section 4 après accord du PO.
- **PO** :
  - valider l'application de `20261203100300` et `20261203100400` ;
  - valider les seuils de limitation de débit ;
  - lancer l'investigation S2 (requêtes 13b et 13c comprises) ;
  - décider du sort des codes exposés et de la suppression de `/api/mail/send`.
