-- seeds/684_owner_checkins.sql — the daily job check-in Jacob sends Hank (owner, 2026-12-18).
--
-- "I need it so that I can send him the link, but that I can immediately see his responses without
-- him having to email me back." One long-lived private link (/check-in/<token>), no login. Each day
-- the job list (`items`) is replaced; Hank's answers are saved one row per job as he taps, and anyone
-- holding the link sees them live.
--
-- The token IS the authorisation (like lead_quotes.public_token): only the server, with the service
-- role, reads or writes these tables. RLS is on with no policies, and anon/authenticated get nothing.
--
-- Safe to re-run.

CREATE TABLE IF NOT EXISTS public.owner_checkins (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000001'::uuid,
  public_token  text NOT NULL UNIQUE,
  title         text NOT NULL DEFAULT 'Starr jobs check-in',
  round         text,                                   -- e.g. 2026-12-18, the day the list was sent
  items         jsonb NOT NULL DEFAULT '{}'::jsonb,     -- {round, sent, through, warning, items:[...]}
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.owner_checkin_answers (
  checkin_id  uuid NOT NULL REFERENCES public.owner_checkins(id) ON DELETE CASCADE,
  item_id     text NOT NULL,
  round       text,
  answer      jsonb NOT NULL,                           -- {choice, label, f:{}, note, at}
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (checkin_id, item_id)
);

COMMENT ON TABLE public.owner_checkins IS
  'Daily job check-in sent to the owner by private link (/check-in/<token>). items = the day''s job list.';
COMMENT ON TABLE public.owner_checkin_answers IS
  'The owner''s answer for each job on a check-in, saved as he goes. One row per job, overwritten.';

ALTER TABLE public.owner_checkins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.owner_checkin_answers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.owner_checkins FROM anon, authenticated;
REVOKE ALL ON public.owner_checkin_answers FROM anon, authenticated;
