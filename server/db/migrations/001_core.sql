-- People who use the system -------------------------------------------------
create table settings (
  key text primary key, value jsonb not null, updated_at timestamptz not null default now()
);
create table modules (key text primary key, enabled boolean not null default true);
create table counters (key text primary key, value bigint not null);

create table branches (
  id bigint generated always as identity primary key,
  name text not null, code text not null unique, address text, phone text, county text,
  active boolean not null default true, created_at timestamptz not null default now()
);
create table departments (
  id bigint generated always as identity primary key,
  name text not null unique, kind text not null default 'clinical', active boolean not null default true,
  created_at timestamptz not null default now()
);
create table roles (
  id bigint generated always as identity primary key,
  name text not null unique, description text, is_system boolean not null default false,
  permissions text[] not null default '{}'
);
create table users (
  id bigint generated always as identity primary key,
  username text not null, full_name text not null, title text, phone text, email text,
  password_hash text not null, branch_id bigint not null references branches, all_branches boolean not null default false,
  department_id bigint references departments, is_provider boolean not null default false,
  active boolean not null default true, must_change_password boolean not null default true,
  failed_logins int not null default 0, locked_until timestamptz, last_login_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index users_username on users (lower(username));
create table user_roles (
  user_id bigint not null references users on delete cascade, role_id bigint not null references roles,
  primary key (user_id, role_id)
);
create table sessions (
  token_hash text primary key, user_id bigint not null references users on delete cascade,
  branch_id bigint not null references branches,
  created_at timestamptz not null default now(), last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null, ip text, user_agent text
);

-- The log is append-only: the database itself refuses changes to it.
create table audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(), user_id bigint references users, user_name text not null,
  branch_id bigint references branches, action text not null, entity text not null, entity_id text,
  patient_id bigint, detail jsonb, ip text
);
create index audit_at on audit_log (at desc);
create index audit_patient on audit_log (patient_id, at desc) where patient_id is not null;
create function refuse_change() returns trigger language plpgsql as $$
begin raise exception 'The % table is append-only', tg_table_name using errcode = 'P0001'; end $$;
create trigger audit_append_only before update or delete on audit_log for each row execute function refuse_change();

-- Prices and payers ----------------------------------------------------------
create table payers (
  id bigint generated always as identity primary key,
  name text not null unique, kind text not null default 'insurer' check (kind in ('sha','insurer','corporate','programme')),
  cover_percent int not null default 100 check (cover_percent between 0 and 100),
  needs_preauth boolean not null default false,
  contact text, phone text, email text, active boolean not null default true, created_at timestamptz not null default now()
);
create table services (
  id bigint generated always as identity primary key,
  code text not null unique, name text not null, category text not null, department_id bigint references departments,
  price bigint not null default 0 check (price >= 0), specimen text, active boolean not null default true,
  created_at timestamptz not null default now()
);
create index services_category on services (category) where active;
create table payer_prices (
  payer_id bigint not null references payers on delete cascade, service_id bigint not null references services on delete cascade,
  price bigint not null check (price >= 0), primary key (payer_id, service_id)
);

-- Patients -------------------------------------------------------------------
create table patients (
  id bigint generated always as identity primary key,
  mrn text not null unique, first_name text not null, middle_name text, last_name text not null,
  sex text not null check (sex in ('female','male','intersex')),
  dob date not null, dob_estimated boolean not null default false,
  national_id text, sha_number text, phone text, alt_phone text, email text,
  address text, county text, subcounty text, village text, occupation text, marital_status text,
  nok_name text, nok_relationship text, nok_phone text, blood_group text, notes text,
  mother_id bigint references patients, deceased_at timestamptz, branch_id bigint not null references branches,
  created_by bigint references users, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create unique index patients_national_id on patients (national_id) where national_id is not null;
create index patients_name on patients (lower(last_name), lower(first_name));
create index patients_phone on patients (phone);
create table patient_allergies (
  id bigint generated always as identity primary key, patient_id bigint not null references patients,
  substance text not null, reaction text, severity text not null default 'moderate' check (severity in ('mild','moderate','severe')),
  active boolean not null default true, noted_by bigint references users, created_at timestamptz not null default now()
);
create index on patient_allergies (patient_id);
create table patient_conditions (
  id bigint generated always as identity primary key, patient_id bigint not null references patients,
  name text not null, icd_code text, since date, active boolean not null default true,
  noted_by bigint references users, created_at timestamptz not null default now()
);
create index on patient_conditions (patient_id);
create table patient_cover (
  id bigint generated always as identity primary key, patient_id bigint not null references patients,
  payer_id bigint not null references payers, member_no text not null, scheme text, principal text, valid_to date,
  active boolean not null default true, created_at timestamptz not null default now()
);
create index on patient_cover (patient_id);
create table files (
  id bigint generated always as identity primary key, patient_id bigint not null references patients,
  visit_id bigint, order_id bigint, name text not null, mime text not null, size int not null, data bytea not null,
  uploaded_by bigint references users, created_at timestamptz not null default now()
);
create index on files (patient_id);

-- Visits, queue, appointments -------------------------------------------------
create table visits (
  id bigint generated always as identity primary key,
  visit_no text not null unique, patient_id bigint not null references patients, branch_id bigint not null references branches,
  type text not null check (type in ('outpatient','emergency','inpatient','walk_in')),
  department_id bigint references departments, provider_id bigint references users,
  payer_id bigint references payers, cover_id bigint references patient_cover,
  status text not null default 'open' check (status in ('open','closed')),
  is_new boolean not null default true, complaint text,
  triage_level int check (triage_level between 1 and 5), arrival_mode text, outcome text,
  arrived_at timestamptz not null default now(), closed_at timestamptz, closed_by bigint references users,
  created_by bigint references users
);
create unique index visits_one_open on visits (patient_id) where status = 'open';
create index on visits (arrived_at);
create index on visits (patient_id, arrived_at desc);
create table queue (
  id bigint generated always as identity primary key, visit_id bigint not null references visits,
  branch_id bigint not null references branches, station text not null, ticket text not null,
  priority int not null default 3, status text not null default 'waiting' check (status in ('waiting','serving','done','left')),
  room text, served_by bigint references users,
  created_at timestamptz not null default now(), called_at timestamptz, finished_at timestamptz
);
create unique index queue_once on queue (visit_id, station) where status in ('waiting','serving');
create index on queue (branch_id, station, status);
create table appointments (
  id bigint generated always as identity primary key, patient_id bigint not null references patients,
  provider_id bigint references users, department_id bigint references departments, branch_id bigint not null references branches,
  starts_at timestamptz not null, minutes int not null default 20 check (minutes between 5 and 480), reason text,
  status text not null default 'booked' check (status in ('booked','arrived','completed','cancelled','missed')),
  visit_id bigint references visits, created_by bigint references users, created_at timestamptz not null default now()
);
create index on appointments (branch_id, starts_at);
create index on appointments (provider_id, starts_at);

-- Clinical record --------------------------------------------------------------
create table vitals (
  id bigint generated always as identity primary key, visit_id bigint not null references visits, patient_id bigint not null references patients,
  taken_at timestamptz not null default now(), taken_by bigint references users,
  temperature numeric, pulse int, respiration int, systolic int, diastolic int, spo2 int, on_oxygen boolean not null default false,
  avpu text check (avpu in ('alert','confused','voice','pain','unresponsive')), weight_kg numeric, height_cm numeric, glucose numeric,
  pain int check (pain between 0 and 10), muac_cm numeric, news2 int, notes text
);
create index on vitals (patient_id, taken_at desc);
create index on vitals (visit_id, taken_at desc);
create table notes (
  id bigint generated always as identity primary key, visit_id bigint not null references visits, patient_id bigint not null references patients,
  kind text not null, sections json not null, -- json, not jsonb: it keeps the order the headings were written in
  status text not null default 'draft' check (status in ('draft','signed')),
  amends_id bigint references notes, author_id bigint not null references users,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), signed_at timestamptz
);
create index on notes (visit_id);
create index on notes (patient_id, created_at desc);
create function keep_signed_notes() returns trigger language plpgsql as $$
begin
  if old.status = 'signed' then raise exception 'Signed notes cannot be changed. Add an amendment.' using errcode = 'P0001'; end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger notes_signed before update or delete on notes for each row execute function keep_signed_notes();
create table icd_codes (code text primary key, name text not null, moh_row text);
create table diagnoses (
  id bigint generated always as identity primary key, visit_id bigint not null references visits, patient_id bigint not null references patients,
  icd_code text references icd_codes, name text not null, certainty text not null default 'provisional' check (certainty in ('provisional','confirmed')),
  is_primary boolean not null default false, recorded_by bigint references users, created_at timestamptz not null default now(),
  removed_at timestamptz, removed_by bigint references users
);
create index on diagnoses (visit_id);
create index on diagnoses (created_at);

-- Orders and results -------------------------------------------------------------
create table orders (
  id bigint generated always as identity primary key, order_no text not null unique,
  visit_id bigint not null references visits, patient_id bigint not null references patients, branch_id bigint not null references branches,
  service_id bigint not null references services, category text not null,
  priority text not null default 'routine' check (priority in ('routine','urgent','stat')),
  status text not null default 'requested' check (status in ('requested','collected','in_progress','resulted','verified','done','cancelled')),
  clinical_info text, ordered_by bigint references users, ordered_at timestamptz not null default now(), scheduled_at timestamptz,
  specimen_no text unique, specimen text, collected_by bigint references users, collected_at timestamptz, rejected_reason text,
  performed_by bigint references users, performed_at timestamptz, verified_by bigint references users, verified_at timestamptz,
  cancelled_reason text, outcome text
);
create index on orders (category, status);
create index on orders (visit_id);
create index on orders (patient_id, ordered_at desc);
create table lab_analytes (
  id bigint generated always as identity primary key, service_id bigint not null references services,
  name text not null, unit text, kind text not null default 'number' check (kind in ('number','choice','text')),
  choices text[], abnormal_choices text[], sort int not null default 0, active boolean not null default true
);
create index on lab_analytes (service_id);
create table lab_ranges (
  id bigint generated always as identity primary key, analyte_id bigint not null references lab_analytes on delete cascade,
  sex text check (sex in ('female','male')), min_age_days int not null default 0, max_age_days int not null default 55000,
  low numeric, high numeric, critical_low numeric, critical_high numeric
);
create index on lab_ranges (analyte_id);
create table lab_results (
  id bigint generated always as identity primary key, order_id bigint not null references orders, analyte_id bigint not null references lab_analytes,
  name text not null, value text not null, unit text, low numeric, high numeric,
  flag text check (flag in ('low','high','critical_low','critical_high','abnormal')),
  entered_by bigint references users, entered_at timestamptz not null default now(), unique (order_id, analyte_id)
);
create table imaging_reports (
  order_id bigint primary key references orders, technique text, findings text not null, impression text not null,
  reported_by bigint references users, reported_at timestamptz not null default now()
);

-- Medicines and stock -------------------------------------------------------------
create table stores (
  id bigint generated always as identity primary key, branch_id bigint not null references branches, name text not null,
  kind text not null default 'pharmacy' check (kind in ('main','pharmacy','ward')), active boolean not null default true,
  created_at timestamptz not null default now(), unique (branch_id, name)
);
create table items (
  id bigint generated always as identity primary key, code text not null unique, name text not null,
  generic_name text, drug_class text, form text, strength text, unit text not null default 'unit',
  kind text not null default 'medicine' check (kind in ('medicine','consumable','vaccine','optical','hearing','other')),
  price bigint not null default 0 check (price >= 0), reorder_level numeric not null default 0,
  controlled boolean not null default false, active boolean not null default true, created_at timestamptz not null default now()
);
create table batches (
  id bigint generated always as identity primary key, item_id bigint not null references items, store_id bigint not null references stores,
  batch_no text not null, expiry date, quantity numeric not null check (quantity >= 0), unit_cost bigint not null check (unit_cost >= 0),
  received_at timestamptz not null default now()
);
create index on batches (item_id, store_id) where quantity > 0;
create table stock_moves (
  id bigint generated always as identity primary key, at timestamptz not null default now(),
  item_id bigint not null references items, store_id bigint not null references stores, batch_id bigint not null references batches,
  quantity numeric not null, unit_cost bigint not null,
  kind text not null check (kind in ('receipt','dispense','return','transfer_in','transfer_out','adjustment','write_off','ward_use')),
  ref_type text, ref_id bigint, note text, user_id bigint references users
);
create index on stock_moves (item_id, at desc);
create index on stock_moves (batch_id);
create trigger moves_append_only before update or delete on stock_moves for each row execute function refuse_change();
create table drug_interactions (
  id bigint generated always as identity primary key, a text not null, b text not null,
  severity text not null default 'serious' check (severity in ('moderate','serious')), note text not null, unique (a, b)
);
create table prescriptions (
  id bigint generated always as identity primary key, rx_no text not null unique, visit_id bigint not null references visits,
  patient_id bigint not null references patients, branch_id bigint not null references branches, prescriber_id bigint references users,
  status text not null default 'active' check (status in ('active','dispensed','cancelled')), notes text,
  created_at timestamptz not null default now()
);
create index on prescriptions (branch_id, status);
create index on prescriptions (patient_id, created_at desc);
create table prescription_items (
  id bigint generated always as identity primary key, prescription_id bigint not null references prescriptions,
  -- item_id is empty for medicine the patient buys elsewhere
  item_id bigint references items, medicine text not null, dose text not null, route text not null, frequency text not null, days int,
  quantity numeric not null check (quantity > 0), dispensed numeric not null default 0 check (dispensed >= 0), instructions text,
  warnings jsonb not null default '[]', override_reason text,
  status text not null default 'active' check (status in ('active','stopped')), stopped_by bigint references users, stopped_at timestamptz, stop_reason text,
  check (dispensed <= quantity)
);
create index on prescription_items (prescription_id);
create table suppliers (
  id bigint generated always as identity primary key, name text not null unique, contact text, phone text, email text, address text,
  kra_pin text, terms_days int not null default 30, active boolean not null default true, created_at timestamptz not null default now()
);
create table purchase_orders (
  id bigint generated always as identity primary key, po_no text not null unique, supplier_id bigint not null references suppliers,
  branch_id bigint not null references branches, store_id bigint not null references stores,
  status text not null default 'draft' check (status in ('draft','approved','part_received','received','cancelled')),
  notes text, created_by bigint references users, created_at timestamptz not null default now(),
  approved_by bigint references users, approved_at timestamptz
);
create table purchase_order_lines (
  id bigint generated always as identity primary key, po_id bigint not null references purchase_orders on delete cascade,
  item_id bigint not null references items, quantity numeric not null check (quantity > 0),
  received numeric not null default 0 check (received <= quantity), unit_cost bigint not null check (unit_cost >= 0)
);
create table goods_receipts (
  id bigint generated always as identity primary key, grn_no text not null unique, po_id bigint references purchase_orders,
  supplier_id bigint not null references suppliers, store_id bigint not null references stores, supplier_invoice text,
  total bigint not null, received_by bigint references users, received_at timestamptz not null default now()
);
create table supplier_payments (
  id bigint generated always as identity primary key, voucher_no text not null unique, supplier_id bigint not null references suppliers,
  amount bigint not null check (amount > 0), method text not null, reference text, paid_by bigint references users,
  paid_at timestamptz not null default now()
);
create table store_requests (
  id bigint generated always as identity primary key, request_no text not null unique, branch_id bigint not null references branches,
  from_store_id bigint not null references stores, to_store_id bigint not null references stores,
  status text not null default 'requested' check (status in ('requested','issued','rejected')), notes text,
  requested_by bigint references users, requested_at timestamptz not null default now(), issued_by bigint references users, issued_at timestamptz,
  check (from_store_id <> to_store_id)
);
create table store_request_lines (
  id bigint generated always as identity primary key, request_id bigint not null references store_requests on delete cascade,
  item_id bigint not null references items, quantity numeric not null check (quantity > 0), issued numeric not null default 0
);

-- General ledger ---------------------------------------------------------------------
create table accounts (
  code text primary key, name text not null, kind text not null check (kind in ('asset','liability','equity','income','expense')),
  is_system boolean not null default false, active boolean not null default true
);
create table journals (
  id bigint generated always as identity primary key, entry_no text not null unique, date date not null default current_date,
  memo text not null, source_type text, source_id bigint, branch_id bigint references branches,
  created_by bigint references users, created_at timestamptz not null default now()
);
create index on journals (date);
create index on journals (source_type, source_id);
create table journal_lines (
  id bigint generated always as identity primary key, journal_id bigint not null references journals,
  account text not null references accounts, debit bigint not null default 0 check (debit >= 0), credit bigint not null default 0 check (credit >= 0),
  check ((debit = 0) <> (credit = 0))
);
create index on journal_lines (account);
create index on journal_lines (journal_id);
create function journal_balances() returns trigger language plpgsql as $$
declare d bigint;
begin
  select coalesce(sum(debit - credit), 0) into d from journal_lines where journal_id = new.journal_id;
  if d <> 0 then raise exception 'Journal entry does not balance (difference %)', d using errcode = 'P0001'; end if;
  return null;
end $$;
create constraint trigger journal_must_balance after insert on journal_lines
  deferrable initially deferred for each row execute function journal_balances();
create trigger journals_append_only before update or delete on journals for each row execute function refuse_change();
create trigger journal_lines_append_only before update or delete on journal_lines for each row execute function refuse_change();
create table expenses (
  id bigint generated always as identity primary key, voucher_no text not null unique, date date not null default current_date,
  account text not null references accounts, amount bigint not null check (amount > 0), method text not null, payee text not null,
  reference text, description text, branch_id bigint references branches, created_by bigint references users, created_at timestamptz not null default now()
);
create table budgets (
  account text not null references accounts, year int not null, amount bigint not null check (amount >= 0), primary key (account, year)
);

-- Billing --------------------------------------------------------------------------------
create table invoices (
  id bigint generated always as identity primary key, invoice_no text not null unique, visit_id bigint not null unique references visits,
  patient_id bigint not null references patients, branch_id bigint not null references branches, payer_id bigint references payers,
  status text not null default 'open' check (status in ('open','final')), created_at timestamptz not null default now(),
  finalised_at timestamptz, finalised_by bigint references users
);
create index on invoices (patient_id);
create index on invoices (created_at);
create table charges (
  id bigint generated always as identity primary key, invoice_id bigint not null references invoices,
  service_id bigint references services, item_id bigint references items, description text not null, category text not null,
  quantity numeric not null check (quantity > 0), unit_price bigint not null check (unit_price >= 0), discount bigint not null default 0 check (discount >= 0),
  amount bigint not null check (amount >= 0), payer_share bigint not null default 0,
  source_type text, source_id bigint, created_by bigint references users, created_at timestamptz not null default now(),
  voided_at timestamptz, voided_by bigint references users, void_reason text,
  check (payer_share between 0 and amount)
);
create index on charges (invoice_id);
create index on charges (created_at);
create unique index charges_once on charges (source_type, source_id) where voided_at is null and source_type is not null;
create table cashier_shifts (
  id bigint generated always as identity primary key, user_id bigint not null references users, branch_id bigint not null references branches,
  opened_at timestamptz not null default now(), opening_float bigint not null default 0, closed_at timestamptz,
  expected_cash bigint, counted_cash bigint, note text
);
create unique index one_open_shift on cashier_shifts (user_id) where closed_at is null;
create table payments (
  id bigint generated always as identity primary key, receipt_no text not null unique, invoice_id bigint not null references invoices,
  amount bigint not null check (amount <> 0), method text not null check (method in ('cash','mpesa','card','bank','cheque')), reference text,
  shift_id bigint references cashier_shifts, refund_of bigint references payments, reason text, request_id text unique,
  received_by bigint references users, at timestamptz not null default now()
);
create index on payments (invoice_id);
create index on payments (at);
create unique index mpesa_code_once on payments (upper(reference)) where method = 'mpesa' and amount > 0;
create table claims (
  id bigint generated always as identity primary key, claim_no text not null unique, invoice_id bigint not null unique references invoices,
  payer_id bigint not null references payers, amount bigint not null, preauth_no text,
  status text not null default 'draft' check (status in ('draft','submitted','approved','settled','rejected')),
  submitted_at timestamptz, paid bigint not null default 0, to_patient bigint not null default 0, written_off bigint not null default 0,
  reference text, notes text, created_by bigint references users, created_at timestamptz not null default now()
);

-- Wards ------------------------------------------------------------------------------------
create table wards (
  id bigint generated always as identity primary key, branch_id bigint not null references branches, name text not null,
  kind text not null default 'general' check (kind in ('general','maternity','paediatric','icu','hdu','isolation','newborn')),
  sex text not null default 'any' check (sex in ('any','female','male')), service_id bigint references services,
  active boolean not null default true, created_at timestamptz not null default now(), unique (branch_id, name)
);
create table beds (
  id bigint generated always as identity primary key, ward_id bigint not null references wards, label text not null,
  status text not null default 'free' check (status in ('free','occupied','cleaning','out_of_use')), created_at timestamptz not null default now(),
  unique (ward_id, label)
);
create table admissions (
  id bigint generated always as identity primary key, admission_no text not null unique, visit_id bigint not null unique references visits,
  patient_id bigint not null references patients, branch_id bigint not null references branches, bed_id bigint not null references beds,
  attending_id bigint references users, reason text not null, diet text,
  status text not null default 'admitted' check (status in ('admitted','discharged')),
  admitted_at timestamptz not null default now(), admitted_by bigint references users,
  discharged_at timestamptz, discharged_by bigint references users,
  discharge_type text check (discharge_type in ('home','referred','against_advice','absconded','died'))
);
create unique index one_patient_per_bed on admissions (bed_id) where status = 'admitted';
create table bed_moves (
  id bigint generated always as identity primary key, admission_id bigint not null references admissions, from_bed bigint references beds,
  to_bed bigint not null references beds, reason text, moved_by bigint references users, moved_at timestamptz not null default now()
);
create table bed_days (admission_id bigint not null references admissions, day date not null, charge_id bigint references charges, primary key (admission_id, day));
create table medication_rounds (
  id bigint generated always as identity primary key, prescription_item_id bigint not null references prescription_items,
  admission_id bigint not null references admissions, status text not null check (status in ('given','refused','held')),
  note text, given_by bigint references users, given_at timestamptz not null default now()
);
create index on medication_rounds (admission_id, given_at desc);

-- Blood bank ----------------------------------------------------------------------------------
create table blood_units (
  id bigint generated always as identity primary key, unit_no text not null unique, branch_id bigint not null references branches,
  blood_group text not null check (blood_group in ('O-','O+','A-','A+','B-','B+','AB-','AB+')),
  component text not null check (component in ('whole_blood','red_cells','plasma','platelets')),
  volume_ml int, donor_id bigint, source text, collected_on date not null, expires_on date not null,
  status text not null default 'untested' check (status in ('untested','available','issued','discarded')),
  screened_by bigint references users, screened_at timestamptz, screening jsonb, discard_reason text, created_at timestamptz not null default now()
);
create table blood_requests (
  id bigint generated always as identity primary key, request_no text not null unique, visit_id bigint not null references visits,
  patient_id bigint not null references patients, branch_id bigint not null references branches,
  component text not null check (component in ('whole_blood','red_cells','plasma','platelets')), units int not null check (units between 1 and 20),
  indication text not null, priority text not null default 'routine', status text not null default 'requested' check (status in ('requested','issued','cancelled')),
  requested_by bigint references users, requested_at timestamptz not null default now()
);
create table blood_issues (
  id bigint generated always as identity primary key, request_id bigint not null references blood_requests, unit_id bigint not null unique references blood_units,
  recipient_group text not null, issued_by bigint references users, issued_at timestamptz not null default now(), reaction text
);

-- People ------------------------------------------------------------------------------------------
create table employees (
  id bigint generated always as identity primary key, staff_no text not null unique, full_name text not null, user_id bigint references users,
  branch_id bigint not null references branches, department_id bigint references departments, job_title text not null, contract text not null default 'permanent',
  phone text, email text, national_id text, kra_pin text, nssf_no text, sha_no text, licence_body text, licence_no text, licence_expiry date,
  hired_on date not null, left_on date, basic_pay bigint not null default 0 check (basic_pay >= 0), house_allowance bigint not null default 0 check (house_allowance >= 0),
  other_allowance bigint not null default 0 check (other_allowance >= 0), bank_name text, bank_account text,
  active boolean not null default true, created_at timestamptz not null default now()
);
create table staff_deductions (
  id bigint generated always as identity primary key, employee_id bigint not null references employees, label text not null,
  amount bigint not null check (amount > 0), first_month date not null, last_month date, created_at timestamptz not null default now()
);
create table payroll_runs (
  id bigint generated always as identity primary key, month date not null unique, status text not null default 'draft' check (status in ('draft','approved','paid')),
  rates jsonb not null, created_by bigint references users, created_at timestamptz not null default now(),
  approved_by bigint references users, approved_at timestamptz, paid_at timestamptz
);
create table payslips (
  id bigint generated always as identity primary key, run_id bigint not null references payroll_runs on delete cascade, employee_id bigint not null references employees,
  gross bigint not null, nssf bigint not null, shif bigint not null, housing_levy bigint not null, taxable bigint not null, paye bigint not null,
  other_deductions bigint not null, net bigint not null, employer_nssf bigint not null, employer_housing_levy bigint not null, lines jsonb not null,
  unique (run_id, employee_id)
);
