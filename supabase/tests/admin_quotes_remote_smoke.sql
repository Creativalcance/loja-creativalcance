-- Production-safe smoke test: writes only the new quotation tables and rolls back.
-- Uses an existing active administrator; never creates/changes accounts, products,
-- orders, payments, quote requests or notification queues.
begin;
do $$
declare
  test_actor uuid;
  test_quote_id uuid;
  test_line_id uuid := gen_random_uuid();
  test_document jsonb;
  test_totals jsonb;
  test_saved jsonb;
  test_copy jsonb;
  test_rejected boolean;
  test_previous_count bigint;
begin
  select p.id into test_actor from public.profiles p where p.role='admin' and p.is_active order by p.created_at limit 1;
  if test_actor is null then raise exception 'No active administrator available for the quotation smoke test'; end if;
  test_document := jsonb_build_object(
    'title','Validação técnica temporária','reference','','customerId',null,'sourceRequestId',null,
    'customer',jsonb_build_object('name','','company','Ensaio com rollback','email','','phone','','taxId','','address','','postalCode','','city','','country','Portugal'),
    'issueDate','2099-12-01','validUntil','2099-12-31','currency','EUR','status','draft',
    'items',jsonb_build_array(jsonb_build_object('id',test_line_id,'productId',null,'variantId',null,'reference','','name','Artigo manual de ensaio',
      'description','','personalization','','quantity',1,'unit','un.','unitPrice',395,'priceIncludesVat',false,'vatRate',23,'vatExemptionReason','','discountPercent',0)),
    'discountPercent',0,'shippingNet',0,'shippingVatRate',23,'shippingVatExemptionReason','',
    'paymentTerms','','deliveryTerms','','personalizationTerms','','publicNotes','','internalNotes','Temporary transactional test');
  test_totals := jsonb_build_object('lines',jsonb_build_array(jsonb_build_object('id',test_line_id,'unitNet',395,'unitGross',485.85,
    'subtotalNetCents',39500,'lineDiscountCents',0,'documentDiscountCents',0,'netCents',39500,'vatCents',9085,'grossCents',48585)),
    'subtotalNetCents',39500,'lineDiscountCents',0,'documentDiscountCents',0,'discountCents',0,'itemsNetCents',39500,
    'shippingNetCents',0,'shippingVatCents',0,'netCents',39500,'vatCents',9085,'grossCents',48585,
    'taxes',jsonb_build_array(jsonb_build_object('rate',23,'netCents',39500,'vatCents',9085,'grossCents',48585)));
  execute 'set local role service_role';
  select count(*) into test_previous_count from public.admin_quotes;
  test_saved := public.admin_quote_mutate(test_actor,'save',null,null,test_document,test_totals,null);
  test_quote_id := (test_saved->>'id')::uuid;
  assert test_saved->>'number' like 'ORC-2099-%' and (test_saved->>'revision')::integer=1,'Initial numbering failed';
  assert test_saved#>>'{totals,grossCents}'='48585','Saved monetary snapshot differs';
  assert (select count(*)=test_previous_count+1 from public.admin_quotes),'Creation count differs';

  test_rejected:=false;
  begin perform public.admin_quote_mutate(gen_random_uuid(),'save',null,null,test_document,test_totals,null);
  exception when insufficient_privilege then test_rejected:=true; end;
  assert test_rejected,'Unknown actor accepted';
  test_rejected:=false;
  begin perform public.admin_quote_mutate(test_actor,'save',test_quote_id,1,test_document,test_totals||'{"grossCents":1}'::jsonb,null);
  exception when invalid_parameter_value then test_rejected:=true; end;
  assert test_rejected,'Client-tampered total accepted';
  test_rejected:=false;
  begin perform public.admin_quote_mutate(test_actor,'save',test_quote_id,1,jsonb_set(test_document,'{items,0,variantId}',to_jsonb(gen_random_uuid())),test_totals,null);
  exception when invalid_parameter_value then test_rejected:=true; end;
  assert test_rejected,'Unlinked variant accepted';

  test_saved := public.admin_quote_mutate(test_actor,'save',test_quote_id,1,test_document||'{"status":"sent","title":"Segunda versão"}'::jsonb,test_totals,null);
  assert (test_saved->>'revision')::integer=2,'Update revision failed';
  test_rejected:=false;
  begin perform public.admin_quote_mutate(test_actor,'save',test_quote_id,1,test_document,test_totals,null);
  exception when serialization_failure then test_rejected:=true; end;
  assert test_rejected,'Stale revision overwrote current contents';
  assert (select v.document->>'title'='Validação técnica temporária' from public.admin_quote_versions v where v.quote_id=test_quote_id and v.revision=1),'Previous version changed';

  test_saved := public.admin_quote_mutate(test_actor,'archive',test_quote_id,2,null,null,true);
  assert (test_saved->>'revision')::integer=3 and (test_saved->>'archived')::boolean,'Archive failed';
  test_copy := public.admin_quote_mutate(test_actor,'duplicate',test_quote_id,3,test_document,test_totals,null);
  assert test_copy->>'id'<>test_saved->>'id' and test_copy->>'number'<>test_saved->>'number','Duplicate identity reused';
  test_saved := public.admin_quote_mutate(test_actor,'archive',test_quote_id,3,null,null,false);
  assert (test_saved->>'revision')::integer=4 and not (test_saved->>'archived')::boolean,'Restore failed';
  assert (select count(*)=4 from public.admin_quote_versions v where v.quote_id=test_quote_id),'History count differs';

  test_rejected:=false;
  begin update public.admin_quote_versions set event='saved' where quote_id=test_quote_id and revision=1;
  exception when insufficient_privilege then test_rejected:=true; end;
  assert test_rejected,'Immutable history can be changed';
  assert not has_table_privilege('authenticated','public.admin_quotes','select'),'Browser has direct quotation read access';
  assert not has_table_privilege('anon','public.admin_quote_versions','select'),'Anonymous history read access';
  assert not has_function_privilege('authenticated','public.admin_quote_mutate(uuid,text,uuid,integer,jsonb,jsonb,boolean)','execute'),'Browser has mutation RPC access';
  assert (public.admin_quote_statistics(test_actor)->>'draft')::bigint>=1,'Statistics function failed';
end $$;
reset role;
rollback;
select 'PASS: remote quotation CRUD, numbering, revisions, monetary snapshot, duplicate, archive, concurrency and permissions; all writes rolled back' as result;
