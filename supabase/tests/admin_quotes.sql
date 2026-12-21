-- Run after 20261221115837_admin_quotes.sql. All fixtures and counters roll back.
begin;
select set_config('request.jwt.claims','{}',true);

do $$
declare
  actor uuid := gen_random_uuid();
  customer uuid := gen_random_uuid();
  product_a uuid := gen_random_uuid();
  product_b uuid := gen_random_uuid();
  wrong_variant uuid := gen_random_uuid();
  request_id uuid := gen_random_uuid();
  line_a uuid := gen_random_uuid();
  line_b uuid := gen_random_uuid();
  fixture_quote_id uuid;
  duplicate_id uuid;
  document_value jsonb;
  totals_value jsonb;
  changed jsonb;
  result jsonb;
  copied jsonb;
  rejected boolean;
  before_stats jsonb;
  after_stats jsonb;
  before_counter integer;
  before_versions integer;
begin
  insert into auth.users(id,email) values(actor,actor::text||'@example.invalid'),(customer,customer::text||'@example.invalid');
  update public.profiles set role='admin',is_active=true,full_name='Quote smoke administrator' where id=actor;
  insert into public.products(id,sku,name,slug,catalog_source,fulfillment_route)
  values(product_a,'QUOTE-TEST-A-'||actor,'Quote fixture A','quote-fixture-a-'||actor,'manual','internal_360'),
    (product_b,'QUOTE-TEST-B-'||actor,'Quote fixture B','quote-fixture-b-'||actor,'manual','internal_360');
  insert into public.product_variants(id,product_id,sku) values(wrong_variant,product_b,'QUOTE-VARIANT-'||actor);
  insert into public.quote_requests(id,user_id,contact_name,contact_email,source)
  values(request_id,customer,'Quote smoke customer',customer::text||'@example.invalid','admin');

  document_value := jsonb_build_object(
    'title','Original quotation','reference','Client reference','customerId',customer,'sourceRequestId',request_id,
    'customer',jsonb_build_object('name','Quote smoke customer','company','Fixture company','email',customer::text||'@example.invalid','phone','','taxId','','address','','postalCode','','city','','country','Portugal'),
    'issueDate','2040-06-15','validUntil','2040-07-15','currency','EUR','status','draft',
    'items',jsonb_build_array(
      jsonb_build_object('id',line_a,'productId',product_a,'variantId',null,'reference','360-TEST','name','Article A','description','','personalization','','quantity',10,'unit','un.','unitPrice',2,'priceIncludesVat',false,'vatRate',23,'vatExemptionReason','','discountPercent',10),
      jsonb_build_object('id',line_b,'productId',null,'variantId',null,'reference','','name','Manual article B','description','','personalization','','quantity',2,'unit','un.','unitPrice',5,'priceIncludesVat',false,'vatRate',6,'vatExemptionReason','','discountPercent',0)),
    'discountPercent',10,'shippingNet',3,'shippingVatRate',23,'shippingVatExemptionReason','',
    'paymentTerms','Fixture conditions','deliveryTerms','','personalizationTerms','','publicNotes','','internalNotes','Private fixture');
  totals_value := jsonb_build_object(
    'lines',jsonb_build_array(
      jsonb_build_object('id',line_a,'unitNet',2,'unitGross',2.46,'subtotalNetCents',2000,'lineDiscountCents',200,'documentDiscountCents',180,'netCents',1620,'vatCents',373,'grossCents',1993),
      jsonb_build_object('id',line_b,'unitNet',5,'unitGross',5.3,'subtotalNetCents',1000,'lineDiscountCents',0,'documentDiscountCents',100,'netCents',900,'vatCents',54,'grossCents',954)),
    'subtotalNetCents',3000,'lineDiscountCents',200,'documentDiscountCents',280,'discountCents',480,
    'itemsNetCents',2520,'shippingNetCents',300,'shippingVatCents',69,'netCents',2820,'vatCents',496,'grossCents',3316,
    'taxes',jsonb_build_array(jsonb_build_object('rate',6,'netCents',900,'vatCents',54,'grossCents',954),jsonb_build_object('rate',23,'netCents',1920,'vatCents',442,'grossCents',2362)));

  execute 'set local role service_role';
  before_stats := public.admin_quote_statistics(actor);
  select coalesce((select last_number from public.admin_quote_counters where year=2040),0) into before_counter;
  result := public.admin_quote_mutate(actor,'save',null,null,document_value,totals_value,null);
  fixture_quote_id := (result->>'id')::uuid;
  assert result->>'number' = 'ORC-2040-'||lpad((before_counter+1)::text,6,'0'),'Yearly sequence did not advance atomically';
  assert (result->>'revision')::integer=1 and not (result->>'archived')::boolean,'New quotation state invalid';
  assert (select document=document_value and totals=totals_value and net_cents=2820 and vat_cents=496 and gross_cents=3316 from public.admin_quotes where id=fixture_quote_id),'Monetary snapshot not saved';
  assert (select document=document_value and totals=totals_value and event='created' from public.admin_quote_versions where admin_quote_versions.quote_id=fixture_quote_id and revision=1),'Initial immutable snapshot missing';

  rejected:=false;
  begin perform public.admin_quote_mutate(customer,'save',null,null,document_value,totals_value,null);
  exception when insufficient_privilege then rejected:=true; end;
  assert rejected,'Customer actor can issue quotations';
  update public.profiles set is_active=false where id=actor;
  rejected:=false;
  begin perform public.admin_quote_mutate(actor,'save',null,null,document_value,totals_value,null);
  exception when insufficient_privilege then rejected:=true; end;
  assert rejected,'Inactive administrator can issue quotations';
  update public.profiles set is_active=true where id=actor;

  rejected:=false;
  begin perform public.admin_quote_mutate(actor,'save',fixture_quote_id,1,document_value,totals_value||'{"grossCents":3317}'::jsonb,null);
  exception when invalid_parameter_value then rejected:=true; end;
  assert rejected,'Inconsistent totals accepted';
  rejected:=false;
  begin perform public.admin_quote_mutate(actor,'save',fixture_quote_id,1,jsonb_set(document_value,'{items,0,variantId}',to_jsonb(wrong_variant)),totals_value,null);
  exception when invalid_parameter_value then rejected:=true; end;
  assert rejected,'Variant of another product accepted';
  rejected:=false;
  begin perform public.admin_quote_mutate(actor,'save',fixture_quote_id,1,jsonb_set(document_value,'{customerId}',to_jsonb(actor)),totals_value,null);
  exception when invalid_parameter_value then rejected:=true; end;
  assert rejected,'Administrator profile accepted as associated customer';
  rejected:=false;
  begin perform public.admin_quote_mutate(actor,'save',fixture_quote_id,1,jsonb_set(document_value,'{sourceRequestId}',to_jsonb(gen_random_uuid())),totals_value,null);
  exception when invalid_parameter_value then rejected:=true; end;
  assert rejected,'Unknown source request accepted';
  assert (select revision=1 from public.admin_quotes where id=fixture_quote_id),'Rejected changes modified the quotation';
  assert (select last_number=before_counter+1 from public.admin_quote_counters where year=2040),'Rejected changes consumed a number';

  changed := document_value||'{"title":"Saved revision","status":"sent"}'::jsonb;
  result := public.admin_quote_mutate(actor,'save',fixture_quote_id,1,changed,totals_value,null);
  assert (result->>'revision')::integer=2,'Revision did not advance';
  rejected:=false;
  begin perform public.admin_quote_mutate(actor,'save',fixture_quote_id,1,document_value,totals_value,null);
  exception when serialization_failure then rejected:=true; end;
  assert rejected,'Stale editor overwrote a newer revision';
  assert (select document->>'title'='Original quotation' from public.admin_quote_versions where admin_quote_versions.quote_id=fixture_quote_id and revision=1),'Earlier revision changed';

  result := public.admin_quote_mutate(actor,'archive',fixture_quote_id,2,null,null,true);
  assert (result->>'revision')::integer=3 and (result->>'archived')::boolean,'Archive failed';
  select count(*) into before_versions from public.admin_quote_versions where admin_quote_versions.quote_id=fixture_quote_id;
  result := public.admin_quote_mutate(actor,'archive',fixture_quote_id,3,null,null,true);
  assert (result->>'revision')::integer=3 and (select count(*)=before_versions from public.admin_quote_versions where admin_quote_versions.quote_id=fixture_quote_id),'Repeated archive is not idempotent';
  rejected:=false;
  begin perform public.admin_quote_mutate(actor,'save',fixture_quote_id,3,changed,totals_value,null);
  exception when object_not_in_prerequisite_state then rejected:=true; end;
  assert rejected,'Archived quotation edited without restore';

  copied := public.admin_quote_mutate(actor,'duplicate',fixture_quote_id,3,
    changed||'{"status":"draft","issueDate":"2041-01-02","validUntil":"2041-02-02"}'::jsonb,totals_value,null);
  duplicate_id := (copied->>'id')::uuid;
  assert duplicate_id<>fixture_quote_id and copied->>'number'<>result->>'number' and copied->>'number' like 'ORC-2041-%','Duplicate reused identity or yearly number';
  assert (copied->>'revision')::integer=1 and not (copied->>'archived')::boolean and copied#>>'{document,status}'='draft','Duplicate did not start as active draft';
  assert (select event='duplicated' and event_metadata->>'sourceId'=fixture_quote_id::text from public.admin_quote_versions where admin_quote_versions.quote_id=duplicate_id and revision=1),'Duplicate provenance missing';

  perform public.admin_quote_mutate(actor,'archive',fixture_quote_id,3,null,null,false);
  result := public.admin_quote_mutate(actor,'save',fixture_quote_id,4,changed||'{"status":"accepted"}'::jsonb,totals_value,null);
  after_stats := public.admin_quote_statistics(actor);
  assert (after_stats->>'accepted')::bigint=(before_stats->>'accepted')::bigint+1,'Global accepted count wrong';
  assert (after_stats->>'acceptedGrossCents')::numeric=(before_stats->>'acceptedGrossCents')::numeric+3316,'Accepted aggregate value wrong';
  perform public.admin_quote_mutate(actor,'archive',fixture_quote_id,5,null,null,true);
  after_stats := public.admin_quote_statistics(actor);
  assert after_stats->>'acceptedGrossCents'=before_stats->>'acceptedGrossCents','Archived quote counted in active statistics';
  perform public.admin_quote_mutate(actor,'archive',fixture_quote_id,6,null,null,false);
  assert (select count(*)=7 from public.admin_quote_versions where admin_quote_versions.quote_id=fixture_quote_id),'History missing a saved/archive/restore revision';

  -- Deleting the intake/profile must not make an issued snapshot impossible to
  -- duplicate or edit. Only its original, now-orphaned links may be detached.
  delete from public.quote_requests where id=request_id;
  delete from public.profiles where id=customer;
  assert (select source_request_id is null and customer_id is null from public.admin_quotes where id=fixture_quote_id),'Deleted links were not cleared by the foreign keys';
  copied := public.admin_quote_mutate(actor,'duplicate',fixture_quote_id,7,document_value,totals_value,null);
  assert copied#>'{document,sourceRequestId}'='null'::jsonb and copied#>'{document,customerId}'='null'::jsonb,'Duplicate retained deleted linked records';
  assert copied#>>'{document,customer,company}'='Fixture company','Unlinking lost the commercial customer snapshot';
  rejected:=false;
  begin perform public.admin_quote_mutate(actor,'save',fixture_quote_id,7,jsonb_set(changed,'{sourceRequestId}',to_jsonb(gen_random_uuid())),totals_value,null);
  exception when invalid_parameter_value then rejected:=true; end;
  assert rejected,'Unlink handling accepted an arbitrary source UUID';
  result := public.admin_quote_mutate(actor,'save',fixture_quote_id,7,changed,totals_value,null);
  assert (result->>'revision')::integer=8 and result#>'{document,customerId}'='null'::jsonb and result#>'{document,sourceRequestId}'='null'::jsonb,'Historic links blocked editing';

  assert not has_table_privilege('anon','public.admin_quotes','select'),'Anonymous quotation reads granted';
  assert not has_table_privilege('authenticated','public.admin_quotes','select'),'Browser quotation reads granted';
  assert not has_table_privilege('authenticated','public.admin_quotes','insert'),'Browser quotation writes granted';
  assert not has_table_privilege('service_role','public.admin_quote_versions','update'),'Server can update immutable history';
  assert not has_table_privilege('service_role','public.admin_quote_versions','delete'),'Server can delete immutable history';
  assert not has_function_privilege('anon','public.admin_quote_mutate(uuid,text,uuid,integer,jsonb,jsonb,boolean)','execute'),'Anonymous mutation RPC granted';
  assert not has_function_privilege('authenticated','public.admin_quote_mutate(uuid,text,uuid,integer,jsonb,jsonb,boolean)','execute'),'Browser mutation RPC granted';
  assert (select bool_and(relrowsecurity) from pg_class where oid in ('public.admin_quotes'::regclass,'public.admin_quote_versions'::regclass,'public.admin_quote_counters'::regclass)),'New table lacks RLS';
  perform set_config('quote_test.quote_id',fixture_quote_id::text,true);
  perform set_config('quote_test.actor',actor::text,true);
end;
$$;

reset role;
do $$ declare rejected boolean:=false; begin
  begin update public.admin_quote_versions set event='saved' where quote_id=current_setting('quote_test.quote_id')::uuid and revision=1;
  exception when insufficient_privilege then rejected:=true; end;
  assert rejected,'History immutable trigger did not reject owner update';
end $$;

select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('quote_test.actor'),'role','authenticated')::text,true);
set local role authenticated;
do $$ declare rejected boolean:=false; begin
  begin perform 1 from public.admin_quotes;
  exception when insufficient_privilege then rejected:=true; end;
  assert rejected,'Browser role bypasses server-only access';
end $$;
reset role;
set local role anon;
do $$ declare rejected boolean:=false; begin
  begin perform public.admin_quote_statistics(current_setting('quote_test.actor')::uuid);
  exception when insufficient_privilege then rejected:=true; end;
  assert rejected,'Anonymous statistics RPC accessible';
end $$;
reset role;
rollback;
select 'PASS: atomic numbering, mixed VAT/discount snapshots, admin authorization, linked identities, optimistic concurrency, archive/restore, duplication, immutable history, global statistics and server-only access; fixtures rolled back' as result;
