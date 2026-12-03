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
