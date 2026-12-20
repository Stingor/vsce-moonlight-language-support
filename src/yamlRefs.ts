'use strict'

// LES OBJETS ET LES MONSTRES QU'UNE TABLE YAML DU SERVEUR DÉSIGNE :
// `Item: BurningSkin` d'un `quest_db.yml`, `Mob: FIREPIT` de ses cibles.
// Aucune dépendance à vscode.
//
// Une clé ne désigne que ce que le serveur y lit. La liste vient d'un relevé
// de `db/` : chaque clé dont les valeurs sont des noms Aegis, et seulement
// celles-là — `Group`, `Element` ou `Status` y croisent un nom d'objet par
// coïncidence, `Target` vaut `Enemy` dans `skill_db.yml`.
//
// ⚠ UN NOM AEGIS, JAMAIS UN NUMÉRO : les tables YAML désignent par le nom.
// Un nombre derrière une de ces clés est autre chose — `Book: 600` est la
// cadence d'attaque au livre dans `job_stats.yml`.

import { type IdKind } from './idHover'
import { type IdRef } from './idRefs'

export const YAML_ID_KEYS = new Map<string, IdKind>([
  // Gains, coûts et butins : quêtes, groupes, butins des monstres et des cartes.
  ['Item', 'item'],
  // Raffinage, réforme et enchantement.
  ['Material', 'item'], ['BaseItem', 'item'], ['ResultItem', 'item'], ['Enchant', 'item'],
  // Familiers, homoncules, flèches, livres de sorts, styliste.
  ['TameItem', 'item'], ['EggItem', 'item'], ['EquipItem', 'item'], ['FoodItem', 'item'],
  ['Food', 'item'], ['Source', 'item'], ['Book', 'item'], ['RequiredItem', 'item'], ['RequiredItemBox', 'item'],
  // Cibles de quête, invocations, butins de carte.
  ['Mob', 'mob'], ['Monster', 'mob'], ['Default', 'mob']
])

// `  - Item: Red_Potion   # commentaire` : la clé, puis la valeur, entre
// guillemets ou non. Un nom Aegis ne porte ni espace ni `#`.
const KEY_LINE = /^([ \t]*(?:-[ \t]+)?)([A-Za-z]+)([ \t]*:[ \t]*)(["']?)([^\s"'#]*)\4[ \t]*(?:#.*)?$/

// Ce qu'une valeur YAML est d'autre qu'un nom : un nombre, un booléen.
const NOT_A_NAME = /^(?:[0-9]+|true|false|yes|no)$/i

// La valeur de la ligne `[lineStart, lineEnd)`, si sa clé désigne un objet ou un monstre.
function refOfLine (text: string, lineStart: number, lineEnd: number): IdRef | undefined {
  const line = text.slice(lineStart, lineEnd).replace(/\r$/, '')
  const match = KEY_LINE.exec(line)
  if (match === null) return undefined
  const kind = YAML_ID_KEYS.get(match[2])
  const value = match[5]
  if (kind === undefined || value === '' || NOT_A_NAME.test(value)) return undefined
  const start = lineStart + match[1].length + match[2].length + match[3].length + match[4].length
  return { kind, aegis: value, start, end: start + value.length }
}

function lineBounds (text: string, offset: number): [number, number] {
  const start = text.lastIndexOf('\n', offset - 1) + 1
  const newline = text.indexOf('\n', offset)
  return [start, newline === -1 ? text.length : newline]
}

// La désignation sous `offset`, fin comprise : le curseur au bout du nom compte.
export function yamlRefAt (text: string, offset: number): IdRef | undefined {
  const [start, end] = lineBounds(text, offset)
  const ref = refOfLine(text, start, end)
  return ref !== undefined && offset >= ref.start && offset <= ref.end ? ref : undefined
}

export function yamlRefs (text: string): IdRef[] {
  const refs: IdRef[] = []
  let start = 0
  while (start <= text.length) {
    const newline = text.indexOf('\n', start)
    const end = newline === -1 ? text.length : newline
    const ref = refOfLine(text, start, end)
    if (ref !== undefined) refs.push(ref)
    if (newline === -1) break
    start = newline + 1
  }
  return refs
}

// LA PLACE D'UNE VALEUR EN COURS DE FRAPPE : après `Item: `, même vide.
export interface YamlSlot {
  kind: IdKind
  start: number
  end: number
}

export function yamlSlotAt (text: string, offset: number): YamlSlot | undefined {
  const [lineStart, lineEnd] = lineBounds(text, offset)
  const before = text.slice(lineStart, offset)
  const match = /^[ \t]*(?:-[ \t]+)?([A-Za-z]+)[ \t]*:[ \t]*["']?([A-Za-z0-9_]*)$/.exec(before)
  if (match === null) return undefined
  const kind = YAML_ID_KEYS.get(match[1])
  if (kind === undefined) return undefined
  let end = offset
  while (end < lineEnd && /[A-Za-z0-9_]/.test(text[end])) ++end
  return { kind, start: offset - match[2].length, end }
}
