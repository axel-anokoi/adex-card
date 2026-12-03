import { PGlite } from "@electric-sql/pglite";
import fs from "node:fs"; import path from "node:path";
const dir = process.argv[2];
const all = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
const U = "22222222-2222-2222-2222-222222222222";
async function fresh() {
  const db = new PGlite();
  await db.exec(fs.readFileSync("setup.sql", "utf8"));
  for (const f of all) await db.exec("begin;\n" + fs.readFileSync(path.join(dir, f), "utf8").replace(/create extension if not exists pgcrypto;/gi, "") + "\ncommit;");
  await db.exec(`insert into auth.users(id,email) values ('${U}','b@x.test');`);
  const pid = (await db.exec(`insert into public.purchases(user_id,total_amount,status,geniuspay_reference) values ('${U}',500,'failed','REF1') returning id`))[0].rows[0].id;
  return { db, pid };
}
let pass = 0, fail = 0;
async function t(name, role, grant, expectRe) {
  const { db, pid } = await fresh();
  let out;
  try {
    if (grant) await db.exec(`grant execute on function public.finalize_purchase(uuid,text,text,boolean) to ${role}`);
    await db.exec(`begin; select set_config('request.jwt.claims','{"sub":"${U}","role":"${role}"}',true); set local role ${role};
      select public.finalize_purchase('${pid}'::uuid, null, 'REF1', true); commit;`);
    out = "AUTORISÉ";
  } catch (e) { out = e.message; try { await db.exec("rollback; reset role;"); } catch {} }
  const st = (await db.exec(`select status from public.purchases where id='${pid}'`))[0].rows[0].status;
  const ok = expectRe.test(out) && st === "failed"; ok ? pass++ : fail++;
  console.log(`${ok ? "PASS" : "FAIL"} | ${name} | ${out} | statut=${st}`); await db.close();
}
await t("anon, p_admin_decision=true", "anon", false, /permission denied/);
await t("authenticated, p_admin_decision=true", "authenticated", false, /permission denied/);
await t("authenticated avec GRANT rétabli : garde interne", "authenticated", true, /forbidden/);
{ const { db } = await fresh(); const r = (await db.exec(`select count(*)::int n from pg_proc where proname='finalize_purchase'`))[0].rows[0].n;
  const ok = r === 1; ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} | une seule surcharge | ${r}`); await db.close(); }
console.log(`RESULTAT : ${pass} PASS, ${fail} FAIL`);
