'use strict'

// LES BULLES DE QUÊTE D'UN PNJ : `questinfo( QTYPE_…, QMARK_…, "condition" );`.
// Où elles sont, ce qu'elles disent, leurs fautes, et où en poser une.
// Aucune dépendance à vscode.
//
// ⚠ LE SERVEUR S'ARRÊTE À LA PREMIÈRE CONDITION VRAIE du PNJ, dans l'ordre des
// appels (`pc_show_questinfo`) : l'ordre des lignes est une priorité.

import { type Region, type Regions, type StringRegion, contentOf } from './lexer'
import { type ParsedScript } from './npcSyntax'
import {
  ABSENT, type Names, type ParsedCondition, type Requirements, describeExpression, implies, neverTrue,
  parseCondition, requirementsOf
} from './questCondition'
import { type Block, type CheckProblem, blankRegions, blocksOf } from './scriptChecks'

export interface QuestInfo extends Region {
  // Les arguments tels qu'écrits, et leur place : icône, marque, condition.
  args: Region[]
  // Le bloc du PNJ, dans `blocksOf`.
  block: Block
  // Deux appels de même portée s'exécutent toujours l'un et l'autre ; vide
  // quand un `if` sans accolades en garde un.
  scope: string
  // La condition écrite en toutes lettres ; rien quand elle est absente ou calculée.
  condition?: Region
  // Les chaînes de l'argument de condition, même calculé.
  strings: StringRegion[]
}

export const ICONS: Array<{ constant: string, label: string }> = [
  { constant: 'QTYPE_QUEST', label: '! Quête' },
  { constant: 'QTYPE_QUEST2', label: '? Quête' },
  { constant: 'QTYPE_DAILYQUEST', label: 'Quotidienne' },
  { constant: 'QTYPE_CLICKME', label: 'Click Me' },
  { constant: 'QTYPE_JOB', label: '! Métier' },
  { constant: 'QTYPE_JOB2', label: '? Métier' },
  { constant: 'QTYPE_JOBQUEST', label: 'Quête de métier' },
  { constant: 'QTYPE_EVENT', label: '! Événement' },
  { constant: 'QTYPE_EVENT2', label: '? Événement' },
  { constant: 'QTYPE_EVENT3', label: '! Événement (autre dessin)' },
  { constant: 'QTYPE_JUMPING_PORING', label: 'Poring sauteur' }
]

export const MARKS: Array<{ constant: string, label: string }> = [
  { constant: 'QMARK_NONE', label: 'sans marque' },
  { constant: 'QMARK_YELLOW', label: 'marque jaune' },
  { constant: 'QMARK_GREEN', label: 'marque verte' },
  { constant: 'QMARK_PURPLE', label: 'marque violette' }
]

const CALL = /(?<![A-Za-z0-9_])questinfo(?![A-Za-z0-9_])/g

// La fin de l'instruction, et les virgules de son premier niveau.
function readArguments (blank: string, from: number, limit: number): { args: Region[], end: number } | undefined {
  let end = from
  while (end < limit && blank[end] !== ';') ++end
  if (end >= limit) return undefined
  let start = from
  let stop = end
  while (start < stop && /\s/.test(blank[start])) ++start
  while (stop > start && /\s/.test(blank[stop - 1])) --stop
  // Les parenthèses de l'appel, si elles l'entourent tout entier.
  if (blank[start] === '(') {
    let depth = 0
    let close = start
    for (; close < stop; ++close) {
      if (blank[close] === '(') ++depth
      else if (blank[close] === ')' && --depth === 0) break
    }
    if (close === stop - 1) { ++start; --stop }
  }
  const args: Region[] = []
  let depth = 0
  let first = start
  const push = (to: number): void => {
    let a = first
    let b = to
    while (a < b && /\s/.test(blank[a])) ++a
    while (b > a && /\s/.test(blank[b - 1])) --b
    args.push({ start: a, end: b })
  }
  for (let i = start; i < stop; ++i) {
    const c = blank[i]
    if (c === '(' || c === '[') ++depth
    else if (c === ')' || c === ']') --depth
    else if (c === ',' && depth === 0) { push(i); first = i + 1 }
  }
  push(stop)
  return { args, end: end + 1 }
}

const LABEL_LINE = /^[ \t]*[A-Za-z_][A-Za-z0-9_]*:(?!:)/gm

function scopeOf (blank: string, block: Block, at: number): string {
  let before = at - 1
  while (before >= block.start && /\s/.test(blank[before])) --before
  if (!/[;{}:]/.test(blank[before] ?? '')) return ''
  const opened: number[] = []
  for (let i = block.start; i < at; ++i) {
    if (blank[i] === '{') opened.push(i)
    else if (blank[i] === '}') opened.pop()
  }
  let label = -1
  for (const match of blank.slice(block.start, at).matchAll(LABEL_LINE)) label = match.index ?? -1
  return `${label}:${opened[opened.length - 1] ?? -1}`
}

export function questInfosOf (text: string, regions: Regions, script: ParsedScript): QuestInfo[] {
  if (!text.includes('questinfo')) return []
  const blank = blankRegions(text, regions)
  const blocks = blocksOf(text, script)
  const found: QuestInfo[] = []
  for (const match of blank.matchAll(CALL)) {
    const start = match.index ?? 0
    const block = blocks.find(candidate => candidate.hasCode && start >= candidate.start && start < candidate.end)
    if (block === undefined) continue
    const read = readArguments(blank, start + match[0].length, block.end)
    if (read === undefined) continue
    const argument = read.args[2]
    const strings = argument === undefined
      ? []
      : regions.strings.filter(string => string.start >= argument.start && string.end <= argument.end)
    const whole = strings.length === 1 && strings[0].closed &&
      /^[(\s]*$/.test(blank.slice(argument.start, strings[0].start)) && /^[)\s]*$/.test(blank.slice(strings[0].end, argument.end))
    found.push({
      start,
      end: read.end,
      args: read.args,
      block,
      scope: scopeOf(blank, block, start),
      condition: whole ? contentOf(strings[0]) : undefined,
      strings
    })
  }
  return found
}

// La condition telle que le serveur la lit, longueur gardée : `\"` devient
// un guillemet précédé d'une espace.
export function conditionText (text: string, condition: Region): string {
  return text.slice(condition.start, condition.end).replace(/\\"/g, ' "')
}

const parsed = (text: string, info: QuestInfo): ParsedCondition | undefined =>
  info.condition !== undefined ? parseCondition(conditionText(text, info.condition)) : undefined

// ── LE TEXTE ET LES RÉGIONS OÙ LES CONDITIONS SE LISENT COMME DU CODE ───────
//
// Une quête ou un objet cité dans une condition se survole, se complète et se
// vérifie comme dans le reste du script.
export function exposeConditions (text: string, regions: Regions, infos: QuestInfo[]): { blank: string, regions: Regions } {
  const blank = blankRegions(text, regions)
  const exposed = new Set(infos.flatMap(info => info.strings.map(string => string.start)))
  if (exposed.size === 0) return { blank, regions }
  const chars = blank.split('')
  const strings: StringRegion[] = []
  for (const string of regions.strings) {
    if (!exposed.has(string.start)) { strings.push(string); continue }
    const content = contentOf(string)
    const source = text.slice(content.start, content.end)
    for (let i = 0; i < source.length; ++i) chars[content.start + i] = source[i]
    // Un nom entre `\"` redevient une chaîne, guillemets exclus de son contenu.
    for (const match of source.matchAll(/\\"([^"\\]*)\\"/g)) {
      const from = content.start + (match.index ?? 0)
      const inner = { start: from + 1, end: from + match[0].length - 1, closed: true }
      for (let i = from; i < from + match[0].length; ++i) chars[i] = ' '
      chars[inner.start] = '"'
      chars[inner.end - 1] = '"'
      strings.push(inner)
    }
  }
  return { blank: chars.join(''), regions: { comments: regions.comments, strings } }
}

// ── LA LECTURE EN CLAIR ─────────────────────────────────────────────────────

export function describeQuestInfo (text: string, info: QuestInfo, names: Names): string {
  const written = (index: number): string => info.args[index] !== undefined ? text.slice(info.args[index].start, info.args[index].end) : ''
  const icon = ICONS.find(candidate => candidate.constant === written(0))?.label ?? written(0)
  const mark = MARKS.find(candidate => candidate.constant === (written(1) !== '' ? written(1) : 'QMARK_NONE'))?.label ?? written(1)
  const head = `${icon}, ${mark}`
  if (info.args[2] === undefined) return `${head} : toujours`
  const condition = parsed(text, info)
  if (condition === undefined) return `${head} : condition calculée`
  return `${head} : ${condition.ok ? describeExpression(condition.expression, names) : 'condition illisible'}`
}

// ── LES FAUTES ──────────────────────────────────────────────────────────────

const lineOf = (text: string, offset: number): number => text.slice(0, offset).split('\n').length

// `timed` : la quête a un délai dans la table. Sans la table, rien n'en est dit.
export function checkQuestInfos (text: string, regions: Regions, infos: QuestInfo[], timed: (id: number) => boolean): CheckProblem[] {
  const problems: CheckProblem[] = []
  const known: Array<{ info: QuestInfo, needs: Requirements }> = []
  for (const info of infos) {
    const always = info.args[2] === undefined
    const condition = parsed(text, info)
    if (condition !== undefined && info.condition !== undefined && !condition.ok) {
      const at = Math.min(info.condition.start + condition.error.at, Math.max(info.condition.end - 1, info.condition.start))
      problems.push({ start: at, end: at + 1, severity: 'error', message: `Condition illisible : ${condition.error.message}. Le serveur ne posera pas cette bulle.` })
      continue
    }
    if (!always && condition === undefined) continue
    const needs = condition?.ok === true ? requirementsOf(condition.expression) : { quests: new Map(), others: new Set<string>() }
    const where = info.condition ?? { start: info.start, end: info.start + 'questinfo'.length }
    const impossible = neverTrue(needs)
    if (impossible !== undefined) {
      problems.push({ ...where, severity: 'warning', message: `Jamais affichée : la condition demande deux états contraires de la quête ${impossible}.` })
      continue
    }
    const hiding = info.scope === '' ? undefined : known.find(other => other.info.block.header === info.block.header && other.info.scope === info.scope && implies(needs, other.needs))
    if (hiding !== undefined) {
      problems.push({
        ...where,
        severity: 'warning',
        message: `Jamais affichée : la bulle de la ligne ${lineOf(text, hiding.info.start)} est toujours vraie en même temps, et le serveur s'arrête à la première. La plus précise passe devant.`
      })
    }
    known.push({ info, needs })
  }
  checkDelays(text, regions, infos, known, timed, problems)
  return problems
}

// UN DÉLAI OUBLIÉ. Une quête à délai reste au journal une fois son délai
// écoulé : « pas prise » reste faux, et la bulle ne revient pas. Ne se dit que
// si le PNJ lui-même tient compte de ce délai, et qu'aucune de ses bulles ne
// le fait.
function checkDelays (text: string, regions: Regions, infos: QuestInfo[], known: Array<{ info: QuestInfo, needs: Requirements }>,
  timed: (id: number) => boolean, problems: CheckProblem[]): void {
  if (known.length === 0) return
  const blank = blankRegions(text, regions)
  const reads = (source: string, id: number): boolean => new RegExp(`checkquest\\s*\\(\\s*${id}\\s*,\\s*PLAYTIME`).test(source)
  for (const { info, needs } of known) {
    for (const [id, mask] of needs.quests) {
      if (mask !== ABSENT || !timed(id) || !reads(blank.slice(info.block.start, info.block.end), id)) continue
      const siblings = infos.filter(other => other.block.header === info.block.header)
      if (siblings.some(other => reads(text.slice(other.start, other.end), id) || (other.condition === undefined && other.args[2] !== undefined))) continue
      const mention = info.condition !== undefined ? text.slice(info.condition.start, info.condition.end).search(new RegExp(`\\b${id}\\b`)) : -1
      if (info.condition === undefined || mention === -1) continue
      problems.push({
        start: info.condition.start + mention,
        end: info.condition.start + mention + String(id).length,
        severity: 'warning',
        message: `La quête ${id} a un délai : une fois écoulé, elle reste au journal et cette bulle ne revient pas. ` +
          `Pour la revoir : (checkquest(${id},PLAYTIME) == -1 || checkquest(${id},PLAYTIME) == 2).`
      })
    }
  }
}

// ── ÉCRIRE ──────────────────────────────────────────────────────────────────

export const writeQuestInfo = (icon: string, mark: string, condition: string): string =>
  `questinfo( ${icon}, ${mark}${condition === '' ? '' : `, "${escapeCondition(condition)}"`} );`

export const escapeCondition = (condition: string): string => condition.replace(/(?<!\\)"/g, '\\"')

const needsParentheses = (condition: string): boolean => {
  const read = parseCondition(condition)
  return !read.ok || read.expression.kind === 'ternary' || (read.expression.kind === 'binary' && read.expression.operator === '||')
}

export function joinConditions (conditions: string[]): string {
  if (conditions.length < 2) return conditions[0] ?? ''
  return conditions.map(condition => needsParentheses(condition) ? `(${condition})` : condition).join(' && ')
}

export interface TextEdit extends Region { text: string }

// Remplace un argument, ou le pose avec ceux qui manquent avant lui.
export function editArgument (info: QuestInfo, index: number, value: string): TextEdit {
  const existing = info.args[index]
  if (existing !== undefined) return { ...existing, text: value }
  const last = info.args[info.args.length - 1]
  const missing = index === 2 && info.args.length === 1 ? ', QMARK_NONE' : ''
  return { start: last.end, end: last.end, text: `${missing}, ${value}` }
}

// Ajoute un « et » à la condition d'une bulle, même calculée.
export function addCondition (text: string, info: QuestInfo, added: string): TextEdit {
  const argument = info.args[2]
  if (argument === undefined) return editArgument(info, 2, `"${escapeCondition(added)}"`)
  if (info.condition !== undefined) {
    const old = text.slice(info.condition.start, info.condition.end).replace(/\\"/g, '"').trim()
    return { ...info.condition, text: escapeCondition(joinConditions([old, added])) }
  }
  const extra = needsParentheses(added) ? `(${added})` : added
  return { ...argument, text: `"(" + ${text.slice(argument.start, argument.end)} + ") && ${escapeCondition(extra)}"` }
}

// OÙ POSER UNE BULLE dans un PNJ : avant ou après les siennes, sinon juste
// sous son `OnInit:` (ou `OnInstanceInit:`), sinon avec un `OnInit:` neuf avant
// l'accolade qui ferme le PNJ.
//
// ⚠ CE QUI PRÉCÈDE UN `OnInit:` NEUF DOIT FINIR : sans `end;`, un clic sur le
// PNJ glisserait dedans et reposerait la bulle. Un `end;` de trop ne coûte rien.
export function placeQuestInfo (text: string, regions: Regions, script: ParsedScript, block: Block, infos: QuestInfo[],
  line: string, first: boolean, newLabel = 'OnInit'): TextEdit | undefined {
  const own = infos.filter(info => info.block.header === block.header && info.scope !== '')
  if (own.length > 0) {
    const scoped = own.filter(info => info.scope === own[0].scope)
    const anchor = first ? scoped[0] : scoped[scoped.length - 1]
    const lineStart = text.lastIndexOf('\n', anchor.start - 1) + 1
    const indent = /^[ \t]*/.exec(text.slice(lineStart, anchor.start))?.[0] ?? '\t'
    if (first) return { start: anchor.start, end: anchor.start, text: `${line}\n${indent}` }
    // Un commentaire en fin de ligne reste à sa bulle.
    const end = lineEndAt(text, anchor.end)
    return { start: end, end, text: `\n${indent}${line}` }
  }
  const labels = script.labels.filter(label => label.owner === block.header)
  const label = labels.find(candidate => candidate.name === 'OnInit') ?? labels.find(candidate => candidate.name === 'OnInstanceInit')
  if (label !== undefined) {
    const start = text.split('\n', label.line).reduce((sum, raw) => sum + raw.length + 1, 0)
    const end = lineEndAt(text, start)
    return { start: end, end, text: `\n\t${line}` }
  }
  const blank = blankRegions(text, regions)
  const close = blank.slice(0, block.end).lastIndexOf('}')
  if (close < block.start) return undefined
  const body = blank.slice(block.start, close).trimEnd()
  const finished = /(?:^|[\s;{}])(?:end|close[23]?)\s*;$/.test(body)
  const closeLine = text.lastIndexOf('\n', close - 1) + 1
  const alone = text.slice(closeLine, close).trim() === ''
  const at = alone ? closeLine : close
  return { start: at, end: at, text: `${alone ? '' : '\n'}${finished ? '' : '\tend;\n'}\n${newLabel}:\n\t${line}\n\tend;\n` }
}

function lineEndAt (text: string, from: number): number {
  const newline = text.indexOf('\n', from)
  const end = newline === -1 ? text.length : newline
  return text[end - 1] === '\r' ? end - 1 : end
}
