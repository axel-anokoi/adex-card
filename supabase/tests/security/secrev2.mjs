import { PGlite } from "@electric-sql/pglite";
import fs from "node:fs"; import path from "node:path";
const dir = process.argv[2];
const all = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
const ADM = "33333333-3333-3333-3333-333333333333", U2 = "22222222-2222-2222-2222-222222222222";
async function fresh(exclude) {
  const db = new PGlite();
  await db.exec(fs.readFileSync("setup.sql", "utf8"));
  for (const f of all.filter((f) => !exclude.some((x) => f.startsWith(x))))
    await db.exec("begin;\n" + fs.readFileSync(path.join(dir, f), "utf8").replace(/create extension if not exists pgcrypto;/gi, "") + "\ncommit;");
  await db.exec(`insert into auth.users(id,email) values ('${ADM}','adm@x.test'),('${U2}','b@x.test'); update public.users set role='admin' where id='${ADM}';`);
  return db;
}
const cases = [
 ["R1-avant (is_admin corrigé, sans garde email) : client change son email", ["20261203100400"], U2, `update public.users set email='victime@x.test' where id='${U2}'`],
 ["S4 admin (is_admin corrigé) : pending -> failed sur commande d'un autre", [], ADM, `update public.purchases set status='failed' where user_id='${U2}'`],
 ["S4 admin (is_admin corrigé) : pending -> paid refusé", [], ADM, `update public.purchases set status='paid' where user_id='${U2}'`],
];
for (const [name, ex, who, sql] of cases) {
  const db = await fresh(ex);
  await db.exec(`insert into public.purchases(user_id,total_amount,status) values ('${U2}',500,'pending')`);
  try { const r = await db.exec(`begin; select set_config('request.jwt.claims','{"sub":"${who}","role":"authenticated"}',true); set local role authenticated; ${sql}; commit;`);
    const chk = await db.exec(`select email from public.users where id='${U2}'; select status from public.purchases where user_id='${U2}'`);
    console.log(`OK  | ${name} | lignes=${r[r.length-2].affectedRows} email=${chk[0].rows[0].email} statut=${chk[1].rows[0].status}`);
  } catch (e) { console.log(`ERR | ${name} | ${e.message}`); }
  await db.close();
}
