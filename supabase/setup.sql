-- 宜蘭行程網站的資料表：每次儲存新增一列，等於完整的修改紀錄
create table if not exists public.trip_versions (
  id          bigint generated always as identity primary key,
  trip        text        not null,
  rev         integer     not null check (rev > 0),
  name        text        not null check (char_length(name) between 1 and 30),
  data        jsonb       not null,
  created_at  timestamptz not null default now(),
  unique (trip, rev)            -- 兩個人同時存同一版時，後到的會失敗 → 網站提示衝突
);

alter table public.trip_versions enable row level security;

-- 任何人都能讀
drop policy if exists "anyone can read" on public.trip_versions;
create policy "anyone can read" on public.trip_versions
  for select to anon, authenticated using (true);

-- 任何人都能新增版本（不能修改或刪除舊版本，所以紀錄永遠可以還原）
drop policy if exists "anyone can add a version" on public.trip_versions;
create policy "anyone can add a version" on public.trip_versions
  for insert to anon, authenticated
  with check (
    trip = 'yilan'
    and jsonb_typeof(data -> 'days') = 'array'
    and pg_column_size(data) < 100000
  );

grant select, insert on public.trip_versions to anon, authenticated;
