'use strict'

// « CONVERTIR EN MESITEMCELL » ET « EN MESMOBLINK » : le nom d'un objet ou
// d'un monstre écrit en clair dans un dialogue devient un appel
// `mesitemcell(Objet)` ou `mesmoblink(MOB_X)`, qui le rend cliquable en jeu.
// Aucune dépendance à vscode.
//
// L'entrée se cherche d'abord dans le script lui-même : le nom écrit dans un
// `mes` est presque toujours celui qu'un `countitem`, un `delitem`, un
// `monster` voisin désigne. Le plus proche l'emporte.

import { type DbEntry } from './idHover'
import { type StringRegion, contentOf } from './lexer'

// Plus court, un nom contenu dans un autre ne dit plus rien (« Ore » dans
// « Oridecon Ore ») ; un mot en commun non plus (« of », « the », « de »).
const MIN_CONTAINED_LENGTH = 4

export const enum NameMatch {
  None = 0,
  // Un mot en commun : le dialogue dit « Burning Insect Shells » d'un objet
  // que la table nomme « Burning Bug Skin ».
  SharedWord = 1,
  // L'un contient l'autre : « Potion » et « Red Potion ».
  Contained = 2,
  // Au pluriel : « Jellopies », « Apples ».
  Plural = 3,
  Exact = 4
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

// Deux mots de même sens, à la marque du pluriel près.
function sameWord (a: string, b: string): boolean {
  return a === b || singulars(a).includes(b) || singulars(b).includes(a)
}

// Le nombre de mots de `a` que `b` porte aussi, parmi ceux assez longs pour dire quelque chose.
export function sharedWords (a: string, b: string): number {
  const others = normalizeName(b).split(' ').filter(word => word.length >= MIN_CONTAINED_LENGTH)
  return normalizeName(a).split(' ')
    .filter(word => word.length >= MIN_CONTAINED_LENGTH && others.some(other => sameWord(word, other))).length
}

export function nameMatch (selected: string, itemName: string): NameMatch {
  const a = normalizeName(selected)
  const b = normalizeName(itemName)
  if (a === '' || b === '') return NameMatch.None
  // Les mots soudés comptent comme séparés : « Firebugs » est le « Fire Bug » de la table.
  const joinedA = a.replace(/ /g, '')
  const joinedB = b.replace(/ /g, '')
  if (joinedA === joinedB) return NameMatch.Exact
  if (singulars(joinedA).includes(joinedB)) return NameMatch.Plural
  const shorter = a.length < b.length ? a : b
  const longer = a.length < b.length ? b : a
  if (shorter.length >= MIN_CONTAINED_LENGTH && ` ${longer} `.includes(` ${shorter} `)) return NameMatch.Contained
  if (sharedWords(a, b) > 0) return NameMatch.SharedWord
  return NameMatch.None
}

export interface ItemCandidate {
  entry: DbEntry
  // Distance, en caractères, entre la sélection et la désignation dans le script.
  distance: number
}

export interface RankedCandidate extends ItemCandidate {
  match: NameMatch
  // Mots communs à la sélection et au nom : départage deux correspondances partielles.
  shared: number
}

// Le nom Aegis lu comme un nom : `Red_Potion` → « Red Potion », `BurningSkin` → « Burning Skin ».
function aegisWords (aegis: string): string {
  return aegis.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2')
}

// Les entrées du script dont le nom répond à la sélection : meilleure
// correspondance d'abord, puis le plus de mots communs, puis le plus proche.
// Une entrée désignée plusieurs fois ne compte qu'une fois, à sa distance la
// plus courte.
export function rankCandidates (selected: string, candidates: ItemCandidate[]): RankedCandidate[] {
  const best = new Map<number, RankedCandidate>()
  for (const candidate of candidates) {
    const aegis = aegisWords(candidate.entry.aegis)
    const match = Math.max(nameMatch(selected, candidate.entry.name), nameMatch(selected, aegis))
    if (match === NameMatch.None) continue
    const shared = Math.max(sharedWords(selected, candidate.entry.name), sharedWords(selected, aegis))
    const known = best.get(candidate.entry.id)
    if (known === undefined || match > known.match || (match === known.match && candidate.distance < known.distance)) {
      best.set(candidate.entry.id, { ...candidate, match, shared })
    }
  }
  return [...best.values()].sort((x, y) =>
    y.match !== x.match ? y.match - x.match : y.shared !== x.shared ? y.shared - x.shared : x.distance - y.distance)
}

// À égalité de nom, une désignation ce facteur de fois plus loin appartient à
// un autre passage du script.
const CLEAR_LEAD_FACTOR = 4

// Le premier l'emporte sur le second, qui le vaut par le nom, par la seule distance.
function clearlyCloser (first: RankedCandidate, second: RankedCandidate): boolean {
  if (second.match !== first.match || second.shared !== first.shared) return true
  return second.distance >= first.distance * CLEAR_LEAD_FACTOR && second.distance > first.distance
}

// Un seul candidat sûr : le meilleur, s'il est exact ou au pluriel et que
// personne ne le vaut à égalité. Sinon, c'est au joueur de choisir.
//
// Dans le script, une entrée suffit même par un mot, si elle est SEULE à
// répondre ou si la suivante qui la vaut est bien plus loin : le dialogue
// parle de ce que le `delitem` voisin retire, sous un autre nom. Dans toute
// la table, un mot commun ne désigne rien.
export function confidentChoice (ranked: RankedCandidate[], fromScript = false): RankedCandidate | undefined {
  const [first, second] = ranked
  if (first === undefined) return undefined
  if (fromScript && (second === undefined || clearlyCloser(first, second))) return first
  if (first.match < NameMatch.Plural) return undefined
  if (second !== undefined && second.match === first.match && second.distance === first.distance) return undefined
  return first
}

// LE CHOIX ENTRE LE SCRIPT ET TOUTE LA TABLE.
//
// Le nom exact (ou au pluriel) du script d'abord, puis celui de la table, puis
// seulement un mot commun dans le script. Le dialogue peut parler d'un monstre
// que le script ne désigne pas, la chasse étant dans quest_db : « Fire
// Frilldoras » à côté d'un `monster` « Fire Sandman » n'est pas ce dernier
// pour un mot partagé, quand la table porte un « Fire Frilldora ».
export function chooseCandidate (inScript: RankedCandidate[], inTable: RankedCandidate[]): RankedCandidate | undefined {
  const fromScript = confidentChoice(inScript, true)
  if (fromScript !== undefined && fromScript.match >= NameMatch.Plural) return fromScript
  return confidentChoice(inTable) ?? fromScript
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
