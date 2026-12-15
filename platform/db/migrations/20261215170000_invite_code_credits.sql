-- Invite codes can carry a dodi AI credit amount.
--
-- invite_codes.dodi_ai_credit_cents: what a sign-up through this code is
-- granted (EUR cents; NULL = no credit). invite_code_redemptions keeps a
-- snapshot of the amount taken at redemption, so editing a code later never
-- changes a grant already given. The platform only records the grant: the
-- commercial ai service reads it from GET /api/whoami and books it into its
-- own ledger, idempotently per redemption id.
--
-- is_invite_code_active now also honours max_uses: before, the registration
-- gate admitted a used-up code and redeem_invite_code then silently skipped
-- the redemption (harmless while codes only gated sign-up, a lost credit now).

ALTER TABLE public.invite_codes
  ADD COLUMN dodi_ai_credit_cents integer
  CONSTRAINT invite_codes_dodi_ai_credit_cents_positive CHECK (dodi_ai_credit_cents > 0);

ALTER TABLE public.invite_code_redemptions
  ADD COLUMN dodi_ai_credit_cents integer
  CONSTRAINT invite_code_redemptions_dodi_ai_credit_cents_positive CHECK (dodi_ai_credit_cents > 0);

CREATE OR REPLACE FUNCTION public.is_invite_code_active(p_code text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
  select exists (
    select 1
    from public.invite_codes c
    where lower(c.code) = lower(btrim(p_code))
      and c.is_active = true
      and (
        c.max_uses is null
        or (
          select count(*)
          from public.invite_code_redemptions r
          where r.invite_code_id = c.id
        ) < c.max_uses
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.redeem_invite_code(p_code text, p_account_id uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
declare
  v_invite public.invite_codes%rowtype;
  v_uses integer;
begin
  select * into v_invite
  from public.invite_codes
  where lower(code) = lower(btrim(p_code))
    and is_active = true
  for update;

  if not found then
    return false;
  end if;

  if v_invite.max_uses is not null then
    select count(*) into v_uses
    from public.invite_code_redemptions
    where invite_code_id = v_invite.id;

    if v_uses >= v_invite.max_uses then
      return false;
    end if;
  end if;

  insert into public.invite_code_redemptions (invite_code_id, account_id, dodi_ai_credit_cents)
  values (v_invite.id, p_account_id, v_invite.dodi_ai_credit_cents)
  on conflict (invite_code_id, account_id) do nothing;

  return true;
end;
$$;

-- reverse:
-- CREATE OR REPLACE FUNCTION public.redeem_invite_code(p_code text, p_account_id uuid) RETURNS boolean
--     LANGUAGE plpgsql SECURITY DEFINER
--     SET search_path TO 'public', 'pg_temp'
--     AS $$
-- declare
--   v_invite public.invite_codes%rowtype;
--   v_uses integer;
-- begin
--   select * into v_invite
--   from public.invite_codes
--   where lower(code) = lower(btrim(p_code))
--     and is_active = true
--   for update;
--   if not found then
--     return false;
--   end if;
--   if v_invite.max_uses is not null then
--     select count(*) into v_uses
--     from public.invite_code_redemptions
--     where invite_code_id = v_invite.id;
--     if v_uses >= v_invite.max_uses then
--       return false;
--     end if;
--   end if;
--   insert into public.invite_code_redemptions (invite_code_id, account_id)
--   values (v_invite.id, p_account_id)
--   on conflict (invite_code_id, account_id) do nothing;
--   return true;
-- end;
-- $$;
-- CREATE OR REPLACE FUNCTION public.is_invite_code_active(p_code text) RETURNS boolean
--     LANGUAGE sql STABLE SECURITY DEFINER
--     SET search_path TO 'public', 'pg_temp'
--     AS $$
--   select exists (
--     select 1
--     from public.invite_codes
--     where lower(code) = lower(btrim(p_code))
--       and is_active = true
--   );
-- $$;
-- ALTER TABLE public.invite_code_redemptions DROP COLUMN dodi_ai_credit_cents;
-- ALTER TABLE public.invite_codes DROP COLUMN dodi_ai_credit_cents;
