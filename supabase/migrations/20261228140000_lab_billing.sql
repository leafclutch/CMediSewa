-- =============================================================================
-- 0075 LAB BILLING (owner, D-167). First version of the laboratory, separate from the pharmacy:
--  the lab's own tests with their rates, its referrers, and its bill form.
--  Module: part of every clinic now (no plan feature, no OPD needed). Who sees it is decided by
--  the clinic admin through three permissions: view_lab, manage_lab_orders, manage_lab_tests.
--  lab_tests       name and rate; done in the lab, or sent to an outsource lab.
--  lab_referrers   who sends patients (name and number; the rest optional).
--  lab_places      collection centres and sample collection agents.
--  lab_orders      one per lab bill. The patient is the bill's patient, so combining two patient
--                  records (which moves bills) moves lab orders too.
--  issue_lab_bill  registers the patient if new, bills the tests at the catalogue rate, takes the
--                  payment. Dr AR_PATIENTS / Cr REV_SERVICES; Dr CASH, BANK / Cr AR_PATIENTS.
--  Results and printed reports are a later step.
-- =============================================================================

update module_catalog set requires = null, plan_feature = null, default_on_types = array['clinic', 'clinic_pharmacy']::text[] where key = 'lab';
insert into permission_catalog (key, section, module_key, requires_profession, store_scoped)
values ('manage_lab_tests', 'lab', 'lab', null, false) on conflict (key) do nothing;
update role_templates set permissions = array_append(permissions, 'manage_lab_orders')
 where key = 'lab_technician' and not 'manage_lab_orders' = any (permissions);

alter table patients add column title text check (length(title) between 1 and 12),
                     add column national_id text check (length(btrim(national_id)) between 3 and 40);
grant update (title, national_id) on patients to service_role;

create table lab_tests (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references tenants (id) on delete restrict,
  name            text not null check (length(btrim(name)) between 2 and 120),
  price_npr       numeric(12,2) not null check (price_npr between 0 and 1000000),
  is_outsourced   boolean not null default false,
  outsource_lab   text check (length(outsource_lab) <= 120),
  is_active       boolean not null default true,
  created_by      uuid,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, created_by) references tenant_members (tenant_id, id)
);
create unique index lab_tests_name on lab_tests (tenant_id, lower(btrim(name)));
create trigger lab_tests_touch before update on lab_tests for each row execute function touch_updated_at();

create table lab_referrers (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references tenants (id) on delete restrict,
  name            text not null check (length(btrim(name)) between 2 and 120),
  phone           text not null check (phone ~ '^[0-9+() -]{7,20}$'),
  organisation    text check (length(organisation) <= 120),
  address         text check (length(address) <= 200),
  email           text check (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  note            text check (length(note) <= 200),
  is_active       boolean not null default true,
  created_by      uuid,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, created_by) references tenant_members (tenant_id, id)
);
create unique index lab_referrers_one on lab_referrers (tenant_id, lower(btrim(name)), regexp_replace(phone, '\D', '', 'g'));
create trigger lab_referrers_touch before update on lab_referrers for each row execute function touch_updated_at();

create table lab_places (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references tenants (id) on delete restrict,
  kind            text not null check (kind in ('centre', 'agent')),
  name            text not null check (length(btrim(name)) between 2 and 80),
  phone           text check (phone ~ '^[0-9+() -]{7,20}$'),
  is_active       boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (tenant_id, id)
);
create unique index lab_places_one on lab_places (tenant_id, kind, lower(btrim(name)));
create trigger lab_places_touch before update on lab_places for each row execute function touch_updated_at();
comment on table lab_places is 'Collection centres and sample collection agents. No centre on an order means the clinic itself ("Main").';

create table lab_counters (
  tenant_id  uuid primary key references tenants (id) on delete restrict,
  last_no    bigint not null default 0,
  day        date,
  day_no     integer not null default 0
);

create table lab_orders (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references tenants (id) on delete restrict,
  invoice_id       uuid not null,
  lab_no           bigint not null,
  order_date       date not null,
  day_no           integer not null,
  referrer_id      uuid,
  referrer_name    text not null,
  centre_id        uuid,
  centre_name      text not null,
  agent_id         uuid,
  agent_name       text,
  online_report    boolean not null default false,
  patient_history  text check (length(patient_history) <= 1000),
  remarks          text check (length(remarks) <= 300),
  created_by       uuid not null,
  created_at       timestamptz not null default now(),
  unique (tenant_id, id),
  unique (invoice_id),
  unique (tenant_id, lab_no),
  foreign key (tenant_id, invoice_id) references invoices (tenant_id, id),
  foreign key (tenant_id, referrer_id) references lab_referrers (tenant_id, id),
  foreign key (tenant_id, centre_id) references lab_places (tenant_id, id),
  foreign key (tenant_id, agent_id) references lab_places (tenant_id, id),
  foreign key (tenant_id, created_by) references tenant_members (tenant_id, id)
);
create index lab_orders_day on lab_orders (tenant_id, order_date, day_no);
comment on table lab_orders is 'One per lab bill (D-167). Names are kept as they were on the day. patient_history is clinical: shown only to staff with view_lab or manage_lab_orders.';

alter table invoices drop constraint invoices_source_check;
alter table invoices add constraint invoices_source_check check (source in ('counter', 'visit', 'dispensing', 'lab'));
alter table invoice_lines add column lab_test_id uuid;
alter table invoice_lines add constraint invoice_lines_lab_test_fk foreign key (tenant_id, lab_test_id) references lab_tests (tenant_id, id);
alter table invoice_lines drop constraint invoice_lines_line_type_check;
alter table invoice_lines add constraint invoice_lines_line_type_check check (line_type in ('service', 'item', 'other', 'lab'));
alter table invoice_lines add constraint invoice_lines_lab_has_test check (line_type <> 'lab' or lab_test_id is not null);

alter table lab_tests     enable row level security;
alter table lab_referrers enable row level security;
alter table lab_places    enable row level security;
alter table lab_counters  enable row level security;
alter table lab_orders    enable row level security;
revoke delete on lab_tests, lab_referrers, lab_places from service_role;
revoke all on lab_counters from service_role;
revoke insert, update, delete on lab_orders from service_role;

create function issue_lab_bill(
  p_tenant uuid, p_idempotency_key uuid, p_patient uuid, p_details jsonb, p_case jsonb, p_tests uuid[],
  p_discount numeric, p_cash numeric, p_online numeric, p_channel text, p_by uuid, p_session_level text, p_device uuid
) returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  v_tz text; v_today date; v_set tenant_settings; v_bp billing_profiles; v_inv uuid := gen_random_uuid(); v_post uuid; v_replayed boolean;
  v_fy text; v_n bigint; v_no text; v_pat uuid := p_patient; v_new boolean := false; d jsonb := coalesce(p_details, '{}'); k jsonb := coalesce(p_case, '{}');
  v_ref lab_referrers; v_centre lab_places; v_agent lab_places; t record; n integer := 0; v_sub numeric := 0; v_cum numeric := 0; v_before numeric; v_ld numeric;
  v_disc numeric := round(coalesce(p_discount, 0), 2); v_cash numeric := round(coalesce(p_cash, 0), 2); v_online numeric := round(coalesce(p_online, 0), 2);
  v_total numeric; v_paid numeric; v_due numeric; v_adv numeric := 0; v_pay uuid; v_rcpt text; v_entries jsonb; v_lab bigint; v_day_no integer; v_order uuid;
begin
  if p_idempotency_key is null then raise exception 'IDEMPOTENCY_KEY_REQUIRED' using errcode = 'P0001'; end if;
  if p_session_level not in ('A1', 'A2', 'A3') then raise exception 'SESSION_LEVEL_REQUIRED' using errcode = 'P0001'; end if;
  perform assert_active_member(p_tenant, p_by);
  if not has_key(p_by, 'manage_lab_orders') then raise exception 'NO_PERMISSION' using errcode = 'P0001'; end if;
  select timezone into v_tz from tenants where id = p_tenant and status = 'active';
  if v_tz is null then raise exception 'TENANT_NOT_ACTIVE' using errcode = 'P0001'; end if;
  v_today := (now() at time zone v_tz)::date;
  select * into v_set from tenant_settings where tenant_id = p_tenant;

  select b.posting_id, b.replayed into v_post, v_replayed from begin_posting(p_tenant, p_idempotency_key, 'invoice', v_inv, p_by, p_session_level, p_device) b;
  if v_replayed then
    return (select jsonb_build_object('invoice_id', i.id, 'invoice_no', i.invoice_no, 'lab_no', o.lab_no, 'total', i.total,
                                      'due', invoice_outstanding(i.id), 'replayed', true)
              from invoices i join lab_orders o on o.invoice_id = i.id where i.posting_id = v_post);
  end if;

  -- ── what is billed ──
  if coalesce(cardinality(p_tests), 0) = 0 then raise exception 'NO_TESTS' using errcode = 'P0001'; end if;
  if cardinality(p_tests) > 60 then raise exception 'TOO_MANY_TESTS' using errcode = 'P0001'; end if;
  if (select count(distinct x) from unnest(p_tests) x) <> cardinality(p_tests) then raise exception 'TEST_TWICE' using errcode = 'P0001'; end if;
  if (select count(*) from lab_tests where tenant_id = p_tenant and is_active and id = any (p_tests)) <> cardinality(p_tests) then raise exception 'TEST_NOT_FOUND' using errcode = 'P0001'; end if;
  if nullif(k->>'referrer_id', '') is not null then
    select * into v_ref from lab_referrers where id = (k->>'referrer_id')::uuid and tenant_id = p_tenant and is_active;
    if v_ref.id is null then raise exception 'REFERRER_NOT_FOUND' using errcode = 'P0001'; end if;
  end if;
  if nullif(k->>'centre_id', '') is not null then
    select * into v_centre from lab_places where id = (k->>'centre_id')::uuid and tenant_id = p_tenant and kind = 'centre' and is_active;
    if v_centre.id is null then raise exception 'PLACE_NOT_FOUND' using errcode = 'P0001'; end if;
  end if;
  if nullif(k->>'agent_id', '') is not null then
    select * into v_agent from lab_places where id = (k->>'agent_id')::uuid and tenant_id = p_tenant and kind = 'agent' and is_active;
    if v_agent.id is null then raise exception 'PLACE_NOT_FOUND' using errcode = 'P0001'; end if;
  end if;

  -- ── the patient: chosen (blank details are filled in, nothing is overwritten) or new ──
  if v_pat is not null then
    update patients set title = coalesce(title, nullif(btrim(d->>'title'), '')), phone = coalesce(phone, nullif(btrim(d->>'phone'), '')),
           email = coalesce(email, nullif(btrim(d->>'email'), '')), address = coalesce(address, nullif(btrim(d->>'address'), '')),
           national_id = coalesce(national_id, nullif(btrim(d->>'national_id'), ''))
     where id = v_pat and tenant_id = p_tenant and deleted_at is null;
    if not found then raise exception 'PATIENT_NOT_FOUND' using errcode = 'P0001'; end if;
  else
    v_new := true;
    insert into patients (tenant_id, title, full_name, sex, date_of_birth, age_years, phone, email, address, national_id, created_by)
    values (p_tenant, nullif(btrim(d->>'title'), ''), btrim(d->>'full_name'), d->>'sex', nullif(d->>'date_of_birth', '')::date,
            case when nullif(d->>'date_of_birth', '') is null then (d->>'age_years')::smallint end, nullif(btrim(d->>'phone'), ''),
            nullif(btrim(d->>'email'), ''), nullif(btrim(d->>'address'), ''), nullif(btrim(d->>'national_id'), ''), p_by)
    returning id into v_pat;
  end if;

  select sum(price_npr) into v_sub from lab_tests where tenant_id = p_tenant and id = any (p_tests);
  if v_disc < 0 or v_disc > v_sub then raise exception 'BAD_DISCOUNT' using errcode = 'P0001'; end if;
  if v_sub > 0 and v_disc * 100 / v_sub > v_set.max_discount_pct_without_reauth and not has_key(p_by, 'apply_discounts') then
    raise exception 'DISCOUNT_NEEDS_APPROVAL' using errcode = 'P0001';
  end if;
  v_total := v_sub - v_disc;
  if v_cash < 0 or v_online < 0 then raise exception 'BAD_PAYMENT' using errcode = 'P0001'; end if;
  if v_online > 0 and (p_channel is null or p_channel not in ('esewa', 'khalti', 'fonepay', 'bank_transfer', 'card', 'other')) then raise exception 'CHANNEL_REQUIRED' using errcode = 'P0001'; end if;
  v_paid := v_cash + v_online;
  if v_paid > v_total then raise exception 'OVERPAYMENT' using errcode = 'P0001'; end if;
  v_due := v_total - v_paid;
  if v_due > 0 then v_adv := least(v_due, patient_advance_locked(p_tenant, v_pat)); end if;
  if v_due - v_adv > 0 then
    if not v_set.allow_credit then raise exception 'PAYMENT_REQUIRED' using errcode = 'P0001'; end if;
    if v_due - v_adv + coalesce((select sum(invoice_outstanding(i.id)) from invoices i where i.tenant_id = p_tenant and i.patient_id = v_pat and i.status = 'issued'), 0)
       > v_set.credit_limit_per_patient then
      raise exception 'CREDIT_LIMIT' using errcode = 'P0001';
    end if;
  end if;

  -- ── the bill ──
  select * into v_bp from billing_profiles
   where tenant_id = p_tenant and is_active and (id = v_set.default_billing_profile_id or (v_set.default_billing_profile_id is null and is_default)) limit 1;
  if v_bp.id is null then raise exception 'NO_BILLING_PROFILE' using errcode = 'P0001'; end if;
  select x.fiscal_year, x.doc_no into v_fy, v_n from next_document_no(p_tenant, 'invoice', v_bp.id) x;
  v_no := case when v_bp.invoice_prefix = '' then '' else v_bp.invoice_prefix || '-' end || lpad(v_n::text, v_bp.invoice_pad, '0');
  insert into invoices (id, tenant_id, billing_profile_id, invoice_no, fiscal_year, patient_id, source, title, subtotal, discount_total, taxable_amount, tax_total, total, issued_by, posting_id)
  values (v_inv, p_tenant, v_bp.id, v_no, v_fy, v_pat, 'lab', 'Lab', v_sub, v_disc, 0, 0, v_total, p_by, v_post);
  for t in select lt.* from unnest(p_tests) with ordinality u(id, ord) join lab_tests lt on lt.id = u.id order by u.ord loop
    n := n + 1; v_before := v_cum; v_cum := v_cum + t.price_npr;
    -- The bill's discount shared over the tests by price; the shares always add up to it.
    v_ld := case when v_sub > 0 then round(v_disc * v_cum / v_sub, 2) - round(v_disc * v_before / v_sub, 2) else 0 end;
    insert into invoice_lines (tenant_id, invoice_id, line_no, line_type, lab_test_id, description, qty, unit_price, discount_amount, tax_rate, tax_amount, line_total)
    values (p_tenant, v_inv, n, 'lab', t.id, t.name, 1, t.price_npr, v_ld, 0, 0, t.price_npr - v_ld);
  end loop;
  if v_total > 0 then
    perform post_journal(p_tenant, v_post, jsonb_build_array(
      jsonb_build_object('account', 'AR_PATIENTS', 'debit', v_total, 'patient_id', v_pat, 'memo', 'Lab ' || v_no),
      jsonb_build_object('account', 'REV_SERVICES', 'credit', v_total, 'memo', 'Lab ' || v_no)));
  end if;
  if v_paid > 0 then
    v_pay := gen_random_uuid();
    select b.posting_id into v_post from begin_posting(p_tenant, md5(p_idempotency_key::text || ':payment')::uuid, 'payment', v_pay, p_by, p_session_level, p_device) b;
    select x.fiscal_year, x.doc_no into v_fy, v_n from next_document_no(p_tenant, 'receipt', v_bp.id) x;
    v_rcpt := 'R-' || lpad(v_n::text, v_bp.invoice_pad, '0');
    insert into payments (id, tenant_id, billing_profile_id, receipt_no, fiscal_year, patient_id, amount, cash_amount, online_amount, online_channel, received_by, posting_id)
    values (v_pay, p_tenant, v_bp.id, v_rcpt, v_fy, v_pat, v_paid, v_cash, v_online, case when v_online > 0 then p_channel end, p_by, v_post);
    insert into payment_allocations (tenant_id, payment_id, invoice_id, amount) values (p_tenant, v_pay, v_inv, v_paid);
    v_entries := jsonb_build_array(jsonb_build_object('account', 'AR_PATIENTS', 'credit', v_paid, 'patient_id', v_pat, 'memo', v_rcpt));
    if v_cash > 0 then v_entries := v_entries || jsonb_build_object('account', 'CASH', 'debit', v_cash, 'channel', 'cash'); end if;
    if v_online > 0 then v_entries := v_entries || jsonb_build_object('account', 'BANK', 'debit', v_online, 'channel', p_channel); end if;
    perform post_journal(p_tenant, v_post, v_entries);
  end if;
  if v_adv > 0 then v_adv := apply_patient_advance(p_tenant, p_idempotency_key, v_pat, v_inv, v_adv, p_by, p_session_level, p_device); end if;

  -- ── the lab's own numbers: one running, one restarting each day ──
  insert into lab_counters as c (tenant_id, last_no, day, day_no) values (p_tenant, 1, v_today, 1)
  on conflict (tenant_id) do update set last_no = c.last_no + 1, day = v_today, day_no = case when c.day = v_today then c.day_no + 1 else 1 end
  returning last_no, day_no into v_lab, v_day_no;
  insert into lab_orders (tenant_id, invoice_id, lab_no, order_date, day_no, referrer_id, referrer_name, centre_id, centre_name, agent_id, agent_name,
                          online_report, patient_history, remarks, created_by)
  values (p_tenant, v_inv, v_lab, v_today, v_day_no, v_ref.id, coalesce(v_ref.name, 'Self'), v_centre.id, coalesce(v_centre.name, 'Main'), v_agent.id, v_agent.name,
          coalesce((k->>'online_report')::boolean, false), nullif(btrim(k->>'patient_history'), ''), nullif(btrim(k->>'remarks'), ''), p_by)
  returning id into v_order;

  insert into audit_log (tenant_id, actor_kind, actor_id, session_level, action, target_type, target_id, outcome, detail)
  values (p_tenant, 'member', p_by, p_session_level, 'lab.bill', 'invoice', v_inv::text, 'success',
          jsonb_build_object('no', v_no, 'lab_no', v_lab, 'tests', n, 'total', v_total, 'paid', v_paid, 'from_advance', v_adv, 'new_patient', v_new));
  return jsonb_build_object('invoice_id', v_inv, 'invoice_no', v_no, 'lab_no', v_lab, 'total', v_total, 'due', v_due - v_adv, 'replayed', false);
end $$;

-- Lab staff collect what a lab bill still owes: same function as before, one more key accepted.
do $do$
declare v_def text := pg_get_functiondef('collect_patient_dues(uuid,uuid,uuid,numeric,numeric,text,text,uuid,text,uuid)'::regprocedure); v_new text;
begin
  v_new := replace(v_def, 'has_key(p_by, ''manage_billing'') or has_key(p_by, ''pharmacy_sell'')',
                          'has_key(p_by, ''manage_billing'') or has_key(p_by, ''pharmacy_sell'') or has_key(p_by, ''manage_lab_orders'')');
  if v_new = v_def then raise exception 'collect_patient_dues: permission check not found'; end if;
  execute v_new;
end $do$;

grant select on lab_tests, lab_referrers, lab_places, lab_orders, lab_counters to ledger_writer;
grant insert on lab_orders, lab_counters, patients to ledger_writer;
grant update on lab_counters to ledger_writer;
grant update (title, phone, email, address, national_id) on patients to ledger_writer;
grant create on schema public to ledger_writer;
alter function issue_lab_bill(uuid, uuid, uuid, jsonb, jsonb, uuid[], numeric, numeric, numeric, text, uuid, text, uuid) owner to ledger_writer;
revoke create on schema public from ledger_writer;
revoke all on function issue_lab_bill(uuid, uuid, uuid, jsonb, jsonb, uuid[], numeric, numeric, numeric, text, uuid, text, uuid) from public, anon, authenticated;
grant execute on function issue_lab_bill(uuid, uuid, uuid, jsonb, jsonb, uuid[], numeric, numeric, numeric, text, uuid, text, uuid) to service_role;

notify pgrst, 'reload schema';
