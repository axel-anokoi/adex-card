-- ============================================================
-- 20261203100500_storage_images_admin_only.sql
-- Correctif R-02 (revue du 03/12/2026) : bucket Storage `images`.
--
-- Constat (20260515000001_create_storage_bucket.sql) : les policies
-- "Allow authenticated uploads" et "Allow authenticated deletes" acceptent
-- auth.role() in ('authenticated', 'anon') : n'importe qui, avec la clé
-- publique, peut envoyer des fichiers dans le bucket public (hébergement
-- de contenus sous notre domaine Supabase) ou supprimer les images des
-- produits (défiguration de la boutique).
--
-- Correctif :
--   - lecture publique conservée (le site affiche les images produits et
--     catégories ; le bucket est `public`, les URL publiques ne passent
--     d'ailleurs pas par la RLS) ;
--   - INSERT, UPDATE et DELETE réservés aux admins actifs
--     (public.is_admin(), cf. 20261203100300 pour la version SECURITY
--     DEFINER). L'upload de l'application passe par /api/admin/upload,
--     qui utilise la session de l'admin : il reste fonctionnel. Le
--     service_role contourne la RLS de storage.objects.
--
-- Dépend de : 20261203100300_is_admin_security_definer.sql (à appliquer
-- avant, sinon is_admin() peut boucler sur la RLS de users).
-- Idempotente. Retour arrière : en fin de fichier.
-- ============================================================

DROP POLICY IF EXISTS "Allow authenticated uploads" ON storage.objects;
DROP POLICY IF EXISTS "Allow authenticated deletes" ON storage.objects;
DROP POLICY IF EXISTS "images_admin_insert" ON storage.objects;
DROP POLICY IF EXISTS "images_admin_update" ON storage.objects;
DROP POLICY IF EXISTS "images_admin_delete" ON storage.objects;

CREATE POLICY "images_admin_insert"
ON storage.objects
FOR INSERT
TO authenticated
WITH CHECK (bucket_id = 'images' AND public.is_admin());

CREATE POLICY "images_admin_update"
ON storage.objects
FOR UPDATE
TO authenticated
USING (bucket_id = 'images' AND public.is_admin())
WITH CHECK (bucket_id = 'images' AND public.is_admin());

CREATE POLICY "images_admin_delete"
ON storage.objects
FOR DELETE
TO authenticated
USING (bucket_id = 'images' AND public.is_admin());

-- "Allow public read access" (SELECT, bucket images) est conservée.

-- Auto-contrôle : plus aucune policy d'écriture du bucket images ouverte
-- à anon ou à PUBLIC.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage'
      AND tablename  = 'objects'
      AND cmd IN ('INSERT', 'UPDATE', 'DELETE', 'ALL')
      AND (roles && ARRAY['anon', 'public']::name[])
      AND (COALESCE(qual, '') || COALESCE(with_check, '')) LIKE '%images%'
  ) THEN
    RAISE EXCEPTION 'storage_images_admin_only: une policy d''écriture du bucket images reste ouverte à anon/public';
  END IF;
END;
$$;

-- ----------------------------------------------------------
-- PLAN DE RETOUR ARRIÈRE (ne pas exécuter sauf décision explicite ;
-- rouvre R-02)
--   DROP POLICY IF EXISTS "images_admin_insert" ON storage.objects;
--   DROP POLICY IF EXISTS "images_admin_update" ON storage.objects;
--   DROP POLICY IF EXISTS "images_admin_delete" ON storage.objects;
--   CREATE POLICY "Allow authenticated uploads" ON storage.objects
--     FOR INSERT WITH CHECK (bucket_id = 'images' AND auth.role() IN ('authenticated', 'anon'));
--   CREATE POLICY "Allow authenticated deletes" ON storage.objects
--     FOR DELETE USING (bucket_id = 'images' AND auth.role() IN ('authenticated', 'anon'));
-- ----------------------------------------------------------
