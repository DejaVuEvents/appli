// Virement Qonto ↔ écriture d'une note de frais (cas réels du 21/11/2026).
import { test } from "node:test";
import assert from "node:assert/strict";
import { ecritureNdfPourVirement, nomCorrespond } from "../../src/lib/rapprochement-ndf.ts";

const V = (montant, denomination, date = "2026-11-21") => ({ id: `v${montant}`, date, montant_ttc: montant, sens: "sortie", denomination });
const E = (montant, statut, date, nom, id = `e${montant}`) => ({ id, note_frais_id: `n${montant}`, montant_ttc: montant, date, statut, nom });

test("le nom du demandeur se lit dans le libellé, dans les deux sens, sans accents", () => {
  assert.ok(nomCorrespond("Leo DELMAS", "Delmas"));
  assert.ok(nomCorrespond("DELMAS Léo", "Delmas"));
  assert.ok(nomCorrespond("Théo Trinquier", "Trinquier"));
  assert.ok(!nomCorrespond("AMAZON PAYMENTS", "Delmas"));
  assert.ok(!nomCorrespond("Leo DELMAS", null));
});

test("note déjà marquée remboursée (réelle) : rattachée au virement du même jour", () => {
  const c = ecritureNdfPourVirement(V("310.04", "Leo DELMAS"), [E("310.04", "reel", "2026-11-21", "Delmas")]);
  assert.equal(c?.id, "e310.04");
});

test("note seulement validée (prévue au 09/12) : rattachée malgré l'échéance lointaine", () => {
  assert.ok(ecritureNdfPourVirement(V("36.56", "Leo DELMAS"), [E("36.56", "previsionnel", "2026-12-09", "Delmas")]));
  assert.ok(ecritureNdfPourVirement(V("37.77", "DELMAS Léo"), [E("37.77", "previsionnel", "2026-07-19", "Delmas")]));
});

test("rien sans le bon nom, le bon montant ou le bon sens", () => {
  const e = [E("5.80", "reel", "2026-11-21", "Trinquier")];
  assert.equal(ecritureNdfPourVirement(V("5.80", "Leo DELMAS"), e), null);
  assert.equal(ecritureNdfPourVirement(V("5.81", "Théo Trinquier"), e), null);
  assert.equal(ecritureNdfPourVirement({ ...V("5.80", "Théo Trinquier"), sens: "entree" }, e), null);
});

test("une écriture réelle trop éloignée du virement n'est pas prise", () => {
  assert.equal(ecritureNdfPourVirement(V("11.96", "Théo Trinquier"), [E("11.96", "reel", "2026-09-01", "Trinquier")]), null);
});

test("deux notes du même montant : chacune son virement, la plus proche en date d'abord", () => {
  const cands = [E("5.80", "reel", "2026-10-01", "Trinquier", "ancienne"), E("5.80", "reel", "2026-11-20", "Trinquier", "recente")];
  const pris = new Set();
  const a = ecritureNdfPourVirement(V("5.80", "Théo Trinquier"), cands, pris);
  assert.equal(a.id, "recente");
  pris.add(a.id);
  assert.equal(ecritureNdfPourVirement(V("5.80", "Théo Trinquier", "2026-10-03"), cands, pris).id, "ancienne");
});
