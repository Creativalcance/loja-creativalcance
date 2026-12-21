-- Issued quotations are separate from the public quote-request intake.
-- Only authenticated server code using service_role can access these objects.
create table public.admin_quote_counters (
  year integer primary key check (year between 2000 and 2100),
  last_number integer not null check (last_number between 1 and 999999)
);

create table public.admin_quotes (
  id uuid primary key default gen_random_uuid(),
  number text not null unique check (number ~ '^ORC-[0-9]{4}-[0-9]{6}$'),
  revision integer not null default 1 check (revision between 1 and 2147483646),
  document jsonb not null,
  totals jsonb not null,
  title text not null check (length(title) between 1 and 160),
  customer_name text not null check (length(customer_name) between 1 and 180),
  customer_email text not null default '' check (length(customer_email) <= 254),
  customer_id uuid references public.profiles(id) on delete set null,
  source_request_id uuid references public.quote_requests(id) on delete set null,
  status text not null check (status in ('draft','sent','accepted','rejected','cancelled')),
  issue_date date not null check (issue_date between date '2000-01-01' and date '2100-12-31'),
  valid_until date not null check (valid_until >= issue_date and valid_until <= date '2100-12-31'),
  currency text not null default 'EUR' check (currency = 'EUR'),
  net_cents bigint not null check (net_cents between 0 and 100000000000),
  vat_cents bigint not null check (vat_cents between 0 and 100000000000),
  gross_cents bigint not null check (gross_cents between 0 and 100000000000 and gross_cents = net_cents + vat_cents),
  archived boolean not null default false,
  created_by uuid references public.profiles(id) on delete set null,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint admin_quote_document_shape check (
    jsonb_typeof(document) = 'object' and octet_length(document::text) <= 1048576
    and document ?& array['title','customer','items','status','issueDate','validUntil','currency']
    and jsonb_typeof(document->'customer') = 'object'
    and jsonb_typeof(document->'items') = 'array'
    and jsonb_array_length(document->'items') <= 100
    and (status = 'draft' or jsonb_array_length(document->'items') > 0)
    and document->>'title' = title and document->>'status' = status
    and document->>'issueDate' = issue_date::text and document->>'validUntil' = valid_until::text
    and document->>'currency' = currency
  ),
  constraint admin_quote_totals_shape check (
    jsonb_typeof(totals) = 'object' and octet_length(totals::text) <= 200000
    and totals ?& array['lines','taxes','netCents','vatCents','grossCents']
    and jsonb_typeof(totals->'lines') = 'array' and jsonb_typeof(totals->'taxes') = 'array'
    and jsonb_array_length(totals->'lines') = jsonb_array_length(document->'items')
    and (totals->>'netCents')::numeric = net_cents
    and (totals->>'vatCents')::numeric = vat_cents
    and (totals->>'grossCents')::numeric = gross_cents
  )
);

create index admin_quotes_list_idx on public.admin_quotes(archived, updated_at desc, id);
create index admin_quotes_status_idx on public.admin_quotes(archived, status, valid_until);
create index admin_quotes_customer_idx on public.admin_quotes(customer_id) where customer_id is not null;
create index admin_quotes_source_request_idx on public.admin_quotes(source_request_id) where source_request_id is not null;
create index admin_quotes_created_by_idx on public.admin_quotes(created_by) where created_by is not null;
create index admin_quotes_updated_by_idx on public.admin_quotes(updated_by) where updated_by is not null;

create table public.admin_quote_versions (
  quote_id uuid not null references public.admin_quotes(id) on delete restrict,
  revision integer not null check (revision between 1 and 2147483646),
  quote_number text not null,
  quote_created_at timestamptz not null,
  document jsonb not null check (jsonb_typeof(document) = 'object' and octet_length(document::text) <= 1048576),
  totals jsonb not null check (jsonb_typeof(totals) = 'object' and octet_length(totals::text) <= 200000),
  archived boolean not null,
  status text not null check (status in ('draft','sent','accepted','rejected','cancelled')),
  gross_cents bigint not null check (gross_cents between 0 and 100000000000),
  -- Keep the audit snapshot intact if an account is later removed.
  actor_id uuid not null,
  actor_name text not null,
  event text not null check (event in ('created','saved','duplicated','archived','restored')),
  event_metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(event_metadata) = 'object'),
  created_at timestamptz not null default now(),
  primary key (quote_id, revision),
  check (document->>'status' = status and (totals->>'grossCents')::numeric = gross_cents)
);

alter table public.admin_quote_counters enable row level security;
alter table public.admin_quotes enable row level security;
alter table public.admin_quote_versions enable row level security;
revoke all on public.admin_quote_counters, public.admin_quotes, public.admin_quote_versions from public, anon, authenticated;
revoke all on public.admin_quote_counters, public.admin_quotes, public.admin_quote_versions from service_role;
grant select, insert, update on public.admin_quote_counters, public.admin_quotes to service_role;
grant select, insert on public.admin_quote_versions to service_role;

create function public.admin_quote_version_immutable() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  raise exception using errcode = '42501', message = 'QUOTE_VERSION_IMMUTABLE';
end;
$$;
revoke all on function public.admin_quote_version_immutable() from public, anon, authenticated, service_role;
create trigger admin_quote_version_immutable before update or delete on public.admin_quote_versions
for each row execute function public.admin_quote_version_immutable();

create function public.admin_quote_mutate(
  p_actor uuid,
  p_action text,
  p_id uuid default null,
  p_expected_revision integer default null,
  p_document jsonb default null,
  p_totals jsonb default null,
  p_archived boolean default null
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  original public.admin_quotes%rowtype;
  saved public.admin_quotes%rowtype;
  actor_name text;
  document_value jsonb;
  totals_value jsonb;
  archived_value boolean := false;
  event_value text;
  event_details jsonb := '{}'::jsonb;
  new_id uuid;
  new_number text;
  new_revision integer;
  sequence_year integer;
  sequence_number integer;
  item jsonb;
  line jsonb;
  tax jsonb;
  field_name text;
  field_value numeric;
  idx integer := 0;
  linked_product_id uuid;
  linked_variant_id uuid;
  linked_customer_id uuid;
  linked_request_id uuid;
  subtotal_sum numeric := 0;
  line_discount_sum numeric := 0;
  document_discount_sum numeric := 0;
  net_sum numeric := 0;
  vat_sum numeric := 0;
  tax_net_sum numeric := 0;
  tax_vat_sum numeric := 0;
  at_time timestamptz := clock_timestamp();
begin
  select coalesce(nullif(trim(p.full_name), ''), 'Administrador') into actor_name
  from public.profiles p where p.id = p_actor and p.role = 'admin' and p.is_active;
  if not found then raise exception using errcode = '42501', message = 'QUOTE_FORBIDDEN'; end if;
  if p_action is null or p_action not in ('save','duplicate','archive') then
    raise exception using errcode = '22023', message = 'QUOTE_ACTION_INVALID';
  end if;

  if p_id is not null then
    select * into original from public.admin_quotes q where q.id = p_id for update;
    if not found then raise exception using errcode = 'P0002', message = 'QUOTE_NOT_FOUND'; end if;
    if p_expected_revision is distinct from original.revision then
      raise exception using errcode = '40001', message = 'QUOTE_CONFLICT';
    end if;
  elsif p_action <> 'save' or p_expected_revision is not null then
    raise exception using errcode = '22023', message = 'QUOTE_REVISION_INVALID';
  end if;

  if p_action = 'archive' then
    if p_archived is null or p_document is not null or p_totals is not null then
      raise exception using errcode = '22023', message = 'QUOTE_ARCHIVE_INVALID';
    end if;
    if original.archived = p_archived then
      return jsonb_build_object('id',original.id,'number',original.number,'revision',original.revision,
        'document',original.document,'totals',original.totals,'archived',original.archived,
        'createdAt',original.created_at,'updatedAt',original.updated_at);
    end if;
    document_value := original.document;
    totals_value := original.totals;
    archived_value := p_archived;
    event_value := case when p_archived then 'archived' else 'restored' end;
  else
    if p_archived is not null then raise exception using errcode = '22023', message = 'QUOTE_ARCHIVE_INVALID'; end if;
    if p_action = 'save' and original.archived then raise exception using errcode = '55000', message = 'QUOTE_ARCHIVED'; end if;
    document_value := p_document;
    totals_value := p_totals;
    event_value := case when p_action = 'duplicate' then 'duplicated' when p_id is null then 'created' else 'saved' end;
    if p_action = 'duplicate' then
      if p_document->>'status' is distinct from 'draft' then raise exception using errcode = '22023', message = 'QUOTE_DUPLICATE_INVALID'; end if;
      event_details := jsonb_build_object('sourceId',original.id,'sourceNumber',original.number,'sourceRevision',original.revision);
    end if;
  end if;

  -- The server owns financial calculation. This boundary checks shape, identity,
  -- integer-cent arithmetic and aggregate consistency without a second VAT formula.
  if coalesce(jsonb_typeof(document_value), '') <> 'object' or octet_length(document_value::text) > 1048576
    or coalesce(jsonb_typeof(totals_value), '') <> 'object' or octet_length(totals_value::text) > 200000
    or coalesce(jsonb_typeof(document_value->'items'), '') <> 'array'
    or coalesce(jsonb_typeof(totals_value->'lines'), '') <> 'array'
    or coalesce(jsonb_typeof(totals_value->'taxes'), '') <> 'array'
    or coalesce(jsonb_typeof(document_value->'customer'), '') <> 'object' then
    raise exception using errcode = '22023', message = 'QUOTE_DOCUMENT_INVALID';
  end if;
  if jsonb_array_length(document_value->'items') > 100
    or jsonb_array_length(totals_value->'lines') <> jsonb_array_length(document_value->'items')
    or jsonb_array_length(totals_value->'taxes') > 101
    or coalesce(document_value->>'currency', '') <> 'EUR'
    or coalesce(document_value->>'status', '') not in ('draft','sent','accepted','rejected','cancelled')
    or (document_value->>'status' <> 'draft' and jsonb_array_length(document_value->'items') = 0)
    or coalesce(length(trim(document_value->>'title')), 0) not between 1 and 160
    or coalesce(nullif(trim(document_value#>>'{customer,company}'), ''), nullif(trim(document_value#>>'{customer,name}'), '')) is null
    or (select count(distinct value->>'id') from jsonb_array_elements(document_value->'items')) <> jsonb_array_length(document_value->'items') then
    raise exception using errcode = '22023', message = 'QUOTE_DOCUMENT_INVALID';
  end if;

  foreach field_name in array array['subtotalNetCents','lineDiscountCents','documentDiscountCents','discountCents','itemsNetCents','shippingNetCents','shippingVatCents','netCents','vatCents','grossCents'] loop
    if coalesce(jsonb_typeof(totals_value->field_name), '') <> 'number' then raise exception using errcode = '22023', message = 'QUOTE_TOTALS_INVALID'; end if;
    field_value := (totals_value->>field_name)::numeric;
    if field_value < 0 or field_value > 100000000000 or field_value <> trunc(field_value) then
      raise exception using errcode = '22023', message = 'QUOTE_TOTALS_INVALID';
    end if;
  end loop;

  linked_customer_id := nullif(document_value->>'customerId', '')::uuid;
  linked_request_id := nullif(document_value->>'sourceRequestId', '')::uuid;
  -- Re-archiving historic snapshots remains possible after linked data is removed.
  if p_action <> 'archive' then
    if linked_customer_id is not null and not exists(select 1 from public.profiles p where p.id = linked_customer_id and p.role = 'customer') then
      if original.id is not null and original.customer_id is null
        and document_value->>'customerId' is not distinct from original.document->>'customerId' then
        linked_customer_id := null;
        document_value := jsonb_set(document_value,'{customerId}','null'::jsonb);
      else
        raise exception using errcode = '22023', message = 'QUOTE_CUSTOMER_INVALID';
      end if;
    end if;
    if linked_request_id is not null and not exists(select 1 from public.quote_requests r where r.id = linked_request_id) then
      if original.id is not null and original.source_request_id is null
        and document_value->>'sourceRequestId' is not distinct from original.document->>'sourceRequestId' then
        linked_request_id := null;
        document_value := jsonb_set(document_value,'{sourceRequestId}','null'::jsonb);
      else
        raise exception using errcode = '22023', message = 'QUOTE_REQUEST_INVALID';
      end if;
    end if;
  else
    linked_customer_id := original.customer_id;
    linked_request_id := original.source_request_id;
  end if;

  for item in select value from jsonb_array_elements(document_value->'items') loop
    line := totals_value->'lines'->idx;
    idx := idx + 1;
    perform (item->>'id')::uuid;
    linked_product_id := nullif(item->>'productId', '')::uuid;
    linked_variant_id := nullif(item->>'variantId', '')::uuid;
    if p_action <> 'archive' and (
      (linked_product_id is not null and not exists(select 1 from public.products p where p.id = linked_product_id))
      or (linked_variant_id is not null and (linked_product_id is null or not exists(select 1 from public.product_variants v where v.id = linked_variant_id and v.product_id = linked_product_id)))
    ) then raise exception using errcode = '22023', message = 'QUOTE_PRODUCT_INVALID'; end if;
    if coalesce(length(trim(item->>'name')), 0) not between 1 and 240
      or coalesce(jsonb_typeof(item->'quantity'), '') <> 'number'
      or coalesce(jsonb_typeof(item->'unitPrice'), '') <> 'number'
      or coalesce(jsonb_typeof(item->'vatRate'), '') <> 'number'
      or coalesce(jsonb_typeof(item->'discountPercent'), '') <> 'number'
      or coalesce(jsonb_typeof(item->'priceIncludesVat'), '') <> 'boolean'
      or (item->>'quantity')::numeric <= 0 or (item->>'quantity')::numeric > 1000000
      or (item->>'unitPrice')::numeric not between 0 and 1000000
      or (item->>'vatRate')::numeric not between 0 and 100
      or (item->>'discountPercent')::numeric not between 0 and 100
      or line->>'id' is distinct from item->>'id' then
      raise exception using errcode = '22023', message = 'QUOTE_ITEM_INVALID';
    end if;
    foreach field_name in array array['subtotalNetCents','lineDiscountCents','documentDiscountCents','netCents','vatCents','grossCents'] loop
      if coalesce(jsonb_typeof(line->field_name), '') <> 'number' then raise exception using errcode = '22023', message = 'QUOTE_TOTALS_INVALID'; end if;
      field_value := (line->>field_name)::numeric;
      if field_value < 0 or field_value > 100000000000 or field_value <> trunc(field_value) then raise exception using errcode = '22023', message = 'QUOTE_TOTALS_INVALID'; end if;
    end loop;
    if (line->>'subtotalNetCents')::numeric - (line->>'lineDiscountCents')::numeric - (line->>'documentDiscountCents')::numeric <> (line->>'netCents')::numeric
      or (line->>'netCents')::numeric + (line->>'vatCents')::numeric <> (line->>'grossCents')::numeric then
      raise exception using errcode = '22023', message = 'QUOTE_TOTALS_INVALID';
    end if;
    subtotal_sum := subtotal_sum + (line->>'subtotalNetCents')::numeric;
    line_discount_sum := line_discount_sum + (line->>'lineDiscountCents')::numeric;
    document_discount_sum := document_discount_sum + (line->>'documentDiscountCents')::numeric;
    net_sum := net_sum + (line->>'netCents')::numeric;
    vat_sum := vat_sum + (line->>'vatCents')::numeric;
  end loop;

  for tax in select value from jsonb_array_elements(totals_value->'taxes') loop
    if coalesce(jsonb_typeof(tax->'rate'), '') <> 'number' or (tax->>'rate')::numeric not between 0 and 100 then
      raise exception using errcode = '22023', message = 'QUOTE_TOTALS_INVALID';
    end if;
    foreach field_name in array array['netCents','vatCents','grossCents'] loop
      if coalesce(jsonb_typeof(tax->field_name), '') <> 'number' then raise exception using errcode = '22023', message = 'QUOTE_TOTALS_INVALID'; end if;
      field_value := (tax->>field_name)::numeric;
      if field_value < 0 or field_value > 100000000000 or field_value <> trunc(field_value) then raise exception using errcode = '22023', message = 'QUOTE_TOTALS_INVALID'; end if;
    end loop;
    if (tax->>'netCents')::numeric + (tax->>'vatCents')::numeric <> (tax->>'grossCents')::numeric then raise exception using errcode = '22023', message = 'QUOTE_TOTALS_INVALID'; end if;
    tax_net_sum := tax_net_sum + (tax->>'netCents')::numeric;
    tax_vat_sum := tax_vat_sum + (tax->>'vatCents')::numeric;
  end loop;
  if subtotal_sum <> (totals_value->>'subtotalNetCents')::numeric
    or line_discount_sum <> (totals_value->>'lineDiscountCents')::numeric
    or document_discount_sum <> (totals_value->>'documentDiscountCents')::numeric
    or line_discount_sum + document_discount_sum <> (totals_value->>'discountCents')::numeric
    or net_sum <> (totals_value->>'itemsNetCents')::numeric
    or net_sum + (totals_value->>'shippingNetCents')::numeric <> (totals_value->>'netCents')::numeric
    or vat_sum + (totals_value->>'shippingVatCents')::numeric <> (totals_value->>'vatCents')::numeric
    or tax_net_sum <> (totals_value->>'netCents')::numeric or tax_vat_sum <> (totals_value->>'vatCents')::numeric
    or (totals_value->>'netCents')::numeric + (totals_value->>'vatCents')::numeric <> (totals_value->>'grossCents')::numeric then
    raise exception using errcode = '22023', message = 'QUOTE_TOTALS_INVALID';
  end if;

  if p_id is null or p_action = 'duplicate' then
    new_id := gen_random_uuid();
    sequence_year := extract(year from (document_value->>'issueDate')::date)::integer;
    insert into public.admin_quote_counters as c(year,last_number) values(sequence_year,1)
    on conflict(year) do update set last_number = c.last_number + 1 returning last_number into sequence_number;
    new_number := 'ORC-' || sequence_year::text || '-' || lpad(sequence_number::text,6,'0');
    new_revision := 1;
    insert into public.admin_quotes(id,number,revision,document,totals,title,customer_name,customer_email,customer_id,source_request_id,
      status,issue_date,valid_until,currency,net_cents,vat_cents,gross_cents,archived,created_by,updated_by,created_at,updated_at)
    values(new_id,new_number,new_revision,document_value,totals_value,document_value->>'title',
      coalesce(nullif(trim(document_value#>>'{customer,company}'),''),trim(document_value#>>'{customer,name}')),
      coalesce(document_value#>>'{customer,email}',''),linked_customer_id,linked_request_id,document_value->>'status',
      (document_value->>'issueDate')::date,(document_value->>'validUntil')::date,'EUR',
      (totals_value->>'netCents')::bigint,(totals_value->>'vatCents')::bigint,(totals_value->>'grossCents')::bigint,
      false,p_actor,p_actor,at_time,at_time) returning * into saved;
  else
    update public.admin_quotes set revision = original.revision + 1, document = document_value, totals = totals_value,
      title = document_value->>'title',
      customer_name = coalesce(nullif(trim(document_value#>>'{customer,company}'),''),trim(document_value#>>'{customer,name}')),
      customer_email = coalesce(document_value#>>'{customer,email}',''),customer_id = linked_customer_id,source_request_id = linked_request_id,
      status = document_value->>'status',issue_date = (document_value->>'issueDate')::date,valid_until = (document_value->>'validUntil')::date,
      net_cents = (totals_value->>'netCents')::bigint,vat_cents = (totals_value->>'vatCents')::bigint,gross_cents = (totals_value->>'grossCents')::bigint,
      archived = archived_value,updated_by = p_actor,updated_at = at_time
    where id = original.id returning * into saved;
  end if;
  insert into public.admin_quote_versions(quote_id,revision,quote_number,quote_created_at,document,totals,archived,status,gross_cents,actor_id,actor_name,event,event_metadata,created_at)
  values(saved.id,saved.revision,saved.number,saved.created_at,saved.document,saved.totals,saved.archived,saved.status,saved.gross_cents,p_actor,actor_name,event_value,event_details,at_time);
  return jsonb_build_object('id',saved.id,'number',saved.number,'revision',saved.revision,
    'document',saved.document,'totals',saved.totals,'archived',saved.archived,'createdAt',saved.created_at,'updatedAt',saved.updated_at);
end;
$$;
revoke all on function public.admin_quote_mutate(uuid,text,uuid,integer,jsonb,jsonb,boolean) from public, anon, authenticated;
grant execute on function public.admin_quote_mutate(uuid,text,uuid,integer,jsonb,jsonb,boolean) to service_role;

create function public.admin_quote_statistics(p_actor uuid) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
begin
  if not exists(select 1 from public.profiles where id = p_actor and role = 'admin' and is_active) then
    raise exception using errcode = '42501', message = 'QUOTE_FORBIDDEN';
  end if;
  return (select jsonb_build_object(
    'draft',count(*) filter(where status = 'draft'),
    'sent',count(*) filter(where status = 'sent'),
    'accepted',count(*) filter(where status = 'accepted'),
    'acceptedGrossCents',coalesce(sum(gross_cents) filter(where status = 'accepted'),0)
  ) from public.admin_quotes where not archived);
end;
$$;
revoke all on function public.admin_quote_statistics(uuid) from public, anon, authenticated;
grant execute on function public.admin_quote_statistics(uuid) to service_role;

comment on table public.admin_quotes is 'Private quotations for administrators. Values are server-calculated snapshots, separate from invoices and public quote requests.';
comment on table public.admin_quote_versions is 'Immutable complete quotation snapshots, including archive events, for revision-specific PDF export.';
comment on function public.admin_quote_mutate(uuid,text,uuid,integer,jsonb,jsonb,boolean) is 'Service-only atomic mutation; validates an active admin actor and locks the expected revision. Number counters and version snapshots share the transaction.';
