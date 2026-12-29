-- All fixtures, quote versions and counter increments are rolled back.
begin;
do $$
declare
  source public.admin_quotes%rowtype;
  actor uuid;
  asset uuid := gen_random_uuid();
  oversized_asset uuid := gen_random_uuid();
  document jsonb;
  saved jsonb;
  next_saved jsonb;
  attachment jsonb;
begin
  if has_table_privilege('anon','public.admin_quote_attachments','SELECT')
    or has_table_privilege('authenticated','public.admin_quote_attachments','SELECT')
    or has_table_privilege('service_role','public.admin_quote_attachments','UPDATE')
    or has_table_privilege('service_role','public.admin_quote_attachments','DELETE')
    or not has_table_privilege('service_role','public.admin_quote_attachments','SELECT')
    or not has_table_privilege('service_role','public.admin_quote_attachments','INSERT')
    or not (select relrowsecurity from pg_class where oid='public.admin_quote_attachments'::regclass) then
    raise exception 'Unexpected PDF attachment privileges';
  end if;
  select id into actor from public.profiles where role='admin' and is_active order by id limit 1;
  select * into source from public.admin_quotes where not archived order by created_at limit 1;
  if actor is null or source.id is null then raise exception 'Existing admin and quote fixtures required'; end if;

  insert into public.admin_quote_attachments(id,content_hash,pdf_base64,byte_size,page_count,filename,created_by)
  values(asset,repeat('c',64),encode(convert_to('%PDF-1.7','UTF8'),'base64'),8,1,'Fixture.pdf',actor);
  attachment := jsonb_build_object('id',asset,'name','Maquete.pdf','size',8,'pageCount',1);
  document := jsonb_set(jsonb_set(source.document,'{attachments}',jsonb_build_array(attachment)),'{validUntil}','""');
  document := jsonb_set(document,'{status}','"draft"');
  saved := public.admin_quote_mutate(actor,'save',null,null,document,source.totals,null);
  if (select valid_until from public.admin_quotes where id=(saved->>'id')::uuid) is not null then
    raise exception 'Missing validity was replaced with a date';
  end if;
  if saved->'totals' <> source.totals or saved#>>'{document,attachments,0,id}' <> asset::text then
    raise exception 'Attachment changed commercial content';
  end if;
  next_saved := public.admin_quote_mutate(actor,'save',(saved->>'id')::uuid,1,jsonb_set(document,'{attachments}','[]'),source.totals,null);
  if not exists (select 1 from public.admin_quote_versions v where v.quote_id=(saved->>'id')::uuid and v.revision=1
    and v.document#>>'{attachments,0,id}'=asset::text) then raise exception 'Historical attachment was lost'; end if;
  if next_saved->'totals' <> saved->'totals' then raise exception 'Removing an attachment changed totals'; end if;

  begin
    perform public.admin_quote_mutate(actor,'save',null,null,jsonb_set(document,'{attachments,0,size}','9'),source.totals,null);
    raise exception 'Incorrect attachment metadata was accepted';
  exception when sqlstate '22023' then
    if sqlerrm <> 'QUOTE_ATTACHMENT_INVALID' then raise; end if;
  end;
  begin
    perform public.admin_quote_mutate(actor,'save',null,null,jsonb_set(document,'{attachments}',jsonb_build_array(attachment,attachment)),source.totals,null);
    raise exception 'Duplicate attachment was accepted';
  exception when sqlstate '22023' then
    if sqlerrm <> 'QUOTE_ATTACHMENT_INVALID' then raise; end if;
  end;
  begin
    update public.admin_quote_attachments set filename='Changed.pdf' where id=asset;
    raise exception 'Attachment update was accepted';
  exception when insufficient_privilege then
    if sqlerrm <> 'QUOTE_ATTACHMENT_IMMUTABLE' then raise; end if;
  end;
  begin
    delete from public.admin_quote_attachments where id=asset;
    raise exception 'Attachment deletion was accepted';
  exception when insufficient_privilege then
    if sqlerrm <> 'QUOTE_ATTACHMENT_IMMUTABLE' then raise; end if;
  end;

  insert into public.admin_quote_attachments(id,content_hash,pdf_base64,byte_size,page_count,filename,created_by)
  values(oversized_asset,repeat('d',64),replace(encode(convert_to('%PDF-1.7'||repeat('x',2097144),'UTF8'),'base64'),E'\n',''),2097152,1,'Limit.pdf',actor);
  begin
    perform public.admin_quote_mutate(actor,'save',null,null,jsonb_set(document,'{attachments}',jsonb_build_array(attachment,
      jsonb_build_object('id',oversized_asset,'name','Limit.pdf','size',2097152,'pageCount',1))),source.totals,null);
    raise exception 'Combined attachment size was accepted';
  exception when sqlstate '22023' then
    if sqlerrm <> 'QUOTE_ATTACHMENT_INVALID' then raise; end if;
  end;
end;
$$;
rollback;
