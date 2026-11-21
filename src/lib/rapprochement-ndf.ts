// Rapprochement entre le virement bancaire (Qonto) d'un remboursement de note de frais
// et l'écriture que la note a créée elle-même.
//
// Le problème : valider une note crée une écriture prévisionnelle « Remboursement NDF »,
// que « Marquer remboursée » passe en réelle. Le virement arrive ensuite par Qonto comme
// une autre écriture réelle : la sortie était comptée deux fois (écart de rapprochement).
// La règle : le mouvement bancaire fait foi. Il prend le lien vers la note, et l'écriture
// de la note, devenue inutile, disparaît.
//
// Partie pure (sans import « @/ ») testée par `npm test` (scripts/tests/rapprochement-ndf.test.mjs).

import type { SupabaseClient } from "@supabase/supabase-js";

const JOUR = 86_400_000;
/** Écart toléré entre la date de l'écriture réelle de la note et celle du virement. */
export const TOLERANCE_JOURS = 20;

export function normaliser(s: string | null | undefined): string {
  return (s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/** Le libellé du virement (« Leo DELMAS », « DELMAS Léo ») désigne-t-il ce demandeur ? */
export function nomCorrespond(libelle: string | null | undefined, nom: string | null | undefined): boolean {
  const n = normaliser(nom).trim();
  if (n.length < 3) return false;
  const mots = normaliser(libelle).split(/[^a-z0-9]+/);
  return n.split(/[^a-z0-9]+/).filter((m) => m.length >= 3).every((m) => mots.includes(m));
}

export type EcritureNdf = {
  id: string;
  note_frais_id: string;
  montant_ttc: number | string;
  date: string;
  statut: string;
  /** Nom de famille du demandeur de la note. */
  nom: string | null;
};

export type Virement = { id: string; date: string; montant_ttc: number | string; sens: string; denomination: string | null };

const cents = (v: number | string) => Math.round(Number(v) * 100);

/**
 * L'écriture de note de frais que ce virement rembourse, ou null.
 * Même montant au centime, sortie, nom du demandeur dans le libellé. Une écriture déjà
 * réelle doit être à ±20 jours du virement ; une prévision (note validée, pas encore
 * marquée remboursée) n'a pas de contrainte de date : son échéance est arbitraire.
 */
export function ecritureNdfPourVirement(v: Virement, candidats: EcritureNdf[], dejaPris: Set<string> = new Set()): EcritureNdf | null {
  if (v.sens !== "sortie") return null;
  const t = new Date(v.date).getTime();
  const ok = candidats.filter((c) => {
    if (dejaPris.has(c.id) || cents(c.montant_ttc) !== cents(v.montant_ttc)) return false;
    if (!nomCorrespond(v.denomination, c.nom)) return false;
    if (c.statut === "reel") return Math.abs(new Date(c.date).getTime() - t) <= TOLERANCE_JOURS * JOUR;
    return c.statut === "previsionnel";
  });
  if (!ok.length) return null;
  // Plusieurs notes du même montant pour la même personne : la plus proche en date.
  return ok.sort((a, b) => Math.abs(new Date(a.date).getTime() - t) - Math.abs(new Date(b.date).getTime() - t))[0];
}

type Supa = SupabaseClient;

/**
 * Fait porter la note par le virement : le virement prend le lien et l'état « validé »
 * de l'écriture de la note, la note pointe vers lui, puis l'écriture de la note est
 * supprimée (ses éventuels justificatifs passent d'abord sur le virement).
 */
export async function fusionnerNdfDansVirement(
  supabase: Supa,
  args: { virementId: string; ecritureNdfId: string; noteId: string },
): Promise<boolean> {
  const { data: ndf } = await supabase
    .from("ecriture_financiere").select("valide").eq("id", args.ecritureNdfId).maybeSingle();
  if (!ndf) return false;
  const { error: e1 } = await supabase
    .from("ecriture_financiere")
    .update({ note_frais_id: args.noteId, valide: !!ndf.valide })
    .eq("id", args.virementId)
    .is("note_frais_id", null);
  if (e1) return false;
  await supabase.from("note_frais").update({ ecriture_id: args.virementId }).eq("id", args.noteId);
  await supabase.from("justificatif").update({ ecriture_id: args.virementId }).eq("ecriture_id", args.ecritureNdfId);
  await supabase.from("ecriture_facture").update({ ecriture_id: args.virementId }).eq("ecriture_id", args.ecritureNdfId);
  await supabase.from("ecriture_financiere").delete().eq("id", args.ecritureNdfId).is("qonto_transaction_id", null);
  return true;
}

/** Écritures de notes de frais pas encore adossées à un virement, avec le nom du demandeur. */
export async function chargerEcrituresNdf(supabase: Supa, filtre?: { noteId?: string }): Promise<EcritureNdf[]> {
  let q = supabase
    .from("ecriture_financiere")
    .select("id, note_frais_id, montant_ttc, date, statut")
    .not("note_frais_id", "is", null)
    .is("qonto_transaction_id", null)
    .eq("sens", "sortie");
  if (filtre?.noteId) q = q.eq("note_frais_id", filtre.noteId);
  const { data: ecr } = await q;
  const lignes = (ecr ?? []) as Omit<EcritureNdf, "nom">[];
  const noteIds = [...new Set(lignes.map((e) => e.note_frais_id))];
  if (!noteIds.length) return [];
  const { data: notes } = await supabase.from("note_frais").select("id, demandeur_id").in("id", noteIds);
  const membreIds = [...new Set((notes ?? []).map((n) => n.demandeur_id).filter(Boolean) as string[])];
  const { data: membres } = membreIds.length
    ? await supabase.from("membre").select("id, nom").in("id", membreIds)
    : { data: [] as { id: string; nom: string | null }[] };
  const nomDe = new Map((membres ?? []).map((m) => [m.id as string, (m.nom as string | null) ?? null]));
  const demandeurDe = new Map((notes ?? []).map((n) => [n.id as string, n.demandeur_id as string | null]));
  return lignes.map((e) => ({ ...e, nom: nomDe.get(demandeurDe.get(e.note_frais_id) ?? "") ?? null }));
}

/** Après un import Qonto : rattache chaque virement de remboursement à sa note. */
export async function rattacherVirementsNdf(supabase: Supa, virements: Virement[]): Promise<number> {
  const sorties = virements.filter((v) => v.sens === "sortie");
  if (!sorties.length) return 0;
  const candidats = await chargerEcrituresNdf(supabase);
  const pris = new Set<string>();
  let n = 0;
  for (const v of sorties) {
    const c = ecritureNdfPourVirement(v, candidats, pris);
    if (!c) continue;
    pris.add(c.id);
    if (await fusionnerNdfDansVirement(supabase, { virementId: v.id, ecritureNdfId: c.id, noteId: c.note_frais_id })) n++;
  }
  return n;
}
