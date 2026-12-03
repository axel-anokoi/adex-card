// S4-4..S4-10: logged-in admin / client updates on purchases, one fresh PGlite per case
// (PGlite 0.3.14 crashes on these statements after many prior errors in one instance).
import { PGlite } from "@electric-sql/pglite";
import fs from "node:fs"; import path from "node:path";
const dir = process.argv[2];
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
const ADM = "33333333-3333-3333-3333-333333333333", U2 = "22222222-2222-2222-2222-222222222222";
let pass = 0, fail = 0;
async function fresh() {
  const db = new PGlite();
  await db.exec(fs.readFileSync("setup.sql", "utf8"));
  for (const f of files) await db.exec("begin;\n" + fs.readFileSync(path.join(dir, f), "utf8").replace(/create extension if not exists pgcrypto;/gi, "") + "\ncommit;");
  // is_admin() now comes from migration 20261203100300 (no harness override)
  await db.exec(`insert into auth.users(id,email) values ('${ADM}','adm@x.test'),('${U2}','b@x.test'); update public.users set role='admin' where id='${ADM}';`);
  const pend = (await db.exec(`insert into public.purchases(user_id,total_amount,status) values ('${U2}',500,'pending') returning id`))[0].rows[0].id;
  const paid = (await db.exec(`insert into public.purchases(user_id,total_amount,status,geniuspay_reference) values ('${U2}',500,'paid','REF') returning id`))[0].rows[0].id;
  return { db, pend, paid };
}
async function run(name, who, mk, expect) {
  const { db, pend, paid } = await fresh();
  let res;
  try {
    const r = await db.exec(`begin; select set_config('request.jwt.claims','{"sub":"${who}","role":"authenticated"}',true); set local role authenticated; ${mk(pend, paid)}; commit;`);
    const st = (await db.exec(`select status, total_amount from public.purchases where id in ('${pend}','${paid}') order by status`))[0].rows; res = { ok: true, n: r[r.length - 2].affectedRows, st: JSON.stringify(st) };
  } catch (e) { res = { ok: false, err: e.message }; }
  const ok = expect(res);
  ok ? pass++ : fail++;
  console.log(`${ok ? "PASS" : "FAIL"} | ${name} | ${res.ok ? "lignes=" + res.n + " etat=" + res.st : res.err}`);
  await db.close();
}
await run("S4-4 admin connecté : pending -> paid refusé", ADM, (p) => `update public.purchases set status='paid' where id='${p}'`, (r) => !r.ok && /purchases_status_transition_forbidden/.test(r.err));
await run("S4-5 admin connecté : paid -> pending refusé", ADM, (_, d) => `update public.purchases set status='pending' where id='${d}'`, (r) => !r.ok && /purchases_status_transition_forbidden/.test(r.err));
await run("S4-6 admin connecté : modification du montant refusée", ADM, (_, d) => `update public.purchases set total_amount=1 where id='${d}'`, (r) => !r.ok && /purchases_protected_columns/.test(r.err));
await run("S4-7 admin connecté : modification de customer_email refusée", ADM, (_, d) => `update public.purchases set customer_email='evil@ext.test' where id='${d}'`, (r) => !r.ok && /purchases_protected_columns/.test(r.err));
await run("S4-7b admin connecté : écriture de access_token_hash refusée", ADM, (_, d) => `update public.purchases set access_token_hash=repeat('a',64) where id='${d}'`, (r) => !r.ok && /purchases_protected_columns/.test(r.err));
// since 20261203101000: "refunded" only through admin_refund_purchase (single path, L3-02)
await run("S4-8 admin connecté : paid -> refunded direct refusé (passe par admin_refund_purchase)", ADM, (_, d) => `update public.purchases set status='refunded' where id='${d}'`, (r) => !r.ok && /purchases_status_transition_forbidden/.test(r.err));
await run("S4-9 admin connecté : pending -> failed autorisé", ADM, (p) => `update public.purchases set status='failed' where id='${p}'`, (r) => r.ok && r.n === 1);
await run("S4-10 client propriétaire : aucune ligne modifiable (RLS)", U2, (_, d) => `update public.purchases set status='failed' where id='${d}'`, (r) => r.ok && r.n === 0);
console.log(`\nRESULTAT : ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
