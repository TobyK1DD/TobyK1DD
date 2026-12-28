-- ═══════════════════════════════════════════════════
-- Blog tools: drafts, scheduling, pinned posts, version history
-- Run once in Supabase → SQL Editor. Safe to run again.
-- Existing posts stay published with their current dates.
-- ═══════════════════════════════════════════════════

BEGIN;

-- NEW COLUMNS
-- A scheduled post is a published post whose publish_at is still in the future.
ALTER TABLE public.blog_posts
  ADD COLUMN IF NOT EXISTS status     TEXT NOT NULL DEFAULT 'published'
    CHECK (status IN ('draft', 'published')),
  ADD COLUMN IF NOT EXISTS publish_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS pinned     BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;


-- WHO CAN WRITE
-- Being signed in is not enough: the account has to be listed here.
CREATE TABLE IF NOT EXISTS public.blog_admins (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE
);
ALTER TABLE public.blog_admins ENABLE ROW LEVEL SECURITY;  -- no policies: not readable from the site

-- The first account created is the blog's owner.
INSERT INTO public.blog_admins (user_id)
  SELECT id FROM auth.users
  WHERE NOT EXISTS (SELECT 1 FROM public.blog_admins)
  ORDER BY created_at LIMIT 1;

CREATE OR REPLACE FUNCTION public.is_blog_admin() RETURNS BOOLEAN
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
  AS $$ SELECT EXISTS (SELECT 1 FROM public.blog_admins WHERE user_id = (SELECT auth.uid())) $$;


-- READ AND WRITE RULES
-- Visitors only ever receive posts that are live. Drafts never leave the database.
DROP POLICY IF EXISTS "blog_posts_public_read" ON public.blog_posts;
CREATE POLICY "blog_posts_public_read" ON public.blog_posts
  FOR SELECT TO anon, authenticated
  USING (
    (status = 'published' AND COALESCE(publish_at, created_at) <= now())
    OR (SELECT public.is_blog_admin())
  );

DROP POLICY IF EXISTS "blog_posts_auth_insert" ON public.blog_posts;
CREATE POLICY "blog_posts_auth_insert" ON public.blog_posts
  FOR INSERT TO authenticated WITH CHECK ((SELECT public.is_blog_admin()));

DROP POLICY IF EXISTS "blog_posts_auth_update" ON public.blog_posts;
CREATE POLICY "blog_posts_auth_update" ON public.blog_posts
  FOR UPDATE TO authenticated
  USING ((SELECT public.is_blog_admin())) WITH CHECK ((SELECT public.is_blog_admin()));

DROP POLICY IF EXISTS "blog_posts_auth_delete" ON public.blog_posts;
CREATE POLICY "blog_posts_auth_delete" ON public.blog_posts
  FOR DELETE TO authenticated USING ((SELECT public.is_blog_admin()));


-- VERSION HISTORY
-- Each time a post's text changes, the previous version is kept (latest 20 per post).
CREATE TABLE IF NOT EXISTS public.blog_post_versions (
  id       BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  post_id  UUID NOT NULL REFERENCES public.blog_posts(id) ON DELETE CASCADE,
  title    TEXT NOT NULL,
  content  TEXT NOT NULL,
  excerpt  TEXT,
  tags     TEXT[],
  images   TEXT[],
  saved_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS blog_post_versions_post_idx
  ON public.blog_post_versions (post_id, id DESC);
ALTER TABLE public.blog_post_versions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admin can read versions" ON public.blog_post_versions;
CREATE POLICY "Admin can read versions" ON public.blog_post_versions
  FOR SELECT TO authenticated USING ((SELECT public.is_blog_admin()));
GRANT SELECT ON public.blog_post_versions TO authenticated;

CREATE OR REPLACE FUNCTION public.keep_blog_post_version() RETURNS TRIGGER
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF (OLD.title, OLD.content, OLD.excerpt, OLD.tags, OLD.images)
     IS DISTINCT FROM (NEW.title, NEW.content, NEW.excerpt, NEW.tags, NEW.images) THEN
    INSERT INTO public.blog_post_versions (post_id, title, content, excerpt, tags, images)
      VALUES (OLD.id, OLD.title, OLD.content, OLD.excerpt, OLD.tags, OLD.images);
    DELETE FROM public.blog_post_versions
      WHERE post_id = OLD.id AND id NOT IN (
        SELECT v.id FROM public.blog_post_versions v
        WHERE v.post_id = OLD.id ORDER BY v.id DESC LIMIT 20);
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.keep_blog_post_version() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS keep_blog_post_version ON public.blog_posts;
CREATE TRIGGER keep_blog_post_version BEFORE UPDATE ON public.blog_posts
  FOR EACH ROW EXECUTE FUNCTION public.keep_blog_post_version();

COMMIT;

-- Tell the API about the new columns straight away.
NOTIFY pgrst, 'reload schema';
