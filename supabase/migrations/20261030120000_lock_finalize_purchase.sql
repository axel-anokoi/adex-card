-- ============================================================
-- 20261030120000_lock_finalize_purchase.sql
-- Correctif de sécurité CRITIQUE : finalisation d'achat sans paiement.
--
-- Constat : public.finalize_purchase (SECURITY DEFINER) était exécutable par
-- `authenticated` (GRANT explicite) et, comme toute fonction Postgres, par
-- PUBLIC (donc `anon`), sans contrôle de l'appelant ni preuve de paiement.
-- Un client pouvait lancer un checkout puis appeler la RPC via PostgREST :
-- la commande passait en 'paid' et les codes étaient renvoyés en clair.
--
-- Même défaut, corrigé ici :
--   - checkout_reserve_codes : exécutable par anon/authenticated avec un
--     p_user_id et un p_total_amount libres ; renvoie les codes réservés en
--     clair (avant tout paiement).
--   - cancel_purchase : GRANT voulu au seul service_role, mais le GRANT
--     implicite à PUBLIC et les default privileges Supabase (anon,
--     authenticated) n'avaient jamais été révoqués → n'importe qui pouvait
--     annuler la commande en attente d'un autre client.
--   - process_refund : aucun GRANT explicite, donc exécutable par PUBLIC /
--     anon / authenticated → passage en 'refunded' sans contrôle.
--
-- Ces quatre fonctions sont désormais réservées au service_role (appel
-- uniquement depuis les route handlers serveur avec le client admin, après
-- vérification du paiement auprès du prestataire).
--
-- finalize_purchase est en outre redéfinie à l'identique de la dernière
-- version (20260525000001_reservation_timer.sql) avec trois gardes :
--   1. refus si l'appelant PostgREST n'est pas service_role ;
--   2. refus si aucune référence de paiement n'est fournie ;
--   3. refus si la référence fournie diffère de celle enregistrée au checkout.
--
-- Migration idempotente, exécutée dans une transaction ; elle vérifie à la
-- fin qu'aucun rôle client ne garde EXECUTE sur les fonctions verrouillées.
-- Plan de retour arrière : voir en fin de fichier.
-- ============================================================


-- ----------------------------------------------------------
-- 1. finalize_purchase — redéfinition avec gardes
--    (signature inchangée : uuid, text, text)
-- ----------------------------------------------------------

CREATE OR REPLACE FUNCTION public.finalize_purchase(
  p_purchase_id          uuid,
  p_stripe_session_id    text DEFAULT NULL,
  p_geniuspay_reference  text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_purchase    public.purchases%ROWTYPE;
  v_codes       jsonb;
  v_expired     boolean := false;
  v_claims      text;
  v_jwt_role    text;
  v_db_role     text;
BEGIN
  -- Garde 1 : appelant. Via PostgREST, le rôle du JWT est exposé dans
  -- request.jwt.claims (PostgREST >= 9) ou request.jwt.claim.role (ancien
  -- format), et PostgREST bascule le GUC `role` (SET LOCAL ROLE) sur le rôle
  -- du JWT ; ce GUC n'est PAS modifié par SECURITY DEFINER (current_user,
  -- lui, devient le propriétaire). Absence de claims ET de rôle client =
  -- connexion directe à la base (migration, SQL editor, pg_cron).
  -- Revue sécurité : une requête PostgREST dont les claims n'ont pas de
  -- clé "role" (claims '{}') passait la garde initiale ; on refuse donc tout
  -- appel qui porte des claims ou un rôle client sans être service_role.
  v_claims   := NULLIF(current_setting('request.jwt.claims', true), '');
  v_jwt_role := COALESCE(
    NULLIF(current_setting('request.jwt.claim.role', true), ''),
    CASE WHEN v_claims IS NOT NULL THEN v_claims::jsonb ->> 'role' END
  );
  v_db_role  := NULLIF(current_setting('role', true), 'none');

  IF v_db_role IN ('anon', 'authenticated')
     OR (session_user::text = 'authenticator'
         AND v_jwt_role IS DISTINCT FROM 'service_role')
     OR ((v_claims IS NOT NULL OR v_jwt_role IS NOT NULL)
         AND v_jwt_role IS DISTINCT FROM 'service_role') THEN
    RAISE EXCEPTION 'forbidden'
      USING ERRCODE = '42501',
            DETAIL  = 'finalize_purchase est réservée au service_role';
  END IF;

  -- Garde 2 : une finalisation suppose un paiement identifié chez un prestataire.
  IF NULLIF(p_stripe_session_id, '') IS NULL
     AND NULLIF(p_geniuspay_reference, '') IS NULL THEN
    RAISE EXCEPTION 'payment_reference_required'
      USING HINT = p_purchase_id::text;
  END IF;

  -- (logique métier identique à 20260525000001_reservation_timer.sql)
  -- Vérifier si la réservation a expiré (des lignes existent mais expires_at < now())
  SELECT EXISTS(
    SELECT 1 FROM public.cart_reservations
    WHERE purchase_id = p_purchase_id
      AND expires_at < now()
  ) INTO v_expired;

  -- Si aucune réservation active et purchase encore pending : expirée et purgée
  IF NOT v_expired THEN
    SELECT NOT EXISTS(
      SELECT 1 FROM public.cart_reservations
      WHERE purchase_id = p_purchase_id
        AND expires_at >= now()
    ) AND EXISTS(
      SELECT 1 FROM public.purchases
      WHERE id = p_purchase_id AND status = 'pending'
    ) INTO v_expired;
  END IF;

  IF v_expired THEN
    UPDATE public.purchases
    SET status = 'failed', updated_at = now()
    WHERE id = p_purchase_id AND status = 'pending';

    DELETE FROM public.cart_reservations WHERE purchase_id = p_purchase_id;

    RAISE EXCEPTION 'reservation_expired'
      USING HINT = p_purchase_id::text;
  END IF;

  -- Verrouiller la purchase pour éviter la double-finalisation
  SELECT * INTO v_purchase
  FROM public.purchases
  WHERE id = p_purchase_id
    AND status = 'pending'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'purchase_not_pending'
      USING HINT = p_purchase_id::text;
  END IF;

  -- Garde 3 : la référence de paiement doit être celle créée au checkout
  -- pour CETTE commande (empêche de réutiliser le paiement d'une petite
  -- commande pour en finaliser une autre). Si aucune référence n'a été
  -- enregistrée, la contrainte UNIQUE sur la colonne empêche toujours de
  -- réutiliser une référence déjà rattachée à une autre commande.
  IF NULLIF(p_geniuspay_reference, '') IS NOT NULL
     AND v_purchase.geniuspay_reference IS NOT NULL
     AND v_purchase.geniuspay_reference <> p_geniuspay_reference THEN
    RAISE EXCEPTION 'payment_reference_mismatch'
      USING HINT = p_purchase_id::text;
  END IF;

  IF NULLIF(p_stripe_session_id, '') IS NOT NULL
     AND v_purchase.stripe_session_id IS NOT NULL
     AND v_purchase.stripe_session_id <> p_stripe_session_id THEN
    RAISE EXCEPTION 'payment_reference_mismatch'
      USING HINT = p_purchase_id::text;
  END IF;

  -- Récupérer les codes pour l'email de confirmation
  SELECT jsonb_agg(jsonb_build_object(
    'code',         gc.code,
    'product_name', cat.name || ' ' || prod.amount || ' €',
    'unit_price',   pi.unit_price
  ))
  INTO v_codes
  FROM public.purchase_items pi
  JOIN public.gift_codes    gc   ON gc.id  = pi.gift_code_id
  JOIN public.products      prod ON prod.id = pi.product_id
  JOIN public.categories    cat  ON cat.id  = pi.category_id
  WHERE pi.purchase_id = p_purchase_id;

  -- Marquer les codes comme vendus
  UPDATE public.gift_codes gc
  SET
    status          = 'sold',
    sold_at         = now(),
    sold_to_user_id = v_purchase.user_id,
    updated_at      = now()
  FROM public.purchase_items pi
  WHERE pi.purchase_id   = p_purchase_id
    AND gc.id            = pi.gift_code_id;

  -- Marquer la purchase comme payée
  UPDATE public.purchases
  SET
    status               = 'paid',
    stripe_session_id    = COALESCE(p_stripe_session_id,   stripe_session_id),
    geniuspay_reference  = COALESCE(p_geniuspay_reference, geniuspay_reference),
    updated_at           = now()
  WHERE id = p_purchase_id;

  -- Supprimer les réservations
  DELETE FROM public.cart_reservations WHERE purchase_id = p_purchase_id;

  RETURN jsonb_build_object(
    'purchase_id',    p_purchase_id,
    'customer_email', v_purchase.customer_email,
    'customer_name',  v_purchase.customer_name,
    'total_amount',   v_purchase.total_amount,
    'codes',          COALESCE(v_codes, '[]'::jsonb)
  );
END;
$$;


-- ----------------------------------------------------------
-- 2. Révocation : toutes les surcharges des fonctions sensibles
--    (PUBLIC couvre le GRANT implicite de Postgres ; anon et
--    authenticated couvrent les default privileges Supabase et les
--    GRANT explicites des migrations précédentes).
-- ----------------------------------------------------------

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'finalize_purchase',
        'checkout_reserve_codes',
        'cancel_purchase',
        'process_refund'
      )
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.sig);
  END LOOP;
END;
$$;

-- Signatures connues, explicitement (documentation + échec si absentes)
REVOKE ALL ON FUNCTION public.finalize_purchase(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_purchase(uuid, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.checkout_reserve_codes(jsonb, jsonb, text, numeric, numeric, numeric, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.checkout_reserve_codes(jsonb, jsonb, text, numeric, numeric, numeric, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.cancel_purchase(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_purchase(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.process_refund(uuid, text, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_refund(uuid, text, numeric) TO service_role;


-- ----------------------------------------------------------
-- 2b. Vues exposées (ajout revue sécurité du 30/10/2026)
--     Les vues Postgres s'exécutent avec les droits de leur propriétaire
--     (security_invoker = false par défaut) : la RLS de gift_codes, users
--     et purchases ne s'applique pas. Avec les default privileges Supabase
--     (GRANT ALL ON TABLES TO anon, authenticated), n'importe qui muni de la
--     clé publique pouvait lire via PostgREST :
--       - available_gift_codes : TOUS les codes cadeaux non vendus en clair ;
--       - vw_top_customers / vw_recent_activity / ... : emails, CA, marges.
--     Aucune de ces vues n'est lue par l'application avec un client de
--     session : on les réserve au service_role.
-- ----------------------------------------------------------

DO $$
DECLARE
  v_name text;
BEGIN
  FOREACH v_name IN ARRAY ARRAY[
    'available_gift_codes',
    'vw_daily_revenue',
    'vw_revenue_by_category',
    'vw_stock_status',
    'vw_top_customers',
    'vw_kpi_snapshot',
    'vw_recent_activity'
  ] LOOP
    IF to_regclass('public.' || v_name) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', v_name);
      EXECUTE format('GRANT SELECT ON public.%I TO service_role', v_name);
      IF has_table_privilege('anon', 'public.' || v_name, 'SELECT')
         OR has_table_privilege('authenticated', 'public.' || v_name, 'SELECT') THEN
        RAISE EXCEPTION 'lock_finalize_purchase: la vue % reste lisible par un rôle client', v_name;
      END IF;
    END IF;
  END LOOP;
END;
$$;


-- ----------------------------------------------------------
-- 3. Auto-contrôle : la migration échoue (et tout est annulé) si un rôle
--    client garde EXECUTE sur l'une de ces fonctions.
-- ----------------------------------------------------------

DO $$
DECLARE
  r       record;
  v_role  text;
BEGIN
  FOR r IN
    SELECT p.oid, p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('finalize_purchase', 'checkout_reserve_codes', 'cancel_purchase', 'process_refund')
  LOOP
    FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF has_function_privilege(v_role, r.oid, 'EXECUTE') THEN
        RAISE EXCEPTION 'lock_finalize_purchase: % garde EXECUTE sur %', v_role, r.sig;
      END IF;
    END LOOP;
    IF NOT has_function_privilege('service_role', r.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'lock_finalize_purchase: service_role n''a pas EXECUTE sur %', r.sig;
    END IF;
  END LOOP;
END;
$$;


-- ----------------------------------------------------------
-- PLAN DE RETOUR ARRIÈRE (ne pas exécuter sauf décision explicite)
-- Un retour arrière ROUVRE la faille : à n'envisager que si le code
-- applicatif déployé appelle encore ces RPC avec le client de session.
-- Préférer le redéploiement de la version applicative précédente
-- AVEC cette migration conservée.
--
--   GRANT EXECUTE ON FUNCTION public.finalize_purchase(uuid, text, text) TO authenticated;
--   GRANT EXECUTE ON FUNCTION public.checkout_reserve_codes(jsonb, jsonb, text, numeric, numeric, numeric, uuid) TO authenticated;
--   -- puis réappliquer la définition de finalize_purchase de
--   -- 20260525000001_reservation_timer.sql (section 2) pour retirer les gardes.
-- ----------------------------------------------------------
