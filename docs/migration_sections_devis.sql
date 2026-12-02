-- Sections de devis (salles) — Déjà Vu
-- Une section regroupe des lignes. Ce n'est PAS une ligne : ni quantité, ni prix.
-- Un devis sans section se comporte exactement comme avant (section_id NULL).

create table if not exists devis_section (
  id uuid primary key default uuid_generate_v4(),
  devis_id uuid not null references devis(id) on delete cascade,
  nom text not null,
  ordre integer not null default 0,
  created_at timestamptz default now()
);

create index if not exists devis_section_devis_idx on devis_section(devis_id, ordre);

alter table devis_section enable row level security;
create policy authenticated_all on devis_section for all to authenticated using (true) with check (true);

-- Supprimer une section ne supprime pas ses lignes : elles retombent dans « Général ».
alter table ligne_prestation
  add column if not exists section_id uuid references devis_section(id) on delete set null;

create index if not exists ligne_prestation_section_idx on ligne_prestation(section_id);

-- ---------------------------------------------------------------------------
-- Reprise des deux devis « Weiet 2027 », qui simulaient les salles avec des
-- lignes de titre sans prix (ordre 100 / 200 / 300).
-- ---------------------------------------------------------------------------

insert into devis_section (devis_id, nom, ordre) values
  ('f07853a7-962d-41b8-a34e-c074d093fa4b', 'Chapiteau',  1),
  ('f07853a7-962d-41b8-a34e-c074d093fa4b', 'Salle Lulu', 2),
  ('4ce092ca-c063-4148-93cc-5dbe37b9c098', 'Chapiteau',  1),
  ('4ce092ca-c063-4148-93cc-5dbe37b9c098', 'Salle Lulu', 2);

-- 101-199 = Chapiteau, 201-299 = Salle Lulu, le reste (400, NULL) = Général.
update ligne_prestation l
set section_id = s.id
from devis_section s
where s.devis_id = l.devis_id
  and l.devis_id in ('f07853a7-962d-41b8-a34e-c074d093fa4b', '4ce092ca-c063-4148-93cc-5dbe37b9c098')
  and (
    (s.nom = 'Chapiteau'  and l.ordre between 101 and 199) or
    (s.nom = 'Salle Lulu' and l.ordre between 201 and 299)
  );

-- Aucune ligne n'était rattachée aux lignes de titre ; la remise à NULL est
-- défensive, au cas où la reprise serait rejouée sur un autre jeu de données.
update ligne_prestation set ligne_parent_id = null
where ligne_parent_id in (
  select id from ligne_prestation
  where devis_id in ('f07853a7-962d-41b8-a34e-c074d093fa4b', '4ce092ca-c063-4148-93cc-5dbe37b9c098')
    and prix_unitaire is null
    and designation in ('CHAPITEAU', 'SALLE LULU', 'CERCLE')
);

-- Les lignes de contournement n'ont plus d'objet. Pas de section « Cercle » :
-- elle n'a jamais eu de ligne.
delete from ligne_prestation
where devis_id in ('f07853a7-962d-41b8-a34e-c074d093fa4b', '4ce092ca-c063-4148-93cc-5dbe37b9c098')
  and prix_unitaire is null
  and designation in ('CHAPITEAU', 'SALLE LULU', 'CERCLE');
