-- Garage details: bilingual name/address/description, several photos, specialty on the free form.

alter table public.garage_listings
  add column if not exists description text,
  add column if not exists garage_name_ar text,
  add column if not exists garage_name_en text,
  add column if not exists address_ar text,
  add column if not exists address_en text,
  add column if not exists description_ar text,
  add column if not exists description_en text,
  add column if not exists photo_urls text[] not null default '{}';

update public.garage_listings
set photo_urls = array[photo_url]
where photo_url is not null and cardinality(photo_urls) = 0;

create or replace view public.garage_directory as
select id, garage_name, address, country, lat, lng, map_link, rank, price, photo_url, specialty, created_at,
       garage_name_ar, garage_name_en, address_ar, address_en,
       description, description_ar, description_en, photo_urls
from public.garage_listings
where status = 'approved';

-- The directory is read-only for the public (a plain view is otherwise writable through to the table)
revoke insert, update, delete, truncate, references, trigger on public.garage_directory from anon, authenticated;
grant select on public.garage_directory to anon, authenticated;

-- Only public URLs from our own garage-photos bucket, at most 6
create or replace function public.clean_garage_photo_urls(p_urls text[])
returns text[]
language sql
immutable
set search_path to 'public'
as $$
  select coalesce(array_agg(u order by ord), '{}')
  from (
    select trim(u) as u, ord
    from unnest(coalesce(p_urls, '{}')) with ordinality as t(u, ord)
    where trim(u) like 'https://fgexzguyjgbwvvqoakly.supabase.co/storage/v1/object/public/garage-photos/%'
    limit 6
  ) s;
$$;

drop function if exists public.submit_free_garage_listing(text, text, text, text, double precision, double precision, text, text, text);

create or replace function public.submit_free_garage_listing(
  p_garage_name text, p_owner_name text, p_phone text, p_address text,
  p_lat double precision default null, p_lng double precision default null, p_map_link text default null,
  p_photo_url text default null, p_country text default 'uae',
  p_specialty text default 'general', p_description text default null, p_photo_urls text[] default null)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare new_id uuid; v_uid uuid := auth.uid(); v_country text; v_photos text[]; v_specialty text;
begin
  if v_uid is null then raise exception 'not authenticated'; end if;
  if coalesce(length(trim(p_garage_name)),0)=0 then raise exception 'garage name is required'; end if;
  if coalesce(length(trim(p_owner_name)),0)=0 then raise exception 'owner name is required'; end if;
  if coalesce(length(trim(p_phone)),0)=0 then raise exception 'phone is required'; end if;
  if coalesce(length(trim(p_address)),0)=0 then raise exception 'address is required'; end if;
  v_country := case when p_country = 'saudi' then 'ksa' else p_country end;
  if v_country not in ('uae','ksa','egypt') then raise exception 'invalid country'; end if;
  if (select count(*) from public.garage_listings where user_id = v_uid and status = 'pending') >= 3 then
    raise exception 'too many pending requests';
  end if;
  v_photos := public.clean_garage_photo_urls(coalesce(p_photo_urls, array[p_photo_url]));
  if cardinality(v_photos) = 0 then raise exception 'garage photo is required'; end if;
  v_specialty := case when p_specialty in ('engine','electrical','ac','brakes','general') then p_specialty else 'general' end;
  insert into public.garage_listings(user_id,garage_name,owner_name,phone,address,lat,lng,map_link,rank,price,photo_url,photo_urls,status,country,specialty,description)
  values(v_uid,trim(p_garage_name),trim(p_owner_name),trim(p_phone),trim(p_address),p_lat,p_lng,nullif(trim(coalesce(p_map_link,'')),''),0,0,
         v_photos[1],v_photos,'pending',v_country,v_specialty,nullif(left(trim(coalesce(p_description,'')),1000),''))
  returning id into new_id;
  return new_id;
end;
$function$;

revoke execute on function public.submit_free_garage_listing(text, text, text, text, double precision, double precision, text, text, text, text, text, text[]) from public, anon;
grant execute on function public.submit_free_garage_listing(text, text, text, text, double precision, double precision, text, text, text, text, text, text[]) to authenticated;

drop function if exists public.admin_create_garage(text, text, text, text, text, double precision, double precision, text, integer, text);

create or replace function public.admin_create_garage(
  p_garage_name text, p_owner_name text, p_phone text, p_address text, p_country text,
  p_lat double precision default null, p_lng double precision default null, p_map_link text default null,
  p_rank integer default 0, p_photo_url text default null,
  p_specialty text default 'general', p_description text default null, p_photo_urls text[] default null)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare new_id uuid; expected_price integer; v_photos text[]; v_specialty text;
begin
  if not public.is_car_admin() then raise exception 'not authorized'; end if;
  if p_country not in ('uae','ksa','egypt') then raise exception 'invalid country'; end if;
  if p_rank not in (0,1,2,3) then raise exception 'invalid rank'; end if;
  expected_price := case p_rank when 1 then 10000 when 2 then 7000 when 3 then 4000 else 2000 end;
  v_photos := public.clean_garage_photo_urls(coalesce(p_photo_urls, array[p_photo_url]));
  v_specialty := case when p_specialty in ('engine','electrical','ac','brakes','general') then p_specialty else 'general' end;
  insert into public.garage_listings
    (garage_name,owner_name,phone,address,country,lat,lng,map_link,rank,price,photo_url,photo_urls,status,specialty,description)
  values
    (trim(p_garage_name),trim(p_owner_name),trim(p_phone),trim(p_address),p_country,p_lat,p_lng,nullif(trim(coalesce(p_map_link,'')),''),
     p_rank,expected_price,v_photos[1],v_photos,'approved',v_specialty,nullif(left(trim(coalesce(p_description,'')),1000),''))
  returning id into new_id;
  return new_id;
end; $function$;

revoke execute on function public.admin_create_garage(text, text, text, text, text, double precision, double precision, text, integer, text, text, text, text[]) from public, anon;
grant execute on function public.admin_create_garage(text, text, text, text, text, double precision, double precision, text, integer, text, text, text, text[]) to authenticated;
