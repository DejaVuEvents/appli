"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Card } from "@/components/ui";
import { Modal, ModalForm, ModalCancelButton } from "@/components/modal";
import { LigneForm } from "./ligne-form";
import { SubmitButton } from "@/components/submit-button";
import { Field } from "@/components/form";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { IconHorsCatalogue } from "@/components/icons";
import { SousLocationBadge } from "@/components/sous-location-badge";
import { euros } from "@/lib/format";
import { ETAT_LABELS, type EtatUnite } from "@/lib/types";
import { addLigne, setLigneInline, deleteLigne, reordonnerLignes, ajouterAccessoireOptionnel, lierLigneAuCatalogue, setSpecsLigne, ajouterSection, renommerSection, supprimerSection, deplacerSection } from "./actions";
import { nomUnite } from "@/lib/unite";

export type LigneData = {
  id: string; reference_id: string | null; designation: string | null; quantite: number; unite: string | null;
  prix_unitaire: number; prix_total: number | null; remise_type: string; remise_valeur: number;
  /** Vente : ce qu'on paie le matériel. Interne, jamais sur le document client. */
  cout_achat_unitaire?: number | null;
  est_accessoire_auto: boolean; ligne_parent_id?: string | null;
  poids_kg?: number | null; puissance_w?: number | null; intensite_a?: number | null; phase?: string | null;
  options: { ruleId: string; nom: string }[];
};
export type BlocData = { catId: string | null; nom: string; lignes: LigneData[] };
/**
 * Une section du devis : typiquement une salle. `id` à null = bloc « Général »,
 * qui ferme la liste et recueille ce qui n'appartient à aucune salle.
 */
export type SectionData = { id: string | null; nom: string; blocs: BlocData[] };
export type RefInfo = {
  nom: string; description: string | null;
  /** Nom court des unités (« Laser »), pour les désigner « Laser 3 ». */
  prefixeUnite?: string | null;
  puissance_w: number | null; intensite_a: number | null; phase: string | null;
  connecteurs_puissance: string[]; connecteurs_data: string[];
  poids_kg: number | null; dimensions: string | null;
  reserves: { id: string; numero_serie: string | null; numero_interne: number | null }[];
  /** Parc complet de la référence, états compris. */
  unites?: { id: string; numero_serie: string | null; numero_interne: number | null; etat: string }[];
  /** Renseigné quand le matériel est loué à un fournisseur (sous-location). */
  sousLoc?: { fournisseur: string | null; coutHt: number; remisePct: number; tvaPct: number } | null;
};
type Ref = { id: string; nom: string; prix_location_jour: number; cout_location_jour: number | null; categorie_id: string | null; est_consommable: boolean };
type Cat = { id: string; nom: string; ordre?: number | null };

// Masque les petites flèches +/− natives des champs numériques (affichage plus léger).
const NO_SPIN = "[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:m-0";

export function LignesEditor({ prestationId, devisId, sections, references, categories, arbreCategories, vente, infosRef }: {
  prestationId: string; devisId: string; sections: SectionData[]; references: Ref[]; categories: Cat[]; arbreCategories?: Cat[]; vente?: boolean; infosRef: Record<string, RefInfo>;
}) {
  const router = useRouter();
  const [, start] = useTransition();
  const [dragId, setDragId] = useState<string | null>(null);
  const [dragCat, setDragCat] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const [overCat, setOverCat] = useState<string | null>(null);
  const dragRef = useRef<{ id: string; cat: string } | null>(null);
  const overRef = useRef<string | null>(null); // dernière ligne survolée (id) pendant le drag
  const overCatRef = useRef<string | null>(null); // catégorie survolée (déplacement entre catégories)
  const posRef = useRef<{ x: number; y: number } | null>(null); // dernière position pointeur (auto-scroll)
  const rafRef = useRef<number | null>(null);
  const [remiseOpen, setRemiseOpen] = useState<Set<string>>(new Set());
  const [delId, setDelId] = useState<string | null>(null);

  // Auto-scroll de la fenêtre quand on glisse une ligne près du haut/bas de l'écran.
  const autoScrollTick = () => {
    const pos = posRef.current;
    if (!dragRef.current || !pos) { rafRef.current = null; return; }
    const EDGE = 90, MAX = 20;
    const h = window.innerHeight;
    let dy = 0;
    if (pos.y < EDGE) dy = -Math.ceil(((EDGE - pos.y) / EDGE) * MAX);
    else if (pos.y > h - EDGE) dy = Math.ceil(((pos.y - (h - EDGE)) / EDGE) * MAX);
    if (dy !== 0) {
      window.scrollBy(0, dy);
      const el = document.elementFromPoint(pos.x, pos.y)?.closest("[data-ligne]") as HTMLElement | null;
      const o = el?.getAttribute("data-ligne") ?? null;
      const c = el?.getAttribute("data-cat") ?? overCatRef.current;
      overRef.current = o; overCatRef.current = c;
      setOverId(o); setOverCat(c);
    }
    rafRef.current = requestAnimationFrame(autoScrollTick);
  };
  const stopAutoScroll = () => {
    if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null; posRef.current = null;
  };

  const inline = (ligneId: string, champ: string, valeur: string | number) => {
    const fd = new FormData(); fd.set("champ", champ); fd.set("valeur", String(valeur));
    start(async () => { await setLigneInline(prestationId, ligneId, fd); router.refresh(); });
  };

  // Un bloc est l'intersection d'une SECTION et d'une FAMILLE : sa clé porte les deux,
  // sinon « Son » du Chapiteau et « Son » de la Salle Lulu seraient la même cible.
  const SEP = "::";
  const blocKey = (secId: string | null, catId: string | null) => `${secId ?? "__gen"}${SEP}${catId ?? "__divers"}`;
  const tousBlocs = sections.flatMap((sec) =>
    sec.blocs.map((b) => ({ secId: sec.id, catId: b.catId, key: blocKey(sec.id, b.catId), lignes: b.lignes })),
  );

  // Drag & drop : réordonnancement DANS une catégorie et déplacement ENTRE catégories.
  // Détection par rectangles (fiable, sans scintillement) via listeners globaux.
  const onDown = (e: React.PointerEvent, id: string, cat: string) => {
    e.preventDefault(); e.stopPropagation();
    dragRef.current = { id, cat }; overRef.current = id; overCatRef.current = cat;
    setDragId(id); setDragCat(cat); setOverCat(cat);
    posRef.current = { x: e.clientX, y: e.clientY };

    // Cible : la ligne sous le pointeur (toutes catégories), sinon la catégorie survolée
    // (permet de déposer dans une catégorie vide ou sous sa dernière ligne).
    const cibleSousPointeur = (x: number, y: number): { ligne: string | null; cat: string | null } => {
      const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-ligne]"));
      for (const row of rows) {
        const r = row.getBoundingClientRect();
        if (y >= r.top && y <= r.bottom && x >= r.left && x <= r.right) {
          return { ligne: row.getAttribute("data-ligne"), cat: row.getAttribute("data-cat") };
        }
      }
      const blocsEl = Array.from(document.querySelectorAll<HTMLElement>("[data-bloc]"));
      for (const b of blocsEl) {
        const r = b.getBoundingClientRect();
        if (y >= r.top && y <= r.bottom && x >= r.left && x <= r.right) {
          return { ligne: null, cat: b.getAttribute("data-bloc") };
        }
      }
      return { ligne: null, cat: null };
    };

    const move = (ev: PointerEvent) => {
      if (!dragRef.current) return;
      posRef.current = { x: ev.clientX, y: ev.clientY };
      const c = cibleSousPointeur(ev.clientX, ev.clientY);
      overRef.current = c.ligne;
      overCatRef.current = c.cat;
      setOverId(c.ligne);
      setOverCat(c.cat);
    };

    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      stopAutoScroll();
      const d = dragRef.current;
      const over = overRef.current;
      const overCatFinal = overCatRef.current;
      dragRef.current = null; overRef.current = null; overCatRef.current = null;
      setDragId(null); setDragCat(null); setOverId(null); setOverCat(null);
      if (!d || !overCatFinal) return;
      if (over === d.id) return; // déposé sur lui-même

      const blocCible = tousBlocs.find((b) => b.key === overCatFinal);
      if (!blocCible) return;
      const bloc = blocCible;
      const [secSource] = d.cat.split(SEP);
      const changeCategorie = overCatFinal !== d.cat;
      const changeSection = (bloc.secId ?? "__gen") !== secSource;

      // Ordre cible : on retire la ligne de son bloc et on l'insère dans la cible.
      const idsCible = bloc.lignes.map((l) => l.id).filter((x) => x !== d.id);
      const pos = over ? idsCible.indexOf(over) : -1;
      if (pos >= 0) idsCible.splice(pos, 0, d.id); else idsCible.push(d.id);

      // Renumérotation GLOBALE (tous blocs, toutes sections) → pas de collision d'ordre.
      const ordreGlobal = tousBlocs.flatMap((b) =>
        b.key === overCatFinal ? idsCible : b.lignes.map((l) => l.id).filter((x) => x !== d.id),
      );

      start(async () => {
        await reordonnerLignes(prestationId, ordreGlobal, {
          categorieId: changeCategorie ? bloc.catId ?? null : undefined,
          sectionId: changeSection ? bloc.secId ?? null : undefined,
          ligneDeplacee: changeCategorie || changeSection ? d.id : undefined,
        });
        router.refresh();
      });
    };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    if (rafRef.current == null) rafRef.current = requestAnimationFrame(autoScrollTick);
  };

  const InlineNum = ({ l, champ, val, w, step = "0.01", suffix, placeholder }: { l: LigneData; champ: string; val: number | null; w: string; step?: string; suffix?: string; placeholder?: string }) => (
    <span className="inline-flex items-center gap-0.5">
      <input
        key={`${l.id}-${champ}-${val}`}
        type="number" step={step} min="0" inputMode="decimal" defaultValue={val ?? ""} placeholder={placeholder}
        onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
        onBlur={(e) => { const t = e.target.value.trim(); const v = t === "" ? 0 : Number(t.replace(",", ".")); if (v !== (val ?? 0)) inline(l.id, champ, v); }}
        className={`${w} ${NO_SPIN} rounded-md border border-transparent bg-transparent px-1.5 py-0.5 text-right text-sm hover:border-border focus:border-primary focus:bg-background focus:outline-none`}
      />
      {suffix && <span className="text-xs text-muted">{suffix}</span>}
    </span>
  );

  return (
    <>
      <ConfirmDialog open={delId !== null} message="Supprimer cette ligne ?" confirmLabel="Supprimer" danger
        onCancel={() => setDelId(null)}
        onConfirm={() => { const x = delId; setDelId(null); if (x) start(async () => { await deleteLigne(prestationId, x); router.refresh(); }); }} />

      <section className="space-y-6">
        {sections.map((sec) => {
          const sousTotal = sec.blocs.reduce(
            (t, b) => t + b.lignes.reduce((x, l) => x + Number(l.prix_total ?? 0), 0), 0,
          );
          return (
            <div key={sec.id ?? "__gen"} className="space-y-3">
              {/* En-tête de section — absent sur un devis qui n'a aucune salle. */}
              {sec.nom ? (
                <div className="flex items-center gap-2 border-b-2 border-border pb-1.5">
                  <h2 className="min-w-0 flex-1 truncate text-base font-bold">{sec.nom}</h2>
                  {sec.id && (
                    <>
                      <form action={deplacerSection.bind(null, prestationId, devisId, sec.id, "haut")}>
                        <button className="rounded px-1 text-muted hover:text-foreground" title="Monter">↑</button>
                      </form>
                      <form action={deplacerSection.bind(null, prestationId, devisId, sec.id, "bas")}>
                        <button className="rounded px-1 text-muted hover:text-foreground" title="Descendre">↓</button>
                      </form>
                      <Modal trigger={<>Renommer</>} title="Renommer la section"
                        triggerClassName="rounded px-1.5 text-xs text-muted hover:text-foreground">
                        <ModalForm action={renommerSection.bind(null, prestationId, sec.id)} className="space-y-3">
                          <Field label="Nom de la section" name="nom" defaultValue={sec.nom} required />
                          <div className="flex items-center gap-3"><SubmitButton>Enregistrer</SubmitButton><ModalCancelButton /></div>
                        </ModalForm>
                      </Modal>
                      <Modal trigger={<>✕</>} title={`Supprimer « ${sec.nom} »`}
                        triggerClassName="rounded px-1.5 text-muted hover:text-red-600">
                        <ModalForm action={supprimerSection.bind(null, prestationId, sec.id)} className="space-y-3">
                          <p className="text-sm">Que faire de ses {sec.blocs.reduce((t, b) => t + b.lignes.length, 0)} ligne(s) ?</p>
                          <div className="flex flex-col gap-2">
                            <button name="mode" value="general" className="rounded-lg border border-border px-3 py-2 text-sm hover:bg-background">
                              Les garder dans Général
                            </button>
                            <button name="mode" value="lignes" className="rounded-lg border border-border px-3 py-2 text-sm text-red-600 hover:bg-background">
                              Les supprimer avec la section
                            </button>
                          </div>
                          <ModalCancelButton />
                        </ModalForm>
                      </Modal>
                    </>
                  )}
                </div>
              ) : null}
              {sec.blocs.map((b) => {
          const total = b.lignes.reduce((s, l) => s + Number(l.prix_total ?? 0), 0);
          return (
            <div
              key={blocKey(sec.id, b.catId)}
              data-bloc={blocKey(sec.id, b.catId)}
              className={`rounded-xl transition-colors ${dragId && overCat === blocKey(sec.id, b.catId) && overCat !== dragCat ? "bg-primary/5 ring-1 ring-dashed ring-primary/40" : ""}`}
            >
              <h3 className="mb-1 text-sm font-semibold">{b.nom}{b.lignes.length > 0 && <span className="text-muted"> · {euros(total)}</span>}</h3>
              {b.lignes.length > 0 && (
                <Card className="mb-2 divide-y divide-border overflow-hidden">
                  {/* En-têtes de colonnes */}
                  <div className="flex items-center gap-2 bg-surface/50 px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-muted">
                    <span className="w-4 shrink-0" />
                    <span className="min-w-0 flex-1">Désignation</span>
                    <span className="w-16 shrink-0 text-right">Qté</span>
                    {vente && <span className="w-20 shrink-0 text-right">Coût</span>}
                    <span className="w-24 shrink-0 text-right">{vente ? "Vente" : "P.U. HT"}</span>
                    <span className="w-24 shrink-0 text-right">Total</span>
                    <span className="w-16 shrink-0" />
                  </div>
                  {b.lignes.map((l) => {
                    const remiseVisible = remiseOpen.has(l.id) || l.remise_valeur > 0;
                    return (
                      <div key={l.id} data-ligne={l.id} data-cat={blocKey(sec.id, b.catId)}
                        className={`${dragId === l.id ? "opacity-40" : ""} ${overId === l.id && dragId && dragId !== l.id ? "bg-primary/10 ring-1 ring-inset ring-primary" : ""}`}>
                        <div className="group flex items-center gap-2 px-2 py-1.5">
                          {/* Poignée (visible au survol ; toujours visible sur tactile) */}
                          <button type="button" onPointerDown={(e) => onDown(e, l.id, blocKey(sec.id, b.catId))}
                            className="w-4 shrink-0 cursor-grab touch-none text-center text-muted opacity-0 transition-opacity hover:text-foreground active:cursor-grabbing group-hover:opacity-100 [@media(hover:none)]:opacity-100" title="Déplacer" aria-label="Déplacer">⠿</button>
                          {/* Désignation — cliquable pour la fiche produit si liée au catalogue */}
                          {/* Toute la ligne ouvre la fiche : caractéristiques et unités si elle
                              est reliée au catalogue, rattachement à faire sinon. */}
                          <span className="flex min-w-0 flex-1 items-center gap-1.5 text-sm">
                            <Modal
                              trigger={<span className="block truncate">{l.designation}</span>}
                              title={l.designation ?? "Ligne du devis"}
                              triggerTitle="Voir la fiche"
                              triggerClassName="min-w-0 max-w-full text-left hover:text-primary"
                              panelClassName="max-w-lg"
                            >
                              {l.reference_id && infosRef[l.reference_id] ? (
                                <FicheProduit info={infosRef[l.reference_id]} unitePrefix={`/u/`} />
                              ) : (
                                <LierAuCatalogue prestationId={prestationId} ligne={l} references={references} />
                              )}
                            </Modal>
                            {l.est_accessoire_auto && <span className="shrink-0 text-xs text-muted">(accessoire)</span>}
                            {l.reference_id && infosRef[l.reference_id]?.sousLoc && (
                              <SousLocationBadge sl={infosRef[l.reference_id].sousLoc!} quantite={l.quantite} />
                            )}
                            {/* Hors catalogue ne veut rien dire sur une vente :
                                une cession ne réserve ni unité ni plan technique. */}
                            {!l.reference_id && !vente && (
                              <IconHorsCatalogue className="h-3.5 w-3.5 shrink-0 text-amber-600" aria-label="Hors catalogue" />
                            )}
                          </span>
                          {/* Qté (pas de 1) */}
                          <span className="flex w-16 shrink-0 justify-end"><InlineNum l={l} champ="quantite" val={l.quantite} w="w-12" step="1" /></span>
                          {/* Coût d'achat — vente seulement, et jamais sur le document client */}
                          {vente && (
                            <span className="flex w-20 shrink-0 items-center justify-end">
                              <InlineNum l={l} champ="cout_achat_unitaire" val={l.cout_achat_unitaire ?? null} w="w-14" placeholder="—" />
                            </span>
                          )}
                          {/* P.U. HT */}
                          <span className="flex w-24 shrink-0 items-center justify-end"><InlineNum l={l} champ="prix_unitaire" val={l.prix_unitaire} w="w-16" suffix="€" /></span>
                          {/* Total */}
                          <span className="w-24 shrink-0 text-right text-sm font-medium tabular-nums">{euros(l.prix_total)}</span>
                          {/* Actions : remise / suppression */}
                          <span className="flex w-16 shrink-0 items-center justify-end gap-1.5">
                            <button type="button" title="Remise" onClick={() => setRemiseOpen((p) => { const n = new Set(p); if (n.has(l.id)) n.delete(l.id); else n.add(l.id); return n; })}
                              className={`rounded px-1 text-xs ${remiseVisible ? "text-primary" : "text-muted hover:text-foreground"}`}>%</button>
                            <button type="button" onClick={() => setDelId(l.id)} className="text-muted opacity-0 transition-opacity hover:text-red-600 group-hover:opacity-100 [@media(hover:none)]:opacity-100" title="Supprimer">✕</button>
                          </span>
                        </div>
                        {/* Remise — ligne dédiée en dessous, indentée */}
                        {remiseVisible && (
                          <div className="flex items-center gap-1.5 pb-1.5 pl-9 text-xs text-muted">
                            <span>Remise</span>
                            <input key={`${l.id}-rem-${l.remise_valeur}`} type="number" step="0.01" min="0" inputMode="decimal" defaultValue={l.remise_valeur}
                              onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                              onBlur={(e) => { const v = Number(e.target.value.replace(",", ".")); if (v !== l.remise_valeur) inline(l.id, "remise_valeur", v); }}
                              className={`w-16 ${NO_SPIN} rounded-md border border-border bg-background px-1.5 py-0.5 text-right text-xs focus:border-primary focus:outline-none`} />
                            <select defaultValue={l.remise_type} onChange={(e) => inline(l.id, "remise_type", e.target.value)}
                              className="rounded-md border border-border bg-background px-1 py-0.5 text-xs">
                              <option value="pct">%</option>
                              <option value="montant">€</option>
                            </select>
                            <button type="button" title="Supprimer la remise"
                              onClick={() => { if (l.remise_valeur !== 0) inline(l.id, "remise_valeur", 0); setRemiseOpen((p) => { const n = new Set(p); n.delete(l.id); return n; }); }}
                              className="text-muted hover:text-red-600">✕</button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </Card>
              )}
              {/* Accessoires optionnels des lignes */}
              {b.lignes.some((l) => l.options.length > 0) && (
                <div className="mb-2 flex flex-wrap items-center gap-1.5">
                  {b.lignes.flatMap((l) => l.options.map((o) => (
                    <form key={`${l.id}-${o.ruleId}`} action={ajouterAccessoireOptionnel.bind(null, prestationId, devisId, l.id, o.ruleId)}>
                      <button className="rounded-full border border-border px-2 py-0.5 text-xs hover:bg-background">+ {o.nom}</button>
                    </form>
                  )))}
                </div>
              )}
              <Modal trigger={<>+ Ajouter un élément</>} title={`Ajouter — ${b.nom}`}
                triggerClassName="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-border py-2.5 text-sm text-muted hover:border-primary hover:text-primary">
                <LigneForm action={addLigne.bind(null, prestationId, devisId)} references={references} categories={categories} arbreCategories={arbreCategories} vente={vente} defaultCategorieId={b.catId ?? undefined} sectionId={sec.id} />
              </Modal>
            </div>
          );
              })}
              {sec.nom ? (
                <div className="flex justify-end border-t border-border pt-1.5 text-sm">
                  <span className="text-muted">Sous-total {sec.nom}</span>
                  <span className="ml-3 font-semibold tabular-nums">{euros(sousTotal)}</span>
                </div>
              ) : null}
            </div>
          );
        })}

        {/* Une section n'est pas une ligne : elle n'a ni quantité ni prix. */}
        <Modal trigger={<>+ Ajouter une section</>} title="Nouvelle section"
          triggerClassName="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-border py-2.5 text-sm text-muted hover:border-primary hover:text-primary">
          <ModalForm action={ajouterSection.bind(null, prestationId, devisId)} className="space-y-3">
            <Field label="Nom de la section" name="nom" placeholder="Chapiteau, Salle Lulu…" required />
            <div className="flex items-center gap-3"><SubmitButton>Créer</SubmitButton><ModalCancelButton /></div>
          </ModalForm>
        </Modal>
      </section>
    </>
  );
}

/** Fiche produit affichée au clic sur une ligne : specs techniques + unités réservées pour l'événement. */
function FicheProduit({ info, unitePrefix }: { info: RefInfo; unitePrefix: string }) {
  const specs: { label: string; valeur: string }[] = [];
  if (info.puissance_w != null) specs.push({ label: "Consommation", valeur: `${info.puissance_w} W` });
  if (info.intensite_a != null) specs.push({ label: "Intensité", valeur: `${info.intensite_a} A${info.phase ? ` (${info.phase})` : ""}` });
  else if (info.phase) specs.push({ label: "Phase", valeur: info.phase });
  if (info.poids_kg != null) specs.push({ label: "Poids", valeur: `${info.poids_kg} kg` });
  if (info.dimensions) specs.push({ label: "Dimensions", valeur: info.dimensions });
  if (info.connecteurs_puissance.length) specs.push({ label: "Connecteurs puissance", valeur: info.connecteurs_puissance.join(", ") });
  if (info.connecteurs_data.length) specs.push({ label: "Connecteurs data", valeur: info.connecteurs_data.join(", ") });

  return (
    <div className="space-y-4 text-sm">
      {info.description && <p className="text-muted">{info.description}</p>}

      {specs.length > 0 ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
          {specs.map((s) => (
            <div key={s.label} className="contents">
              <dt className="text-muted">{s.label}</dt>
              <dd className="font-medium">{s.valeur}</dd>
            </div>
          ))}
        </dl>
      ) : (
        !info.description && <p className="text-muted">Aucune caractéristique technique renseignée.</p>
      )}

      <div>
        <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">
          Unités associées{info.unites?.length ? ` (${info.unites.length})` : ""}
        </div>
        {info.unites && info.unites.length > 0 ? (
          <div className="divide-y divide-border rounded-lg border border-border">
            {info.unites.map((u) => {
              const reservee = info.reserves.some((r) => r.id === u.id);
              return (
                <div key={u.id} className="flex items-center gap-2 px-2.5 py-1.5 text-xs">
                  <Link href={`${unitePrefix}${u.id}`} className="min-w-0 flex-1 truncate hover:underline">
                    {nomUnite({ ...u, reference: { nom: info.nom, prefixe_unite: info.prefixeUnite ?? null } })}
                  </Link>
                  <span className="shrink-0 text-muted">{ETAT_LABELS[u.etat as EtatUnite] ?? u.etat}</span>
                  {reservee && (
                    <span className="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 font-medium text-primary">
                      réservée
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-xs text-muted">Aucune unité enregistrée au catalogue pour cette référence.</p>
        )}
        {info.unites && info.unites.length > 0 && info.reserves.length === 0 && (
          <p className="mt-1.5 text-xs text-muted">
            Aucune n&apos;est réservée pour cet événement — vérifie la disponibilité et les dates.
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * Contenu affiché quand on ouvre une ligne saisie librement : explication de ce qu'elle
 * empêche, et choix de la référence catalogue à lui associer.
 */
function LierAuCatalogue({
  prestationId,
  ligne,
  references,
}: {
  prestationId: string;
  ligne: LigneData;
  references: Ref[];
}) {
  const [q, setQ] = useState("");
  const recherche = q.trim().toLowerCase();
  // Sans recherche, on propose les références dont le nom reprend des mots de la désignation.
  const mots = (ligne.designation ?? "").toLowerCase().split(/[^a-zà-ÿ0-9]+/).filter((m) => m.length > 3);
  const retenues = recherche
    ? references.filter((r) => r.nom.toLowerCase().includes(recherche))
    : references.filter((r) => mots.some((m) => r.nom.toLowerCase().includes(m)));
  // Notre parc d'un côté, la sous-location de l'autre : la distinction change le coût.
  const aNous = retenues.filter((r) => r.cout_location_jour == null).slice(0, 40);
  const externes = retenues.filter((r) => r.cout_location_jour != null).slice(0, 40);

  const groupe = (titre: string, refs: Ref[]) =>
    refs.length === 0 ? null : (
      <div key={titre}>
        <div className="sticky top-0 bg-surface px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">
          {titre} ({refs.length})
        </div>
        {refs.map((r) => (
          <button
            key={r.id}
            type="submit"
            name="reference_id"
            value={r.id}
            className="flex w-full items-center justify-between gap-3 border-t border-border px-3 py-2 text-left text-sm hover:bg-background"
          >
            <span className="min-w-0 truncate">{r.nom}</span>
            <span className="shrink-0 text-xs text-muted">{euros(r.prix_location_jour)}/j</span>
          </button>
        ))}
      </div>
    );

  return (
    <div>
      <p className="mb-3 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-300">
        <IconHorsCatalogue className="mt-0.5 h-4 w-4 shrink-0" />
        <span>
          Ligne saisie librement, sans référence derrière : elle n&apos;apparaît ni dans le plan de
          levage, ni dans le plan électrique, et ne réserve aucune unité.
        </span>
      </p>
      <p className="mb-3 text-sm text-muted">
        Choisis la référence correspondante — la désignation et le prix de la ligne ne changent pas.
      </p>
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Rechercher dans le catalogue…"
        autoFocus
        className="mb-3 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
      />
      <ModalForm action={lierLigneAuCatalogue.bind(null, prestationId, ligne.id)}>
        <div className="max-h-64 overflow-y-auto rounded-lg border border-border">
          {aNous.length === 0 && externes.length === 0 && (
            <p className="px-3 py-4 text-sm text-muted">
              {recherche ? "Aucune référence trouvée." : "Aucune correspondance évidente — tape pour chercher."}
            </p>
          )}
          {groupe("Notre matériel", aNous)}
          {groupe("Sous-location", externes)}
        </div>
      </ModalForm>

      {/* À défaut de référence : saisie directe des specs qui alimentent les plans */}
      <details className="mt-4 border-t border-border pt-4">
        <summary className="cursor-pointer text-sm font-medium">
          Pas de référence correspondante ? Saisir le poids et l&apos;électricité
        </summary>
        <p className="mb-3 mt-2 text-sm text-muted">
          Ces valeurs suffisent à faire entrer la ligne dans le plan de levage et le plan
          électrique, sans passer par le catalogue.
        </p>
        <ModalForm action={setSpecsLigne.bind(null, prestationId, ligne.id)} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Poids unitaire (kg)</span>
              <input type="number" step="0.01" name="poids_kg" defaultValue={ligne.poids_kg ?? ""} className={CHAMP} />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Consommation (W)</span>
              <input type="number" step="0.01" name="puissance_w" defaultValue={ligne.puissance_w ?? ""} className={CHAMP} />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Intensité (A)</span>
              <input type="number" step="0.01" name="intensite_a" defaultValue={ligne.intensite_a ?? ""} className={CHAMP} />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Phase</span>
              <select name="phase" defaultValue={ligne.phase ?? ""} className={CHAMP}>
                <option value="">—</option>
                <option value="mono">Monophasé</option>
                <option value="tri">Triphasé</option>
              </select>
            </label>
          </div>
          <div className="flex items-center gap-3">
            <SubmitButton>Enregistrer les specs</SubmitButton>
            <ModalCancelButton />
          </div>
        </ModalForm>
      </details>
    </div>
  );
}

const CHAMP = "w-full rounded-lg border border-border bg-background px-3 py-2 text-sm";
