-- ============================================================
-- 20261203100600_late_payment_reallocation.sql
-- Correctif S5-01 (revue du 03/12/2026, ex-F-18) : paiement confirmé
-- APRÈS l'expiration de la réservation.
--
-- Avant : finalize_purchase passait la commande en 'failed' et levait
-- reservation_expired (ou purchase_not_pending si la purge l'avait déjà
-- passée en 'failed'). Le client avait payé, ne recevait aucun code, et
-- aucun admin n'était prévenu (le webhook renvoyait 500 jusqu'à l'abandon
-- des relances).
--
-- Après : finalize_purchase n'est appelée par le serveur qu'APRÈS
-- vérification du paiement chez le prestataire (gardes 1 à 3 inchangées).
-- Quand la réservation a expiré (commande 'pending' sans réservation
-- active, ou déjà passée en 'failed' par la purge / cancel_purchase) :
--   1. on reprend le code initial de chaque ligne s'il est encore libre,
--      sinon un autre code disponible du même produit (SKIP LOCKED) ;
--   2. si tous les codes sont trouvés : commande 'paid', codes 'sold',
--      incident tracé (résolu automatiquement) ;
--   3. sinon : AUCUN code n'est attribué, la commande passe en
--      'pending_manual_review' (statut existant), la référence de paiement
--      est enregistrée, un incident ouvert est créé dans
--      public.payment_incidents et chaque admin reçoit une notification
--      'manual_review_required'. La fonction RETOURNE (sans exception)
--      { status: 'pending_manual_review', codes: [] } pour que l'incident
--      soit bien enregistré ; les appelants n'envoient alors pas d'email
--      de codes. L'admin réapprovisionne puis relance « Finaliser »
--      (onglet Paiements GeniusPay), ou rembourse.
--
-- Une commande 'pending_manual_review' peut être refinalisée (même
-- logique). 'paid' et 'refunded' restent refusées (purchase_not_pending).
--
-- Idempotente. Retour arrière : en fin de fichier.
-- ============================================================


-- ----------------------------------------------------------
-- 1. Incidents de paiement
-- ----------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.payment_incidents (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_id   uuid        NOT NULL REFERENCES public.purchases(id) ON DELETE CASCADE,
  kind          text        NOT NULL
                CHECK (kind IN ('late_payment_no_stock', 'late_payment_reallocated', 'late_payment_same_codes')),
  status        text        NOT NULL DEFAULT 'open'
                CHECK (status IN ('open', 'resolved')),
  payment_reference text,
  missing_codes integer     NOT NULL DEFAULT 0,
  details       jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  resolved_at   timestamptz
);

-- Un seul incident ouvert par commande (appels répétés webhook + verify)
CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_incidents_open_per_purchase
  ON public.payment_incidents (purchase_id) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS idx_payment_incidents_status_created
  ON public.payment_incidents (status, created_at DESC);

ALTER TABLE public.payment_incidents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payment_incidents FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.payment_incidents TO authenticated;   -- filtré par la RLS (admins)
GRANT ALL ON public.payment_incidents TO service_role;

DROP POLICY IF EXISTS "payment_incidents_admin_read" ON public.payment_incidents;
CREATE POLICY "payment_incidents_admin_read"
ON public.payment_incidents
FOR SELECT
TO authenticated
USING (public.is_admin());


-- ----------------------------------------------------------
-- 2. finalize_purchase : réattribution ou revue manuelle
--    Signature inchangée (uuid, text, text) : l'ACL (service_role seul)
--    est conservée par CREATE OR REPLACE et réaffirmée plus bas.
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

  -- Verrou de la commande (double finalisation webhook + verify)
  SELECT * INTO v_purchase
  FROM public.purchases
  WHERE id = p_purchase_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_purchase.status NOT IN ('pending', 'failed', 'pending_manual_review') THEN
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

  -- Paiement tardif ? (plus aucune réservation active pour cette commande,
  -- ou commande déjà sortie de 'pending')
  v_late := v_purchase.status <> 'pending'
            OR NOT EXISTS (
              SELECT 1 FROM public.cart_reservations cr
              WHERE cr.purchase_id = p_purchase_id
                AND cr.expires_at >= now()
            );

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
          gc.status = 'available'
          OR (
            gc.status = 'reserved'
            -- réservé par nous, ou par une réservation expirée d'un autre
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
            AND p2.status IN ('paid', 'refunded')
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
          gc.status = 'available'
          OR (
            gc.status = 'reserved'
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
            AND p2.status IN ('paid', 'refunded')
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

  -- ── Stock insuffisant : revue manuelle, aucun code attribué ──────────────
  IF v_missing > 0 THEN
    UPDATE public.purchases
    SET status              = 'pending_manual_review',
        stripe_session_id   = COALESCE(NULLIF(p_stripe_session_id, ''), stripe_session_id),
        geniuspay_reference = COALESCE(NULLIF(p_geniuspay_reference, ''), geniuspay_reference),
        updated_at          = now()
    WHERE id = p_purchase_id;

    -- Les réservations restantes ne servent plus (la commande ne peut
    -- plus être payée une seconde fois) : on libère les codes.
    DELETE FROM public.cart_reservations WHERE purchase_id = p_purchase_id;

    INSERT INTO public.payment_incidents (purchase_id, kind, status, payment_reference, missing_codes, details)
    VALUES (
      p_purchase_id, 'late_payment_no_stock', 'open', v_reference, v_missing,
      jsonb_build_object(
        'previous_status', v_purchase.status,
        'items',           (SELECT count(*) FROM public.purchase_items WHERE purchase_id = p_purchase_id),
        'total_amount',    v_purchase.total_amount
      )
    )
    ON CONFLICT (purchase_id) WHERE status = 'open'
    DO UPDATE SET missing_codes = EXCLUDED.missing_codes,
                  details       = public.payment_incidents.details || jsonb_build_object('last_retry_at', now())
    RETURNING id INTO v_incident_id;

    -- Notifier les admins une seule fois par incident (pas à chaque relance)
    IF NOT EXISTS (
      SELECT 1 FROM public.notifications n
      WHERE n.type = 'manual_review_required'
        AND n.metadata->>'incident_id' = v_incident_id::text
    ) THEN
      INSERT INTO public.notifications (user_id, type, title, body, metadata)
      SELECT u.id,
             'manual_review_required',
             'Paiement reçu sans stock disponible',
             format('Commande %s payée après expiration de la réservation : %s code(s) manquant(s). Réapprovisionner puis « Finaliser », ou rembourser.',
                    left(p_purchase_id::text, 8), v_missing),
             jsonb_build_object('purchase_id', p_purchase_id, 'incident_id', v_incident_id,
                                'payment_reference', v_reference)
      FROM public.users u
      WHERE u.role = 'admin' AND u.is_blocked = false;
    END IF;

    RETURN jsonb_build_object(
      'purchase_id',    p_purchase_id,
      'status',         'pending_manual_review',
      'missing_codes',  v_missing,
      'customer_email', v_purchase.customer_email,
      'customer_name',  v_purchase.customer_name,
      'total_amount',   v_purchase.total_amount,
      'codes',          '[]'::jsonb
    );
  END IF;

  -- ── Tous les codes sont disponibles : livraison ───────────────────────────
  FOR i IN 1 .. coalesce(array_length(v_assign_items, 1), 0) LOOP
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

  -- Libère aussi d'éventuels codes initiaux encore réservés par nous mais
  -- remplacés (trigger : 'reserved' -> 'available').
  DELETE FROM public.cart_reservations WHERE purchase_id = p_purchase_id;

  IF v_late THEN
    UPDATE public.payment_incidents
    SET status = 'resolved', resolved_at = now(),
        details = COALESCE(details, '{}'::jsonb) || jsonb_build_object('resolved_by', 'finalize_purchase', 'replaced_codes', v_replaced)
    WHERE purchase_id = p_purchase_id AND status = 'open';

    INSERT INTO public.payment_incidents (purchase_id, kind, status, payment_reference, details, resolved_at)
    VALUES (
      p_purchase_id,
      CASE WHEN v_replaced > 0 THEN 'late_payment_reallocated' ELSE 'late_payment_same_codes' END,
      'resolved', v_reference,
      jsonb_build_object('previous_status', v_purchase.status, 'replaced_codes', v_replaced),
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

REVOKE ALL ON FUNCTION public.finalize_purchase(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_purchase(uuid, text, text) TO service_role;


-- ----------------------------------------------------------
-- 3. Auto-contrôle
-- ----------------------------------------------------------

DO $$
BEGIN
  IF has_function_privilege('anon', 'public.finalize_purchase(uuid,text,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.finalize_purchase(uuid,text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'late_payment_reallocation: finalize_purchase exécutable par un rôle client';
  END IF;
  IF has_table_privilege('anon', 'public.payment_incidents', 'SELECT')
     OR has_table_privilege('authenticated', 'public.payment_incidents', 'INSERT')
     OR has_table_privilege('authenticated', 'public.payment_incidents', 'UPDATE') THEN
    RAISE EXCEPTION 'late_payment_reallocation: payment_incidents ouverte en écriture/lecture anonyme';
  END IF;
END;
$$;


-- ----------------------------------------------------------
-- PLAN DE RETOUR ARRIÈRE (ne pas exécuter sauf décision explicite)
--   Réappliquer la section 1 de 20261030120000_lock_finalize_purchase.sql
--   (finalize_purchase avec gardes, sans réattribution), puis son bloc
--   REVOKE/GRANT. La table payment_incidents peut être conservée (historique)
--   ou supprimée : DROP TABLE public.payment_incidents;
-- ----------------------------------------------------------
