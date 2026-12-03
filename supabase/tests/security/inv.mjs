// Runs the S2 investigation script on PGlite: before new migrations (with A1/A2 traces), then after.
import { PGlite } from "@electric-sql/pglite";
import fs from "node:fs"; import path from "node:path";
const [dir, invPath] = process.argv.slice(2);
const db = new PGlite();
await db.exec(fs.readFileSync("setup.sql", "utf8"));
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
const apply = async (fs_) => { for (const f of fs_) await db.exec("begin;\n" + fs.readFileSync(path.join(dir, f), "utf8").replace(/create extension if not exists pgcrypto;/gi, "") + "\ncommit;"); };
await apply(files.filter((f) => f < "20261203"));
const U1 = "11111111-1111-1111-1111-111111111111";
await db.exec(`insert into auth.users(id,email) values ('${U1}','a@x.test');
 insert into public.categories(id,name,slug) values ('aaaaaaaa-0000-0000-0000-000000000001','Cat','cat');
 insert into public.products(id,category_id,amount,sell_price,buy_price) values ('bbbbbbbb-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000001',1000,1000,800);
 insert into public.gift_codes(product_id,code,buy_price,created_at) select 'bbbbbbbb-0000-0000-0000-000000000001','C-'||g,800,'2026-10-01' from generate_series(1,5) g;`);
const codeId = (await db.exec("select id from public.gift_codes order by code limit 1"))[0].rows[0].id;
// Traces: client inserts a paid purchase + an infinite reservation (pre-fix exploitation)
await db.exec(`begin; select set_config('request.jwt.claims','{"sub":"${U1}","role":"authenticated"}',true); set local role authenticated;
 insert into public.purchases(user_id,total_amount,status,customer_email) values ('${U1}',99999,'paid','victim@ext.test');
 insert into public.purchases(id,user_id,total_amount,status) values ('cccccccc-0000-0000-0000-000000000001','${U1}',1,'pending');
 insert into public.cart_reservations(user_id,gift_code_id,purchase_id,expires_at) values ('${U1}', '${codeId}', 'cccccccc-0000-0000-0000-000000000001','infinity'); commit;`);
console.log("DBG reservations:", JSON.stringify((await db.exec("select user_id, expires_at, purchase_id from public.cart_reservations"))[0].rows), "purchases:", JSON.stringify((await db.exec("select id,status from public.purchases"))[0].rows));
const sql = fs.readFileSync(invPath, "utf8");
const show = (label, res) => {
  console.log(`== ${label}: ${res.length} résultats`);
  res.forEach((r, i) => { if (r.rows?.length) console.log(`  [${i}] ${r.rows.length} ligne(s) ex: ${JSON.stringify(r.rows[0]).slice(0, 180)}`); });
};
show("AVANT migrations", await db.exec(sql));
await apply(files.filter((f) => f >= "20261203"));
show("APRÈS migrations", await db.exec(sql));
const q14 = sql.match(/-- SELECT q\.\*[\s\S]*?ORDER BY q\.created_at;/)[0].replace(/^-- ?/gm, "");
console.log("== requête 14:", JSON.stringify((await db.exec(q14))[0].rows).slice(0, 200));
// read-only proof: writing inside the script's transaction mode fails
try { await db.exec("BEGIN TRANSACTION READ ONLY; delete from public.purchases; ROLLBACK;"); console.log("READONLY: écriture ACCEPTÉE (anormal)"); }
catch (e) { await db.exec("rollback").catch(() => {}); console.log("READONLY: écriture refusée ->", e.message); }
