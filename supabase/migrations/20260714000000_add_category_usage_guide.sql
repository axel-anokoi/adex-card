-- Usage guide & regional notice per category (shown on product purchase pages)
alter table public.categories
  add column if not exists usage_guide_steps text[] not null default '{}',
  add column if not exists region_notice_title text,
  add column if not exists region_notice_body text,
  add column if not exists region_notice_steps text[] not null default '{}';

-- Seed example content for the Apple category (iTunes / App Store), matching the
-- reference: region-locked cards need an explicit notice + generic usage steps.
update public.categories
set
  usage_guide_steps = array[
    'Ouvrez l''App Store ou iTunes',
    'Appuyez sur votre profil → "Entrer le code cadeau"',
    'Saisissez le code reçu par email',
    'Le crédit est ajouté à votre Apple ID'
  ],
  region_notice_title = '🇫🇷 Région France',
  region_notice_body = 'Cette carte iTunes/App Store est valable uniquement sur un compte Apple configuré en France.',
  region_notice_steps = array[
    'Connectez-vous avec un Apple ID région France',
    'App Store → Profil → Entrer le code cadeau',
    'Saisissez votre code'
  ]
where slug = 'apple'
  and usage_guide_steps = '{}';
