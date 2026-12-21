'use strict'

// RECHARGER UNE TABLE YAML DE `db/` SUR LE SERVEUR : ce qui se lit et se
// décide sans VSCode ni réseau. Aucune dépendance à vscode.
//
// ⚠ LE SERVEUR VIDE LA TABLE AVANT DE LA RELIRE (`YamlDatabase::reload` :
// `clear()` puis `load()`). Un fichier qu'il ne sait pas lire la laisse vide,
// ou à moitié remplie, pendant que les joueurs jouent. D'où les gardes, tenues
// AVANT l'envoi : un YAML illisible ne part pas ; une clé restée sans valeur,
// un nom inconnu, écrits depuis l'ouverture, demandent confirmation.

import { load } from 'js-yaml'
import { type ChannelLine, MSG_ERROR, MSG_FATALERROR, MSG_WARNING, type ReloadProblem, cleanConsole } from './serverReload'

// Le `Header: Type` d'une table → la cible de `RELOAD`, c'est-à-dire de
// `@reload<cible>`. Une cible relit toutes les tables qu'elle charge, pas le
// seul fichier ouvert.
const RELOAD_TARGETS: Record<string, string> = {
  QUEST_DB: 'questdb',
  ITEM_DB: 'itemdb',
  ITEM_GROUP_DB: 'itemdb',
  COMBO_DB: 'itemdb',
  RANDOM_OPTION_DB: 'itemdb',
  RANDOM_OPTION_GROUP: 'itemdb',
  LAPHINE_SYNTHESIS_DB: 'itemdb',
  LAPHINE_UPGRADE_DB: 'itemdb',
  ITEM_REFORM_DB: 'itemdb',
  ITEM_ENCHANT_DB: 'itemdb',
  ITEM_PACKAGE_DB: 'itemdb',
  ITEM_CASH_DB: 'itemdb',
  MOB_DB: 'mobdb',
  MOB_CHAT_DB: 'mobdb',
  MOB_ITEM_RATIO_DB: 'mobdb',
  MOB_AVAIL_DB: 'mobdb',
  MOB_SUMMONABLE_DB: 'mobdb',
  MAP_DROP_DB: 'mobdb',
  SKILL_DB: 'skilldb',
  STATUS_DB: 'statusdb',
  SIZE_FIX_DB: 'statusdb',
  REFINE_DB: 'statusdb',
  ENCHANTGRADE_DB: 'statusdb',
  JOB_STATS: 'pcdb',
  PENALTY_DB: 'pcdb',
  SKILL_TREE_DB: 'pcdb',
  INSTANCE_DB: 'instancedb',
  ACHIEVEMENT_DB: 'achievementdb',
  ACHIEVEMENT_LEVEL_DB: 'achievementdb'
}

export function reloadTargetOf (type: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(RELOAD_TARGETS, type) ? RELOAD_TARGETS[type] : undefined
}

// Le chemin d'une table du serveur, relatif à sa racine, en `/`.
// 🔴 AUCUN CARACTÈRE DE CONTRÔLE : il part dans le journal du canal.
export function reloadableDbPath (relative: string): string | undefined {
  const path = relative.replace(/\\/g, '/').replace(/^\.\//, '')
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(path)) return undefined
  if (!path.startsWith('db/') || !path.endsWith('.yml') || path.split('/').includes('..')) return undefined
  return path
}

export interface YamlProblem {
  // À partir de 1.
  line: number
  message: string
}

export type YamlReading =
  | { ok: true, type: string }
  | { ok: false, problems: YamlProblem[] }

interface YamlError { reason?: string, message: string, mark?: { line: number } }

const KEY_LINE = /^([ \t]*)(-[ \t]+)?([A-Za-z][A-Za-z0-9_]*)[ \t]*:[ \t]*(#.*)?$/
const CONTENT_LINE = /^([ \t]*)(\S)/

// LES CLÉS SANS VALEUR NI ENFANT : `Item:` laissé en cours de frappe.
//
// Une clé suivie d'une ligne plus indentée a des enfants ; suivie d'un `- `
// à sa propre colonne, une liste (YAML le permet). Sinon elle est vide, et le
// serveur sauterait l'entrée — ou la garderait sans ce champ.
export function emptyValueLines (text: string): number[] {
  const lines = text.split(/\r?\n/)
  const empty: number[] = []
  lines.forEach((line, index) => {
    const key = KEY_LINE.exec(line)
    if (key === null) return
    const keyColumn = key[1].length + (key[2]?.length ?? 0)
    for (let next = index + 1; next < lines.length; next++) {
      const content = CONTENT_LINE.exec(lines[next])
      if (content === null || content[2] === '#') continue
      const column = content[1].length
      if (column > keyColumn || (column === keyColumn && lines[next].slice(column).startsWith('- '))) return
      break
    }
    empty.push(index + 1)
  })
  return empty
}

// LES LIGNES CHANGÉES DE `after` PAR RAPPORT À `before`, à partir de 1 et
// bornes comprises : ce qui reste une fois ôtés le début et la fin communs.
// Plusieurs retouches éloignées donnent une seule zone, qui les couvre toutes.
// undefined : rien n'a changé, ou seulement des lignes retirées.
export function changedLines (before: string, after: string): { first: number, last: number } | undefined {
  const old = before.split(/\r?\n/)
  const now = after.split(/\r?\n/)
  let head = 0
  while (head < old.length && head < now.length && old[head] === now[head]) head++
  let tail = 0
  while (tail < old.length - head && tail < now.length - head && old[old.length - 1 - tail] === now[now.length - 1 - tail]) tail++
  const last = now.length - tail
  return last > head ? { first: head + 1, last } : undefined
}

// LA TABLE TELLE QUE LE SERVEUR VA LA LIRE : du YAML valide, un `Header: Type`,
// un `Body` en liste d'entrées.
//
// Une clé répétée passe : le serveur la tolère, et des tables d'origine en ont.
export function readYamlTable (text: string): YamlReading {
  let document: unknown
  try {
    document = load(text, { json: true })
  } catch (error) {
    const failure = error as YamlError
    return { ok: false, problems: [{ line: (failure.mark?.line ?? 0) + 1, message: `YAML illisible : ${failure.reason ?? failure.message}` }] }
  }
  const root = document as { Header?: { Type?: unknown }, Body?: unknown } | null
  const type = root?.Header?.Type
  if (typeof type !== 'string') {
    return { ok: false, problems: [{ line: 1, message: 'Aucun « Header: Type » : le serveur refuse une table sans en-tête.' }] }
  }
  const body = root?.Body
  if (body !== undefined && body !== null && !Array.isArray(body)) {
    return { ok: false, problems: [{ line: lineOf(text, /^Body[ \t]*:/m), message: '« Body » doit être une liste d\'entrées.' }] }
  }
  return { ok: true, type }
}

function lineOf (text: string, pattern: RegExp): number {
  const match = pattern.exec(text)
  return match === null ? 1 : text.slice(0, match.index).split('\n').length
}

const OCCURRED = /^Occurred in file '(.+?)' on line (\d+) and column \d+\.?\s*$/
const FAILED = /^Failed to (?:load|verify|open)\b.*'(.+?)'/
const ERROR_MESSAGE = /^Error message:\s*(.*)$/
const LINE_MENTION = /line\s*:?\s*(\d+)/i

function samePath (a: string, b: string): boolean {
  const normalize = (path: string): string => path.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase()
  return normalize(a) === normalize(b)
}

export interface TableReport {
  // Les problèmes du fichier rechargé, à poser sur ses lignes.
  problems: ReloadProblem[]
  // Le serveur n'a pas pu lire une table : elle est vide ou incomplète.
  failed: boolean
  // Les erreurs et avertissements des autres fichiers relus avec lui.
  elsewhere: number
}

// CE QUE LA CONSOLE A DIT PENDANT LE RECHARGEMENT.
//
// Un défaut d'entrée s'écrit en deux lignes : le message, puis « Occurred in
// file '…' on line N ». Un fichier illisible : « Failed to load … from '…' »,
// puis « Error message: … ».
export function readTableReport (lines: ChannelLine[], file: string): TableReport {
  const report: TableReport = { problems: [], failed: false, elsewhere: 0 }
  const console = lines.filter(line => line.kind === 'console') as Array<Extract<ChannelLine, { kind: 'console' }>>
  let previous: string | undefined
  let failure: ReloadProblem | undefined
  for (const line of console) {
    // Un effacement de ligne (`\x1b[K`) précède les messages d'entrée refusée.
    // eslint-disable-next-line no-control-regex
    const text = cleanConsole(line.text).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim()
    const severity = line.level === MSG_WARNING ? 'warning' : line.level === MSG_ERROR || line.level === MSG_FATALERROR ? 'error' : undefined
    const occurred = OCCURRED.exec(text)
    const failed = FAILED.exec(text)
    const message = ERROR_MESSAGE.exec(text)
    if (occurred !== null) {
      if (samePath(occurred[1], file)) {
        report.problems.push({ severity: severity ?? 'error', line: Number(occurred[2]), message: previous ?? 'Entrée refusée par le serveur.' })
      } else {
        report.elsewhere++
      }
      previous = undefined
      failure = undefined
    } else if (failed !== null) {
      report.failed = true
      failure = undefined
      if (samePath(failed[1], file)) {
        failure = { severity: 'error', message: text }
        report.problems.push(failure)
      } else {
        report.elsewhere++
      }
      previous = undefined
    } else if (message !== null && failure !== undefined) {
      failure.message = `Le serveur n'a pas pu lire la table : ${message[1]}`
      const mention = LINE_MENTION.exec(message[1])
      if (mention !== null) failure.line = Number(mention[1])
    } else if (severity !== undefined) {
      previous = text
    }
  }
  return report
}
