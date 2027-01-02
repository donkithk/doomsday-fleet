-- =========================================================
-- 《大宇宙探索：末日艦隊》Phase 3：多人合作 Raid Boss 資料表與原子 RPC
-- 請於 Supabase SQL Editor 執行一次即可：
-- https://supabase.com/dashboard/project/wwybhkxgfnrxvqsozifs/sql/new
-- =========================================================

-- 1. 共享 Raid Boss 狀態表（每隻佔地 4 格、開啟後限時 10 分鐘）
CREATE TABLE IF NOT EXISTS public.raid_bosses (
  id text PRIMARY KEY,
  tier smallint NOT NULL CHECK (tier IN (1, 2, 3)),
  name text NOT NULL,
  q integer NOT NULL,
  r integer NOT NULL,
  max_hp integer NOT NULL CHECK (max_hp > 0),
  hp integer NOT NULL CHECK (hp >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'defeated', 'expired')),
  started_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  defeated_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_raid_bosses_status_expires
  ON public.raid_bosses (status, expires_at DESC);

-- 2. 玩家討伐貢獻與領獎記錄表
CREATE TABLE IF NOT EXISTS public.raid_contributions (
  raid_id text NOT NULL REFERENCES public.raid_bosses(id) ON DELETE CASCADE,
  player_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  fleet_name text NOT NULL DEFAULT '末日艦隊',
  damage integer NOT NULL DEFAULT 0 CHECK (damage >= 0),
  sorties integer NOT NULL DEFAULT 0 CHECK (sorties >= 0),
  claimed boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (raid_id, player_id)
);

CREATE INDEX IF NOT EXISTS idx_raid_contributions_player
  ON public.raid_contributions (player_id, claimed, updated_at DESC);

-- 3. 啟用 RLS（所有登入玩家可讀取 Boss 與傷害排行榜；寫入統一經 SECURITY DEFINER 原子 RPC）
ALTER TABLE public.raid_bosses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.raid_contributions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "raid_bosses_read_all" ON public.raid_bosses;
CREATE POLICY "raid_bosses_read_all"
  ON public.raid_bosses FOR SELECT
  TO authenticated, anon
  USING (true);

DROP POLICY IF EXISTS "raid_contributions_read_all" ON public.raid_contributions;
CREATE POLICY "raid_contributions_read_all"
  ON public.raid_contributions FOR SELECT
  TO authenticated, anon
  USING (true);

GRANT SELECT ON public.raid_bosses TO authenticated, anon;
GRANT SELECT ON public.raid_contributions TO authenticated, anon;

-- 4. RPC：首次遭遇／開啟時建立共享 Boss（啟動 10 分鐘倒數）並回傳最新狀態
CREATE OR REPLACE FUNCTION public.raid_spawn_or_get(
  p_id text,
  p_tier smallint,
  p_name text,
  p_q integer,
  p_r integer,
  p_max_hp integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.raid_bosses%ROWTYPE;
BEGIN
  INSERT INTO public.raid_bosses (id, tier, name, q, r, max_hp, hp, status, started_at, expires_at, updated_at)
  VALUES (
    p_id,
    GREATEST(1, LEAST(3, p_tier)),
    COALESCE(NULLIF(trim(p_name), ''), '末日巨獸'),
    p_q,
    p_r,
    GREATEST(100, p_max_hp),
    GREATEST(100, p_max_hp),
    'active',
    now(),
    now() + interval '10 minutes',
    now()
  )
  ON CONFLICT (id) DO NOTHING;

  SELECT * INTO v_row
  FROM public.raid_bosses
  WHERE id = p_id
  FOR UPDATE;

  IF v_row.status = 'active' AND v_row.hp > 0 AND now() >= v_row.expires_at THEN
    UPDATE public.raid_bosses
    SET status = 'expired', updated_at = now()
    WHERE id = p_id
    RETURNING * INTO v_row;
  END IF;

  RETURN to_jsonb(v_row);
END;
$$;

-- 5. RPC：原子扣血（FOR UPDATE 防多人同時寫入覆蓋，並更新艦隊名稱與貢獻）
CREATE OR REPLACE FUNCTION public.raid_deal_damage(
  p_raid_id text,
  p_damage integer,
  p_fleet_name text DEFAULT '末日艦隊',
  p_increment_sortie boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_boss public.raid_bosses%ROWTYPE;
  v_dmg integer := GREATEST(0, LEAST(COALESCE(p_damage, 0), 20000));
  v_actual integer := 0;
  v_my_dmg integer := 0;
  v_players integer := 0;
  v_name text := COALESCE(NULLIF(left(trim(p_fleet_name), 16), ''), '末日艦隊');
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_signed_in');
  END IF;

  SELECT * INTO v_boss
  FROM public.raid_bosses
  WHERE id = p_raid_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'raid_not_found');
  END IF;

  -- 檢查 10 分鐘限時是否已到
  IF v_boss.status = 'active' AND v_boss.hp > 0 AND now() >= v_boss.expires_at THEN
    UPDATE public.raid_bosses
    SET status = 'expired', updated_at = now()
    WHERE id = p_raid_id
    RETURNING * INTO v_boss;
  END IF;

  IF v_boss.status = 'active' AND v_boss.hp > 0 THEN
    v_actual := LEAST(v_boss.hp, v_dmg);
    UPDATE public.raid_bosses
    SET
      hp = GREATEST(0, hp - v_actual),
      status = CASE WHEN hp - v_actual <= 0 THEN 'defeated' ELSE 'active' END,
      defeated_at = CASE WHEN hp - v_actual <= 0 THEN now() ELSE defeated_at END,
      updated_at = now()
    WHERE id = p_raid_id
    RETURNING * INTO v_boss;

    INSERT INTO public.raid_contributions (raid_id, player_id, fleet_name, damage, sorties, updated_at)
    VALUES (p_raid_id, v_uid, v_name, v_actual, CASE WHEN p_increment_sortie THEN 1 ELSE 0 END, now())
    ON CONFLICT (raid_id, player_id) DO UPDATE
    SET
      fleet_name = EXCLUDED.fleet_name,
      damage = public.raid_contributions.damage + v_actual,
      sorties = public.raid_contributions.sorties + (CASE WHEN p_increment_sortie THEN 1 ELSE 0 END),
      updated_at = now();
  END IF;

  SELECT COALESCE(damage, 0) INTO v_my_dmg
  FROM public.raid_contributions
  WHERE raid_id = p_raid_id AND player_id = v_uid;

  SELECT COUNT(*)::integer INTO v_players
  FROM public.raid_contributions
  WHERE raid_id = p_raid_id AND damage > 0;

  RETURN jsonb_build_object(
    'ok', true,
    'id', v_boss.id,
    'hp', v_boss.hp,
    'max_hp', v_boss.max_hp,
    'status', v_boss.status,
    'expires_at', v_boss.expires_at,
    'defeated_at', v_boss.defeated_at,
    'actual_damage', v_actual,
    'my_damage', COALESCE(v_my_dmg, 0),
    'total_players', COALESCE(v_players, 0)
  );
END;
$$;

-- 6. RPC：防重複領獎（擊破後按貢獻排名與佔比結算）
CREATE OR REPLACE FUNCTION public.raid_claim_reward(p_raid_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_boss public.raid_bosses%ROWTYPE;
  v_contrib public.raid_contributions%ROWTYPE;
  v_rank integer := 1;
  v_total_dmg integer := 1;
  v_share numeric := 0;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_signed_in');
  END IF;

  SELECT * INTO v_boss FROM public.raid_bosses WHERE id = p_raid_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'raid_not_found');
  END IF;
  IF v_boss.status <> 'defeated' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'raid_not_defeated');
  END IF;

  SELECT * INTO v_contrib
  FROM public.raid_contributions
  WHERE raid_id = p_raid_id AND player_id = v_uid
  FOR UPDATE;

  IF NOT FOUND OR v_contrib.damage <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_contribution');
  END IF;
  IF v_contrib.claimed THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_claimed');
  END IF;

  SELECT COUNT(*)::integer + 1 INTO v_rank
  FROM public.raid_contributions
  WHERE raid_id = p_raid_id AND damage > v_contrib.damage;

  SELECT GREATEST(1, COALESCE(SUM(damage), 1))::integer INTO v_total_dmg
  FROM public.raid_contributions
  WHERE raid_id = p_raid_id;

  v_share := ROUND((v_contrib.damage::numeric / v_total_dmg::numeric), 4);

  UPDATE public.raid_contributions
  SET claimed = true, updated_at = now()
  WHERE raid_id = p_raid_id AND player_id = v_uid;

  RETURN jsonb_build_object(
    'ok', true,
    'tier', v_boss.tier,
    'boss_name', v_boss.name,
    'rank', v_rank,
    'my_damage', v_contrib.damage,
    'total_damage', v_total_dmg,
    'damage_share', v_share
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.raid_spawn_or_get(text, smallint, text, integer, integer, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.raid_deal_damage(text, integer, text, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.raid_claim_reward(text) TO authenticated;

-- 7. 啟用 Realtime 推播（可選：令其他手機即時收到扣血／擊破更新）
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.raid_bosses;
    EXCEPTION WHEN duplicate_object THEN
      NULL;
    END;
  END IF;
END;
$$;
