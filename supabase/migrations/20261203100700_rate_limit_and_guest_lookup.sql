-- ============================================================
-- 20261203100700_rate_limit_and_guest_lookup.sql
-- Correctif S5-02 (revue du 03/12/2026, ex-F-12) et recommandation R-01
-- (recherche du compte invité).
--
-- 1. Limitation de débit sans service externe : compteurs à fenêtre fixe
--    dans Postgres (public.rate_limit_counters), incrémentés par
--    public.rate_limit_hit() depuis les routes Next.js (service_role).
--    Les clés sont des empreintes SHA-256 calculées côté serveur
--    (ex. "checkout:ip:<sha256>") : ni IP ni email en clair en base.
--    Les seuils sont choisis dans le code (src/lib/rate-limit.ts) ;
--    la base borne seulement les paramètres.
--
-- 2. public.find_auth_user_id_by_email() : le checkout invité retrouve le
--    compte existant à partir de auth.users (source de vérité de
--    l'authentification), insensible à la casse, au lieu de
--    public.users.email (modifiable par le client avant 20261203100400,
--    cf. R-01).
--
-- Fonctions réservées au service_role. Idempotente.
-- Retour arrière : en fin de fichier.
-- ============================================================


-- ----------------------------------------------------------
-- 1. Compteurs de limitation de débit
-- ----------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.rate_limit_counters (
  bucket       text        NOT NULL CHECK (length(bucket) BETWEEN 1 AND 200),
  window_start timestamptz NOT NULL,
  hits         integer     NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, window_start)
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_counters_window
  ON public.rate_limit_counters (window_start);

ALTER TABLE public.rate_limit_counters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rate_limit_counters FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.rate_limit_counters TO service_role;
-- aucune policy : fermé aux rôles clients même si un GRANT revenait


-- Incrémente le compteur de la fenêtre courante et renvoie true si
-- l'appel reste sous la limite (le compteur est incrémenté même au-delà,
-- pour que les rafales restent bloquées jusqu'à la fin de la fenêtre).
CREATE OR REPLACE FUNCTION public.rate_limit_hit(
  p_bucket         text,
  p_limit          integer,
  p_window_seconds integer
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_window timestamptz;
  v_hits   integer;
BEGIN
  IF p_bucket IS NULL OR length(p_bucket) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'rate_limit_invalid_bucket';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100000
     OR p_window_seconds IS NULL OR p_window_seconds NOT BETWEEN 1 AND 86400 THEN
    RAISE EXCEPTION 'rate_limit_invalid_parameters';
  END IF;

  v_window := pg_catalog.to_timestamp(
    pg_catalog.floor(pg_catalog.date_part('epoch', pg_catalog.now()) / p_window_seconds) * p_window_seconds
  );

  INSERT INTO public.rate_limit_counters AS c (bucket, window_start, hits)
  VALUES (p_bucket, v_window, 1)
  ON CONFLICT (bucket, window_start)
  DO UPDATE SET hits = c.hits + 1
  RETURNING c.hits INTO v_hits;

  -- Nettoyage opportuniste (~1 appel sur 100) des fenêtres de plus de 2 jours
  IF pg_catalog.random() < 0.01 THEN
    DELETE FROM public.rate_limit_counters
    WHERE window_start < pg_catalog.now() - interval '2 days';
  END IF;

  RETURN v_hits <= p_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.rate_limit_hit(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rate_limit_hit(text, integer, integer) TO service_role;


-- ----------------------------------------------------------
-- 2. Recherche du compte invité dans auth.users
-- ----------------------------------------------------------

CREATE OR REPLACE FUNCTION public.find_auth_user_id_by_email(p_email text)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT u.id
  FROM auth.users u
  WHERE pg_catalog.lower(u.email) = pg_catalog.lower(pg_catalog.btrim(p_email))
  ORDER BY u.created_at
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.find_auth_user_id_by_email(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_auth_user_id_by_email(text) TO service_role;


-- ----------------------------------------------------------
-- 3. Auto-contrôle
-- ----------------------------------------------------------

DO $$
DECLARE
  v_role text;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_function_privilege(v_role, 'public.rate_limit_hit(text,integer,integer)', 'EXECUTE')
       OR has_function_privilege(v_role, 'public.find_auth_user_id_by_email(text)', 'EXECUTE')
       OR has_table_privilege(v_role, 'public.rate_limit_counters', 'SELECT')
       OR has_table_privilege(v_role, 'public.rate_limit_counters', 'INSERT') THEN
      RAISE EXCEPTION 'rate_limit_and_guest_lookup: % garde un accès', v_role;
    END IF;
  END LOOP;
END;
$$;


-- ----------------------------------------------------------
-- PLAN DE RETOUR ARRIÈRE (ne pas exécuter sauf décision explicite)
-- Le code applicatif tolère l'absence de rate_limit_hit (journalise et
-- laisse passer) mais PAS celle de find_auth_user_id_by_email (checkout
-- invité en 500) : redéployer d'abord un code qui ne l'appelle plus.
--   DROP FUNCTION IF EXISTS public.rate_limit_hit(text, integer, integer);
--   DROP TABLE IF EXISTS public.rate_limit_counters;
--   DROP FUNCTION IF EXISTS public.find_auth_user_id_by_email(text);
-- ----------------------------------------------------------
