-- ============================================================
-- 20261203101000_admin_refund_purchase.sql
-- Revue du 03/12/2026, section 12 : L3-02 (codes gelés au remboursement)
-- et flux de remboursement admin.
--
-- Constat (L3-02) : rembourser une commande jamais livrée
-- (pending_manual_review, failed, pending) par un simple UPDATE de statut
-- laissait ses purchase_items liés à des codes non vendus. Comme
-- finalize_purchase exclut les codes liés à une commande 'refunded', ces
-- codes devenaient invendables en remplacement, et le script S2 (req. 8)
-- signalait de fausses doubles ventes.
--
-- Correctif :
--   1. public.admin_refund_purchase(...) (SECURITY DEFINER, search_path
--      vide, service_role seul, commande verrouillée FOR UPDATE) : seul
--      chemin de passage en 'refunded' pour l'admin :
--        - commande 'paid' (livrée) : codes 'sold' -> 'refunded' (jamais
--          remis en vente, comme process_refund) ;
--        - commande jamais livrée : réservations supprimées, codes liés
--          détachés (purchase_items.gift_code_id = NULL) et remis
--          'available' s'ils étaient réservés pour elle ; un code vendu à
--          un autre client est seulement détaché ;
--        - incidents ouverts clos (note), demandes de remboursement
--          actives passées en 'processed', notification au client,
--          entrée d'audit avec l'admin.
--   2. Trigger de garde : un admin connecté (rôle authenticated) ne peut
--      plus passer directement une commande en 'refunded' : la route
--      PATCH /api/admin/purchases/[id] appelle la fonction ci-dessus, il
--      n'y a donc qu'un seul comportement.
--   3. Réparation des données existantes : codes non livrés encore liés à
--      des commandes déjà 'refunded' -> détachés (et remis 'available' si
--      réservés sans réservation active).
--
-- Dépend de : 20261203100900 (colonnes status_set_by_admin_*, guard).
-- Idempotente. Retour arrière : en fin de fichier.
-- ============================================================


-- ----------------------------------------------------------
-- 1. Fonction de remboursement admin
-- ----------------------------------------------------------

CREATE OR REPLACE FUNCTION public.admin_refund_purchase(
  p_purchase_id       uuid,
  p_admin_id          uuid,
  p_reason            text    DEFAULT NULL,
  p_refund_request_id uuid    DEFAULT NULL,
  p_amount            numeric DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_purchase   public.purchases%ROWTYPE;
  v_request    public.refund_requests%ROWTYPE;
  v_delivered  boolean;
  v_released   integer := 0;
  v_refunded_codes integer := 0;
  v_reason     text := NULLIF(pg_catalog.btrim(COALESCE(p_reason, '')), '');
  v_item       record;
  v_claims     text;
  v_jwt_role   text;
  v_db_role    text;
BEGIN
  -- Revue lot 4 : même garde d'appelant que finalize_purchase (défense en
  -- profondeur si un GRANT revenait aux rôles clients).
  v_claims   := NULLIF(pg_catalog.current_setting('request.jwt.claims', true), '');
  v_jwt_role := COALESCE(
    NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''),
    CASE WHEN v_claims IS NOT NULL THEN v_claims::jsonb ->> 'role' END
  );
  v_db_role  := NULLIF(pg_catalog.current_setting('role', true), 'none');
  IF v_db_role IN ('anon', 'authenticated')
     OR (session_user::text = 'authenticator' AND v_jwt_role IS DISTINCT FROM 'service_role')
     OR ((v_claims IS NOT NULL OR v_jwt_role IS NOT NULL) AND v_jwt_role IS DISTINCT FROM 'service_role') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  -- p_admin_id NULL = remboursement signalé par le prestataire (webhook
  -- GeniusPay payment.refunded, revue lot 4) ; une demande client ne peut
  -- être traitée que par un admin identifié.
  IF p_admin_id IS NULL AND p_refund_request_id IS NOT NULL THEN
    RAISE EXCEPTION 'admin_required';
  END IF;
  IF v_reason IS NOT NULL AND pg_catalog.length(v_reason) > 2000 THEN
    RAISE EXCEPTION 'reason_too_long';
  END IF;
  IF p_amount IS NOT NULL AND p_amount <= 0 THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;

  SELECT * INTO v_purchase
  FROM public.purchases
  WHERE id = p_purchase_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'purchase_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF v_purchase.status::text = 'refunded' THEN
    RAISE EXCEPTION 'purchase_already_refunded' USING ERRCODE = 'P0001';
  END IF;
  IF p_amount IS NOT NULL AND p_amount > v_purchase.total_amount THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;

  -- Demande de remboursement à traiter (flux /api/admin/refunds/[id]/process)
  IF p_refund_request_id IS NOT NULL THEN
    SELECT * INTO v_request
    FROM public.refund_requests
    WHERE id = p_refund_request_id
    FOR UPDATE;
    IF NOT FOUND OR v_request.purchase_id <> p_purchase_id THEN
      RAISE EXCEPTION 'refund_request_not_found' USING ERRCODE = 'P0002';
    END IF;
    IF v_request.status::text <> 'approved' THEN
      RAISE EXCEPTION 'refund_request_not_approved' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  v_delivered := v_purchase.status::text = 'paid';

  IF v_delivered THEN
    -- Codes livrés : jamais remis en vente. 'reserved' couvre les commandes
    -- passées en 'paid' à la main avant le hotfix (codes lisibles par le
    -- client, jamais passés en 'sold'). L'acheteur et la date de vente sont
    -- conservés : preuve si le code est utilisé après le remboursement.
    UPDATE public.gift_codes gc
    SET status = 'refunded', updated_at = now()
    FROM public.purchase_items pi
    WHERE pi.purchase_id = p_purchase_id
      AND gc.id = pi.gift_code_id
      AND gc.status::text IN ('sold', 'reserved');
    GET DIAGNOSTICS v_refunded_codes = ROW_COUNT;
  ELSE
    -- Jamais livrée : libérer le stock
    DELETE FROM public.cart_reservations WHERE purchase_id = p_purchase_id;  -- trigger : reserved -> available

    FOR v_item IN
      SELECT pi.id AS item_id, gc.id AS code_id, gc.status::text AS code_status
      FROM public.purchase_items pi
      JOIN public.gift_codes gc ON gc.id = pi.gift_code_id
      WHERE pi.purchase_id = p_purchase_id
      FOR UPDATE OF pi, gc
    LOOP
      -- Code encore réservé sans réservation active d'une autre commande : remis en stock
      IF v_item.code_status = 'reserved' AND NOT EXISTS (
           SELECT 1 FROM public.cart_reservations cr
           WHERE cr.gift_code_id = v_item.code_id AND cr.expires_at > now()
         ) THEN
        UPDATE public.gift_codes
        SET status = 'available', sold_to_user_id = NULL, updated_at = now()
        WHERE id = v_item.code_id;
      END IF;

      -- 'sold' ici = vendu à un AUTRE client (cette commande n'a jamais été
      -- livrée) : on détache seulement, sans toucher au code.
      UPDATE public.purchase_items SET gift_code_id = NULL WHERE id = v_item.item_id;
      v_released := v_released + 1;
    END LOOP;
  END IF;

  UPDATE public.purchases
  SET status                 = 'refunded',
      status_set_by_admin_at = now(),
      status_set_by_admin_id = p_admin_id,
      updated_at             = now()
  WHERE id = p_purchase_id;

  -- Incidents ouverts : clos avec la note
  UPDATE public.payment_incidents
  SET status      = 'resolved',
      resolved_at = now(),
      resolved_by = p_admin_id,
      admin_note  = COALESCE(v_reason, 'Commande remboursée'),
      details     = COALESCE(details, '{}'::jsonb) || pg_catalog.jsonb_build_object('resolved_by', 'admin_refund')
  WHERE purchase_id = p_purchase_id AND status = 'open';

  -- Demandes de remboursement actives : traitées
  UPDATE public.refund_requests
  SET status      = 'processed',
      reviewed_by = p_admin_id,
      reviewed_at = now(),
      amount      = CASE WHEN id = p_refund_request_id
                         THEN COALESCE(p_amount, v_purchase.total_amount)
                         ELSE COALESCE(amount, v_purchase.total_amount) END,
      admin_note  = COALESCE(admin_note, v_reason)
  WHERE purchase_id = p_purchase_id
    AND status::text IN ('pending', 'approved');

  -- Notification client
  IF v_purchase.user_id IS NOT NULL THEN
    INSERT INTO public.notifications (user_id, type, title, body, metadata)
    VALUES (v_purchase.user_id, 'purchase_refunded', 'Remboursement effectué',
            'Votre commande a été remboursée.',
            pg_catalog.jsonb_build_object('purchase_id', p_purchase_id));
  END IF;

  -- Audit explicite (le trigger d'audit voit auth.uid() = NULL en service_role)
  INSERT INTO public.audit_logs (actor_id, action, table_name, record_id, old_data, new_data)
  VALUES (
    p_admin_id, 'update', 'admin_refund', p_purchase_id,
    pg_catalog.jsonb_build_object('status', v_purchase.status),
    pg_catalog.jsonb_build_object(
      'status', 'refunded', 'delivered', v_delivered,
      'released_codes', v_released, 'refunded_codes', v_refunded_codes,
      'refund_request_id', p_refund_request_id, 'amount', COALESCE(p_amount, v_purchase.total_amount),
      'reason', v_reason)
  );

  RETURN pg_catalog.jsonb_build_object(
    'purchase_id',     p_purchase_id,
    'status',          'refunded',
    'released_codes',  v_released,
    'refunded_codes',  v_refunded_codes,
    'delivered',       v_delivered,
    'previous_status', v_purchase.status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_refund_purchase(uuid, uuid, text, uuid, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_refund_purchase(uuid, uuid, text, uuid, numeric) TO service_role;


-- ----------------------------------------------------------
-- 2. Trigger de garde : 'refunded' réservé au serveur (un seul chemin)
-- ----------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_guard_purchases_client_writes()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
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

  -- UPDATE : 'paid', 'pending' et (depuis 20261203101000) 'refunded' sont
  -- réservés au serveur (finalize_purchase, admin_refund_purchase).
  -- Revue lot 4 : une commande 'paid' (livrée) ou 'refunded' ne change
  -- plus de statut par un admin connecté (ex. paid -> failed, qui la
  -- rendait de nouveau finalisable, ou refunded -> failed).
  IF NEW.status IS DISTINCT FROM OLD.status
     AND (NEW.status IN ('paid', 'pending', 'refunded')
          OR OLD.status IN ('paid', 'refunded')) THEN
    RAISE EXCEPTION 'purchases_status_transition_forbidden'
      USING ERRCODE = '42501',
            DETAIL  = format('Passage en %s réservé au serveur.', NEW.status);
  END IF;

  IF (to_jsonb(NEW) - c_client_writable) IS DISTINCT FROM (to_jsonb(OLD) - c_client_writable) THEN
    RAISE EXCEPTION 'purchases_protected_columns'
      USING ERRCODE = '42501',
            DETAIL  = 'Seul le statut d''une commande est modifiable par un administrateur connecté.';
  END IF;

  -- L2-04 : horodatage APRÈS le contrôle des colonnes
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    NEW.status_set_by_admin_at := now();
    NEW.status_set_by_admin_id := auth.uid();
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_guard_purchases_client_writes() FROM PUBLIC, anon, authenticated;


-- ----------------------------------------------------------
-- 3. Réparation : codes non livrés encore liés à des commandes 'refunded'
--    (un code livré puis remboursé est en statut 'refunded' : non touché)
-- ----------------------------------------------------------

DO $$
DECLARE
  v_freed    integer;
  v_detached integer;
  v_locked   integer;
BEGIN
  -- Revue lot 4 : commandes remboursées qui ont été 'paid' à un moment
  -- (journal d'audit) : leurs codes ont pu être lus par le client. Leurs
  -- codes encore 'reserved' passent en 'refunded' (jamais remis en vente) et
  -- ces commandes sont exclues des deux étapes suivantes.
  CREATE TEMP TABLE tmp_refunded_ever_paid ON COMMIT DROP AS
  SELECT DISTINCT p.id
  FROM public.purchases p
  JOIN public.audit_logs a
    ON a.table_name = 'purchases' AND a.record_id = p.id
   AND a.new_data->>'status' = 'paid'
  WHERE p.status = 'refunded';

  UPDATE public.gift_codes gc
  SET status = 'refunded', updated_at = now()
  FROM public.purchase_items pi
  WHERE gc.id = pi.gift_code_id
    AND pi.purchase_id IN (SELECT id FROM tmp_refunded_ever_paid)
    AND gc.status = 'reserved';
  GET DIAGNOSTICS v_locked = ROW_COUNT;

  UPDATE public.gift_codes gc
  SET status = 'available', sold_to_user_id = NULL, updated_at = now()
  FROM public.purchase_items pi
  JOIN public.purchases p ON p.id = pi.purchase_id
  WHERE gc.id = pi.gift_code_id
    AND p.status = 'refunded'
    AND p.id NOT IN (SELECT id FROM tmp_refunded_ever_paid)
    AND gc.status = 'reserved'
    AND NOT EXISTS (
      SELECT 1 FROM public.cart_reservations cr
      WHERE cr.gift_code_id = gc.id AND cr.expires_at > now()
    );
  GET DIAGNOSTICS v_freed = ROW_COUNT;

  UPDATE public.purchase_items pi
  SET gift_code_id = NULL
  FROM public.purchases p, public.gift_codes gc
  WHERE p.id = pi.purchase_id
    AND gc.id = pi.gift_code_id
    AND p.status = 'refunded'
    AND p.id NOT IN (SELECT id FROM tmp_refunded_ever_paid)
    AND gc.status IN ('available', 'reserved', 'sold')
    -- 'sold' : seulement si le code est vendu via une AUTRE commande payée
    AND (gc.status <> 'sold' OR EXISTS (
          SELECT 1 FROM public.purchase_items pi2
          JOIN public.purchases p2 ON p2.id = pi2.purchase_id
          WHERE pi2.gift_code_id = gc.id AND p2.id <> p.id AND p2.status = 'paid'));
  GET DIAGNOSTICS v_detached = ROW_COUNT;

  IF v_freed + v_detached + v_locked > 0 THEN
    RAISE NOTICE 'admin_refund_purchase: % code(s) remis en stock, % ligne(s) détachée(s) de commandes remboursées non livrées, % code(s) de commandes remboursées déjà payées passés en refunded', v_freed, v_detached, v_locked;
  END IF;
END;
$$;


-- ----------------------------------------------------------
-- 4. Auto-contrôle
-- ----------------------------------------------------------

DO $$
DECLARE
  v_role text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_function_privilege(v_role, 'public.admin_refund_purchase(uuid,uuid,text,uuid,numeric)', 'EXECUTE') THEN
      RAISE EXCEPTION 'admin_refund_purchase: % garde EXECUTE', v_role;
    END IF;
  END LOOP;
  IF NOT has_function_privilege('service_role', 'public.admin_refund_purchase(uuid,uuid,text,uuid,numeric)', 'EXECUTE') THEN
    RAISE EXCEPTION 'admin_refund_purchase: service_role n''a pas EXECUTE';
  END IF;
END;
$$;


-- ----------------------------------------------------------
-- PLAN DE RETOUR ARRIÈRE (ne pas exécuter sauf décision explicite)
--   1. Redéployer un code qui n'appelle plus admin_refund_purchase.
--   2. Réappliquer fn_guard_purchases_client_writes de 20261203100900
--      (autorise de nouveau 'refunded' par un admin connecté).
--   3. DROP FUNCTION public.admin_refund_purchase(uuid, uuid, text, uuid, numeric);
--   La réparation (section 3) n'est pas réversible ; elle ne touche que des
--   liens de commandes remboursées jamais livrées.
-- ----------------------------------------------------------
