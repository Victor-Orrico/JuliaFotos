-- =====================================================================
--  Fotos protegidas — estrutura do banco (versão 2: um link de galeria)
--  Cole TUDO no SQL Editor do Supabase e clique em "Run".
--  Pode rodar de novo sem problema. Se você já tinha rodado a versão 1,
--  este script remove as partes antigas (pessoas, aparelhos e registros)
--  e mantém as fotos que já existem.
-- =====================================================================

-- 1) TROQUE pelo seu e-mail (o mesmo do usuário "dono" em Authentication > Users).
create table if not exists public.settings (
  id int primary key default 1 check (id = 1),
  owner_email text not null
);
insert into public.settings (id, owner_email)
values (1, 'seu-email@exemplo.com')
on conflict (id) do update set owner_email = excluded.owner_email;

-- link secreto da galeria
alter table public.settings
  add column if not exists gallery_token text default encode(extensions.gen_random_bytes(18), 'hex');
update public.settings set gallery_token = encode(extensions.gen_random_bytes(18), 'hex') where gallery_token is null;
alter table public.settings alter column gallery_token set not null;


-- 2) Remove o que era da versão 1 (se existir) --------------------------
drop policy if exists "fotos: convidado lê após registrar" on storage.objects;
drop policy if exists "convidado: ver fotos liberadas" on public.photos;
drop table if exists public.access_log cascade;
drop table if exists public.photo_viewers cascade;
drop table if exists public.devices cascade;
drop table if exists public.contacts cascade;
drop function if exists public.log_event(uuid, text);
drop function if exists public.whoami();
drop function if exists public.claim(text);
drop function if exists public.recently_opened(text);
drop function if exists public.can_view(uuid) cascade;
drop function if exists public.my_contact();


-- 3) Tabelas -------------------------------------------------------------
create table if not exists public.photos (
  id         uuid primary key default gen_random_uuid(),
  path       text not null unique,
  caption    text check (length(caption) <= 120),
  created_at timestamptz not null default now(),
  expires_at timestamptz
);

-- aparelhos que abriram o link da galeria
create table if not exists public.guests (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);


-- 4) Funções -------------------------------------------------------------
create or replace function public.is_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(
    lower(auth.jwt() ->> 'email') = (select lower(owner_email) from settings where id = 1),
    false)
$$;

create or replace function public.is_guest() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from guests where user_id = auth.uid())
$$;

-- Abre o link da galeria: libera este aparelho.
create or replace function public.open_gallery(p_token text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then
    raise exception 'Sessão não encontrada.';
  end if;
  if not exists (select 1 from settings where id = 1 and gallery_token = p_token) then
    raise exception 'Este link é inválido ou foi desativado.';
  end if;
  insert into guests (user_id) values (auth.uid()) on conflict do nothing;
end
$$;

-- Só o dono: ler o link atual.
create or replace function public.gallery_token() returns text
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_owner() then raise exception 'Somente o dono.'; end if;
  return (select gallery_token from settings where id = 1);
end
$$;

-- Só o dono: gerar um link novo. O antigo para de funcionar e todos os
-- aparelhos que já tinham aberto perdem o acesso.
create or replace function public.new_gallery_link() returns text
language plpgsql security definer set search_path = public as $$
declare t text := encode(extensions.gen_random_bytes(18), 'hex');
begin
  if not is_owner() then raise exception 'Somente o dono.'; end if;
  update settings set gallery_token = t where id = 1;
  delete from guests where true;
  return t;
end
$$;

revoke execute on function public.is_owner(), public.is_guest(), public.open_gallery(text),
  public.gallery_token(), public.new_gallery_link() from public, anon;
grant  execute on function public.is_owner(), public.is_guest(), public.open_gallery(text),
  public.gallery_token(), public.new_gallery_link() to authenticated;


-- 5) Permissões de tabela ------------------------------------------------
grant usage on schema public to authenticated, service_role;
grant select, insert, update, delete on public.photos to authenticated;
grant all on all tables    in schema public to service_role;
grant all on all sequences in schema public to service_role;


-- 6) Regras de acesso (Row Level Security) -------------------------------
alter table public.settings enable row level security;
alter table public.photos   enable row level security;
alter table public.guests   enable row level security;

drop policy if exists "dono: fotos" on public.photos;
create policy "dono: fotos" on public.photos
  for all to authenticated using (is_owner()) with check (is_owner());

drop policy if exists "convidado: fotos válidas" on public.photos;
create policy "convidado: fotos válidas" on public.photos
  for select to authenticated
  using (is_guest() and (expires_at is null or expires_at > now()));
-- (settings e guests não têm política: só as funções acima mexem nelas.)


-- 7) Arquivos (bucket privado) ------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photos', 'photos', false, 10485760, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = false;

drop policy if exists "fotos: dono gerencia" on storage.objects;
create policy "fotos: dono gerencia" on storage.objects
  for all to authenticated
  using (bucket_id = 'photos' and public.is_owner())
  with check (bucket_id = 'photos' and public.is_owner());

drop policy if exists "fotos: convidado com link" on storage.objects;
create policy "fotos: convidado com link" on storage.objects
  for select to authenticated
  using (bucket_id = 'photos' and public.is_guest() and exists (
    select 1 from public.photos ph
    where ph.path = storage.objects.name
      and (ph.expires_at is null or ph.expires_at > now())));
