-- Every new or edited garage gets its Arabic and English versions filled by the translate-garage Edge Function.

create or replace function public.garage_clear_stale_translations()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if new.garage_name is distinct from old.garage_name then new.garage_name_ar := null; new.garage_name_en := null; end if;
  if new.address is distinct from old.address then new.address_ar := null; new.address_en := null; end if;
  if new.description is distinct from old.description then new.description_ar := null; new.description_en := null; end if;
  return new;
end $$;

drop trigger if exists garage_listings_clear_translations on public.garage_listings;
create trigger garage_listings_clear_translations
  before update of garage_name, address, description on public.garage_listings
  for each row execute function public.garage_clear_stale_translations();

create or replace function public.garage_request_translation()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  perform net.http_post(
    url := 'https://fgexzguyjgbwvvqoakly.supabase.co/functions/v1/translate-garage',
    body := jsonb_build_object('id', new.id),
    headers := '{"Content-Type":"application/json"}'::jsonb
  );
  return new;
end $$;

revoke execute on function public.garage_request_translation() from public, anon, authenticated;

drop trigger if exists garage_listings_request_translation on public.garage_listings;
create trigger garage_listings_request_translation
  after insert or update of garage_name, address, description on public.garage_listings
  for each row execute function public.garage_request_translation();
