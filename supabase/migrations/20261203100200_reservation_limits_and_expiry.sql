-- ============================================================
-- 20261203100200_reservation_limits_and_expiry.sql
-- Correctif S5 (revue F-3, F-12, F-15, F-16) : réservation de stock
-- abusive.
--
-- Constat : une réservation pouvait bloquer des codes sans limite de
-- quantité (aucun plafond par commande ni par compte) et, via la RLS
-- (corrigée en 20261203100100), sans limite de durée. Les réservations
-- expirées n'étaient libérées qu'au prochain checkout (ou par un cron non
-- garanti), et la commande restait 'pending' indéfiniment.
--
-- Correctif :
--   1. Paramètres dans public.app_settings (modifiables à chaud, bornés
--      en base pour éviter une valeur aberrante) :
--        reservation_duration_minutes       30  (borné 10..30)
--        max_quantity_per_item              10  (borné 1..100)
--        max_items_per_order                10  (borné 1..100)
--        max_active_checkouts_per_user       3  (borné 1..20)
--        max_active_reserved_codes_per_user 10  (borné 1..200)
--   2. checkout_reserve_codes : contrôle des quantités et des plafonds,
--      verrou par utilisateur (pas de contournement par requêtes
--      concurrentes), purge des réservations expirées, et plus aucun code
--      en clair dans la valeur de retour.
--   3. purge_expired_reservations : libère les codes ET passe en 'failed'
--      les commandes 'pending' dont toutes les réservations ont expiré.
--      Réservée au service_role (et à pg_cron, qui tourne en postgres).
--   4. Mise en quarantaine des réservations manifestement illégitimes
--      (expires_at au-delà de l'ancien maximum de 120 min) : copie pour
--      l'investigation S2, puis expiration immédiate.
--   5. Planification pg_cron toutes les 5 min si l'extension est active.
--
-- Migration idempotente ; auto-contrôle en fin de fichier.
-- Retour arrière : voir en fin de fichier.
-- ============================================================


-- ----------------------------------------------------------
-- 1. Paramètres
-- ----------------------------------------------------------

INSERT INTO public.app_settings (key, value, description) VALUES
  ('max_quantity_per_item', '10',
   'Nombre maximum de codes d''un même produit par commande (borné 1..100).'),
  ('max_items_per_order', '10',
   'Nombre maximum de codes au total dans une commande (borné 1..100).'),
  ('max_active_checkouts_per_user', '3',
   'Nombre maximum de commandes en attente de paiement (réservations actives) par compte (borné 1..20).'),
  ('max_active_reserved_codes_per_user', '10',
   'Nombre maximum de codes réservés simultanément par compte, toutes commandes confondues (borné 1..200).')
ON CONFLICT (key) DO NOTHING;

-- Durée de réservation : nouveau maximum 30 min. La valeur par défaut
-- d'origine (32) est ramenée à 30 ; une valeur choisie à la main est
-- conservée (et bornée à l'exécution).
UPDATE public.app_settings
SET value       = '30',
    description = 'Durée de réservation exclusive des codes en minutes (bornée 10..30). Modifiable à chaud.',
    updated_at  = now()
WHERE key = 'reservation_duration_minutes'
  AND value = '32';

UPDATE public.app_settings
SET description = 'Durée de réservation exclusive des codes en minutes (bornée 10..30). Modifiable à chaud.'
WHERE key = 'reservation_duration_minutes';

INSERT INTO public.app_settings (key, value, description)
VALUES ('reservation_duration_minutes', '30',
        'Durée de réservation exclusive des codes en minutes (bornée 10..30). Modifiable à chaud.')
ON CONFLICT (key) DO NOTHING;


-- Lecture typée et bornée d'un paramètre entier. Valeur absente ou non
-- numérique : valeur par défaut. Non exposée aux clients.
CREATE OR REPLACE FUNCTION public.app_setting_int(
  p_key     text,
  p_default integer,
  p_min     integer,
  p_max     integer
)
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_raw text;
  v_val integer;
BEGIN
  SELECT value INTO v_raw FROM public.app_settings WHERE key = p_key;
  IF v_raw IS NOT NULL AND btrim(v_raw) ~ '^[0-9]{1,6}$' THEN
    v_val := btrim(v_raw)::integer;
  ELSE
    v_val := p_default;
  END IF;
  RETURN GREATEST(p_min, LEAST(p_max, v_val));
END;
$$;

REVOKE ALL ON FUNCTION public.app_setting_int(text, integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_setting_int(text, integer, integer, integer) TO service_role;


-- ----------------------------------------------------------
-- 2. purge_expired_reservations : libère les codes et clôt les commandes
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

  -- Une commande dont plus aucune réservation n'est active ne peut plus
  -- être finalisée (finalize_purchase lève reservation_expired) : on la
  -- clôt pour qu'elle ne reste pas 'pending' indéfiniment.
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

  RETURN COALESCE(v_deleted, 0);
END;
$$;

REVOKE ALL ON FUNCTION public.purge_expired_reservations() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_expired_reservations() TO service_role;


-- ----------------------------------------------------------
-- 3. checkout_reserve_codes : quantités, plafonds, verrou, pas de code
--    en clair. Signature inchangée (jsonb, jsonb, text, numeric, numeric,
--    numeric, uuid) : CREATE OR REPLACE conserve l'ACL (service_role seul,
--    cf. 20261030120000), réaffirmée plus bas.
-- ----------------------------------------------------------

CREATE OR REPLACE FUNCTION public.checkout_reserve_codes(
  p_items          jsonb,    -- [{product_id, name, quantity, unit_price, unit_cost, category_id}]
  p_customer       jsonb,    -- {full_name, phone, email}
  p_payment_method text,
  p_total_amount   numeric,
  p_total_cost     numeric,
  p_total_profit   numeric,
  p_user_id        uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_purchase_id         uuid;
  v_expires_at          timestamptz;
  v_reservation_minutes integer;
  v_max_qty_item        integer;
  v_max_items_order     integer;
  v_max_checkouts       integer;
  v_max_codes_user      integer;
  v_active_checkouts    integer;
  v_active_codes        integer;
  v_requested           integer := 0;
  v_qty                 integer;
  item_rec              jsonb;
  qty_i                 integer;
  v_code_id             uuid;
  reserved_codes        jsonb := '[]'::jsonb;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'user_required';
  END IF;

  -- Paramètres (bornés)
  v_reservation_minutes := public.app_setting_int('reservation_duration_minutes', 30, 10, 30);
  v_max_qty_item        := public.app_setting_int('max_quantity_per_item', 10, 1, 100);
  v_max_items_order     := public.app_setting_int('max_items_per_order', 10, 1, 100);
  v_max_checkouts       := public.app_setting_int('max_active_checkouts_per_user', 3, 1, 20);
  v_max_codes_user      := public.app_setting_int('max_active_reserved_codes_per_user', 10, 1, 200);

  -- Validation des articles AVANT toute écriture
  IF p_items IS NULL
     OR jsonb_typeof(p_items) <> 'array'
     OR jsonb_array_length(p_items) = 0
     OR jsonb_array_length(p_items) > v_max_items_order THEN
    RAISE EXCEPTION 'invalid_items'
      USING DETAIL = format('Entre 1 et %s articles par commande', v_max_items_order);
  END IF;

  FOR item_rec IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    IF jsonb_typeof(item_rec) <> 'object'
       OR COALESCE(item_rec->>'quantity', '') !~ '^[0-9]{1,4}$' THEN
      RAISE EXCEPTION 'invalid_items' USING DETAIL = 'Quantité invalide';
    END IF;
    v_qty := (item_rec->>'quantity')::integer;
    IF v_qty < 1 OR v_qty > v_max_qty_item THEN
      RAISE EXCEPTION 'quantity_limit_exceeded'
        USING DETAIL = format('Maximum %s code(s) par produit et par commande', v_max_qty_item);
    END IF;
    v_requested := v_requested + v_qty;
  END LOOP;

  IF v_requested > v_max_items_order THEN
    RAISE EXCEPTION 'quantity_limit_exceeded'
      USING DETAIL = format('Maximum %s code(s) par commande', v_max_items_order);
  END IF;

  -- Sérialise les checkouts d'un même compte : deux requêtes concurrentes
  -- ne peuvent pas dépasser ensemble les plafonds ci-dessous.
  PERFORM pg_advisory_xact_lock(hashtextextended('checkout_reserve_codes:' || p_user_id::text, 0));

  -- Libère les réservations expirées (tous comptes) et clôt les commandes
  -- correspondantes.
  PERFORM public.purge_expired_reservations();

  SELECT COUNT(DISTINCT purchase_id), COUNT(*)
  INTO v_active_checkouts, v_active_codes
  FROM public.cart_reservations
  WHERE user_id = p_user_id
    AND expires_at > now();

  IF v_active_checkouts >= v_max_checkouts THEN
    RAISE EXCEPTION 'too_many_reservations'
      USING DETAIL = format('Max %s commandes en attente de paiement simultanément', v_max_checkouts);
  END IF;

  IF v_active_codes + v_requested > v_max_codes_user THEN
    RAISE EXCEPTION 'reservation_quota_exceeded'
      USING DETAIL = format('Max %s codes réservés simultanément par compte', v_max_codes_user);
  END IF;

  -- Créer la purchase en statut pending
  INSERT INTO public.purchases (
    user_id,
    total_amount,
    status,
    payment_method,
    customer_name,
    customer_phone,
    customer_email,
    total_cost,
    total_profit
  ) VALUES (
    p_user_id,
    p_total_amount,
    'pending',
    p_payment_method,
    p_customer->>'full_name',
    p_customer->>'phone',
    NULLIF(p_customer->>'email', ''),
    p_total_cost,
    p_total_profit
  )
  RETURNING id INTO v_purchase_id;

  -- Pour chaque article, réserver autant de codes que la quantité demandée
  FOR item_rec IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    FOR qty_i IN 1..(item_rec->>'quantity')::integer
    LOOP
      -- Verrouillage atomique : SKIP LOCKED garantit zéro race condition.
      -- Les codes 'reserved' dont la réservation a expiré restent éligibles
      -- (filet de sécurité si la purge n'a pas tout libéré).
      SELECT gc.id
      INTO v_code_id
      FROM public.gift_codes gc
      WHERE gc.product_id = (item_rec->>'product_id')::uuid
        AND (
          gc.status = 'available'
          OR (
            gc.status = 'reserved'
            AND NOT EXISTS (
              SELECT 1 FROM public.cart_reservations cr
              WHERE cr.gift_code_id = gc.id
                AND cr.expires_at > now()
            )
            AND NOT EXISTS (
              -- jamais un code rattaché à une commande payée
              SELECT 1 FROM public.purchase_items pi
              JOIN public.purchases p ON p.id = pi.purchase_id
              WHERE pi.gift_code_id = gc.id
                AND p.status = 'paid'
            )
          )
        )
        AND (gc.expires_at IS NULL OR gc.expires_at > now()::date)
      LIMIT 1
      FOR UPDATE SKIP LOCKED;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'gift_code_not_available'
          USING HINT    = item_rec->>'product_id',
                DETAIL  = format('Aucun code disponible pour le produit %s', item_rec->>'product_id');
      END IF;

      -- Supprimer toute réservation expirée résiduelle sur ce code
      DELETE FROM public.cart_reservations
      WHERE gift_code_id = v_code_id AND expires_at < now();

      -- Pré-réserver le code
      UPDATE public.gift_codes
      SET
        status          = 'reserved',
        sold_to_user_id = p_user_id,
        updated_at      = now()
      WHERE id = v_code_id;

      INSERT INTO public.cart_reservations (user_id, gift_code_id, purchase_id, expires_at)
      VALUES (
        p_user_id,
        v_code_id,
        v_purchase_id,
        now() + make_interval(mins => v_reservation_minutes)
      )
      RETURNING expires_at INTO v_expires_at;

      INSERT INTO public.purchase_items (
        purchase_id,
        product_id,
        category_id,
        gift_code_id,
        quantity,
        unit_price,
        unit_cost,
        total_price
      ) VALUES (
        v_purchase_id,
        (item_rec->>'product_id')::uuid,
        (item_rec->>'category_id')::uuid,
        v_code_id,
        1,
        (item_rec->>'unit_price')::numeric,
        (item_rec->>'unit_cost')::numeric,
        (item_rec->>'unit_price')::numeric
      );

      -- Plus de code en clair dans la réponse (revue F-15 / R-10)
      reserved_codes := reserved_codes || jsonb_build_array(jsonb_build_object(
        'code_id',      v_code_id,
        'product_id',   item_rec->>'product_id',
        'product_name', item_rec->>'name'
      ));
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object(
    'purchase_id',              v_purchase_id,
    'reserved_codes',           reserved_codes,
    'expires_at',               v_expires_at,
    'reservation_duration_min', v_reservation_minutes
  );
END;
$$;

REVOKE ALL ON FUNCTION public.checkout_reserve_codes(jsonb, jsonb, text, numeric, numeric, numeric, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.checkout_reserve_codes(jsonb, jsonb, text, numeric, numeric, numeric, uuid) TO service_role;

-- Valeur par défaut de la colonne alignée sur la nouvelle durée maximale
ALTER TABLE public.cart_reservations
  ALTER COLUMN expires_at SET DEFAULT (now() + interval '30 minutes');


-- ----------------------------------------------------------
-- 4. Quarantaine des réservations illégitimes (traces de S5 / S4)
--    Aucune réservation légitime n'a jamais dépassé 120 min (ancien
--    maximum) : au-delà, elle a été écrite directement par un client via
--    l'ancienne policy FOR ALL. On garde une copie pour l'investigation
--    (S2), puis on l'expire pour libérer le stock.
-- ----------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.security_quarantine_cart_reservations (
  quarantined_at timestamptz NOT NULL DEFAULT now(),
  reason         text        NOT NULL,
  id             uuid        NOT NULL,
  user_id        uuid,
  gift_code_id   uuid,
  purchase_id    uuid,
  expires_at     timestamptz,
  created_at     timestamptz,
  PRIMARY KEY (id, quarantined_at)
);

ALTER TABLE public.security_quarantine_cart_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.security_quarantine_cart_reservations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.security_quarantine_cart_reservations TO service_role;

DROP POLICY IF EXISTS "security_quarantine_admin_read" ON public.security_quarantine_cart_reservations;
CREATE POLICY "security_quarantine_admin_read"
ON public.security_quarantine_cart_reservations
FOR SELECT
TO authenticated
USING (public.is_admin());
-- (aucun GRANT à authenticated : lecture via SQL editor / service_role ;
--  la policy n'ouvre rien tant qu'un GRANT SELECT n'est pas ajouté)

DO $$
DECLARE
  v_count integer;
BEGIN
  INSERT INTO public.security_quarantine_cart_reservations
    (reason, id, user_id, gift_code_id, purchase_id, expires_at, created_at)
  SELECT 'expires_at > now() + 120 min (écriture client directe probable)',
         cr.id, cr.user_id, cr.gift_code_id, cr.purchase_id, cr.expires_at, cr.created_at
  FROM public.cart_reservations cr
  WHERE cr.expires_at > now() + interval '120 minutes'
    AND NOT EXISTS (
      SELECT 1 FROM public.security_quarantine_cart_reservations q WHERE q.id = cr.id
    );
  GET DIAGNOSTICS v_count = ROW_COUNT;

  IF v_count > 0 THEN
    RAISE NOTICE 'reservation_limits: % réservation(s) suspecte(s) mise(s) en quarantaine puis expirée(s)', v_count;
    UPDATE public.cart_reservations
    SET expires_at = now() - interval '1 second'
    WHERE expires_at > now() + interval '120 minutes';
  END IF;

  PERFORM public.purge_expired_reservations();
END;
$$;


-- ----------------------------------------------------------
-- 5. pg_cron : purge toutes les 5 minutes (si l'extension est active)
--    Sans pg_cron, la purge a lieu à chaque checkout (route + RPC) ;
--    le stock affiché (products.stock_available) peut alors rester bas
--    jusqu'au checkout suivant.
-- ----------------------------------------------------------

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    EXECUTE $cron$
      SELECT cron.schedule(
        'purge-expired-reservations',
        '*/5 * * * *',
        'SELECT public.purge_expired_reservations();'
      )
    $cron$;
  ELSE
    RAISE NOTICE 'reservation_limits: pg_cron absent, purge planifiée NON créée (voir docs/06-securite/correctifs-s2-s5.md)';
  END IF;
END;
$$;


-- ----------------------------------------------------------
-- 6. Auto-contrôle
-- ----------------------------------------------------------

DO $$
DECLARE
  r      record;
  v_role text;
BEGIN
  FOR r IN
    SELECT p.oid, p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('checkout_reserve_codes', 'purge_expired_reservations', 'app_setting_int')
  LOOP
    FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF has_function_privilege(v_role, r.oid, 'EXECUTE') THEN
        RAISE EXCEPTION 'reservation_limits: % garde EXECUTE sur %', v_role, r.sig;
      END IF;
    END LOOP;
    IF NOT has_function_privilege('service_role', r.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'reservation_limits: service_role n''a pas EXECUTE sur %', r.sig;
    END IF;
  END LOOP;

  -- (seuil à 120 min : des réservations légitimes à 32 min, créées juste
  --  avant la migration avec l'ancien réglage, restent valides)
  IF EXISTS (SELECT 1 FROM public.cart_reservations WHERE expires_at > now() + interval '120 minutes') THEN
    RAISE EXCEPTION 'reservation_limits: des réservations dépassent encore la durée maximale';
  END IF;
END;
$$;


-- ----------------------------------------------------------
-- PLAN DE RETOUR ARRIÈRE (ne pas exécuter sauf décision explicite)
--   - Assouplir les plafonds sans migration :
--       UPDATE public.app_settings SET value = '<n>' WHERE key = '<clé>';
--   - Désactiver la purge planifiée :
--       SELECT cron.unschedule('purge-expired-reservations');
--   - Revenir aux fonctions précédentes : réappliquer les sections 2 et 3
--     de 20260525000002_dynamic_reservation_duration.sql et la section 3
--     de 20260515200000_atomic_checkout.sql, PUIS réappliquer le bloc
--     REVOKE/GRANT de 20261030120000_lock_finalize_purchase.sql (section 2)
--     pour ne pas rouvrir checkout_reserve_codes aux clients.
--   - La table security_quarantine_cart_reservations est une pièce
--     d'investigation : ne la supprimer qu'après clôture de S2.
--   Les réservations expirées par la section 4 ne sont pas restaurables
--   (elles étaient illégitimes) ; leur copie est dans la table de
--   quarantaine.
-- ----------------------------------------------------------
