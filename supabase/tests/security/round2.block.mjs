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
  "S501-4 code initial revendu entre-temps : code de remplacement livré, jamais le code de l'autre", r.err ?? `initial=${cLate === cOther ? "repris par l'autre" : "libre"} replaced=${r.rows[0].r.replaced_codes}`);
rows = await q(`select gc.status, count(*)::int n from public.gift_codes gc where product_id=$1 group by 1`, [P2]);
out(rows.length === 1 && rows[0].status === "sold" && rows[0].n === 2, "S501-5 les 2 codes du produit vendus, un par client", JSON.stringify(rows));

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
