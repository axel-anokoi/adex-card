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
r = await refund(pRq, "Demande", rq, 1500);
rows = await q(`select status, amount, reviewed_by from public.refund_requests where id=$1`, [rq]);
const pRqStatus = (await q(`select status from public.purchases where id=$1`, [pRq]))[0].status;
out(r.ok && rows[0].status === "processed" && Number(rows[0].amount) === 1500 && rows[0].reviewed_by === ADM && pRqStatus === "refunded",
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
