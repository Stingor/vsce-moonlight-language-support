'use strict'

// « CONVERTIR EN MESITEMCELL » : le nom d'un objet écrit en clair dans un
// dialogue devient un appel `mesitemcell(Objet)`, qui l'affiche avec son
// icône et le rend cliquable. Aucune dépendance à vscode.
//
// L'objet se cherche d'abord dans le script lui-même : le nom écrit dans un
// `mes` est presque toujours celui d'un objet qu'un `countitem`, un `delitem`
// ou un `getitem` voisin désigne. Le plus proche l'emporte.

import { type DbEntry } from './idHover'
import { type StringRegion, contentOf } from './lexer'

// Plus court, un nom contenu dans un autre ne dit plus rien (« Ore » dans « Oridecon Ore »).
const MIN_CONTAINED_LENGTH = 4

export const enum NameMatch {
  None = 0,
  // L'un contient l'autre : « Potion » et « Red Potion ».
  Contained = 1,
  // Au pluriel : « Jellopies », « Apples ».
  Plural = 2,
  Exact = 3
}

// Sans casse, sans accents, sans ponctuation, espaces réduites.
export function normalizeName (name: string): string {
  return name.normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

// Les singuliers possibles d'un nom anglais ou français au pluriel.
function singulars (name: string): string[] {
  const forms: string[] = []
  if (name.endsWith('ies')) forms.push(name.slice(0, -3) + 'y')
  if (name.endsWith('es')) forms.push(name.slice(0, -2))
  if (/[sx]$/.test(name)) forms.push(name.slice(0, -1))
  return forms
}

export function nameMatch (selected: string, itemName: string): NameMatch {
  const a = normalizeName(selected)
  const b = normalizeName(itemName)
  if (a === '' || b === '') return NameMatch.None
  if (a === b) return NameMatch.Exact
  if (singulars(a).includes(b)) return NameMatch.Plural
  const shorter = a.length < b.length ? a : b
  const longer = a.length < b.length ? b : a
  if (shorter.length >= MIN_CONTAINED_LENGTH && ` ${longer} `.includes(` ${shorter} `)) return NameMatch.Contained
  return NameMatch.None
}

export interface ItemCandidate {
  entry: DbEntry
  // Distance, en caractères, entre la sélection et la désignation dans le script.
  distance: number
}

export interface RankedCandidate extends ItemCandidate {
  match: NameMatch
}

// Les objets du script dont le nom répond à la sélection : meilleure
// correspondance d'abord, puis le plus proche. Un objet désigné plusieurs fois
// ne compte qu'une fois, à sa distance la plus courte.
export function rankCandidates (selected: string, candidates: ItemCandidate[]): RankedCandidate[] {
  const best = new Map<number, RankedCandidate>()
  for (const candidate of candidates) {
    const match = Math.max(nameMatch(selected, candidate.entry.name), nameMatch(selected, candidate.entry.aegis.replace(/_/g, ' ')))
    if (match === NameMatch.None) continue
    const known = best.get(candidate.entry.id)
    if (known === undefined || match > known.match || (match === known.match && candidate.distance < known.distance)) {
      best.set(candidate.entry.id, { ...candidate, match })
    }
  }
  return [...best.values()].sort((x, y) => y.match !== x.match ? y.match - x.match : x.distance - y.distance)
}

// Un seul candidat sûr : le meilleur, s'il est exact ou au pluriel et que
// personne ne le vaut à égalité. Sinon, c'est au joueur de choisir.
export function confidentChoice (ranked: RankedCandidate[]): RankedCandidate | undefined {
  const [first, second] = ranked
  if (first === undefined || first.match < NameMatch.Plural) return undefined
  if (second !== undefined && second.match === first.match && second.distance === first.distance) return undefined
  return first
}

export interface Replacement {
  start: number
  end: number
  text: string
}

// LE REMPLACEMENT DE LA SÉLECTION `[start, end)` PAR L'APPEL `call`.
//
// Au milieu d'une chaîne, le texte se coupe : `"Il faut " + mesitemcell(X) + " ici"`.
// Au ras d'un guillemet, la moitié vide disparaît : `mesitemcell(X) + " ici"`.
// Une chaîne entière, guillemets compris, devient l'appel seul.
// Rien hors d'une chaîne fermée : il n'y a pas de texte à couper.
export function replacementFor (string: StringRegion, start: number, end: number, call: string): Replacement | undefined {
  if (!string.closed || start >= end) return undefined
  if (start === string.start && end === string.end) return { start, end, text: call }
  const content = contentOf(string)
  if (start < content.start || end > content.end) return undefined
  const atOpening = start === content.start
  const atClosing = end === content.end
  // Le guillemet voisin tombe avec la moitié vide qu'il fermait.
  const from = atOpening ? string.start : start
  const to = atClosing ? string.end : end
  const text = `${atOpening ? '' : '" + '}${call}${atClosing ? '' : ' + "'}`
  return { start: from, end: to, text }
}
