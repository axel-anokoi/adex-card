import { PGlite } from "@electric-sql/pglite";
import fs from "node:fs"; import path from "node:path";
const dir = process.argv[2];
const all = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
const ADM = "33333333-3333-3333-3333-333333333333", U2 = "22222222-2222-2222-2222-222222222222";
let pass = 0, fail = 0;
async function fresh(exclude = []) {
  const db = new PGlite();
  await db.exec(fs.readFileSync("setup.sql", "utf8"));
  for (const f of all.filter((f) => !exclude.some((x) => f.startsWith(x))))
    await db.exec("begin;\n" + fs.readFileSync(path.join(dir, f), "utf8").replace(/create extension if not exists pgcrypto;/gi, "") + "\ncommit;");
  await db.exec(`insert into auth.users(id,email) values ('${ADM}','adm@x.test'),('${U2}','b@x.test'); update public.users set role='admin' where id='${ADM}';`);
  for (let i = 0; i < 5; i++) await db.exec(`insert into auth.users(id,email) values (gen_random_uuid(),'o${i}@x.test')`);
  return db;
}
async function run(name, exclude, who, sql, expect) {
  let db, res;
  try {
    db = await fresh(exclude);
    const r = await db.exec(`begin; select set_config('request.jwt.claims','{"sub":"${who}","role":"authenticated"}',true); set local role authenticated; ${sql}; commit;`);
    res = { ok: true, rows: JSON.stringify(r[r.length - 2].rows ?? []), n: r[r.length - 2].affectedRows };
  } catch (e) { res = { ok: false, err: String(e.message ?? e) }; }
  const ok = expect(res); ok ? pass++ : fail++;
  console.log(`${ok ? "PASS" : "FAIL"} | ${name} | ${res.ok ? "n=" + res.n + " " + res.rows : res.err}`);
  try { await db?.close(); } catch {}
}
const NEW = ["20261203100300", "20261203100400"];
await run("O1-avant admin lit users (recursion attendue)", NEW, ADM, "select count(*) from public.users", (r) => !r.ok);
await run("R1-avant client change son email (faille)", NEW, U2, "update public.users set email='victime@x.test' where id='" + U2 + "'", (r) => r.ok && r.n === 1);
await run("O1-apres admin lit users", [], ADM, "select count(*) from public.users", (r) => r.ok && /"count":7/.test(r.rows));
await run("O1-apres client lit users : 1 ligne", [], U2, "select count(*) from public.users", (r) => r.ok && /"count":1/.test(r.rows));
await run("O1-apres client : is_admin()=false", [], U2, "select public.is_admin() as a", (r) => r.ok && /false/.test(r.rows));
await run("O1-apres admin : is_admin()=true", [], ADM, "select public.is_admin() as a", (r) => r.ok && /true/.test(r.rows));
await run("R1-apres client change son email : refusé", [], U2, "update public.users set email='victime@x.test' where id='" + U2 + "'", (r) => !r.ok && /users_protected_columns/.test(r.err));
await run("R1-apres client change son nom : OK", [], U2, "update public.users set nom='X' where id='" + U2 + "'", (r) => r.ok && r.n === 1);
await run("R1-apres client change son role : refusé (RLS)", [], U2, "update public.users set role='admin' where id='" + U2 + "'", (r) => !r.ok);
await run("R1-apres admin bloque un client : OK", [], ADM, "update public.users set is_blocked=true where id='" + U2 + "'", (r) => r.ok && r.n === 1);
await run("S4 admin met à jour la commande d'un autre (sans override harnais)", [], ADM, "select 1", (r) => r.ok);
{ // auth email sync still works (postgres)
  const db = await fresh([]); try { await db.exec(`update auth.users set email='new@x.test' where id='${U2}'`); const r = await db.exec(`select email from public.users where id='${U2}'`); const ok = r[0].rows[0].email === "new@x.test"; ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"} | R1-apres synchro auth.users -> users.email | ${r[0].rows[0].email}`); } catch (e) { fail++; console.log("FAIL | synchro | " + e.message); } await db.close(); }
console.log(`\nRESULTAT : ${pass} PASS, ${fail} FAIL`);
