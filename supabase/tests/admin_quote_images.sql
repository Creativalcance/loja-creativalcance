-- Run against an authorized development or connected project. All test writes
-- are rolled back; an existing quote is used only when one is available.
begin;
do $$
declare
  image_id uuid;
  original public.admin_quotes%rowtype;
  changed jsonb;
  result jsonb;
  blocked boolean;
begin
  if has_table_privilege('anon','public.admin_quote_images','select')
    or has_table_privilege('authenticated','public.admin_quote_images','select')
    or has_table_privilege('authenticated','public.admin_quote_images','insert')
    or has_table_privilege('service_role','public.admin_quote_images','update')
    or has_table_privilege('service_role','public.admin_quote_images','delete') then
    raise exception 'Unexpected thumbnail privileges';
  end if;
  if not (select relrowsecurity from pg_class where oid='public.admin_quote_images'::regclass) then
    raise exception 'Thumbnail RLS must be enabled';
  end if;

  -- Minimal JPEG markers are sufficient for this persistence-boundary test.
  -- Real image decoding and pixel limits are covered by the application tests.
  insert into public.admin_quote_images(content_hash,image_base64,width,height,byte_size,created_by)
  values(replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-',''),'/9j/2Q==',1,1,4,gen_random_uuid())
  returning id into image_id;

  blocked := false;
  begin update public.admin_quote_images set width=2 where id=image_id;
  exception when insufficient_privilege then blocked := sqlerrm='QUOTE_IMAGE_IMMUTABLE'; end;
  if not blocked then raise exception 'Thumbnail update was not blocked'; end if;
  blocked := false;
  begin delete from public.admin_quote_images where id=image_id;
  exception when insufficient_privilege then blocked := sqlerrm='QUOTE_IMAGE_IMMUTABLE'; end;
  if not blocked then raise exception 'Thumbnail delete was not blocked'; end if;

  select q.* into original from public.admin_quotes q
    join public.profiles p on p.id=q.created_by and p.role='admin' and p.is_active
    where not q.archived and jsonb_array_length(q.document->'items') > 0
    order by q.created_at limit 1 for update of q;
  if found then
    changed := jsonb_set(original.document,'{items,0,image}',jsonb_build_object('id',image_id,'alt','Fotografia de ensaio','kind','product'));
    result := public.admin_quote_mutate(original.created_by,'save',original.id,original.revision,changed,original.totals);
    if result->'totals' is distinct from original.totals
      or (result->>'revision')::integer <> original.revision+1 then
      raise exception 'Thumbnail changed money or revision contract';
    end if;
    if (select document from public.admin_quote_versions where quote_id=original.id and revision=original.revision) is distinct from original.document then
      raise exception 'Earlier quote snapshot changed';
    end if;
    changed := jsonb_set(changed,'{items,0,image,id}',to_jsonb(gen_random_uuid()::text));
    blocked := false;
    begin
      perform public.admin_quote_mutate(original.created_by,'save',original.id,original.revision+1,changed,original.totals);
    exception when invalid_parameter_value then blocked := sqlerrm='QUOTE_IMAGE_INVALID'; end;
    if not blocked then raise exception 'Unknown thumbnail reference was accepted'; end if;
  end if;
end;
$$;
rollback;
select 'thumbnail permissions, immutability and quote revision checks passed; all test writes rolled back' as result;
