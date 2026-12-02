// Assemblage du contenu d'un devis/facture (données + totaux), partagé entre la page,
// l'émission (archivage PDF) et la route de téléchargement PDF.
import type { SupabaseClient } from "@supabase/supabase-js";
import { calculerTotaux, type RemiseType } from "@/lib/devis";
import { ORDRE_BUCKETS, bucketPour } from "@/lib/devis-buckets";
import type { ParametresEntreprise } from "@/lib/types";

export type DocLigne = {
  id: string;
  designation: string | null;
  quantite: number;
  unite: string | null;
  prix_unitaire: number | null;
  prix_total: number | null;
  remise_type: string | null;
  remise_valeur: number;
  categorie_id: string | null;
  reference_id: string | null;
  /** Accessoire rattaché à une autre ligne (pieds d'un praticable, élingue d'une lyre…). */
  ligne_parent_id: string | null;
  /** Section (salle) du devis. NULL = bloc général, en fin de document. */
  section_id?: string | null;
};

/**
 * Une section du document : une salle, avec ses familles et son sous-total.
 *
 * `nom` vide = le bloc général (ce qui n'appartient à aucune salle, et le cas d'un
 * devis sans aucune section, qui doit rendre exactement comme avant).
 */
export type DocSection = {
  nom: string;
  groupes: { nom: string; items: DocLigne[] }[];
  sousTotal: number;
};

export type DocContenu = {
  ent: ParametresEntreprise | null;
  client: { nom: string; adresse: string | null } | null;
  prestationNom: string;
  /** Document découpé par salle. Toujours au moins une entrée. */
  sections: DocSection[];
  /** Toutes familles confondues, sections aplaties — pour les contrôles globaux. */
  groupes: { nom: string; items: DocLigne[] }[];
  transportTotal: number;
  coefficientDuree: number;
  surchargeDuree: number;
  totaux: { sousTotalHT: number; remiseHT: number; totalHT: number };
  tva: { taux: number; montant: number; totalTtc: number };
};

export async function assemblerContenuDocument(
  supabase: SupabaseClient,
  devisId: string,
): Promise<DocContenu | null> {
  const { data: devisData } = await supabase
    .from("devis")
    .select("prestation_id, nom, remise_globale_type, remise_globale_valeur, coefficient_duree, nature")
    .eq("id", devisId)
    .single();
  if (!devisData) return null;
  const devis = devisData as {
    prestation_id: string;
    nom: string | null;
    remise_globale_type: RemiseType;
    remise_globale_valeur: number;
    coefficient_duree: number | null;
  };

  const [{ data: prest }, { data: lignesData }, { data: cats }, { data: transports }, { data: entData }] =
    await Promise.all([
      supabase.from("prestation").select("nom, client(nom, adresse)").eq("id", devis.prestation_id).single(),
      supabase.from("ligne_prestation").select("*, reference:materiel_reference(est_groupe)").eq("devis_id", devisId).order("created_at"),
      supabase.from("categorie").select("id, nom, parent_id, ordre"),
      supabase.from("transport").select("cout_calcule").eq("devis_id", devisId),
      supabase.from("parametres_entreprise").select("*").limit(1).maybeSingle(),
    ]);
  if (!prest) return null;

  const prestation = prest as unknown as {
    nom: string;
    client: { nom: string; adresse: string | null } | null;
  };
  const brut = (lignesData ?? []) as (DocLigne & { reference: { est_groupe: boolean } | null })[];
  // Le détail d'un ENSEMBLE ne regarde pas le client : on facture « Pack 12 tubes LED »,
  // pas les 12 tubes. Les accessoires ordinaires (pieds d'un praticable) restent visibles.
  const lignesGroupe = new Set(brut.filter((l) => l.reference?.est_groupe).map((l) => l.id));
  const visibles = brut.filter((l) => !l.ligne_parent_id || !lignesGroupe.has(l.ligne_parent_id));
  // Les accessoires suivent immédiatement la ligne qui les entraîne : sans ce tri, les
  // 4 pieds d'un praticable se retrouvent n'importe où dans la liste.
  const enfants = new Map<string, DocLigne[]>();
  for (const l of visibles) {
    if (!l.ligne_parent_id) continue;
    const arr = enfants.get(l.ligne_parent_id) ?? [];
    arr.push(l);
    enfants.set(l.ligne_parent_id, arr);
  }
  const lignes: DocLigne[] = [];
  for (const l of visibles) {
    if (l.ligne_parent_id) continue;
    lignes.push(l);
    for (const e of enfants.get(l.id) ?? []) lignes.push(e);
  }
  // Accessoires dont le parent a disparu : on ne les perd pas.
  for (const l of visibles) {
    if (l.ligne_parent_id && !lignes.some((x) => x.id === l.id)) lignes.push(l);
  }
  // Regroupement en 4 familles (Lumière & Effets / Son / Structure / Technique),
  // cohérent avec le constructeur — voir src/lib/devis-buckets.ts.
  type CatRow = { id: string; nom: string; parent_id: string | null; ordre: number | null };
  const catById = new Map((cats ?? []).map((c) => [c.id, c as CatRow]));
  const transportTotal = (transports ?? []).reduce((s, t) => s + Number(t.cout_calcule ?? 0), 0);
  // Une vente se facture au prix unitaire : pas de durée, donc pas de coefficient,
  // et pas de ligne « Location sur plusieurs jours » sur le document.
  const estVente = (devis as { nature?: string }).nature === "vente";
  const coefficientDuree = estVente
    ? 1
    : Number(devis.coefficient_duree ?? 0) > 0 ? Number(devis.coefficient_duree) : 1;
  const totaux = calculerTotaux({
    lignes,
    transportTotal,
    remiseGlobaleType: devis.remise_globale_type,
    remiseGlobaleValeur: Number(devis.remise_globale_valeur ?? 0),
    coefficientDuree,
  });
  const materielBrut1j = lignes.reduce((s, l) => s + Number(l.prix_unitaire ?? 0) * l.quantite, 0);
  const surchargeDuree = Math.round((materielBrut1j + transportTotal) * (coefficientDuree - 1) * 100) / 100;
  const ent = entData as ParametresEntreprise | null;
  const taux = Number(ent?.taux_tva ?? 0);
  const montant = Math.round(totaux.totalHT * (taux / 100) * 100) / 100;

  // Les familles organisent une PRESTATION : lumière, son, structure, technique.
  // Une vente cède des objets, elle n'a pas de plan de scène — le document les
  // liste d'une traite, comme le constructeur.
  const faireGroupes = (ls: DocLigne[]): { nom: string; items: DocLigne[] }[] => {
    if (estVente) return ls.length ? [{ nom: "", items: ls }] : [];
    const g = new Map<string, DocLigne[]>();
    for (const l of ls) {
      const nom = bucketPour(l.designation, l.categorie_id ? catById.get(l.categorie_id)?.nom ?? null : null);
      if (!g.has(nom)) g.set(nom, []);
      g.get(nom)!.push(l);
    }
    return ORDRE_BUCKETS.filter((b) => g.has(b)).map((nom) => ({ nom, items: g.get(nom)! }));
  };
  // Le sous-total d'une salle additionne les montants de la colonne « Montant HT »,
  // donc le brut : c'est la même base que le sous-total du pied de document.
  const brutDe = (ls: DocLigne[]) =>
    Math.round(ls.reduce((t, l) => t + Number(l.prix_unitaire ?? 0) * l.quantite, 0) * 100) / 100;

  // Sections (salles) du devis, dans leur ordre. Le bloc sans section ferme toujours
  // le document : il porte les techniciens, le transport, ce qui n'est d'aucune salle.
  const { data: sectionsData } = await supabase
    .from("devis_section")
    .select("id, nom, ordre")
    .eq("devis_id", devisId)
    .order("ordre");
  const sectionsRows = (sectionsData ?? []) as { id: string; nom: string; ordre: number }[];

  const sections: DocSection[] = [];
  if (sectionsRows.length > 0) {
    for (const sr of sectionsRows) {
      const ls = lignes.filter((l) => l.section_id === sr.id);
      sections.push({ nom: sr.nom, groupes: faireGroupes(ls), sousTotal: brutDe(ls) });
    }
    const reste = lignes.filter((l) => !l.section_id);
    if (reste.length > 0) sections.push({ nom: "", groupes: faireGroupes(reste), sousTotal: brutDe(reste) });
  } else {
    // Devis sans section : une seule section anonyme → rendu identique à avant.
    sections.push({ nom: "", groupes: faireGroupes(lignes), sousTotal: brutDe(lignes) });
  }
  const groupes = sections.flatMap((sec) => sec.groupes);

  return {
    ent,
    client: prestation.client ?? null,
    prestationNom:
      devis.nom && devis.nom !== "Devis" && devis.nom !== "Facture" && devis.nom !== prestation.nom
        ? `${prestation.nom} — ${devis.nom}`
        : prestation.nom,
    sections,
    groupes,
    transportTotal,
    coefficientDuree,
    surchargeDuree,
    totaux,
    tva: { taux, montant, totalTtc: Math.round((totaux.totalHT + montant) * 100) / 100 },
  };
}
