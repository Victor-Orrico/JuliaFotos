-- =====================================================================
--  Fotos protegidas — estrutura do banco
--  Cole TUDO no SQL Editor do Supabase e clique em "Run".
--  Pode rodar de novo sem problema (o script é idempotente).
-- =====================================================================

-- 1) TROQUE pelo seu e-mail (o mesmo do usuário "dono" que você criar
--    em Authentication > Users).
create table if not exists public.settings (
  id int primary key default 1 check (id = 1),
  owner_email text not null
);
insert into public.settings (id, owner_email)
values (1, 'seu-email@exemplo.com')
on conflict (id) do update set owner_email = excluded.owner_email;


-- 2) Tabelas -----------------------------------------------------------

-- Pessoas com quem você compartilha. Cada uma tem um link secreto (token).
create table if not exists public.contacts (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (length(name) between 1 and 80),
  token       text not null unique default encode(extensions.gen_random_bytes(18), 'hex'),
  max_devices int  not null default 2 check (max_devices between 1 and 10),
  created_at  timestamptz not null default now()
);

-- Aparelhos que já abriram o link de cada pessoa.
create table if not exists public.devices (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.photos (
  id         uuid primary key default gen_random_uuid(),
  path       text not null unique,
  caption    text check (length(caption) <= 120),
  created_at timestamptz not null default now(),
  expires_at timestamptz
);

-- Quem pode ver cada foto.
create table if not exists public.photo_viewers (
  photo_id   uuid not null references public.photos (id) on delete cascade,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  primary key (photo_id, contact_id)
);

-- Registro de acessos e alertas. Guarda nome e legenda para o histórico
-- continuar legível depois que a foto ou a pessoa for apagada.
create table if not exists public.access_log (
  id           bigint generated always as identity primary key,
  photo_id     uuid,
  caption      text,
  contact_id   uuid references public.contacts (id) on delete set null,
  contact_name text,
  event        text not null check (event in ('abriu', 'print', 'saiu')),
  at           timestamptz not null default now()
);
create index if not exists access_log_photo_idx on public.access_log (photo_id, contact_id, at desc);
create index if not exists devices_contact_idx on public.devices (contact_id);


-- 3) Funções ------------------------------------------------------------

create or replace function public.is_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(
    lower(auth.jwt() ->> 'email') = (select lower(owner_email) from settings where id = 1),
    false)
$$;

create or replace function public.my_contact() returns uuid
language sql stable security definer set search_path = public as $$
  select contact_id from devices where user_id = auth.uid()
$$;

create or replace function public.can_view(p uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from photos ph
    join photo_viewers v on v.photo_id = ph.id
    where ph.id = p
      and v.contact_id = my_contact()
      and (ph.expires_at is null or ph.expires_at > now()))
$$;

-- O arquivo da foto só é liberado se a pessoa registrou "abriu" há menos de 2 minutos.
create or replace function public.recently_opened(p_path text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from photos ph
    join access_log l on l.photo_id = ph.id
    where ph.path = p_path
      and can_view(ph.id)
      and l.contact_id = my_contact()
      and l.event = 'abriu'
      and l.at > now() - interval '2 minutes')
$$;

-- Liga o aparelho (sessão anônima) à pessoa dona do link.
create or replace function public.claim(p_token text) returns text
language plpgsql security definer set search_path = public as $$
declare
  c contacts;
  n int;
begin
  if auth.uid() is null then
    raise exception 'Sessão não encontrada.';
  end if;
  select * into c from contacts where token = p_token;
  if not found then
    raise exception 'Este link é inválido ou foi desativado.';
  end if;
  if exists (select 1 from devices where user_id = auth.uid() and contact_id = c.id) then
    return c.name;
  end if;
  select count(*) into n from devices where contact_id = c.id;
  if n >= c.max_devices then
    raise exception 'Este link já foi aberto no número máximo de aparelhos permitido.';
  end if;
  insert into devices (user_id, contact_id) values (auth.uid(), c.id)
  on conflict (user_id) do update set contact_id = excluded.contact_id, created_at = now();
  return c.name;
end
$$;

create or replace function public.whoami() returns text
language sql stable security definer set search_path = public as $$
  select name from contacts where id = my_contact()
$$;

create or replace function public.log_event(p_photo uuid, p_event text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_event not in ('abriu', 'print', 'saiu') then
    raise exception 'Evento inválido.';
  end if;
  if not can_view(p_photo) then
    raise exception 'Você não tem acesso a esta foto (ou ela expirou).';
  end if;
  insert into access_log (photo_id, caption, contact_id, contact_name, event)
  select ph.id, ph.caption, c.id, c.name, p_event
  from photos ph, contacts c
  where ph.id = p_photo and c.id = my_contact();
end
$$;

revoke execute on function public.is_owner(), public.my_contact(), public.can_view(uuid),
  public.recently_opened(text), public.claim(text), public.whoami(), public.log_event(uuid, text)
  from public, anon;
grant execute on function public.is_owner(), public.my_contact(), public.can_view(uuid),
  public.recently_opened(text), public.claim(text), public.whoami(), public.log_event(uuid, text)
  to authenticated;


-- 4) Regras de acesso (Row Level Security) -----------------------------

alter table public.settings      enable row level security;
alter table public.contacts      enable row level security;
alter table public.devices       enable row level security;
alter table public.photos        enable row level security;
alter table public.photo_viewers enable row level security;
alter table public.access_log    enable row level security;

drop policy if exists "dono: contatos" on public.contacts;
create policy "dono: contatos" on public.contacts
  for all to authenticated using (is_owner()) with check (is_owner());

drop policy if exists "dono: aparelhos" on public.devices;
create policy "dono: aparelhos" on public.devices
  for all to authenticated using (is_owner()) with check (is_owner());

drop policy if exists "dono: fotos" on public.photos;
create policy "dono: fotos" on public.photos
  for all to authenticated using (is_owner()) with check (is_owner());

drop policy if exists "convidado: ver fotos liberadas" on public.photos;
create policy "convidado: ver fotos liberadas" on public.photos
  for select to authenticated using (can_view(id));

drop policy if exists "dono: quem vê" on public.photo_viewers;
create policy "dono: quem vê" on public.photo_viewers
  for all to authenticated using (is_owner()) with check (is_owner());

drop policy if exists "dono: ler registros" on public.access_log;
create policy "dono: ler registros" on public.access_log
  for select to authenticated using (is_owner());

drop policy if exists "dono: apagar registros" on public.access_log;
create policy "dono: apagar registros" on public.access_log
  for delete to authenticated using (is_owner());
-- (settings não tem política: ninguém lê pela API; só as funções acima.)


-- 5) Arquivos (bucket privado) -----------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photos', 'photos', false, 10485760, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = false;

drop policy if exists "fotos: dono gerencia" on storage.objects;
create policy "fotos: dono gerencia" on storage.objects
  for all to authenticated
  using (bucket_id = 'photos' and public.is_owner())
  with check (bucket_id = 'photos' and public.is_owner());

drop policy if exists "fotos: convidado lê após registrar" on storage.objects;
create policy "fotos: convidado lê após registrar" on storage.objects
  for select to authenticated
  using (bucket_id = 'photos' and public.recently_opened(name));
