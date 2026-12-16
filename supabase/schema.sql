create table if not exists public.zomax_data (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.zomax_data enable row level security;
revoke all on table public.zomax_data from anon, authenticated;
grant select, insert, update, delete on table public.zomax_data to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'zomax-product-media',
  'zomax-product-media',
  true,
  3145728,
  array['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm', 'video/quicktime']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;
