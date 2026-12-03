import Link from "next/link";
import { Card } from "@/components/ui";
import { Field, Select } from "@/components/form";
import { SubmitButton } from "@/components/submit-button";
import { ConfirmButton } from "@/components/confirm-button";
import { Modal, ModalForm } from "@/components/modal";
import { LignesEditor, type BlocData, type SectionData, type RefInfo } from "./lignes-editor";
import { StatutSelect } from "./[id]/statut-select";
import {
  updateRemiseGlobale,
  updateCoefficientDuree,
  duplicerDevis,
  deleteDevis,
  creerAcompteSolde,
} from "./actions";
import { euros, dateFr } from "@/lib/format";
import { montantRemise } from "@/lib/devis";

const round2 = (n: number) => Math.round(n * 100) / 100;
import { BUCKETS, ORDRE_BUCKETS, bucketPour } from "@/lib/devis-buckets";
import type { LignePrestation, PrestationStatut, Devis } from "@/lib/types";

export type TransportRow = {
  id: string;
  devis_id: string | null;
  nb_vehicules: number;
  km: number;
  cout_calcule: number | null;
  vehicule: { nom: string } | null;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function DevisBuilder(props: {
  prestationId: string;
  devis: Devis;
  lignes: LignePrestation[];
  transports: TransportRow[];
  references: { id: string; nom: string; prix_location_jour: number; cout_location_jour: number | null; categorie_id: string | null; est_consommable: boolean }[];
  categories: { id: string; nom: string; ordre: number | null; parent_id?: string | null }[];
  refMap: Map<string, { id: string; nom: string; prix_location_jour: number; cout_location_jour: number | null; categorie_id: string | null; est_consommable: boolean }>;
  vehicules: { id: string; nom: string }[];
  tauxTva: number;
  plusieurs: boolean;
  createur: string | null;
  modificateur: string | null;
  updatedAt: string | null;
  statut: PrestationStatut;
  statutAction: (formData: FormData) => void | Promise<void>;
  nbJoursEvenement: number;
  coefficientAuto: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any;
}) {
  const { prestationId, devis, lignes, transports, references, categories, refMap, tauxTva, plusieurs, createur, modificateur, updatedAt, statut, statutAction, nbJoursEvenement, coefficientAuto, supabase } = props;
  const id = prestationId;

  // Accessoires optionnels disponibles par référence parente
  const parentRefIds = [...new Set(lignes.filter((l) => !l.est_accessoire_auto && l.reference_id).map((l) => l.reference_id as string))];
  const { data: optRulesData } = parentRefIds.length
    ? await supabase
        .from("kit_regle")
        .select("id, reference_parent_id, accessoire:materiel_reference!reference_accessoire_id(id, nom)")
        .eq("obligatoire", false)
        .in("reference_parent_id", parentRefIds)
    : { data: [] };
  type OptRule = { id: string; reference_parent_id: string; accessoire: { id: string; nom: string } | null };
  const optRules = (optRulesData ?? []) as unknown as OptRule[];
  const enfantsDe = (parentId: string) => lignes.filter((l) => l.ligne_parent_id === parentId);
  const optionsPourLigne = (l: LignePrestation): OptRule[] => {
    if (l.est_accessoire_auto || !l.reference_id) return [];
    const dejaAjoutes = new Set(enfantsDe(l.id).map((c) => c.reference_id));
    return optRules.filter((r) => r.reference_parent_id === l.reference_id && r.accessoire && !dejaAjoutes.has(r.accessoire.id));
  };

  // Le devis regroupe le matériel en 4 familles (Lumière & Effets, Son, Structure,
  // Technique) via le classeur partagé (voir src/lib/devis-buckets.ts).
  const catNomById = new Map(categories.map((c) => [c.id, c.nom]));
  const bucketCatId: Record<string, string | undefined> = {
    [BUCKETS.LUM]: categories.find((c) => c.nom === "Lumière & Effets")?.id,
    [BUCKETS.SON]: categories.find((c) => c.nom === "Son")?.id,
    [BUCKETS.STR]: categories.find((c) => c.nom === "Structure & Scène")?.id,
    [BUCKETS.ELEC]: categories.find((c) => c.nom === "Électricité" || c.nom === "Distribution électrique")?.id,
    [BUCKETS.TECH]: categories.find((c) => c.nom === "Technique")?.id,
    [BUCKETS.TRANSPORT]: categories.find((c) => c.nom === "Transport")?.id,
  };
  // Les familles (Lumière, Son, Structure…) organisent une PRESTATION. Sur une vente
  // elles n'ont pas d'objet : on liste le matériel cédé et l'installation d'une traite.
  const estVente = devis.nature === "vente";

  // Sections = les salles du devis (Chapiteau, Salle Lulu…). Un devis sans section
  // garde exactement sa forme d'avant : un seul bloc, sans en-tête de section.
  const { data: sectionsData } = await supabase
    .from("devis_section")
    .select("id, nom, ordre")
    .eq("devis_id", devis.id)
    .order("ordre");
  const sections = (sectionsData ?? []) as { id: string; nom: string; ordre: number }[];

  const ligneData = (l: LignePrestation) => ({
    id: l.id, reference_id: l.reference_id, designation: l.designation, quantite: l.quantite, unite: l.unite,
    prix_unitaire: Number(l.prix_unitaire ?? 0), prix_total: l.prix_total,
    cout_achat_unitaire: l.cout_achat_unitaire,
    remise_type: (l.remise_type as string) ?? "pct", remise_valeur: Number(l.remise_valeur ?? 0),
    est_accessoire_auto: l.est_accessoire_auto,
    ligne_parent_id: l.ligne_parent_id,
    poids_kg: l.poids_kg, puissance_w: l.puissance_w, intensite_a: l.intensite_a, phase: l.phase,
    options: optionsPourLigne(l).map((o) => ({ ruleId: o.id, nom: o.accessoire?.nom ?? "" })),
  });

  // Les blocs d'une section : les mêmes familles qu'avant, appliquées à ses lignes.
  const blocsPour = (ls: LignePrestation[], titreVente: string): BlocData[] => {
    if (estVente) return [{ catId: null, nom: titreVente, lignes: ls.map(ligneData) }];
    const parBucket = new Map<string, LignePrestation[]>();
    for (const l of ls) {
      const b = bucketPour(l.designation, l.categorie_id ? catNomById.get(l.categorie_id) ?? null : null);
      if (!parBucket.has(b)) parBucket.set(b, []);
      parBucket.get(b)!.push(l);
    }
    return ORDRE_BUCKETS.map((b) => ({
      catId: bucketCatId[b] ?? null, nom: b, lignes: (parBucket.get(b) ?? []).map(ligneData),
    }));
  };

  // Catégories proposées dans le formulaire « + Ajouter » = les 4 familles.
  const catsDevis = estVente
    ? []
    : (ORDRE_BUCKETS.map((b) => ({ id: bucketCatId[b] ?? "", nom: b })).filter((c) => c.id) as { id: string; nom: string }[]);

  // Données sérialisables pour l'éditeur client (drag-and-drop + édition inline).
  const sectionsData2: SectionData[] = sections.map((sec) => ({
    id: sec.id,
    nom: sec.nom,
    blocs: blocsPour(lignes.filter((l) => l.section_id === sec.id), ""),
  }));
  // Le bloc sans section ferme la liste : techniciens, transport, tout ce qui ne
  // tient pas dans une salle. Nommé seulement quand des sections existent, sinon
  // on afficherait « Général » sur un devis qui n'a jamais eu de section.
  sectionsData2.push({
    id: null,
    nom: sections.length > 0 ? "Général" : "",
    blocs: blocsPour(
      sections.length > 0 ? lignes.filter((l) => !l.section_id) : lignes,
      "Matériel et installation",
    ),
  });

  // Fiche produit au clic sur une ligne : specs techniques + unités réservées pour l'événement.
  const ligneRefIds = [...new Set(lignes.filter((l) => l.reference_id).map((l) => l.reference_id as string))];
  const [{ data: specsData }, { data: resData }, { data: unitesData }] = ligneRefIds.length
    ? await Promise.all([
        supabase
          .from("materiel_reference")
          .select("id, nom, prefixe_unite, description, puissance_w, intensite_a, phase, connecteurs_puissance, connecteurs_data, poids_kg, dimensions, cout_location_jour, fournisseur, remise_fournisseur_pct, tva_fournisseur_pct")
          .in("id", ligneRefIds),
        supabase
          .from("reservation_unite")
          .select("unite:unite(id, reference_id, numero_serie, numero_interne)")
          .eq("prestation_id", prestationId),
        supabase
          .from("unite")
          .select("id, reference_id, numero_serie, numero_interne, etat")
          .in("reference_id", ligneRefIds)
          .order("created_at"),
      ])
    : [{ data: [] }, { data: [] }, { data: [] }];
  type SpecRow = { id: string; nom: string; prefixe_unite: string | null; description: string | null; puissance_w: number | null; intensite_a: number | null; phase: string | null; connecteurs_puissance: string[] | null; connecteurs_data: string[] | null; poids_kg: number | null; dimensions: string | null; cout_location_jour: number | null; fournisseur: string | null; remise_fournisseur_pct: number | null; tva_fournisseur_pct: number | null };
  const reservesParRef = new Map<string, { id: string; numero_serie: string | null; numero_interne: number | null }[]>();
  for (const r of (resData ?? []) as unknown as { unite: { id: string; reference_id: string; numero_serie: string | null; numero_interne: number | null } | null }[]) {
    const u = r.unite;
    if (!u) continue;
    const arr = reservesParRef.get(u.reference_id) ?? [];
    arr.push({ id: u.id, numero_serie: u.numero_serie, numero_interne: u.numero_interne });
    reservesParRef.set(u.reference_id, arr);
  }
  // Toutes les unités de chaque référence (pas seulement celles réservées) : la fiche
  // doit montrer le parc complet et signaler celles retenues pour cet événement.
  const unitesParRef = new Map<string, { id: string; numero_serie: string | null; numero_interne: number | null; etat: string }[]>();
  for (const u of (unitesData ?? []) as { id: string; reference_id: string; numero_serie: string | null; numero_interne: number | null; etat: string }[]) {
    const arr = unitesParRef.get(u.reference_id) ?? [];
    arr.push({ id: u.id, numero_serie: u.numero_serie, numero_interne: u.numero_interne, etat: u.etat });
    unitesParRef.set(u.reference_id, arr);
  }

  const infosRef: Record<string, RefInfo> = {};
  for (const s of (specsData ?? []) as SpecRow[]) {
    infosRef[s.id] = {
      nom: s.nom, prefixeUnite: s.prefixe_unite, description: s.description,
      puissance_w: s.puissance_w, intensite_a: s.intensite_a, phase: s.phase,
      connecteurs_puissance: s.connecteurs_puissance ?? [], connecteurs_data: s.connecteurs_data ?? [],
      poids_kg: s.poids_kg, dimensions: s.dimensions,
      reserves: reservesParRef.get(s.id) ?? [],
      unites: unitesParRef.get(s.id) ?? [],
      // Sous-location : matériel loué à un fournisseur (coût renseigné au catalogue).
      sousLoc: s.cout_location_jour == null ? null : {
        fournisseur: s.fournisseur,
        coutHt: Number(s.cout_location_jour),
        remisePct: Number(s.remise_fournisseur_pct ?? 0),
        tvaPct: Number(s.tva_fournisseur_pct ?? 20),
      },
    };
  }

  // Coefficient multi-jours appliqué au TOTAL final (coef × total).
  // Une VENTE se facture au prix unitaire : la durée n'a aucun sens, le coefficient
  // est neutralisé quoi qu'il y ait en base.
  const coeff = estVente ? 1 : Number(devis.coefficient_duree ?? 0) > 0 ? Number(devis.coefficient_duree) : 1;

  // Marge sous-location (coût fournisseur et revenu matos externe suivent la durée).
  const coutFournisseurTotal = coeff * lignes.reduce((s, l) => {
    if (!l.reference_id) return s;
    const r = refMap.get(l.reference_id);
    return r?.cout_location_jour != null ? s + Number(r.cout_location_jour) * l.quantite : s;
  }, 0);
  const revenusExterne = coeff * lignes.reduce((s, l) => {
    if (!l.reference_id) return s;
    const r = refMap.get(l.reference_id);
    return r?.cout_location_jour != null ? s + Number(l.prix_total ?? 0) : s;
  }, 0);
  const margeExterne = revenusExterne - coutFournisseurTotal;
  const hasMargeFournisseur = coutFournisseurTotal > 0;

  // Coefficient multi-jours d'abord, remise globale ensuite.
  const sousTotalBrut = lignes.reduce((s, l) => s + Number(l.prix_unitaire ?? 0) * l.quantite, 0);
  const netLignes = lignes.reduce((s, l) => s + Number(l.prix_total ?? 0), 0);
  const transportTotal = transports.reduce((s, t) => s + Number(t.cout_calcule ?? 0), 0);
  const baseGlobale = round2((netLignes + transportTotal) * coeff);
  const remiseGlobale = montantRemise(baseGlobale, devis.remise_globale_type, devis.remise_globale_valeur);
  const sousTotalHT = (sousTotalBrut + transportTotal) * coeff;
  const totalHT = baseGlobale - remiseGlobale;
  const remiseHT = sousTotalHT - totalHT;

  const totalTtc = Math.round(totalHT * (1 + tauxTva / 100) * 100) / 100;

  // Marge d'une vente : ce qu'on paie le matériel face à ce qu'on le revend. Seules
  // les lignes dont le coût est saisi entrent au calcul — les autres sont comptées à
  // part, sinon la marge paraîtrait meilleure qu'elle n'est.
  const lignesChiffrees = lignes.filter((l) => l.cout_achat_unitaire != null);
  const coutAchatTotal = round2(lignesChiffrees.reduce((s, l) => s + Number(l.cout_achat_unitaire) * l.quantite, 0));
  const revenuChiffre = round2(lignesChiffrees.reduce((s, l) => s + Number(l.prix_total ?? 0), 0));
  // La remise globale réduit vraiment l'encaissement : on en impute la part qui revient
  // à ces lignes, sinon la marge serait surévaluée.
  const remisePart = netLignes > 0 ? round2(remiseGlobale * (revenuChiffre / netLignes)) : 0;
  const revenuNetChiffre = round2(revenuChiffre - remisePart);
  const margeVente = round2(revenuNetChiffre - coutAchatTotal);
  const sansCout = lignes.filter((l) => l.cout_achat_unitaire == null).length;

  return (
    <div className="lg:flex lg:items-start lg:gap-6">
      {/* Colonne principale : catégories + transport + remise + marge */}
      <div className="min-w-0 flex-1 space-y-6">
        {estVente && (
          <p className="rounded-lg border border-border bg-surface px-3 py-2 text-xs text-muted">
            Devis de <strong className="text-foreground">vente</strong> — prix unitaires, sans coefficient
            de durée. Pense à sortir les unités vendues de l&apos;inventaire après livraison.
          </p>
        )}
        {/* Catégories pré-placées — éditeur avec drag-and-drop + édition inline */}
        <LignesEditor prestationId={id} devisId={devis.id} sections={sectionsData2} references={references} categories={catsDevis} arbreCategories={categories} vente={estVente} infosRef={infosRef} />

        {/* Remise globale */}
        <section>
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted">Remise globale</h2>
          <Card className="p-4">
            <form action={updateRemiseGlobale.bind(null, devis.id)} className="grid gap-3 sm:grid-cols-4 sm:items-end">
              <Select label="Type" name="remise_globale_type" defaultValue={devis.remise_globale_type}
                options={[{ value: "pct", label: "%" }, { value: "montant", label: "€" }]} />
              <Field label="Valeur" name="remise_globale_valeur" type="number" step="0.01" defaultValue={devis.remise_globale_valeur} />
              <Field label="Libellé (optionnel)" name="remise_globale_libelle" defaultValue={devis.remise_globale_libelle ?? ""} placeholder="Remise fidélité…" />
              <div><SubmitButton>Appliquer</SubmitButton></div>
            </form>
          </Card>
        </section>

        {!estVente && (
          <>
        {/* Durée / coefficient multi-jours */}
        <section>
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted">Durée (tarif multi-jours)</h2>
          <Card className="p-4">
            <form action={updateCoefficientDuree.bind(null, devis.id)} className="grid gap-3 sm:grid-cols-4 sm:items-end">
              <Field
                label="Coefficient"
                name="coefficient_duree"
                type="number"
                step="0.01"
                defaultValue={devis.coefficient_duree ?? coefficientAuto}
                className="sm:col-span-1"
              />
              <div className="sm:col-span-2 text-xs text-muted">
                Multiplie les lignes avant la remise globale (la remise se déduit du montant obtenu).{" "}
                <span className="text-foreground">Événement sur {nbJoursEvenement} jour{nbJoursEvenement > 1 ? "s" : ""}</span> → coefficient suggéré{" "}
                <span className="font-medium text-foreground">×{coefficientAuto}</span>.
                {devis.coefficient_duree != null && Number(devis.coefficient_duree) !== coefficientAuto && (
                  <span className="ml-1 text-amber-600 dark:text-amber-500">(valeur personnalisée)</span>
                )}
              </div>
              <div><SubmitButton>Appliquer</SubmitButton></div>
            </form>
          </Card>
        </section>
          </>
        )}

        {/* Marge d'une vente — interne, rien de tout ceci ne part au client. */}
        {estVente && (
          <section>
            <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted">Marge</h2>
            <Card className="p-5">
              {lignesChiffrees.length === 0 ? (
                <p className="text-sm text-muted">
                  Saisis le coût d&apos;achat dans la colonne « Coût » pour voir la marge.
                </p>
              ) : (
                <div className="space-y-1 text-sm">
                  <div className="flex justify-between"><span className="text-muted">Prix de vente</span><span>{euros(revenuChiffre)}</span></div>
                  {remisePart > 0 && (
                    <div className="flex justify-between"><span className="text-muted">Remise globale (part)</span><span className="text-red-600">− {euros(remisePart)}</span></div>
                  )}
                  <div className="flex justify-between"><span className="text-muted">Coût d&apos;achat</span><span className="text-red-600">− {euros(coutAchatTotal)}</span></div>
                  <div className="mt-2 flex justify-between border-t border-border pt-2 font-bold">
                    <span>Marge brute</span>
                    <span className={margeVente >= 0 ? "text-green-700" : "text-red-600"}>
                      {margeVente >= 0 ? "+" : ""}{euros(margeVente)}
                      {revenuNetChiffre > 0 && <span className="ml-2 text-xs font-normal text-muted">({Math.round((margeVente / revenuNetChiffre) * 100)} %)</span>}
                    </span>
                  </div>
                </div>
              )}
              {/* Un chiffre partiel doit dire qu'il est partiel. */}
              {lignesChiffrees.length > 0 && sansCout > 0 && (
                <p className="mt-3 border-t border-border pt-2 text-xs text-muted">
                  {sansCout === 1
                    ? "Une ligne n'a pas de coût saisi : elle reste hors de ce calcul."
                    : `${sansCout} lignes n'ont pas de coût saisi : elles restent hors de ce calcul.`}
                </p>
              )}
            </Card>
          </section>
        )}

        {/* Marge sous-location */}
        {hasMargeFournisseur && (
          <section>
            <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted">Marge sous-location</h2>
            <Card className="p-5">
              <div className="space-y-1 text-sm">
                <div className="flex justify-between"><span className="text-muted">Revenu client (matos externe)</span><span>{euros(revenusExterne)}</span></div>
                <div className="flex justify-between"><span className="text-muted">Coût fournisseur</span><span className="text-red-600">− {euros(coutFournisseurTotal)}</span></div>
                <div className="mt-2 flex justify-between border-t border-border pt-2 font-bold">
                  <span>Marge brute sous-location</span>
                  <span className={margeExterne >= 0 ? "text-green-700" : "text-red-600"}>
                    {margeExterne >= 0 ? "+" : ""}{euros(margeExterne)}
                    {revenusExterne > 0 && <span className="ml-2 text-xs font-normal text-muted">({Math.round((margeExterne / revenusExterne) * 100)} %)</span>}
                  </span>
                </div>
              </div>
            </Card>
          </section>
        )}
      </div>

      {/* Colonne droite : récapitulatif (statut, nom, totaux, actions) — collant */}
      <aside className="mt-4 space-y-3 lg:mt-0 lg:w-64 lg:shrink-0 lg:sticky lg:top-24">
        <Card className="p-4">
          <label className="mb-1 block text-xs font-medium text-muted">Statut de l&apos;événement</label>
          <StatutSelect action={statutAction} statut={statut} />
        </Card>

        <Card className="p-4">
          <div className="space-y-1 text-sm">
            {coeff !== 1 && <div className="flex justify-between text-muted"><span>Coeff. multi-jours</span><span>×{coeff}</span></div>}
            <div className="flex justify-between"><span className="text-muted">Sous-total HT</span><span>{euros(sousTotalHT)}</span></div>
            {remiseHT > 0 && <div className="flex justify-between text-muted"><span>Remise HT</span><span>− {euros(remiseHT)}</span></div>}
            <div className="mt-1 flex justify-between border-t border-border pt-1.5 text-base font-bold"><span>Total HT</span><span>{euros(totalHT)}</span></div>
            {tauxTva > 0 && <div className="flex justify-between text-muted"><span>TVA {tauxTva} %</span><span>{euros(Math.round(totalHT * tauxTva) / 100)}</span></div>}
            <div className="flex justify-between font-semibold"><span>Total TTC</span><span>{euros(totalTtc)}</span></div>
            <div className="mt-1 flex justify-between border-t border-border pt-1.5 font-bold">
              <span className="flex items-center gap-1">Gain net{coutFournisseurTotal > 0 && <span className="text-[10px] font-normal text-muted" title="Total HT − coûts de sous-location">(hors sous-loc.)</span>}</span>
              <span className={totalHT - coutFournisseurTotal >= 0 ? "text-green-700 dark:text-green-400" : "text-red-600"}>{euros(totalHT - coutFournisseurTotal)}</span>
            </div>
          </div>
        </Card>

        <div className="space-y-2">
          <Link href={`/prestations/${id}/document?devis=${devis.id}&type=${devis.type}`} className="block w-full rounded-lg bg-primary px-3 py-2 text-center text-sm font-semibold text-primary-foreground hover:opacity-90">
            {devis.type === "facture" ? "Facture" : "Devis"} (PDF) →
          </Link>
          <form action={duplicerDevis.bind(null, devis.id)}>
            <button className="w-full rounded-lg border border-border px-3 py-2 text-sm hover:bg-background" title="Dupliquer ce devis">Dupliquer</button>
          </form>
          <Modal trigger={<>Découper (acompte + solde)</>} title="Découper en acompte + solde" triggerClassName="block w-full rounded-lg border border-border px-3 py-2 text-center text-sm hover:bg-background">
            <ModalForm action={creerAcompteSolde.bind(null, devis.id)} className="space-y-3">
              <p className="text-sm text-muted">
                Crée <span className="font-medium text-foreground">deux factures</span> à partir de ce document :
                une facture d&apos;acompte (à régler avant la presta pour bloquer le matériel) et une facture de solde.
              </p>
              <Field label="Pourcentage d'acompte (%)" name="acompte_pct" type="number" step="1" defaultValue={30} />
              <SubmitButton>Créer les 2 factures</SubmitButton>
            </ModalForm>
          </Modal>
          {plusieurs && (
            <form action={deleteDevis.bind(null, devis.id, undefined)}>
              <ConfirmButton confirm="Supprimer ce devis et ses lignes ?" className="w-full rounded-lg border border-border px-3 py-2 text-sm text-red-600 hover:bg-background">Supprimer</ConfirmButton>
            </form>
          )}
        </div>

        {(createur || modificateur) && (
          <p className="px-1 text-xs text-muted">
            {createur && <>Créé par <span className="font-medium">{createur}</span></>}
            {modificateur && updatedAt && (<>{createur ? " · " : ""}Modifié le {dateFr(updatedAt)} par <span className="font-medium">{modificateur}</span></>)}
          </p>
        )}
      </aside>
    </div>
  );
}
