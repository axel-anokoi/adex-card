-- Platform settings (single-row config table)
create table if not exists public.platform_settings (
  id uuid primary key default gen_random_uuid(),
  location text not null default 'Abidjan, Côte d''Ivoire',
  contact_email text not null default 'support@AdexCard.ci',
  contact_phone text not null default '+225 07 05 89 80 80',
  context text not null default 'La plateforme gaming ivoirienne',
  description text not null default 'La plateforme gaming ivoirienne pour acheter tes cartes USA, Xbox, Nintendo, iTunes. Livraison instantanée, paiement local sécurisé.',
  updated_at timestamp with time zone default now()
);

-- Seed the single default row
insert into public.platform_settings (location, contact_email, contact_phone, context, description)
values (
  'Abidjan, Côte d''Ivoire',
  'support@AdexCard.ci',
  '+225 07 05 89 80 80',
  'La plateforme gaming ivoirienne',
  'La plateforme gaming ivoirienne pour acheter tes cartes USA, Xbox, Nintendo, iTunes. Livraison instantanée, paiement local sécurisé.'
)
on conflict do nothing;

-- Auto-update timestamp
drop trigger if exists trg_platform_settings_updated_at on public.platform_settings;
create trigger trg_platform_settings_updated_at
before update on public.platform_settings
for each row execute function public.set_updated_at();

-- RLS
alter table public.platform_settings enable row level security;

-- Anyone can read (footer needs it without auth)
create policy "platform_settings_public_read"
  on public.platform_settings for select
  using (true);

-- Only admins can update
create policy "platform_settings_admin_update"
  on public.platform_settings for update
  using (
    exists (
      select 1 from public.users
      where id = auth.uid() and role = 'admin'
    )
  );
