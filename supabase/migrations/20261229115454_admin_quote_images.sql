-- Small, immutable thumbnails are shared by quote revisions. The full-size
-- originals and live catalogue URLs are never stored in the commercial snapshot.
create table public.admin_quote_images (
  id uuid primary key default gen_random_uuid(),
  content_hash text not null unique check (content_hash ~ '^[0-9a-f]{64}$'),
  image_base64 text not null check (
    length(image_base64) between 4 and 43692
    and length(image_base64) % 4 = 0
    and image_base64 ~ '^/9j/[A-Za-z0-9+/]*={0,2}$'
  ),
  width integer not null check (width between 1 and 500),
  height integer not null check (height between 1 and 500),
  byte_size integer not null check (byte_size between 4 and 32768),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  check (octet_length(decode(image_base64, 'base64')) = byte_size)
);

alter table public.admin_quote_images enable row level security;
revoke all on table public.admin_quote_images from public, anon, authenticated, service_role;
grant select, insert on table public.admin_quote_images to service_role;

create function public.admin_quote_image_immutable()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  raise exception using errcode = '42501', message = 'QUOTE_IMAGE_IMMUTABLE';
end;
$$;
revoke all on function public.admin_quote_image_immutable() from public, anon, authenticated, service_role;
create trigger admin_quote_image_immutable before update or delete on public.admin_quote_images
for each row execute function public.admin_quote_image_immutable();

-- Protect the RPC boundary as well as the application validator. Existing
-- quotations without an image field remain valid and retain their old revisions.
create function public.admin_quote_image_references()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  item jsonb;
  picture jsonb;
begin
  for item in select value from jsonb_array_elements(new.document->'items') loop
    picture := item->'image';
    if picture is null or picture = 'null'::jsonb then continue; end if;
    if jsonb_typeof(picture) <> 'object'
      or coalesce(picture->>'id','') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
      or coalesce(picture->>'kind','') not in ('product','mockup')
      or coalesce(jsonb_typeof(picture->'alt'),'') <> 'string'
      or length(picture->>'alt') > 240 then
      raise exception using errcode = '22023', message = 'QUOTE_IMAGE_INVALID';
    end if;
    if not exists (select 1 from public.admin_quote_images where id = (picture->>'id')::uuid) then
      raise exception using errcode = '22023', message = 'QUOTE_IMAGE_INVALID';
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function public.admin_quote_image_references() from public, anon, authenticated, service_role;
create trigger admin_quote_image_references before insert or update of document on public.admin_quotes
for each row execute function public.admin_quote_image_references();

comment on table public.admin_quote_images is 'Private immutable JPEG thumbnails, at most 500px and 32KiB, shared by current and historical quote revisions. No direct client access.';
