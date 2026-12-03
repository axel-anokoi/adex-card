-- ============================================================
-- investigation_s2_exposition_codes.sql
-- Investigation S2 : codes cadeaux peut-être déjà exposés en production.
--
-- LECTURE SEULE. Aucune requête n'écrit : le script s'exécute dans une
-- transaction READ ONLY terminée par ROLLBACK.
--
-- Quand l'exécuter : AVANT d'appliquer les migrations 20261203100*
-- (la migration S5 expire les réservations illégitimes : elle en garde une
-- copie dans security_quarantine_cart_reservations, requête 14), puis
-- une seconde fois après, pour la requête 14.
--
-- Où : Supabase Dashboard > SQL Editor, avec un compte habilité (PO ou
-- devops). Le SQL Editor n'affiche que le résultat de la DERNIÈRE requête :
-- exécuter les requêtes une par une (sélectionner le bloc puis Run).
--
-- Données personnelles : les requêtes 4, 6, 9 et 11 affichent des emails.
-- Ne pas exporter les résultats hors de l'outil sauf pour le dossier
-- d'incident (RGPD : registre des violations, art. 33.5).
--
-- Repères de date : remplacer la date ci-dessous par la date de
-- déploiement effectif du hotfix 20261030120000 si elle est connue.
--   :hotfix_date = '2026-10-30'
-- ============================================================

BEGIN TRANSACTION READ ONLY;


-- ------------------------------------------------------------
-- 0. État actuel des droits (le hotfix est-il appliqué ?)
--    Attendu après hotfix : anon = false et auth = false partout.
-- ------------------------------------------------------------
SELECT p.oid::regprocedure AS fonction,
       has_function_privilege('anon', p.oid, 'EXECUTE')          AS anon,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('finalize_purchase', 'checkout_reserve_codes', 'cancel_purchase',
                    'process_refund', 'purge_expired_reservations',
                    'increment_discount_uses', 'validate_discount_code', 'fn_profitability_report')
ORDER BY 1;

SELECT c.relname AS vue,
       has_table_privilege('anon', c.oid, 'SELECT')          AS anon,
       has_table_privilege('authenticated', c.oid, 'SELECT') AS auth
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm')
ORDER BY 1;

SELECT policyname, cmd, roles
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('purchases', 'cart_reservations', 'refund_requests')
ORDER BY tablename, policyname;


-- ------------------------------------------------------------
-- 1. Commandes 'paid' SANS référence de paiement
--    Une commande payée légitimement porte une référence GeniusPay ou une
--    session Stripe. Sans référence : finalize_purchase appelée sans
--    paiement (faille initiale) ou insertion directe (S4).
-- ------------------------------------------------------------
SELECT p.id, p.created_at, p.updated_at, p.user_id, p.payment_method,
       p.total_amount, p.status,
       (SELECT count(*) FROM public.purchase_items pi WHERE pi.purchase_id = p.id) AS nb_items
FROM public.purchases p
WHERE p.status IN ('paid', 'refunded')
  AND NULLIF(p.geniuspay_reference, '') IS NULL
  AND NULLIF(p.stripe_session_id, '') IS NULL
ORDER BY p.created_at;


-- ------------------------------------------------------------
-- 2. Commandes 'paid' avec un moyen de paiement hors liste
--    (liste fermée du checkout corrigé)
-- ------------------------------------------------------------
SELECT p.id, p.created_at, p.payment_method, p.total_amount,
       p.geniuspay_reference, p.stripe_session_id
FROM public.purchases p
WHERE p.status IN ('paid', 'refunded')
  AND COALESCE(p.payment_method, '') NOT IN
      ('geniuspay', 'wave', 'moov', 'orange_money', 'mtn_money', 'djamo', 'card')
ORDER BY p.created_at;


-- ------------------------------------------------------------
-- 3. Commandes 'paid' incohérentes : aucune ligne, montant différent de
--    la somme des lignes moins la remise, ou montant nul / dérisoire.
--    Signature d'une commande insérée à la main (S4 : pas de
--    purchase_items possible côté client) ou d'un montant falsifié.
-- ------------------------------------------------------------
SELECT p.id, p.created_at, p.user_id, p.total_amount, p.discount_amount,
       COALESCE(s.items_total, 0) AS items_total, COALESCE(s.nb, 0) AS nb_items
FROM public.purchases p
LEFT JOIN LATERAL (
  SELECT sum(pi.total_price) AS items_total, count(*) AS nb
  FROM public.purchase_items pi WHERE pi.purchase_id = p.id
) s ON true
WHERE p.status IN ('paid', 'refunded')
  AND (
        COALESCE(s.nb, 0) = 0
     OR abs(COALESCE(s.items_total, 0) - COALESCE(p.discount_amount, 0) - p.total_amount) > 1
     OR p.total_amount < 200
  )
ORDER BY p.created_at;


-- ------------------------------------------------------------
-- 4. Journal d'audit : commandes CRÉÉES directement avec un statut
--    autre que 'pending', ou créées par un compte client identifié.
--    Toute création légitime passe par checkout_reserve_codes, qui
--    insère en 'pending'. actor_id = auth.uid() au moment de l'écriture :
--    NULL pour le service_role, l'id du client pour un appel avec son JWT.
-- ------------------------------------------------------------
SELECT a.created_at, a.actor_id, u.email AS actor_email, u.role AS actor_role,
       a.record_id AS purchase_id,
       a.new_data->>'status'         AS status_insere,
       a.new_data->>'total_amount'   AS montant,
       a.new_data->>'customer_email' AS customer_email
FROM public.audit_logs a
LEFT JOIN public.users u ON u.id = a.actor_id
WHERE a.table_name = 'purchases'
  AND a.action = 'insert'
  AND (a.new_data->>'status' IS DISTINCT FROM 'pending')
ORDER BY a.created_at;


-- ------------------------------------------------------------
-- 5. Journal d'audit : passages en 'paid' effectués avec le JWT d'un
--    compte NON admin (= finalize_purchase appelée par un client, ou
--    UPDATE direct). Avant le hotfix, le flux légitime « paiement local »
--    passait aussi par là : croiser avec la colonne référence.
-- ------------------------------------------------------------
SELECT a.created_at, a.actor_id, u.email AS actor_email, u.role AS actor_role,
       a.record_id AS purchase_id,
       a.old_data->>'status' AS avant, a.new_data->>'status' AS apres,
       a.new_data->>'geniuspay_reference' AS ref_geniuspay,
       a.new_data->>'stripe_session_id'   AS ref_stripe,
       a.new_data->>'payment_method'      AS moyen
FROM public.audit_logs a
LEFT JOIN public.users u ON u.id = a.actor_id
WHERE a.table_name = 'purchases'
  AND a.action = 'update'
  AND a.new_data->>'status' = 'paid'
  AND a.old_data->>'status' IS DISTINCT FROM 'paid'
  AND a.actor_id IS NOT NULL
  AND COALESCE(u.role::text, '') <> 'admin'
ORDER BY a.created_at;


-- ------------------------------------------------------------
-- 6. Passages en 'paid' par un ADMIN (UPDATE manuel depuis le dashboard,
--    sans finalize_purchase) : les codes sont restés 'reserved' puis ont
--    pu être libérés et revendus (double attribution possible, req. 8).
-- ------------------------------------------------------------
SELECT a.created_at, u.email AS admin_email, a.record_id AS purchase_id,
       a.old_data->>'status' AS avant, a.new_data->>'status' AS apres
FROM public.audit_logs a
JOIN public.users u ON u.id = a.actor_id AND u.role = 'admin'
WHERE a.table_name = 'purchases'
  AND a.action = 'update'
  AND a.new_data->>'status' = 'paid'
  AND a.old_data->>'status' IS DISTINCT FROM 'paid'
ORDER BY a.created_at;


-- ------------------------------------------------------------
-- 7. Codes 'sold' sans commande payée correspondante
--    (vendus hors du circuit normal ou commande annulée après coup)
-- ------------------------------------------------------------
SELECT gc.id, gc.product_id, gc.status, gc.sold_at, gc.sold_to_user_id,
       right(gc.code, 4) AS code_fin  -- jamais le code complet
FROM public.gift_codes gc
WHERE gc.status = 'sold'
  AND NOT EXISTS (
    SELECT 1 FROM public.purchase_items pi
    JOIN public.purchases p ON p.id = pi.purchase_id
    WHERE pi.gift_code_id = gc.id AND p.status IN ('paid', 'refunded')
  )
ORDER BY gc.sold_at;


-- ------------------------------------------------------------
-- 8. Un même code LIVRÉ à plusieurs commandes (double vente : incident
--    à traiter en priorité).
--    Livré = commande 'paid', ou commande 'refunded' dont le code est en
--    statut 'refunded' (livré puis remboursé, cf. process_refund /
--    admin_refund_purchase). Une commande remboursée JAMAIS livrée n'est
--    pas une livraison : avant 20261203101000 elle restait liée à son code
--    (fausse double vente, L3-02) ; la migration détache ces liens.
--    nature = 'double_vente' (≥ 2 commandes payées) ou 'a_verifier'
--    (une payée + une remboursée livrée, ou code remis en vente après
--    remboursement : cf. E1).
-- ------------------------------------------------------------
SELECT pi.gift_code_id, right(gc.code, 4) AS code_fin, gc.status,
       count(DISTINCT p.id) FILTER (WHERE p.status = 'paid') AS nb_payees,
       count(DISTINCT p.id) FILTER (WHERE p.status = 'refunded' AND gc.status = 'refunded') AS nb_remboursees_livrees,
       CASE WHEN count(DISTINCT p.id) FILTER (WHERE p.status = 'paid') > 1 THEN 'double_vente'
            ELSE 'a_verifier' END AS nature,
       array_agg(DISTINCT p.id) FILTER (WHERE p.status = 'paid'
                                          OR (p.status = 'refunded' AND gc.status = 'refunded')) AS commandes
FROM public.purchase_items pi
JOIN public.purchases p   ON p.id = pi.purchase_id AND p.status IN ('paid', 'refunded')
JOIN public.gift_codes gc ON gc.id = pi.gift_code_id
GROUP BY pi.gift_code_id, gc.code, gc.status
HAVING count(DISTINCT p.id) FILTER (WHERE p.status = 'paid'
                                      OR (p.status = 'refunded' AND gc.status = 'refunded')) > 1;


-- ------------------------------------------------------------
-- 9. Codes 'sold' attribués à un autre compte que l'acheteur
-- ------------------------------------------------------------
SELECT gc.id, right(gc.code, 4) AS code_fin, gc.sold_to_user_id, p.user_id AS acheteur,
       p.id AS purchase_id, p.customer_email
FROM public.gift_codes gc
JOIN public.purchase_items pi ON pi.gift_code_id = gc.id
JOIN public.purchases p       ON p.id = pi.purchase_id AND p.status = 'paid'
WHERE gc.status = 'sold'
  AND gc.sold_to_user_id IS DISTINCT FROM p.user_id;


-- ------------------------------------------------------------
-- 10. Réservations suspectes (S5) : durée anormale, code réservé sans
--     réservation, réservation liée à une commande non 'pending'.
-- ------------------------------------------------------------
SELECT 'duree_anormale' AS motif, cr.id, cr.user_id, cr.gift_code_id, cr.purchase_id,
       cr.created_at, cr.expires_at
FROM public.cart_reservations cr
WHERE cr.expires_at > COALESCE(cr.created_at, now()) + interval '120 minutes'
   OR cr.expires_at > now() + interval '120 minutes'
UNION ALL
SELECT 'commande_non_pending', cr.id, cr.user_id, cr.gift_code_id, cr.purchase_id,
       cr.created_at, cr.expires_at
FROM public.cart_reservations cr
JOIN public.purchases p ON p.id = cr.purchase_id
WHERE p.status <> 'pending'
ORDER BY 1, 6;

SELECT gc.id, gc.product_id, gc.updated_at, gc.sold_to_user_id AS reserve_par,
       right(gc.code, 4) AS code_fin
FROM public.gift_codes gc
WHERE gc.status = 'reserved'
  AND NOT EXISTS (
    SELECT 1 FROM public.cart_reservations cr
    WHERE cr.gift_code_id = gc.id AND cr.expires_at > now()
  )
ORDER BY gc.updated_at;


-- ------------------------------------------------------------
-- 11. Comptes qui accumulent les commandes non payées (blocage de stock)
--     sur 30 jours
-- ------------------------------------------------------------
SELECT p.user_id, u.email, u.created_at AS compte_cree_le,
       count(*) FILTER (WHERE p.status = 'pending') AS pending,
       count(*) FILTER (WHERE p.status = 'failed')  AS failed,
       count(*) FILTER (WHERE p.status = 'paid')    AS paid,
       sum((SELECT count(*) FROM public.purchase_items pi WHERE pi.purchase_id = p.id)) AS codes_bloques_cumules
FROM public.purchases p
LEFT JOIN public.users u ON u.id = p.user_id
WHERE p.created_at > now() - interval '30 days'
GROUP BY p.user_id, u.email, u.created_at
HAVING count(*) FILTER (WHERE p.status IN ('pending', 'failed')) >= 5
ORDER BY 5 DESC, 4 DESC;


-- ------------------------------------------------------------
-- 12. Demandes de remboursement sur une commande d'un autre compte, ou
--     sur une commande non payée
-- ------------------------------------------------------------
SELECT rr.id, rr.created_at, rr.user_id AS demandeur, p.user_id AS proprietaire,
       p.status AS statut_commande, rr.status AS statut_demande
FROM public.refund_requests rr
JOIN public.purchases p ON p.id = rr.purchase_id
WHERE rr.user_id IS DISTINCT FROM p.user_id
   OR p.status NOT IN ('paid', 'refunded');


-- ------------------------------------------------------------
-- 13. Périmètre d'exposition via la vue available_gift_codes (F-1) :
--     codes non vendus présents AVANT le hotfix. Tant que les logs ne
--     prouvent pas l'absence d'accès anonyme, ils sont à considérer comme
--     potentiellement compromis (décision PO : rotation / invalidation).
-- ------------------------------------------------------------
SELECT gc.product_id, pr.name AS produit,
       count(*) AS codes_available_anterieurs_au_hotfix,
       min(gc.created_at) AS plus_ancien, max(gc.created_at) AS plus_recent
FROM public.gift_codes gc
LEFT JOIN public.products pr ON pr.id = gc.product_id
WHERE gc.status IN ('available', 'reserved')
  AND gc.created_at < DATE '2026-10-30'   -- :hotfix_date
GROUP BY gc.product_id, pr.name
ORDER BY 3 DESC;


-- 13b. Codes exposés AVANT le hotfix mais vendus APRÈS : un client
--      légitime a pu recevoir un code déjà lu (et consommé) par un tiers.
--      À croiser avec les réclamations « code déjà utilisé ».
--      (ajout revue sécurité du 03/12/2026)
SELECT gc.product_id, pr.name AS produit,
       count(*) AS codes_vendus_apres_hotfix_mais_exposes_avant,
       min(gc.sold_at) AS premiere_vente, max(gc.sold_at) AS derniere_vente
FROM public.gift_codes gc
LEFT JOIN public.products pr ON pr.id = gc.product_id
WHERE gc.status = 'sold'
  AND gc.created_at < DATE '2026-10-30'   -- :hotfix_date
  AND gc.sold_at   >= DATE '2026-10-30'   -- :hotfix_date
GROUP BY gc.product_id, pr.name
ORDER BY 3 DESC;


-- ------------------------------------------------------------
-- 13c. R-01 : profils dont l'email diffère de celui de l'authentification
--      (modification client possible avant 20261203100400). Chaque ligne
--      est une exploitation possible : lister ensuite les commandes
--      invitées rattachées à ces comptes (requête suivante).
-- ------------------------------------------------------------
SELECT pu.id, pu.email AS email_profil, au.email AS email_auth, pu.updated_at
FROM public.users pu
JOIN auth.users au ON au.id = pu.id
WHERE pu.email IS DISTINCT FROM au.email;

SELECT p.id AS purchase_id, p.created_at, p.status, p.user_id,
       p.customer_email, pu.email AS email_profil
FROM public.purchases p
JOIN public.users pu ON pu.id = p.user_id
JOIN auth.users au ON au.id = pu.id
WHERE pu.email IS DISTINCT FROM au.email
  AND lower(COALESCE(p.customer_email, '')) = lower(pu.email)
ORDER BY p.created_at;


-- ------------------------------------------------------------
-- 15. (APRÈS migration 20261203100600) paiements tardifs à traiter
--     À surveiller en exploitation : un incident 'open' = un client a payé
--     sans recevoir ses codes.
-- ------------------------------------------------------------
-- SELECT i.created_at, i.purchase_id, i.kind, i.status, i.missing_codes,
--        i.payment_reference, p.status AS statut_commande
-- FROM public.payment_incidents i
-- JOIN public.purchases p ON p.id = i.purchase_id
-- ORDER BY (i.status = 'open') DESC, i.created_at DESC;


-- ------------------------------------------------------------
-- 14. (APRÈS migration 20261203100200) réservations mises en quarantaine
-- ------------------------------------------------------------
-- SELECT q.*, u.email
-- FROM public.security_quarantine_cart_reservations q
-- LEFT JOIN public.users u ON u.id = q.user_id
-- ORDER BY q.created_at;


ROLLBACK;


-- ============================================================
-- OÙ CHERCHER DANS LES LOGS SUPABASE
-- ============================================================
-- Rétention : elle dépend du plan Supabase (de l'ordre de 1 jour en Free
-- et de quelques semaines au mieux sur les plans payants, À VÉRIFIER dans
-- Settings > Billing). Exporter les logs SANS ATTENDRE : au-delà de la
-- rétention, l'absence de trace ne prouve rien.
--
-- 1. Dashboard > Logs > API Gateway (edge logs). Filtrer sur le chemin :
--      /rest/v1/available_gift_codes          (lecture des codes non vendus, F-1)
--      /rest/v1/vw_                           (vues KPI : emails clients, F-6)
--      /rest/v1/rpc/finalize_purchase         (faille initiale)
--      /rest/v1/rpc/checkout_reserve_codes    (codes renvoyés avant paiement)
--      /rest/v1/rpc/cancel_purchase, /rest/v1/rpc/process_refund
--      POST /rest/v1/purchases                (S4 : commandes fictives)
--      POST|PATCH /rest/v1/cart_reservations  (S5 : réservations infinies)
--      POST /rest/v1/refund_requests
--    L'application n'appelle JAMAIS ces chemins depuis le navigateur
--    (tout passe par les routes /api de Next.js avec le service_role) :
--    toute requête 2xx avec la clé anon ou un JWT client est suspecte.
--
-- 2. Dashboard > Logs > Log Explorer, requête indicative (dialecte
--    BigQuery de Logflare ; noms de champs À VÉRIFIER dans l'explorateur) :
--
--      select timestamp, request.method, request.path, response.status_code,
--             request.headers.x_real_ip, request.headers.user_agent
--      from edge_logs
--        cross join unnest(metadata) as m
--        cross join unnest(m.request) as request
--        cross join unnest(m.response) as response
--      where request.path like '/rest/v1/available_gift_codes%'
--         or request.path like '/rest/v1/rpc/finalize_purchase%'
--         or request.path like '/rest/v1/rpc/checkout_reserve_codes%'
--         or request.path like '/rest/v1/vw_%'
--         or (request.path like '/rest/v1/purchases%' and request.method = 'POST')
--         or (request.path like '/rest/v1/cart_reservations%' and request.method in ('POST','PATCH'))
--      order by timestamp desc
--      limit 1000;
--
--    Pour chaque hit : IP, user agent, horodatage, code HTTP (200 = données
--    servies), et rôle du JWT (clé anon ou utilisateur). Le service_role
--    n'est utilisé que par le serveur Next.js (IP de l'hébergeur).
--
-- 3. Dashboard > Logs > Postgres : erreurs 'permission denied for function
--    finalize_purchase' ou 'purchases_client_insert_forbidden' APRÈS
--    déploiement = tentatives d'exploitation en cours.
--
-- 4. Logs de l'hébergeur Next.js (Netlify) : avant le correctif S3, la
--    route /api/purchases/[id] écrivait les codes et emails en clair
--    ('Purchase lookup:'). Ces logs contiennent donc des codes : en
--    restreindre l'accès, puis les purger selon la politique de
--    conservation, après extraction des éléments utiles à l'enquête.
--    Y chercher aussi un volume anormal de GET /api/purchases/<uuid>
--    (énumération) et de POST /api/purchases/<uuid>/resend-email.
--
-- 5. Côté GeniusPay : pour chaque commande des requêtes 1, 4 et 5,
--    vérifier qu'une transaction 'completed' existe bien pour ce
--    purchase_id (metadata) et ce montant.
-- ============================================================
