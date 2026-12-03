// Local SQL test harness for S3/S4/S5 migrations (PGlite, Supabase-like roles).
// Usage: node run.mjs <path-to-supabase/migrations>
import { PGlite } from "@electric-sql/pglite";

import fs from "node:fs";
import path from "node:path";

const dir = process.argv[2];
const all = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
// Every migration of this security batch (S2-S5, review proposals, round 2)
const NEW = all.filter((f) => f >= "20261203100000");
const before = all.filter((f) => f < "20261203100000");

let db = new PGlite();
async function recycle() { const blob = await db.dumpDataDir("none"); await db.close(); db = new PGlite({ loadDataDir: blob }); await db.waitReady; }
let pass = 0, fail = 0;
const out = (ok, name, info = "") => {
  ok ? pass++ : fail++;
  console.log(`${ok ? "PASS" : "FAIL"} | ${name}${info ? " | " + info : ""}`);
};

await db.exec(`
  create role anon nologin; create role authenticated nologin;
  create role service_role nologin bypassrls; create role authenticator nologin;
  grant anon, authenticated, service_role to authenticator;
  create schema auth; create schema storage; create schema extensions;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb default '{}', created_at timestamptz default now());
  create or replace function auth.uid() returns uuid language sql stable as $$
    select nullif(coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb->>'sub','')::uuid $$;
  create or replace function auth.role() returns text language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb->>'role' $$;
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
  alter table storage.objects enable row level security;
  grant all on storage.objects, storage.buckets to anon, authenticated, service_role;
  grant usage on schema public, auth, storage to anon, authenticated, service_role;
  grant execute on all functions in schema auth to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
`);

async function applyFile(f) {
  const sql = fs.readFileSync(path.join(dir, f), "utf8").replace(/create extension if not exists pgcrypto;/gi, "-- (pgcrypto absent de PGlite; gen_random_uuid est natif)");
  await db.exec("begin;\n" + sql + "\ncommit;");
}

for (const f of before) {
  try { await applyFile(f); } catch (e) { await db.exec("rollback").catch(() => {}); out(false, `apply ${f}`, e.message); process.exit(1); }
}
out(true, `A0 chaîne antérieure rejouée (${before.length} migrations)`);

// --- Fixtures -------------------------------------------------------------
const U1 = "11111111-1111-1111-1111-111111111111"; // attacker client
const U2 = "22222222-2222-2222-2222-222222222222"; // victim client
const ADM = "33333333-3333-3333-3333-333333333333"; // admin
await db.exec(`
  insert into auth.users(id,email) values ('${U1}','a@x.test'),('${U2}','b@x.test'),('${ADM}','adm@x.test');
  update public.users set role='admin' where id='${ADM}';
  insert into public.categories(id,name,slug) values ('aaaaaaaa-0000-0000-0000-000000000001','Cat','cat');
  insert into public.products(id,category_id,amount,sell_price,buy_price) values
   ('bbbbbbbb-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001',1000,1000,800);
  insert into public.gift_codes(product_id,code,buy_price)
   select 'bbbbbbbb-0000-0000-0000-000000000001','CODE-'||g,800 from generate_series(1,40) g;
`);
const P = "bbbbbbbb-0000-0000-0000-000000000001";
const C = "aaaaaaaa-0000-0000-0000-000000000001";

// Run SQL as a PostgREST-like caller, in its own transaction (rolled back on error).
const lit = (v) => v === null || v === undefined ? "NULL"
  : Array.isArray(v) ? "'{" + v.map((x) => String(x).replace(/[^0-9a-f-]/gi, "")).join(",") + "}'"
  : "'" + String(v).replace(/'/g, "''") + "'";
const inline = (sql, params) => sql.replace(/\$(\d+)/g, (_, n) => lit(params[Number(n) - 1]));
// PostgREST-like call, simple protocol only (PGlite 0.3.14 crashes on error
// recovery in the extended protocol after a few failed statements).
async function as(role, sub, sql, params = []) {
  const claims = JSON.stringify(sub ? { sub, role } : { role });
  try {
    const res = await db.exec("begin; select set_config('request.jwt.claims', " + lit(claims) + ", true); set local role " + role + "; " + inline(sql, params) + "; commit;");
    return { ok: true, rows: res[res.length - 2].rows };
  } catch (e) {
    try { await db.exec("rollback"); } catch {}
    await recycle(); // PGlite 0.3.14: wasm crash after repeated errors
    return { ok: false, err: e.message };
  }
}
const q = async (sql, p = []) => { const r = await db.exec(inline(sql, p)); return r[r.length - 1].rows; };

let rows0;
// --- AVANT : reproduction S4 / S5 -------------------------------------------
let r = await as("authenticated", U1,
  `insert into public.purchases(user_id,total_amount,status,customer_email) values ($1,999999,'paid','victim@ext.test') returning id`, [U1]);
out(r.ok, "A1 (avant) authenticated insère une commande 'paid' (S4 reproduit)", r.ok ? "inséré" : r.err);
r = await as("authenticated", U1,
  `insert into public.purchases(user_id,total_amount,status) values ($1,1,'pending') returning id`, [U1]);
const fakePending = r.rows?.[0]?.id;
const freeCode = (await q(`select id from public.gift_codes where status='available' order by code limit 1`))[0].id;
r = await as("authenticated", U1,
  `insert into public.cart_reservations(user_id,gift_code_id,purchase_id,expires_at) values ($1,$2,$3,'infinity')`, [U1, freeCode, fakePending]);
out(r.ok, "A2 (avant) authenticated réserve un code à durée infinie (S5 reproduit)", r.ok ? "réservé" : r.err);

// Trace for L3-02: refunded purchase never delivered, still linked to a reserved code
const repairPurchase = (await q(`insert into public.purchases(user_id,total_amount,status) values ($1,1000,'refunded') returning id`, [U1]))[0].id;
const repairCode = (await q(`insert into public.gift_codes(product_id,code,buy_price,status,sold_to_user_id) values ($1,'REPAIR-1',800,'reserved',$2) returning id`, [P, U1]))[0].id;
await q(`insert into public.purchase_items(purchase_id,product_id,category_id,gift_code_id,quantity,unit_price,unit_cost,total_price) values ($1,$2,$3,$4,1,1000,800,1000)`, [repairPurchase, P, C, repairCode]);

// Trace (review lot 4): order manually set 'paid' (codes left 'reserved',
// readable by the customer), then refunded. Its code must NOT go back on sale.
const everPaid = (await q(`insert into public.purchases(user_id,total_amount,status) values ($1,1000,'pending') returning id`, [U1]))[0].id;
const everPaidCode = (await q(`insert into public.gift_codes(product_id,code,buy_price,status,sold_to_user_id) values ($1,'EVERPAID-1',800,'reserved',$2) returning id`, [P, U1]))[0].id;
await q(`insert into public.purchase_items(purchase_id,product_id,category_id,gift_code_id,quantity,unit_price,unit_cost,total_price) values ($1,$2,$3,$4,1,1000,800,1000)`, [everPaid, P, C, everPaidCode]);
await q(`update public.purchases set status='paid' where id=$1`, [everPaid]);
await q(`update public.purchases set status='refunded' where id=$1`, [everPaid]);

// Trace for S4-02: purchase carrying an activation link, audited by the old fn_audit_log
await q(`insert into public.purchases(user_id,total_amount,status,activation_link) values ($1,10,'failed','https://x.test/recovery?token=SECRET')`, [U2]);
rows0 = await q(`select count(*)::int n from public.audit_logs where new_data->>'activation_link' like '%SECRET%'`);
out(rows0[0].n === 1, "A3 (avant) lien d'activation en clair dans audit_logs (S4-02 reproduit)", `n=${rows0[0].n}`);
r = await as("anon", null, `insert into storage.objects(bucket_id,name) values ('images','evil/x.png') returning id`);
out(r.ok, "A4 (avant) anon peut déposer un fichier dans le bucket images (R-02 reproduit)", r.ok ? "inséré" : r.err);

// --- Application des nouvelles migrations -----------------------------------
for (const f of NEW) {
  try { await applyFile(f); out(true, `B0 ${f} appliquée (auto-contrôle inclus)`); }
  catch (e) { await db.exec("rollback").catch(() => {}); out(false, `B0 ${f}`, e.message); process.exit(1); }
}

// Quarantine
let rows = await q(`select * from public.security_quarantine_cart_reservations`);
out(rows.length === 1 && rows[0].gift_code_id === freeCode, "Q1 réservation infinie copiée en quarantaine", `lignes=${rows.length}`);
rows = await q(`select status from public.gift_codes where id=$1`, [freeCode]);
out(rows[0].status === "available", "Q2 code libéré (available)", rows[0].status);
rows = await q(`select status from public.purchases where id=$1`, [fakePending]);
out(rows[0].status === "failed", "Q3 commande pending associée passée en failed", rows[0].status);

// --- S4 ---------------------------------------------------------------------
r = await as("authenticated", U1, `insert into public.purchases(user_id,total_amount,status) values ($1,1,'paid')`, [U1]);
out(!r.ok, "S4-1 authenticated ne peut plus insérer de commande", r.err ?? "INSÉRÉ");
r = await as("anon", null, `insert into public.purchases(total_amount,status) values (1,'paid')`);
out(!r.ok, "S4-2 anon ne peut pas insérer de commande", r.err ?? "INSÉRÉ");
r = await as("authenticated", U1, `delete from public.purchases where user_id=$1 returning id`, [U1]);
out(!r.ok, "S4-3 authenticated ne peut pas supprimer", r.err ?? `supprimé ${r.rows.length}`);

const pend = (await q(`insert into public.purchases(user_id,total_amount,status) values ($1,500,'pending') returning id`, [U2]))[0].id;
const paid = (await q(`insert into public.purchases(user_id,total_amount,status,geniuspay_reference) values ($1,500,'paid','REF-PAID') returning id`, [U2]))[0].id;
// S4-4..S4-10 (admin connecté) : voir s4admin.mjs (instance PGlite neuve par cas)
r = await as("service_role", null, `insert into public.purchases(user_id,total_amount,status) values ($1,1,'pending') returning id`, [U2]);
out(r.ok, "S4-11 service_role peut toujours créer une commande", r.err ?? "ok");
const svcPurchase = r.rows?.[0]?.id;
r = await as("service_role", null, `update public.purchases set access_token_hash=$2 where id=$1 returning id`, [svcPurchase, "a".repeat(64)]);
out(r.ok, "S4-12 service_role peut écrire access_token_hash", r.err ?? "ok");
r = await as("service_role", null, `update public.purchases set access_token_hash='zz' where id=$1`, [svcPurchase]);
out(!r.ok, "S3-1 contrainte de format sur access_token_hash", r.err ?? "ACCEPTÉ");

// cart_reservations
const anyCode = (await q(`select id from public.gift_codes where status='available' limit 1`))[0].id;
r = await as("authenticated", U1, `insert into public.cart_reservations(user_id,gift_code_id,purchase_id,expires_at) values ($1,$2,$3,'infinity')`, [U1, anyCode, fakePending]);
out(!r.ok, "S5-RLS-1 authenticated ne peut plus insérer de réservation", r.err ?? "INSÉRÉ");
r = await as("authenticated", U1, `select count(*)::int n from public.cart_reservations`);
out(r.ok, "S5-RLS-2 authenticated peut lire ses réservations", r.err ?? `n=${r.rows[0].n}`);

// refund_requests
const paid2 = (await q(`insert into public.purchases(user_id,total_amount,status) values ($1,500,'paid') returning id`, [U2]))[0].id;
r = await as("authenticated", U1, `insert into public.refund_requests(purchase_id,user_id,reason) values ($1,$2,'x')`, [paid2, U1]);
out(!r.ok, "S4-13 remboursement sur la commande d'un autre : refusé", r.err ?? "INSÉRÉ");
r = await as("authenticated", U2, `insert into public.refund_requests(purchase_id,user_id,reason,status) values ($1,$2,'x','approved')`, [paid2, U2]);
out(!r.ok, "S4-14 remboursement pré-approuvé par le client : refusé", r.err ?? "INSÉRÉ");
r = await as("authenticated", U2, `insert into public.refund_requests(purchase_id,user_id,reason) values ($1,$2,'x')`, [paid2, U2]);
out(r.ok, "S4-15 remboursement légitime (commande payée du client) : accepté", r.err ?? "ok");

// --- S5 ---------------------------------------------------------------------
const items = (qty) => JSON.stringify([{ product_id: P, name: "Cat 1000", quantity: qty, unit_price: 1000, unit_cost: 800, category_id: C }]);
const reserve = (user, its) => as("service_role", null,
  `select public.checkout_reserve_codes($1::jsonb, '{"full_name":"N","phone":"1","email":"n@x.test"}'::jsonb, 'geniuspay', 1000, 800, 200, $2::uuid) r`, [its, user]);

r = await reserve(U2, items(11));
out(!r.ok && /quantity_limit_exceeded/.test(r.err), "S5-1 quantité 11 > 10 par produit refusée", r.err ?? "ACCEPTÉ");
r = await reserve(U2, JSON.stringify(Array.from({ length: 11 }, () => JSON.parse(items(1))[0])));
out(!r.ok && /invalid_items|quantity_limit/.test(r.err), "S5-2 11 lignes > 10 codes par commande refusées", r.err ?? "ACCEPTÉ");
for (const bad of ["0", "-1", "abc", "1.5"]) {
  r = await reserve(U2, JSON.stringify([{ product_id: P, name: "x", quantity: bad, unit_price: 1000, unit_cost: 800, category_id: C }]));
  out(!r.ok && /invalid_items|quantity_limit/.test(r.err), `S5-3 quantité invalide "${bad}" refusée`, r.err ?? "ACCEPTÉ");
}
const avail0 = (await q(`select count(*)::int n from public.gift_codes where status='available'`))[0].n;
r = await reserve(U2, items(6));
out(r.ok, "S5-4 réservation de 6 codes OK", r.err ?? "");
const res1 = r.rows?.[0]?.r;
out(res1 && res1.reserved_codes.every((c) => !("code" in c)), "S5-5 aucun code en clair dans le retour", JSON.stringify(res1?.reserved_codes?.[0]));
const mins = res1 ? (new Date(res1.expires_at) - Date.now()) / 60000 : -1;
out(res1?.reservation_duration_min === 30 && mins > 29 && mins <= 30.1, "S5-6 durée de réservation 30 min (32 ramené à 30)", `min=${res1?.reservation_duration_min} reste=${mins.toFixed(2)}`);
r = await reserve(U2, items(5));
out(!r.ok && /reservation_quota_exceeded/.test(r.err), "S5-7 6+5 > 10 codes réservés par compte : refusé", r.err ?? "ACCEPTÉ");
const avail1 = (await q(`select count(*)::int n from public.gift_codes where status='available'`))[0].n;
out(avail1 === avail0 - 6, "S5-8 refus sans effet de bord (rollback complet)", `avant=${avail0} après=${avail1}`);
r = await reserve(U2, items(2)); out(r.ok, "S5-9 2e commande (8 codes) OK", r.err ?? "");
r = await reserve(U2, items(1)); out(r.ok, "S5-10 3e commande (9 codes) OK", r.err ?? "");
r = await reserve(U2, items(1));
out(!r.ok && /too_many_reservations/.test(r.err), "S5-11 4e commande en attente : refusée", r.err ?? "ACCEPTÉ");

// Expiration + purge
const pids = (await q(`select distinct purchase_id from public.cart_reservations where user_id=$1`, [U2])).map((x) => x.purchase_id);
await q(`update public.cart_reservations set expires_at = now() - interval '1 minute' where user_id=$1`, [U2]);
r = await as("anon", null, `select public.purge_expired_reservations()`);
out(!r.ok, "S5-12 anon ne peut pas exécuter la purge", r.err ?? "EXÉCUTÉ");
r = await as("authenticated", U1, `select public.app_setting_int('x',1,1,1)`);
out(!r.ok, "S5-13 authenticated ne peut pas exécuter app_setting_int", r.err ?? "EXÉCUTÉ");
r = await as("service_role", null, `select public.purge_expired_reservations() n`);
out(r.ok && r.rows[0].n === 9, "S5-14 purge service_role : 9 réservations expirées supprimées", r.err ?? `n=${r.rows?.[0]?.n}`);
rows = await q(`select status, count(*)::int n from public.purchases where id = any($1) group by status`, [pids]);
out(rows.length === 1 && rows[0].status === "failed" && rows[0].n === 3, "S5-15 les 3 commandes expirées passent en failed", JSON.stringify(rows));
const avail2 = (await q(`select count(*)::int n from public.gift_codes where status='available'`))[0].n;
out(avail2 === avail0, "S5-16 codes libérés (stock revenu)", `avant=${avail0} après=${avail2}`);

// Settings hot change
await q(`update public.app_settings set value='2' where key='max_quantity_per_item'`);
r = await reserve(U2, items(3));
out(!r.ok && /quantity_limit_exceeded/.test(r.err), "S5-17 réglage à chaud max_quantity_per_item=2", r.err ?? "ACCEPTÉ");
await q(`update public.app_settings set value='abc' where key='max_quantity_per_item'`);
r = await reserve(U2, items(3));
out(r.ok, "S5-18 valeur non numérique -> défaut 10", r.err ?? "");
await q(`update public.app_settings set value='9999' where key='reservation_duration_minutes'`);
r = await reserve(U1, items(1));
out(r.ok && r.rows[0].r.reservation_duration_min === 30, "S5-19 durée bornée à 30 même si le réglage vaut 9999", r.err ?? `min=${r.rows?.[0]?.r?.reservation_duration_min}`);
await q(`update public.app_settings set value='10' where key='max_quantity_per_item'`);

// Full legit flow: reserve -> finalize (service_role) still works with the purchases trigger
r = await reserve(U1, items(2));
const pid = r.rows?.[0]?.r?.purchase_id;
await q(`update public.purchases set geniuspay_reference='GP-OK' where id=$1`, [pid]);
r = await as("service_role", null, `select public.finalize_purchase($1::uuid, null, 'GP-OK') r`, [pid]);
out(r.ok && r.rows[0].r.codes.length === 2, "S5-20 finalize_purchase (service_role) fonctionne avec le trigger de garde", r.err ?? "");
rows = await q(`select p.status, count(*) filter (where gc.status='sold')::int sold from public.purchases p join public.purchase_items pi on pi.purchase_id=p.id join public.gift_codes gc on gc.id=pi.gift_code_id where p.id=$1 group by p.status`, [pid]);
out(rows[0]?.status === "paid" && rows[0]?.sold === 2, "S5-21 commande paid, 2 codes sold", JSON.stringify(rows));
// cancel_purchase still fine
r = await reserve(U1, items(1));
const pid2 = r.rows?.[0]?.r?.purchase_id;
r = await as("service_role", null, `select public.cancel_purchase($1::uuid) r`, [pid2]);
out(r.ok && r.rows[0].r === true, "S5-22 cancel_purchase (service_role) fonctionne", r.err ?? "");
// Paid purchases are not touched by purge
await q(`update public.cart_reservations set expires_at = now() - interval '1 minute'`);
r = await as("service_role", null, `select public.purge_expired_reservations() n`);
rows = await q(`select status from public.purchases where id=$1`, [pid]);
out(rows[0].status === "paid", "S5-23 la purge ne touche pas une commande paid", rows[0].status);

// Concurrency-ish: advisory lock exists in function body
rows = await q(`select prosrc ~ 'pg_advisory_xact_lock' ok from pg_proc where proname='checkout_reserve_codes'`);
out(rows[0].ok, "S5-24 verrou par utilisateur présent");

// Privileges summary
rows = await q(`select p.oid::regprocedure::text sig, has_function_privilege('anon',p.oid,'EXECUTE') anon, has_function_privilege('authenticated',p.oid,'EXECUTE') auth from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('checkout_reserve_codes','finalize_purchase','cancel_purchase','process_refund','purge_expired_reservations','app_setting_int','fn_guard_purchases_client_writes') order by 1`);
out(rows.every((x) => !x.anon && !x.auth), "P1 aucune RPC sensible exécutable par anon/authenticated", JSON.stringify(rows.map((x) => `${x.sig}:${x.anon}/${x.auth}`)));
rows = await q(`select has_table_privilege('authenticated','public.security_quarantine_cart_reservations','SELECT') a, has_table_privilege('anon','public.security_quarantine_cart_reservations','SELECT') b`);
out(!rows[0].a && !rows[0].b, "P2 table de quarantaine fermée aux rôles clients");

// ===================== ROUND 2 (R-02, S5-01, S5-02, S4-02, S5-03, R-01, O-1) =====================
await q(`update public.app_settings set value='30' where key='reservation_duration_minutes'`);
// --- O-1: real is_admin() from 20261203100300 (no harness override any more)
r = await as("authenticated", ADM, `select public.is_admin() a, (select count(*)::int from public.users) n`);
out(r.ok && r.rows[0].a === true && r.rows[0].n >= 3, "O1 admin : is_admin() vrai, lit tous les profils sans récursion", r.err ?? JSON.stringify(r.rows[0]));
r = await as("authenticated", U1, `select public.is_admin() a, (select count(*)::int from public.users) n`);
out(r.ok && r.rows[0].a === false && r.rows[0].n === 1, "O2 client : is_admin() faux, ne lit que son profil", r.err ?? JSON.stringify(r.rows[0]));

// --- R-01
r = await as("authenticated", U1, `update public.users set email='victim@ext.test' where id=$1`, [U1]);
out(!r.ok && /users_protected_columns/.test(r.err), "R01 client ne peut pas changer l'email de son profil", r.err ?? "MODIFIÉ");

// --- R-02 storage
r = await as("anon", null, `insert into storage.objects(bucket_id,name) values ('images','evil/y.png')`);
out(!r.ok, "R02-1 anon ne peut plus déposer dans images", r.err ?? "INSÉRÉ");
r = await as("authenticated", U1, `insert into storage.objects(bucket_id,name) values ('images','evil/z.png')`);
out(!r.ok, "R02-2 client ne peut pas déposer dans images", r.err ?? "INSÉRÉ");
r = await as("anon", null, `delete from storage.objects where bucket_id='images'`);
let left = (await q(`select count(*)::int n from storage.objects where bucket_id='images'`))[0].n;
out(r.ok && left >= 1, "R02-3 anon ne supprime rien (RLS)", `restant=${left}`);
r = await as("authenticated", ADM, `insert into storage.objects(bucket_id,name) values ('images','products/ok.png')`);
out(r.ok, "R02-4 admin actif peut déposer", r.err ?? "ok");
r = await as("anon", null, `select count(*)::int n from storage.objects where bucket_id='images'`);
out(r.ok && r.rows[0].n >= 2, "R02-5 lecture publique conservée", r.err ?? `n=${r.rows[0].n}`);
r = await as("authenticated", ADM, `delete from storage.objects where name='evil/x.png'`);
left = (await q(`select count(*)::int n from storage.objects where name='evil/x.png'`))[0].n;
out(r.ok && left === 0, "R02-6 admin actif peut supprimer", r.err ?? `restant=${left}`);
await q(`update public.users set is_blocked=true where id=$1`, [ADM]);
r = await as("authenticated", ADM, `insert into storage.objects(bucket_id,name) values ('images','products/blocked.png')`);
out(!r.ok, "R02-7 admin bloqué ne peut plus déposer", r.err ?? "INSÉRÉ");
await q(`update public.users set is_blocked=false where id=$1`, [ADM]);

// --- S4-02 audit
rows = await q(`select count(*)::int n from public.audit_logs where coalesce(new_data->>'activation_link','')||coalesce(old_data->>'activation_link','') like '%SECRET%'`);
out(rows[0].n === 0, "S402-1 historique d'audit expurgé (plus de lien en clair)", `n=${rows[0].n}`);
const pAct = (await q(`insert into public.purchases(user_id,total_amount,status,activation_link,access_token_hash) values ($1,10,'pending','https://x.test/r?token=SECRET2',repeat('b',64)) returning id`, [U2]))[0].id;
rows = await q(`select new_data from public.audit_logs where record_id=$1 and action='insert'`, [pAct]);
const nd = rows[0]?.new_data ?? {};
out(!("activation_link" in nd) && !("access_token_hash" in nd) && nd.activation_link_present === true && nd.total_amount !== undefined,
  "S402-2 nouvel audit sans lien d'activation ni hash de jeton", JSON.stringify(Object.keys(nd)).slice(0, 160));

// --- S5-03
r = await reserve(U1, items(1));
const p53 = r.rows?.[0]?.r?.purchase_id;
const c53 = (await q(`select gift_code_id from public.purchase_items where purchase_id=$1`, [p53]))[0].gift_code_id;
await q(`update public.cart_reservations set expires_at = now() - interval '1 minute' where purchase_id=$1`, [p53]);
await as("service_role", null, `select public.purge_expired_reservations()`);
rows = await q(`select status, sold_to_user_id from public.gift_codes where id=$1`, [c53]);
out(rows[0].status === "available" && rows[0].sold_to_user_id === null, "S503 code libéré sans acheteur pressenti", JSON.stringify(rows[0]));

// --- S5-01 late payment
const fin = (pid, ref) => as("service_role", null, `select public.finalize_purchase($1::uuid, null, $2) r`, [pid, ref]);
// a) same codes still free
await q(`update public.purchases set geniuspay_reference='GP-53' where id=$1`, [p53]);
r = await fin(p53, "GP-53");
out(r.ok && r.rows[0].r.status === "paid" && r.rows[0].r.late_payment === true && r.rows[0].r.replaced_codes === 0 && r.rows[0].r.codes.length === 1,
  "S501-1 paiement tardif (commande failed) : mêmes codes repris, commande paid", r.err ?? JSON.stringify({ ...r.rows[0].r, codes: r.rows[0].r.codes.length }));
rows = await q(`select kind, status from public.payment_incidents where purchase_id=$1`, [p53]);
out(rows.length === 1 && rows[0].kind === "late_payment_same_codes" && rows[0].status === "resolved", "S501-2 incident tracé et résolu", JSON.stringify(rows));

// b) original code taken by someone else -> replacement
const P2 = "bbbbbbbb-0000-0000-0000-000000000002";
await q(`insert into public.products(id,category_id,amount,sell_price,buy_price) values ($1,$2,2000,2000,1500)`, [P2, C]);
await q(`insert into public.gift_codes(product_id,code,buy_price) values ($1,'P2-A',1500),($1,'P2-B',1500)`, [P2]);
const items2 = JSON.stringify([{ product_id: P2, name: "Cat 2000", quantity: 1, unit_price: 2000, unit_cost: 1500, category_id: C }]);
r = await reserve(U1, items2); const pLate = r.rows[0].r.purchase_id;
const cLate = (await q(`select gift_code_id from public.purchase_items where purchase_id=$1`, [pLate]))[0].gift_code_id;
await q(`update public.cart_reservations set expires_at = now() - interval '1 minute' where purchase_id=$1`, [pLate]);
r = await reserve(U2, items2); const pOther = r.rows[0].r.purchase_id;   // purge runs, U2 may take cLate
const cOther = (await q(`select gift_code_id from public.purchase_items where purchase_id=$1`, [pOther]))[0].gift_code_id;
await q(`update public.purchases set geniuspay_reference='GP-OTHER' where id=$1`, [pOther]);
r = await fin(pOther, "GP-OTHER");
out(r.ok && r.rows[0].r.status === "paid", "S501-3 l'autre client paie à temps", r.err ?? "");
await q(`update public.purchases set geniuspay_reference='GP-LATE' where id=$1`, [pLate]);
r = await fin(pLate, "GP-LATE");
const cNew = (await q(`select gift_code_id from public.purchase_items where purchase_id=$1`, [pLate]))[0].gift_code_id;
out(r.ok && r.rows[0].r.status === "paid" && (cOther === cLate ? r.rows[0].r.replaced_codes === 1 && cNew !== cLate : true) && cNew !== cOther,
  "S501-4 paiement tardif concurrent : jamais le code vendu à l'autre client", r.err ?? `initial=${cLate === cOther ? "repris par l'autre" : "libre"} replaced=${r.rows[0].r.replaced_codes}`);
rows = await q(`select gc.status, count(*)::int n from public.gift_codes gc where product_id=$1 group by 1`, [P2]);
out(rows.length === 1 && rows[0].status === "sold" && rows[0].n === 2, "S501-5 les 2 codes du produit vendus, un par client", JSON.stringify(rows));

// b2) deterministic replacement: single-code product, code resold, restock, late finalize
const P3 = "bbbbbbbb-0000-0000-0000-000000000003";
await q(`insert into public.products(id,category_id,amount,sell_price,buy_price) values ($1,$2,3000,3000,2500)`, [P3, C]);
const x1 = (await q(`insert into public.gift_codes(product_id,code,buy_price) values ($1,'P3-X1',2500) returning id`, [P3]))[0].id;
const items3 = JSON.stringify([{ product_id: P3, name: "Cat 3000", quantity: 1, unit_price: 3000, unit_cost: 2500, category_id: C }]);
r = await reserve(U1, items3); const pL3 = r.rows[0].r.purchase_id;
await q(`update public.cart_reservations set expires_at = now() - interval '1 minute' where purchase_id=$1`, [pL3]);
r = await reserve(U2, items3); const pO3 = r.rows[0].r.purchase_id;
const cO3 = (await q(`select gift_code_id from public.purchase_items where purchase_id=$1`, [pO3]))[0].gift_code_id;
await q(`update public.purchases set geniuspay_reference='GP-O3' where id=$1`, [pO3]);
await fin(pO3, "GP-O3");
const x2 = (await q(`insert into public.gift_codes(product_id,code,buy_price) values ($1,'P3-X2',2500) returning id`, [P3]))[0].id;
await q(`update public.purchases set geniuspay_reference='GP-L3' where id=$1`, [pL3]);
r = await fin(pL3, "GP-L3");
const cL3 = (await q(`select gift_code_id from public.purchase_items where purchase_id=$1`, [pL3]))[0].gift_code_id;
rows = await q(`select kind from public.payment_incidents where purchase_id=$1`, [pL3]);
out(cO3 === x1 && r.ok && r.rows[0].r.status === "paid" && r.rows[0].r.replaced_codes === 1 && cL3 === x2 && rows[0]?.kind === "late_payment_reallocated",
  "S501-4b code initial revendu à un autre : code de remplacement livré et ligne mise à jour", r.err ?? `autre=${cO3===x1?"X1":"?"} livré=${cL3===x2?"X2":cL3} incident=${rows[0]?.kind}`);
rows = await q(`select code, status, sold_to_user_id from public.gift_codes where product_id=$1 order by code`, [P3]);
out(rows[0].status === "sold" && rows[0].sold_to_user_id === U2 && rows[1].status === "sold" && rows[1].sold_to_user_id === U1,
  "S501-4c X1 au client à l'heure, X2 au client en retard : aucune double vente", JSON.stringify(rows));

// c) no stock -> manual review
r = await reserve(U1, items2);
out(!r.ok && /gift_code_not_available/.test(r.err), "S501-6 (préalable) stock P2 épuisé", r.err ?? "");
await q(`insert into public.gift_codes(product_id,code,buy_price) values ($1,'P2-C',1500)`, [P2]);
r = await reserve(U1, items2); const pRev = r.rows[0].r.purchase_id;
await q(`update public.cart_reservations set expires_at = now() - interval '1 minute' where purchase_id=$1`, [pRev]);
r = await reserve(U2, items2); const pTaker = r.rows[0].r.purchase_id;
await q(`update public.purchases set geniuspay_reference='GP-TAKER' where id=$1`, [pTaker]);
await fin(pTaker, "GP-TAKER");
await q(`update public.purchases set geniuspay_reference='GP-REV' where id=$1`, [pRev]);
r = await fin(pRev, "GP-REV");
out(r.ok && r.rows[0].r.status === "pending_manual_review" && r.rows[0].r.codes.length === 0 && r.rows[0].r.missing_codes === 1,
  "S501-7 paiement tardif sans stock : pending_manual_review, aucun code, sans exception", r.err ?? JSON.stringify(r.rows[0].r));
rows = await q(`select status, geniuspay_reference from public.purchases where id=$1`, [pRev]);
out(rows[0].status === "pending_manual_review" && rows[0].geniuspay_reference === "GP-REV", "S501-8 statut visible admin + référence conservée", JSON.stringify(rows[0]));
rows = await q(`select count(*)::int n from public.payment_incidents where purchase_id=$1 and status='open'`, [pRev]);
const notif1 = (await q(`select count(*)::int n from public.notifications where type='manual_review_required' and metadata->>'purchase_id'=$1`, [pRev]))[0].n;
out(rows[0].n === 1 && notif1 === 1, "S501-9 incident ouvert + notification admin", `incidents=${rows[0].n} notifs=${notif1}`);
r = await fin(pRev, "GP-REV");
const inc2 = (await q(`select count(*)::int n from public.payment_incidents where purchase_id=$1`, [pRev]))[0].n;
const notif2 = (await q(`select count(*)::int n from public.notifications where type='manual_review_required' and metadata->>'purchase_id'=$1`, [pRev]))[0].n;
out(r.ok && r.rows[0].r.status === "pending_manual_review" && inc2 === 1 && notif2 === 1, "S501-10 relance (webhook + verify) : pas de doublon d'incident ni de notification", `incidents=${inc2} notifs=${notif2}`);
r = await as("authenticated", ADM, `select count(*)::int n from public.payment_incidents where status='open'`);
out(r.ok && r.rows[0].n >= 1, "S501-11 l'admin lit les incidents ouverts", r.err ?? `n=${r.rows[0].n}`);
r = await as("authenticated", U1, `select count(*)::int n from public.payment_incidents`);
out(r.ok && r.rows[0].n === 0, "S501-12 un client ne voit aucun incident", r.err ?? `n=${r.rows[0].n}`);
r = await as("authenticated", ADM, `insert into public.payment_incidents(purchase_id,kind) values ($1,'late_payment_no_stock')`, [pRev]);
out(!r.ok, "S501-13 personne n'écrit d'incident côté client (même admin)", r.err ?? "INSÉRÉ");
await q(`insert into public.gift_codes(product_id,code,buy_price) values ($1,'P2-D',1500)`, [P2]);
r = await fin(pRev, "GP-REV");
rows = await q(`select status from public.payment_incidents where purchase_id=$1 and kind='late_payment_no_stock'`, [pRev]);
out(r.ok && r.rows[0].r.status === "paid" && r.rows[0].r.codes.length === 1 && rows[0].status === "resolved",
  "S501-14 après réapprovisionnement, « Finaliser » livre et clôt l'incident", r.err ?? JSON.stringify(rows));
r = await fin(pRev, "GP-REV");
out(!r.ok && /purchase_not_pending/.test(r.err), "S501-15 commande déjà payée : purchase_not_pending (idempotence)", r.err ?? "");
r = await fin(pRev, "GP-WRONG");
out(!r.ok && /purchase_not_pending|payment_reference_mismatch/.test(r.err), "S501-16 autre référence refusée", r.err ?? "");
const pRef = (await q(`insert into public.purchases(user_id,total_amount,status,geniuspay_reference) values ($1,1,'refunded','GP-RF') returning id`, [U2]))[0].id;
r = await fin(pRef, "GP-RF");
out(!r.ok && /purchase_not_pending/.test(r.err), "S501-17 commande remboursée jamais refinalisée", r.err ?? "");
r = await as("authenticated", U1, `select public.finalize_purchase($1::uuid, null, 'GP-REV') r`, [pRev]);
out(!r.ok, "S501-18 finalize_purchase toujours fermée aux clients", r.err ?? "EXÉCUTÉ");

// --- S5-02 rate limiting
const hit = async () => (await as("service_role", null, `select public.rate_limit_hit('t:abc', 3, 600) ok`)).rows?.[0]?.ok;
const seq = [await hit(), await hit(), await hit(), await hit(), await hit()];
out(JSON.stringify(seq) === "[true,true,true,false,false]", "S502-1 fenêtre fixe : 3 autorisés puis refus", JSON.stringify(seq));
r = await as("service_role", null, `select public.rate_limit_hit('t:other', 3, 600) ok`);
out(r.ok && r.rows[0].ok === true, "S502-2 compteurs indépendants par clé", r.err ?? "");
r = await as("anon", null, `select public.rate_limit_hit('t:x', 1000, 60)`);
out(!r.ok, "S502-3 anon ne peut pas appeler rate_limit_hit", r.err ?? "EXÉCUTÉ");
r = await as("authenticated", U1, `select * from public.rate_limit_counters`);
out(!r.ok, "S502-4 compteurs illisibles par un client", r.err ?? `lignes=${r.rows.length}`);
r = await as("service_role", null, `select public.rate_limit_hit('t:y', 0, 60)`);
out(!r.ok && /rate_limit_invalid_parameters/.test(r.err), "S502-5 paramètres bornés", r.err ?? "");

// --- R-01 recommendation: guest lookup via auth.users
r = await as("service_role", null, `select public.find_auth_user_id_by_email('  A@X.TEST ') id`);
out(r.ok && r.rows[0].id === U1, "G1 compte invité retrouvé dans auth.users, insensible à la casse/espaces", r.err ?? JSON.stringify(r.rows[0]));
r = await as("service_role", null, `select public.find_auth_user_id_by_email('nobody@x.test') id`);
out(r.ok && r.rows[0].id === null, "G2 email inconnu : null", r.err ?? "");
r = await as("authenticated", U1, `select public.find_auth_user_id_by_email('b@x.test')`);
out(!r.ok, "G3 recherche fermée aux clients (pas d'énumération de comptes)", r.err ?? "EXÉCUTÉ");

// ===================== ROUND 3 (L2-04, L2-05, L2-09) =====================
// --- L2-05
rows = await q(`select p.oid::regprocedure::text sig, p.proconfig from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='finalize_purchase'`);
out(rows.length === 1 && rows[0].sig === "finalize_purchase(uuid,text,text,boolean)" && JSON.stringify(rows[0].proconfig).includes('search_path=\\"\\"'),
  "L205-1 une seule surcharge, search_path vide", JSON.stringify(rows));
r = await as("anon", null, `select public.finalize_purchase('00000000-0000-0000-0000-000000000000'::uuid, null, 'x', true)`);
out(!r.ok && /permission denied/.test(r.err), "L205-2 nouvelle signature fermée à anon", r.err ?? "EXÉCUTÉ");
r = await as("authenticated", U1, `select public.finalize_purchase('00000000-0000-0000-0000-000000000000'::uuid, null, 'x', true)`);
out(!r.ok && /permission denied/.test(r.err), "L205-3 nouvelle signature fermée à authenticated", r.err ?? "EXÉCUTÉ");

// --- L2-04
const finA = (pid, ref, admin) => as("service_role", null, `select public.finalize_purchase($1::uuid, null, $2, ${admin ? "true" : "false"}) r`, [pid, ref]);
r = await reserve(U1, items(1)); const pA = r.rows[0].r.purchase_id;
await q(`update public.purchases set geniuspay_reference='GP-A' where id=$1`, [pA]);
r = await as("authenticated", ADM, `update public.purchases set status='failed' where id=$1`, [pA]);
rows = await q(`select status, status_set_by_admin_at is not null marked, status_set_by_admin_id from public.purchases where id=$1`, [pA]);
out(r.ok && rows[0].status === "failed" && rows[0].marked === true && rows[0].status_set_by_admin_id === ADM,
  "L204-1 décision admin (failed) horodatée par le trigger", r.err ?? JSON.stringify(rows[0]));
r = await as("authenticated", ADM, `update public.purchases set status_set_by_admin_at=null where id=$1`, [pA]);
out(!r.ok && /purchases_protected_columns/.test(r.err), "L204-2 l'admin ne peut pas effacer l'horodatage", r.err ?? "MODIFIÉ");
r = await finA(pA, "GP-A", false);
out(r.ok && r.rows[0].r.status === "pending_manual_review" && r.rows[0].r.reason === "paid_after_admin_decision" && r.rows[0].r.codes.length === 0,
  "L204-3 paiement confirmé après « failed » admin : pas de livraison auto, revue manuelle", r.err ?? JSON.stringify(r.rows[0].r));
rows = await q(`select kind, status from public.payment_incidents where purchase_id=$1`, [pA]);
let nA = (await q(`select count(*)::int n from public.notifications where type='manual_review_required' and metadata->>'purchase_id'=$1`, [pA]))[0].n;
out(rows.length === 1 && rows[0].kind === "paid_after_admin_decision" && rows[0].status === "open" && nA === 1,
  "L204-4 incident 'paid_after_admin_decision' ouvert + notification", JSON.stringify(rows) + ` notifs=${nA}`);
r = await finA(pA, "GP-A", false);
const incA = (await q(`select count(*)::int n from public.payment_incidents where purchase_id=$1`, [pA]))[0].n;
nA = (await q(`select count(*)::int n from public.notifications where type='manual_review_required' and metadata->>'purchase_id'=$1`, [pA]))[0].n;
out(r.ok && r.rows[0].r.status === "pending_manual_review" && incA === 1 && nA === 1, "L204-5 relances automatiques : toujours en revue, sans doublon", `incidents=${incA} notifs=${nA}`);
r = await finA(pA, "GP-A", true);
rows = await q(`select status from public.payment_incidents where purchase_id=$1 and kind='paid_after_admin_decision'`, [pA]);
out(r.ok && r.rows[0].r.status === "paid" && r.rows[0].r.codes.length === 1 && rows[0].status === "resolved",
  "L204-6 décision admin explicite (« Finaliser ») : livraison et incident clos", r.err ?? JSON.stringify(rows));
// pending_manual_review set by an admin
r = await reserve(U1, items(1)); const pB = r.rows[0].r.purchase_id;
await q(`update public.purchases set geniuspay_reference='GP-B' where id=$1`, [pB]);
await as("authenticated", ADM, `update public.purchases set status='pending_manual_review' where id=$1`, [pB]);
r = await finA(pB, "GP-B", false);
out(r.ok && r.rows[0].r.status === "pending_manual_review" && r.rows[0].r.reason === "paid_after_admin_decision",
  "L204-7 « pending_manual_review » posé par un admin : pas de livraison auto", r.err ?? JSON.stringify(r.rows?.[0]?.r));
// refunded by an admin: never delivered, even with admin decision
r = await reserve(U1, items(1)); const pC = r.rows[0].r.purchase_id;
await q(`update public.purchases set geniuspay_reference='GP-C' where id=$1`, [pC]);
// since 20261203101000, "refunded" only through admin_refund_purchase
await as("service_role", null, `select public.admin_refund_purchase($1::uuid, $2::uuid, 'test')`, [pC, ADM]);
r = await finA(pC, "GP-C", true);
out(!r.ok && /purchase_not_pending/.test(r.err), "L204-8 commande remboursée : jamais livrée, même sur décision admin", r.err ?? "");
// failed by the purge (not admin) is still delivered automatically
r = await reserve(U1, items(1)); const pD = r.rows[0].r.purchase_id;
await q(`update public.cart_reservations set expires_at = now() - interval '1 minute' where purchase_id=$1`, [pD]);
await as("service_role", null, `select public.purge_expired_reservations()`);
await q(`update public.purchases set geniuspay_reference='GP-D' where id=$1`, [pD]);
rows = await q(`select status, status_set_by_admin_at from public.purchases where id=$1`, [pD]);
r = await finA(pD, "GP-D", false);
out(rows[0].status === "failed" && rows[0].status_set_by_admin_at === null && r.ok && r.rows[0].r.status === "paid",
  "L204-9 commande « failed » par la purge (pas un admin) : livrée automatiquement", r.err ?? "");
r = await as("authenticated", ADM, `update public.payment_incidents set status='resolved' where purchase_id=$1`, [pB]);
rows = await q(`select status from public.payment_incidents where purchase_id=$1`, [pB]);
out(!r.ok && rows[0].status === "open", "L204-10 un admin ne clôt pas un incident directement via PostgREST (route serveur)", r.err ?? "MODIFIÉ");

// --- L2-09
const oldAct = (await q(`insert into public.purchases(user_id,total_amount,status,activation_link,created_at) values ($1,1,'failed','https://x.test/r?token=OLD', now() - interval '25 hours') returning id`, [U2]))[0].id;
const newAct = (await q(`insert into public.purchases(user_id,total_amount,status,activation_link) values ($1,1,'pending','https://x.test/r?token=NEW') returning id`, [U2]))[0].id;
await as("service_role", null, `select public.purge_expired_reservations()`);
rows = await q(`select id, activation_link from public.purchases where id in ($1,$2)`, [oldAct, newAct]);
const byId = Object.fromEntries(rows.map((x) => [x.id, x.activation_link]));
out(byId[oldAct] === null && byId[newAct] === "https://x.test/r?token=NEW", "L209 purge : lien d'activation effacé après 24 h, conservé avant", JSON.stringify(byId));
rows = await q(`select count(*)::int n from public.audit_logs where coalesce(new_data->>'activation_link','')||coalesce(old_data->>'activation_link','') like '%token=%'`);
out(rows[0].n === 0, "L209-b aucun lien dans l'audit (trigger dédié)", `n=${rows[0].n}`);

// ===================== ROUND 4 (L3-02 refunds, refund requests) =====================
const refund = (pid, reason = null, reqId = null, amount = null) => as("service_role", null,
  `select public.admin_refund_purchase($1::uuid, $2::uuid, $3, $4::uuid, $5::numeric) r`, [pid, ADM, reason, reqId, amount]);

// --- data repair done by 20261203101000 (fixture inserted before migrations)
rows = await q(`select pi.gift_code_id, gc.status from public.purchase_items pi left join public.gift_codes gc on gc.code='REPAIR-1' where pi.purchase_id=$1`, [repairPurchase]);
out(rows[0].gift_code_id === null && rows[0].status === "available",
  "L302-0 réparation : code non livré d'une commande déjà remboursée détaché et remis en stock", JSON.stringify(rows[0]));

// --- never delivered (failed by purge) -> codes released
const P4 = "bbbbbbbb-0000-0000-0000-000000000004";
await q(`insert into public.products(id,category_id,amount,sell_price,buy_price) values ($1,$2,4000,4000,3500)`, [P4, C]);
const y1 = (await q(`insert into public.gift_codes(product_id,code,buy_price) values ($1,'P4-Y1',3500) returning id`, [P4]))[0].id;
const items4 = JSON.stringify([{ product_id: P4, name: "Cat 4000", quantity: 1, unit_price: 4000, unit_cost: 3500, category_id: C }]);
r = await reserve(U1, items4); const pR1 = r.rows[0].r.purchase_id;
await q(`update public.cart_reservations set expires_at = now() - interval '1 minute' where purchase_id=$1`, [pR1]);
await as("service_role", null, `select public.purge_expired_reservations()`);
// simulate the pre-fix state: code still reserved for this purchase
await q(`update public.gift_codes set status='reserved', sold_to_user_id=$2 where id=$1`, [y1, U1]);
r = await refund(pR1, "client remboursé hors appli");
const itemR1 = (await q(`select gift_code_id from public.purchase_items where purchase_id=$1`, [pR1]))[0].gift_code_id;
const codeY1 = (await q(`select status, sold_to_user_id from public.gift_codes where id=$1`, [y1]))[0];
out(r.ok && r.rows[0].r.status === "refunded" && r.rows[0].r.released_codes === 1 && r.rows[0].r.delivered === false
    && itemR1 === null && codeY1.status === "available" && codeY1.sold_to_user_id === null,
  "L302-1 remboursement d'une commande jamais livrée : code détaché et remis en vente", r.err ?? JSON.stringify({ res: r.rows[0].r, itemR1, codeY1 }));
r = await refund(pR1);
out(!r.ok && /purchase_already_refunded/.test(r.err), "L302-2 second remboursement : purchase_already_refunded (→ 409)", r.err ?? "");
r = await as("service_role", null, `select public.admin_refund_purchase('00000000-0000-0000-0000-0000000000ff'::uuid, $1::uuid) r`, [ADM]);
out(!r.ok && /purchase_not_found/.test(r.err), "L302-3 commande inconnue : purchase_not_found (→ 404)", r.err ?? "");
// the released code is sellable again (finalize replacement / checkout)
r = await reserve(U2, items4); const pR2 = r.rows[0].r.purchase_id;
await q(`update public.purchases set geniuspay_reference='GP-R2' where id=$1`, [pR2]);
r = await as("service_role", null, `select public.finalize_purchase($1::uuid, null, 'GP-R2') r`, [pR2]);
const codeR2 = (await q(`select gift_code_id from public.purchase_items where purchase_id=$1`, [pR2]))[0].gift_code_id;
out(r.ok && r.rows[0].r.status === "paid" && codeR2 === y1, "L302-4 le code libéré est revendu normalement", r.err ?? `code=${codeR2 === y1 ? "Y1" : codeR2}`);
const q8 = fs.readFileSync(path.join(dir, "..", "sql", "investigation_s2_exposition_codes.sql"), "utf8")
  .match(/SELECT pi\.gift_code_id, right\(gc\.code, 4\) AS code_fin, gc\.status,[\s\S]*?> 1;/)[0];
rows = await q(q8);
out(!rows.some((x) => x.gift_code_id === y1), "L302-5 requête S2 n°8 : pas de fausse double vente pour ce code", `lignes=${rows.length}`);

// --- manual review + open incident -> closed with the note
const P5 = "bbbbbbbb-0000-0000-0000-000000000005";
await q(`insert into public.products(id,category_id,amount,sell_price,buy_price) values ($1,$2,5000,5000,4500)`, [P5, C]);
await q(`insert into public.gift_codes(product_id,code,buy_price) values ($1,'P5-Z1',4500)`, [P5]);
const items5 = JSON.stringify([{ product_id: P5, name: "Cat 5000", quantity: 1, unit_price: 5000, unit_cost: 4500, category_id: C }]);
r = await reserve(U1, items5); const pMR = r.rows[0].r.purchase_id;
await q(`update public.cart_reservations set expires_at = now() - interval '1 minute' where purchase_id=$1`, [pMR]);
r = await reserve(U2, items5); const pTk = r.rows[0].r.purchase_id;
await q(`update public.purchases set geniuspay_reference='GP-TK' where id=$1`, [pTk]);
await as("service_role", null, `select public.finalize_purchase($1::uuid, null, 'GP-TK')`, [pTk]);
await q(`update public.purchases set geniuspay_reference='GP-MR' where id=$1`, [pMR]);
await as("service_role", null, `select public.finalize_purchase($1::uuid, null, 'GP-MR')`, [pMR]);
r = await refund(pMR, "Stock épuisé, remboursé");
rows = await q(`select status, resolved_by, admin_note from public.payment_incidents where purchase_id=$1`, [pMR]);
const itemMR = (await q(`select gift_code_id from public.purchase_items where purchase_id=$1`, [pMR]))[0].gift_code_id;
const z1 = (await q(`select status from public.gift_codes where code='P5-Z1'`))[0].status;
out(r.ok && rows[0].status === "resolved" && rows[0].resolved_by === ADM && rows[0].admin_note === "Stock épuisé, remboursé" && itemMR === null && z1 === "sold",
  "L302-6 revue manuelle remboursée : incident clos avec note ; code vendu à l'autre client seulement détaché", r.err ?? JSON.stringify({ rows, itemMR, z1 }));

// --- delivered purchase -> codes refunded, never resold
r = await reserve(U2, items(1)); const pDl = r.rows[0].r.purchase_id;
await q(`update public.purchases set geniuspay_reference='GP-DL' where id=$1`, [pDl]);
await as("service_role", null, `select public.finalize_purchase($1::uuid, null, 'GP-DL')`, [pDl]);
const cDl = (await q(`select gift_code_id from public.purchase_items where purchase_id=$1`, [pDl]))[0].gift_code_id;
r = await refund(pDl, "litige");
rows = await q(`select status, sold_to_user_id from public.gift_codes where id=$1`, [cDl]);
const itemDl = (await q(`select gift_code_id from public.purchase_items where purchase_id=$1`, [pDl]))[0].gift_code_id;
out(r.ok && r.rows[0].r.delivered === true && r.rows[0].r.released_codes === 0 && r.rows[0].r.refunded_codes === 1
    && rows[0].status === "refunded" && itemDl === cDl,
  "L302-7 commande livrée remboursée : code « refunded », jamais remis en vente, lien conservé", r.err ?? JSON.stringify(rows[0]));

// --- audit + notification
rows = await q(`select actor_id, new_data->>'delivered' delivered from public.audit_logs where table_name='admin_refund' and record_id=$1`, [pDl]);
const notifRf = (await q(`select count(*)::int n from public.notifications where type='purchase_refunded' and metadata->>'purchase_id'=$1`, [pDl]))[0].n;
out(rows.length === 1 && rows[0].actor_id === ADM && notifRf === 1, "L302-8 action auditée (admin) et client notifié", JSON.stringify(rows) + ` notif=${notifRf}`);

// --- access control
r = await as("authenticated", ADM, `select public.admin_refund_purchase($1::uuid, $2::uuid)`, [pDl, ADM]);
out(!r.ok && /permission denied/.test(r.err), "L302-9 fonction fermée aux clients (même admin connecté)", r.err ?? "EXÉCUTÉ");
r = await as("anon", null, `select public.admin_refund_purchase($1::uuid, $2::uuid)`, [pDl, ADM]);
out(!r.ok && /permission denied/.test(r.err), "L302-10 fonction fermée à anon", r.err ?? "EXÉCUTÉ");
r = await reserve(U2, items(1)); const pDirect = r.rows[0].r.purchase_id;
r = await as("authenticated", ADM, `update public.purchases set status='refunded' where id=$1`, [pDirect]);
out(!r.ok && /purchases_status_transition_forbidden/.test(r.err), "L302-11 passage direct en « refunded » refusé (un seul chemin)", r.err ?? "MODIFIÉ");
r = await as("authenticated", ADM, `update public.purchases set status='failed' where id=$1`, [pDirect]);
out(r.ok, "L302-12 les autres changements de statut admin restent possibles (failed)", r.err ?? "");

// --- refund requests flow (process)
r = await reserve(U2, items(1)); const pRq = r.rows[0].r.purchase_id;
await q(`update public.purchases set geniuspay_reference='GP-RQ' where id=$1`, [pRq]);
await as("service_role", null, `select public.finalize_purchase($1::uuid, null, 'GP-RQ')`, [pRq]);
r = await as("authenticated", U2, `insert into public.refund_requests(purchase_id,user_id,reason) values ($1,$2,'code invalide') returning id`, [pRq, U2]);
const rq = r.rows?.[0]?.id;
out(r.ok && rq, "L302-13 le client crée une demande sur sa commande payée", r.err ?? "");
r = await refund(pRq, null, rq);
out(!r.ok && /refund_request_not_approved/.test(r.err), "L302-14 traitement d'une demande non approuvée refusé (→ 409)", r.err ?? "");
await q(`update public.refund_requests set status='approved', reviewed_by=$2, reviewed_at=now() where id=$1`, [rq, ADM]);
r = await refund(pRq, "Demande", rq, 1001);
out(!r.ok && /invalid_amount/.test(r.err), "REV4-1 montant remboursé supérieur au total de la commande refusé", r.err ?? "ACCEPTÉ");
r = await refund(pRq, "Demande", rq, 800);
rows = await q(`select status, amount, reviewed_by from public.refund_requests where id=$1`, [rq]);
const pRqStatus = (await q(`select status from public.purchases where id=$1`, [pRq]))[0].status;
out(r.ok && rows[0].status === "processed" && Number(rows[0].amount) === 800 && rows[0].reviewed_by === ADM && pRqStatus === "refunded",
  "L302-15 demande approuvée traitée : processed, montant, commande remboursée", r.err ?? JSON.stringify(rows[0]));
r = await refund(pRq, null, "00000000-0000-0000-0000-0000000000ee");
out(!r.ok && /purchase_already_refunded|refund_request_not_found/.test(r.err), "L302-16 demande inconnue ou commande déjà remboursée refusée", r.err ?? "");
// direct refund also processes active requests
r = await reserve(U2, items(1)); const pRq2 = r.rows[0].r.purchase_id;
await q(`update public.purchases set geniuspay_reference='GP-RQ2' where id=$1`, [pRq2]);
await as("service_role", null, `select public.finalize_purchase($1::uuid, null, 'GP-RQ2')`, [pRq2]);
const rq2 = (await as("authenticated", U2, `insert into public.refund_requests(purchase_id,user_id,reason) values ($1,$2,'x') returning id`, [pRq2, U2])).rows[0].id;
r = await refund(pRq2, "remboursement direct");
rows = await q(`select status from public.refund_requests where id=$1`, [rq2]);
out(r.ok && rows[0].status === "processed", "L302-17 remboursement direct : la demande en attente passe en processed", r.err ?? JSON.stringify(rows[0]));

// ===================== REVIEW LOT 4 =====================
rows = await q(`select gc.status, pi.gift_code_id from public.gift_codes gc left join public.purchase_items pi on pi.gift_code_id = gc.id where gc.id=$1`, [everPaidCode]);
out(rows[0].status === "refunded" && rows[0].gift_code_id === everPaidCode,
  "REV4-2 réparation : code d'une commande remboursée déjà payée -> refunded, lien conservé (pas de remise en vente)", JSON.stringify(rows[0]));
// delivered order: admin can no longer move it out of 'paid' (paid -> failed made it finalizable again)
r = await reserve(U2, items(1)); const pFin = r.rows[0].r.purchase_id;
await q(`update public.purchases set geniuspay_reference='GP-REV4' where id=$1`, [pFin]);
await as("service_role", null, `select public.finalize_purchase($1::uuid, null, 'GP-REV4')`, [pFin]);
r = await as("authenticated", ADM, `update public.purchases set status='failed' where id=$1`, [pFin]);
out(!r.ok && /purchases_status_transition_forbidden/.test(r.err), "REV4-3 admin : paid -> failed refusé", r.err ?? "MODIFIÉ");
// provider refund (webhook): p_admin_id null
const cFin = (await q(`select gift_code_id from public.purchase_items where purchase_id=$1`, [pFin]))[0].gift_code_id;
r = await as("service_role", null, `select public.admin_refund_purchase($1::uuid, null, 'GeniusPay') r`, [pFin]);
rows = await q(`select status, sold_to_user_id, sold_at from public.gift_codes where id=$1`, [cFin]);
out(r.ok && r.rows[0].r.delivered === true && rows[0].status === "refunded" && rows[0].sold_to_user_id === U2 && rows[0].sold_at !== null,
  "REV4-4 remboursement prestataire (admin nul) : code refunded, acheteur et date de vente conservés", r.err ?? JSON.stringify(rows[0]));
r = await as("authenticated", ADM, `update public.purchases set status='failed' where id=$1`, [pFin]);
out(!r.ok && /purchases_status_transition_forbidden/.test(r.err), "REV4-5 admin : refunded -> failed refusé", r.err ?? "MODIFIÉ");
r = await as("service_role", null, `select public.admin_refund_purchase($1::uuid, null, null, $2::uuid) r`, [pFin, rq]);
out(!r.ok && /admin_required|purchase_already_refunded/.test(r.err), "REV4-6 demande client sans admin identifié refusée", r.err ?? "ACCEPTÉ");
// defence in depth: even with a GRANT back, an authenticated caller is refused by the internal guard
await q(`grant execute on function public.admin_refund_purchase(uuid,uuid,text,uuid,numeric) to authenticated`);
r = await reserve(U2, items(1)); const pG = r.rows[0].r.purchase_id;
r = await as("authenticated", ADM, `select public.admin_refund_purchase($1::uuid, $2::uuid)`, [pG, ADM]);
out(!r.ok && /forbidden/.test(r.err), "REV4-7 garde interne : authenticated refusé même si le GRANT revenait", r.err ?? "EXÉCUTÉ");
await q(`revoke execute on function public.admin_refund_purchase(uuid,uuid,text,uuid,numeric) from authenticated`);

// Idempotence
for (const f of NEW) {
  try { await applyFile(f); out(true, `I1 ${f} ré-appliquée sans erreur`); }
  catch (e) { await db.exec("rollback").catch(() => {}); out(false, `I1 ${f}`, e.message); }
}

console.log(`\nRESULTAT : ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
