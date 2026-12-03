-- ============================================================
-- 20261203100900_admin_decision_and_hardening.sql
-- Revue du 03/12/2026, section 11 : L2-04, L2-05, L2-09, et clôture des
-- incidents de paiement par un admin.
--
-- L2-04 : une commande passée en 'failed' (ou 'pending_manual_review')
--   PAR UN ADMIN (doute, fraude) était livrée automatiquement si un
--   paiement confirmé arrivait ensuite. Désormais :
--     - le trigger de garde horodate toute décision de statut prise par un
--       admin connecté (purchases.status_set_by_admin_at / _by) ;
--     - finalize_purchase prend un 4e paramètre p_admin_decision
--       (défaut false). Sans décision admin explicite, une commande dont
--       le statut a été fixé par un admin n'est PAS livrée : elle passe en
--       'pending_manual_review' avec un incident 'paid_after_admin_decision'
--       et une notification. Seule la remédiation admin (« Finaliser »,
--       /api/admin/geniuspay-payments, p_admin_decision = true) livre.
--   'refunded' reste définitivement refusée.
--
-- L2-05 : finalize_purchase avec search_path = '' (tous les objets sont
--   qualifiés ; pg_catalog reste implicitement résolu en premier).
--
-- L2-09 : purge_expired_reservations efface purchases.activation_link
--   (lien de récupération de mot de passe) des commandes de plus de 24 h.
--   La purge tourne à chaque checkout et toutes les 5 min via pg_cron.
--
-- payment_incidents : colonnes de clôture (resolved_by, admin_note) pour
--   la route PATCH /api/admin/payment-incidents/[id].
--
-- Signature de finalize_purchase modifiée : l'ancienne (uuid, text, text)
-- est supprimée puis recréée avec un 4e paramètre par défaut. Les appels
-- existants (3 arguments nommés) restent valides. Les default privileges
-- Supabase rouvrant EXECUTE aux clients sur toute nouvelle fonction, les
-- droits sont réappliqués et contrôlés en fin de migration.
--
-- Dépend de : 20261203100600. Idempotente.
-- Retour arrière : en fin de fichier.
-- ============================================================


-- ----------------------------------------------------------
-- 1. Traçage des décisions de statut prises par un admin connecté
-- ----------------------------------------------------------

ALTER TABLE public.purchases
  ADD COLUMN IF NOT EXISTS status_set_by_admin_at timestamptz,
  ADD COLUMN IF NOT EXISTS status_set_by_admin_id uuid;

COMMENT ON COLUMN public.purchases.status_set_by_admin_at IS
  'Dernier changement de statut fait par un admin connecté (trigger de garde). Une commande ainsi marquée n''est livrée automatiquement que sur décision admin (L2-04).';

CREATE OR REPLACE FUNCTION public.fn_guard_purchases_client_writes()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  -- Colonnes qu'un administrateur connecté (rôle authenticated) peut
  -- modifier. Tout le reste (montants, user_id, email client,
  -- références de paiement, remise, jeton d'accès...) est figé.
  c_client_writable CONSTANT text[] := ARRAY['status', 'updated_at'];
BEGIN
  IF current_user::text NOT IN ('anon', 'authenticated') THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_OP = 'INSERT' THEN
    RAISE EXCEPTION 'purchases_client_insert_forbidden'
      USING ERRCODE = '42501',
            DETAIL  = 'Les commandes sont créées uniquement par le serveur (checkout).';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'purchases_client_delete_forbidden'
      USING ERRCODE = '42501';
  END IF;

  -- UPDATE
  IF NEW.status IS DISTINCT FROM OLD.status
     AND NEW.status IN ('paid', 'pending') THEN
    RAISE EXCEPTION 'purchases_status_transition_forbidden'
      USING ERRCODE = '42501',
            DETAIL  = format('Passage en %s réservé au serveur (paiement vérifié).', NEW.status);
  END IF;

  IF (to_jsonb(NEW) - c_client_writable) IS DISTINCT FROM (to_jsonb(OLD) - c_client_writable) THEN
    RAISE EXCEPTION 'purchases_protected_columns'
      USING ERRCODE = '42501',
            DETAIL  = 'Seul le statut d''une commande est modifiable par un administrateur connecté.';
  END IF;

  -- L2-04 : horodatage APRÈS le contrôle des colonnes (posé par le trigger,
  -- jamais par le client).
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    NEW.status_set_by_admin_at := now();
    NEW.status_set_by_admin_id := auth.uid();
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_guard_purchases_client_writes() FROM PUBLIC, anon, authenticated;


-- ----------------------------------------------------------
-- 2. payment_incidents : nouveau type et colonnes de clôture
-- ----------------------------------------------------------

ALTER TABLE public.payment_incidents
  ADD COLUMN IF NOT EXISTS resolved_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS admin_note  text CHECK (admin_note IS NULL OR length(admin_note) <= 2000);

ALTER TABLE public.payment_incidents DROP CONSTRAINT IF EXISTS payment_incidents_kind_check;
ALTER TABLE public.payment_incidents ADD CONSTRAINT payment_incidents_kind_check
  CHECK (kind IN ('late_payment_no_stock', 'late_payment_reallocated', 'late_payment_same_codes',
                  'paid_after_admin_decision'));


-- ----------------------------------------------------------
-- 3. finalize_purchase : décision admin (L2-04) et search_path vide (L2-05)
-- ----------------------------------------------------------

DROP FUNCTION IF EXISTS public.finalize_purchase(uuid, text, text);

CREATE OR REPLACE FUNCTION public.finalize_purchase(
  p_purchase_id          uuid,
  p_stripe_session_id    text    DEFAULT NULL,
  p_geniuspay_reference  text    DEFAULT NULL,
  p_admin_decision       boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_purchase      public.purchases%ROWTYPE;
  v_codes         jsonb;
  v_claims        text;
  v_jwt_role      text;
  v_db_role       text;
  v_late          boolean;
  v_item          record;
  v_code_id       uuid;
  v_selected      uuid[] := ARRAY[]::uuid[];
  v_assign_items  uuid[] := ARRAY[]::uuid[];
  v_assign_codes  uuid[] := ARRAY[]::uuid[];
  v_replaced      integer := 0;
  v_missing       integer := 0;
  v_reference     text := COALESCE(NULLIF(p_geniuspay_reference, ''), NULLIF(p_stripe_session_id, ''));
  v_incident_id   uuid;
  v_kind          text;
  v_new_incident  boolean := false;
  i               integer;
BEGIN
  -- Garde 1 : appelant (identique à 20261030120000)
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

  -- Garde 2 : un paiement identifié chez un prestataire
  IF v_reference IS NULL THEN
    RAISE EXCEPTION 'payment_reference_required'
      USING HINT = p_purchase_id::text;
  END IF;

  -- Verrou de la commande (double finalisation webhook + verify + admin)
  SELECT * INTO v_purchase
  FROM public.purchases
  WHERE id = p_purchase_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_purchase.status::text NOT IN ('pending', 'failed', 'pending_manual_review') THEN
    RAISE EXCEPTION 'purchase_not_pending'
      USING HINT = p_purchase_id::text;
  END IF;

  -- Garde 3 : la référence doit être celle de CETTE commande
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

  v_late := v_purchase.status::text <> 'pending'
            OR NOT EXISTS (
              SELECT 1 FROM public.cart_reservations cr
              WHERE cr.purchase_id = p_purchase_id
                AND cr.expires_at >= now()
            );

  -- ── L2-04 : statut fixé par un admin → pas de livraison automatique ──────
  IF v_purchase.status::text IN ('failed', 'pending_manual_review')
     AND v_purchase.status_set_by_admin_at IS NOT NULL
     AND NOT COALESCE(p_admin_decision, false) THEN
    v_kind := 'paid_after_admin_decision';
  END IF;

  IF v_kind IS NULL THEN
    -- Un code par ligne : le code initial s'il est encore à nous ou libre,
    -- sinon un code de remplacement du même produit.
    FOR v_item IN
      SELECT pi.id, pi.product_id, pi.gift_code_id
      FROM public.purchase_items pi
      WHERE pi.purchase_id = p_purchase_id
      ORDER BY pi.created_at, pi.id
    LOOP
      v_code_id := NULL;

      IF v_item.gift_code_id IS NOT NULL THEN
        SELECT gc.id INTO v_code_id
        FROM public.gift_codes gc
        WHERE gc.id = v_item.gift_code_id
          AND gc.id <> ALL (v_selected)
          AND (gc.expires_at IS NULL OR gc.expires_at > now()::date)
          AND (
            gc.status::text = 'available'
            OR (
              gc.status::text = 'reserved'
              AND NOT EXISTS (
                SELECT 1 FROM public.cart_reservations cr
                WHERE cr.gift_code_id = gc.id
                  AND cr.purchase_id <> p_purchase_id
                  AND cr.expires_at > now()
              )
            )
          )
          AND NOT EXISTS (
            SELECT 1 FROM public.purchase_items pi2
            JOIN public.purchases p2 ON p2.id = pi2.purchase_id
            WHERE pi2.gift_code_id = gc.id
              AND p2.id <> p_purchase_id
              AND p2.status::text IN ('paid', 'refunded')
          )
        FOR UPDATE SKIP LOCKED;
      END IF;

      IF v_code_id IS NULL THEN
        SELECT gc.id INTO v_code_id
        FROM public.gift_codes gc
        WHERE gc.product_id = v_item.product_id
          AND gc.id <> ALL (v_selected)
          AND (gc.expires_at IS NULL OR gc.expires_at > now()::date)
          AND (
            gc.status::text = 'available'
            OR (
              gc.status::text = 'reserved'
              AND NOT EXISTS (
                SELECT 1 FROM public.cart_reservations cr
                WHERE cr.gift_code_id = gc.id
                  AND cr.expires_at > now()
              )
            )
          )
          AND NOT EXISTS (
            SELECT 1 FROM public.purchase_items pi2
            JOIN public.purchases p2 ON p2.id = pi2.purchase_id
            WHERE pi2.gift_code_id = gc.id
              AND p2.status::text IN ('paid', 'refunded')
          )
        LIMIT 1
        FOR UPDATE SKIP LOCKED;

        IF v_code_id IS NULL THEN
          v_missing := v_missing + 1;
          CONTINUE;
        END IF;
        v_replaced := v_replaced + 1;
      END IF;

      v_selected     := array_append(v_selected, v_code_id);
      v_assign_items := array_append(v_assign_items, v_item.id);
      v_assign_codes := array_append(v_assign_codes, v_code_id);
    END LOOP;

    IF v_missing > 0 THEN
      v_kind := 'late_payment_no_stock';
    END IF;
  END IF;

  -- ── Revue manuelle (stock insuffisant ou décision admin requise) ─────────
  IF v_kind IS NOT NULL THEN
    UPDATE public.purchases
    SET status              = 'pending_manual_review',
        stripe_session_id   = COALESCE(NULLIF(p_stripe_session_id, ''), stripe_session_id),
        geniuspay_reference = COALESCE(NULLIF(p_geniuspay_reference, ''), geniuspay_reference),
        updated_at          = now()
    WHERE id = p_purchase_id;

    DELETE FROM public.cart_reservations WHERE purchase_id = p_purchase_id;

    SELECT id INTO v_incident_id
    FROM public.payment_incidents
    WHERE purchase_id = p_purchase_id AND status = 'open'
    FOR UPDATE;

    IF v_incident_id IS NULL THEN
      INSERT INTO public.payment_incidents (purchase_id, kind, status, payment_reference, missing_codes, details)
      VALUES (
        p_purchase_id, v_kind, 'open', v_reference, v_missing,
        jsonb_build_object(
          'previous_status',        v_purchase.status,
          'status_set_by_admin_at', v_purchase.status_set_by_admin_at,
          'status_set_by_admin_id', v_purchase.status_set_by_admin_id,
          'items',                  (SELECT count(*) FROM public.purchase_items WHERE purchase_id = p_purchase_id),
          'total_amount',           v_purchase.total_amount
        )
      )
      RETURNING id INTO v_incident_id;
      v_new_incident := true;
    ELSE
      UPDATE public.payment_incidents
      SET missing_codes = GREATEST(missing_codes, v_missing),
          details       = COALESCE(details, '{}'::jsonb) || jsonb_build_object('last_retry_at', now())
      WHERE id = v_incident_id;
    END IF;

    IF v_new_incident THEN
      INSERT INTO public.notifications (user_id, type, title, body, metadata)
      SELECT u.id,
             'manual_review_required',
             CASE v_kind
               WHEN 'paid_after_admin_decision' THEN 'Paiement reçu sur une commande que vous aviez clôturée'
               ELSE 'Paiement reçu sans stock disponible'
             END,
             CASE v_kind
               WHEN 'paid_after_admin_decision' THEN
                 format('Commande %s : paiement confirmé alors qu''un admin l''avait passée en %s. Décider : « Finaliser » (livrer) ou rembourser.',
                        left(p_purchase_id::text, 8), v_purchase.status)
               ELSE
                 format('Commande %s payée après expiration de la réservation : %s code(s) manquant(s). Réapprovisionner puis « Finaliser », ou rembourser.',
                        left(p_purchase_id::text, 8), v_missing)
             END,
             jsonb_build_object('purchase_id', p_purchase_id, 'incident_id', v_incident_id,
                                'kind', v_kind, 'payment_reference', v_reference)
      FROM public.users u
      WHERE u.role = 'admin' AND u.is_blocked = false;
    END IF;

    RETURN jsonb_build_object(
      'purchase_id',    p_purchase_id,
      'status',         'pending_manual_review',
      'reason',         v_kind,
      'missing_codes',  v_missing,
      'customer_email', v_purchase.customer_email,
      'customer_name',  v_purchase.customer_name,
      'total_amount',   v_purchase.total_amount,
      'codes',          '[]'::jsonb
    );
  END IF;

  -- ── Livraison ─────────────────────────────────────────────────────────────
  FOR i IN 1 .. COALESCE(array_length(v_assign_items, 1), 0) LOOP
    UPDATE public.purchase_items
    SET gift_code_id = v_assign_codes[i]
    WHERE id = v_assign_items[i]
      AND gift_code_id IS DISTINCT FROM v_assign_codes[i];
  END LOOP;

  -- Codes en 'sold' AVANT la suppression des réservations : le trigger de
  -- suppression ne remet en 'available' que les codes encore 'reserved'.
  UPDATE public.gift_codes gc
  SET status          = 'sold',
      sold_at         = now(),
      sold_to_user_id = v_purchase.user_id,
      updated_at      = now()
  WHERE gc.id = ANY (v_selected);

  UPDATE public.purchases
  SET status              = 'paid',
      stripe_session_id   = COALESCE(NULLIF(p_stripe_session_id, ''), stripe_session_id),
      geniuspay_reference = COALESCE(NULLIF(p_geniuspay_reference, ''), geniuspay_reference),
      updated_at          = now()
  WHERE id = p_purchase_id;

  DELETE FROM public.cart_reservations WHERE purchase_id = p_purchase_id;

  IF v_late OR COALESCE(p_admin_decision, false) THEN
    UPDATE public.payment_incidents
    SET status = 'resolved', resolved_at = now(),
        details = COALESCE(details, '{}'::jsonb)
                  || jsonb_build_object('resolved_by', CASE WHEN p_admin_decision THEN 'admin_finalize' ELSE 'finalize_purchase' END,
                                        'replaced_codes', v_replaced)
    WHERE purchase_id = p_purchase_id AND status = 'open';
  END IF;

  IF v_late THEN
    INSERT INTO public.payment_incidents (purchase_id, kind, status, payment_reference, details, resolved_at)
    VALUES (
      p_purchase_id,
      CASE WHEN v_replaced > 0 THEN 'late_payment_reallocated' ELSE 'late_payment_same_codes' END,
      'resolved', v_reference,
      jsonb_build_object('previous_status', v_purchase.status, 'replaced_codes', v_replaced,
                         'admin_decision', COALESCE(p_admin_decision, false)),
      now()
    );
  END IF;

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

  RETURN jsonb_build_object(
    'purchase_id',    p_purchase_id,
    'status',         'paid',
    'late_payment',   v_late,
    'replaced_codes', v_replaced,
    'customer_email', v_purchase.customer_email,
    'customer_name',  v_purchase.customer_name,
    'total_amount',   v_purchase.total_amount,
    'codes',          COALESCE(v_codes, '[]'::jsonb)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.finalize_purchase(uuid, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_purchase(uuid, text, text, boolean) TO service_role;


-- ----------------------------------------------------------
-- 4. L2-09 : purge des liens d'activation de plus de 24 h
-- ----------------------------------------------------------

CREATE OR REPLACE FUNCTION public.purge_expired_reservations()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted      integer;
  v_purchase_ids uuid[];
BEGIN
  -- Le trigger trg_cart_reservation_delete remet chaque code 'reserved'
  -- en 'available' au fil des suppressions.
  WITH expired AS (
    DELETE FROM public.cart_reservations
    WHERE expires_at < now()
    RETURNING purchase_id
  )
  SELECT count(*)::integer, array_agg(DISTINCT purchase_id)
  INTO v_deleted, v_purchase_ids
  FROM expired;

  -- Une commande dont plus aucune réservation n'est active est close.
  IF v_purchase_ids IS NOT NULL THEN
    UPDATE public.purchases p
    SET status = 'failed', updated_at = now()
    WHERE p.id = ANY (v_purchase_ids)
      AND p.status = 'pending'
      AND NOT EXISTS (
        SELECT 1 FROM public.cart_reservations cr
        WHERE cr.purchase_id = p.id
          AND cr.expires_at >= now()
      );
  END IF;

  -- L2-09 : le lien de récupération de mot de passe ne sert plus après
  -- 24 h (Supabase Auth l'expire bien avant) ; c'est un secret.
  UPDATE public.purchases
  SET activation_link = NULL
  WHERE activation_link IS NOT NULL
    AND created_at < now() - interval '24 hours';

  RETURN COALESCE(v_deleted, 0);
END;
$$;

REVOKE ALL ON FUNCTION public.purge_expired_reservations() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_expired_reservations() TO service_role;

-- Application immédiate au stock existant
SELECT public.purge_expired_reservations();


-- ----------------------------------------------------------
-- 5. Auto-contrôle
-- ----------------------------------------------------------

DO $$
DECLARE
  r      record;
  v_role text;
BEGIN
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = 'finalize_purchase') <> 1 THEN
    RAISE EXCEPTION 'admin_decision: une seule surcharge de finalize_purchase attendue';
  END IF;

  FOR r IN
    SELECT p.oid, p.oid::regprocedure AS sig, p.proconfig
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname IN ('finalize_purchase', 'purge_expired_reservations')
  LOOP
    FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF has_function_privilege(v_role, r.oid, 'EXECUTE') THEN
        RAISE EXCEPTION 'admin_decision: % garde EXECUTE sur %', v_role, r.sig;
      END IF;
    END LOOP;
    IF NOT has_function_privilege('service_role', r.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'admin_decision: service_role n''a pas EXECUTE sur %', r.sig;
    END IF;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc
    WHERE oid = 'public.finalize_purchase(uuid,text,text,boolean)'::regprocedure
      AND proconfig @> ARRAY['search_path=""']
  ) THEN
    RAISE EXCEPTION 'admin_decision: finalize_purchase doit avoir search_path vide';
  END IF;
END;
$$;


-- ----------------------------------------------------------
-- PLAN DE RETOUR ARRIÈRE (ne pas exécuter sauf décision explicite)
--   1. Redéployer un code qui n'envoie pas p_admin_decision (sinon
--      /api/admin/geniuspay-payments échoue).
--   2. DROP FUNCTION public.finalize_purchase(uuid, text, text, boolean);
--      puis réappliquer la section 2 de 20261203100600 et son
--      REVOKE/GRANT (vérifier qu'aucun rôle client n'a EXECUTE).
--   3. Réappliquer fn_guard_purchases_client_writes de 20261203100100.
--   4. Les colonnes status_set_by_admin_* et admin_note / resolved_by
--      peuvent rester (inoffensives).
-- ----------------------------------------------------------
