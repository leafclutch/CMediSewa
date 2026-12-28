-- =============================================================================
-- 0076 LAB: OUR OWN DOCTORS AS REFERRERS (owner, D-168). A lab bill can name one of the clinic's
-- own doctors (doctor_profiles) as the referrer, without typing them into lab_referrers again.
-- p_case gains referrer_member_id; an order has a listed referrer, an own doctor, or neither (Self).
-- =============================================================================

alter table lab_orders add column referrer_member_id uuid;
alter table lab_orders add constraint lab_orders_referrer_member_fk foreign key (tenant_id, referrer_member_id) references tenant_members (tenant_id, id);
alter table lab_orders add constraint lab_orders_one_referrer check (referrer_id is null or referrer_member_id is null);
grant select on doctor_profiles to ledger_writer;

-- issue_lab_bill: same function as 0075 with the doctor looked up and saved.
do $do$
declare
  v_def text := pg_get_functiondef('issue_lab_bill(uuid,uuid,uuid,jsonb,jsonb,uuid[],numeric,numeric,numeric,text,uuid,text,uuid)'::regprocedure);
  v_step text[]; v_new text;
begin
  foreach v_step slice 1 in array array[
    ['v_ref lab_referrers;', 'v_ref lab_referrers; v_doc uuid; v_doc_name text;'],
    ['  if nullif(k->>''centre_id'', '''') is not null then',
     '  if nullif(k->>''referrer_member_id'', '''') is not null then
    if v_ref.id is not null then raise exception ''REFERRER_NOT_FOUND'' using errcode = ''P0001''; end if;
    select m.id, m.display_name into v_doc, v_doc_name from doctor_profiles dp join tenant_members m on m.id = dp.member_id and m.tenant_id = dp.tenant_id
     where dp.tenant_id = p_tenant and dp.member_id = (k->>''referrer_member_id'')::uuid and m.is_active and m.deleted_at is null;
    if v_doc is null then raise exception ''REFERRER_NOT_FOUND'' using errcode = ''P0001''; end if;
  end if;
  if nullif(k->>''centre_id'', '''') is not null then'],
    ['day_no, referrer_id, referrer_name,', 'day_no, referrer_id, referrer_member_id, referrer_name,'],
    ['v_ref.id, coalesce(v_ref.name, ''Self'')', 'v_ref.id, v_doc, coalesce(v_ref.name, v_doc_name, ''Self'')']]
  loop
    v_new := replace(v_def, v_step[1], v_step[2]);
    if v_new = v_def then raise exception 'issue_lab_bill: not found: %', v_step[1]; end if;
    v_def := v_new;
  end loop;
  execute v_def;
end $do$;

notify pgrst, 'reload schema';
