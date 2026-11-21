// Texte compatible avec les polices standard des PDF (Helvetica, encodage WinAnsi).
//
// Le format français des nombres utilise l'espace fine insécable (U+202F) et l'espace
// insécable (U+00A0) : absentes de ces polices, elles s'impriment « / » (« 12/345,67 € »).
// Le signe moins typographique (U+2212) n'y est pas non plus : il s'imprime VIDE, et une
// sortie « − 5,00 € » devenait « 5,00 € ». Tout montant ou texte formaté passe par ici.
import { euros } from "@/lib/format";

export function textePdf(s: string): string {
  return s.replace(/[  ]/g, " ").replace(/−/g, "–");
}

export function eurosPdf(montant: number | string | null | undefined): string {
  return textePdf(euros(Number(montant ?? 0)));
}
